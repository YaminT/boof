import { realpath } from "node:fs/promises";
import {
  paint,
  type EvidenceGraphV2,
  type GraphDelta,
  type VirtualEntry,
  type VirtualSource,
} from "@boof/painter";
import { randomUUID, createHash } from "node:crypto";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { runBoundedGit } from "./git-inventory.js";

export type GitRead = (args: string[]) => Promise<{ code: number | null; out: string }>;
export type TaskBase =
  | {
      state: "available";
      base: string;
      head: string;
      provenance: "task-log-ancestry-checked" | "estimated-merge-base";
    }
  | {
      state: "unavailable";
      head: string;
      reason:
        | "branch-missing"
        | "invalid-head"
        | "candidate-invalid"
        | "candidate-missing"
        | "candidate-not-ancestor"
        | "base-ref-invalid"
        | "no-merge-base"
        | "ambiguous-merge-base";
    };

const OID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const CANDIDATE = /^[0-9a-f]{7,64}$/;

export async function resolveTaskBase(input: {
  head: string;
  candidate?: string;
  baseRef?: string;
  run: GitRead;
}): Promise<TaskBase> {
  const { head, candidate, run } = input;
  if (!OID.test(head)) return { state: "unavailable", head, reason: "invalid-head" };
  if (candidate !== undefined) {
    if (!CANDIDATE.test(candidate))
      return { state: "unavailable", head, reason: "candidate-invalid" };
    const resolved = await run(["rev-parse", "--verify", "--quiet", `${candidate}^{commit}`]);
    const base = resolved.code === 0 ? resolved.out.trim().toLowerCase() : "";
    if (!OID.test(base)) return { state: "unavailable", head, reason: "candidate-missing" };
    const ancestry = await run(["merge-base", "--is-ancestor", base, head]);
    if (ancestry.code !== 0)
      return { state: "unavailable", head, reason: "candidate-not-ancestor" };
    return { state: "available", base, head, provenance: "task-log-ancestry-checked" };
  }
  if (
    input.baseRef &&
    !/^(?!-)(?!.*(?:\.\.|\s|~|\^|:|\\))[A-Za-z0-9._/-]{1,200}$/.test(input.baseRef)
  )
    return { state: "unavailable", head, reason: "base-ref-invalid" };
  const baseRef = input.baseRef ? `refs/heads/${input.baseRef}` : "HEAD";
  const ref = await run(["rev-parse", "--verify", "--quiet", `${baseRef}^{commit}`]);
  const start = ref.code === 0 ? ref.out.trim().toLowerCase() : "";
  if (!OID.test(start)) return { state: "unavailable", head, reason: "no-merge-base" };
  const merged = await run(["merge-base", "--all", start, head]);
  const candidates = merged.out.trim().split(/\s+/).filter(Boolean);
  if (merged.code !== 0 || candidates.length === 0 || candidates.some((oid) => !OID.test(oid)))
    return { state: "unavailable", head, reason: "no-merge-base" };
  if (candidates.length !== 1)
    return { state: "unavailable", head, reason: "ambiguous-merge-base" };
  return { state: "available", base: candidates[0]!, head, provenance: "estimated-merge-base" };
}

type SemanticRelation = { key: string; relation: EvidenceGraphV2["relations"][number] };
function relationKey(
  graph: EvidenceGraphV2,
  relation: EvidenceGraphV2["relations"][number],
): string {
  const labels = new Map(graph.nodes.map((node) => [node.id, `${node.kind}:${node.label}`]));
  return JSON.stringify([
    labels.get(relation.from),
    labels.get(relation.to),
    relation.kind,
    relation.operationKey,
  ]);
}

/** Semantic field comparison with evidence locations excluded from relation identity. */
export function compareCommittedGraphs(
  before: EvidenceGraphV2,
  after: EvidenceGraphV2,
): GraphDelta & {
  evidenceMoved: Array<{ key: string; before: string[]; after: string[] }>;
  beforeEvidence: Record<string, string[]>;
  formerConsumers: Record<string, string[]>;
  currentConsumers: Record<string, string[]>;
} {
  const old = new Map<string, SemanticRelation>();
  const current = new Map<string, SemanticRelation>();
  for (const relation of before.relations)
    old.set(relationKey(before, relation), { key: relationKey(before, relation), relation });
  for (const relation of after.relations)
    current.set(relationKey(after, relation), { key: relationKey(after, relation), relation });
  const added: GraphDelta["added"] = [];
  const removed: GraphDelta["removed"] = [];
  const changed: GraphDelta["changed"] = [];
  const indeterminate: GraphDelta["indeterminate"] = [];
  const evidenceMoved: Array<{ key: string; before: string[]; after: string[] }> = [];
  const beforeEvidence: Record<string, string[]> = {};
  const formerConsumers: Record<string, string[]> = {};
  const currentConsumers: Record<string, string[]> = {};
  const oldLabels = new Map(before.nodes.map((node) => [node.id, node.label]));
  const newLabels = new Map(after.nodes.map((node) => [node.id, node.label]));
  for (const relation of before.relations) {
    const target = oldLabels.get(relation.to) ?? relation.to;
    (formerConsumers[target] ??= []).push(oldLabels.get(relation.from) ?? relation.from);
  }
  for (const relation of after.relations) {
    const target = newLabels.get(relation.to) ?? relation.to;
    (currentConsumers[target] ??= []).push(newLabels.get(relation.from) ?? relation.from);
  }
  const coverageFell =
    before.coverage.files.parsed > after.coverage.files.parsed ||
    after.coverage.files.failed > before.coverage.files.failed ||
    after.coverage.files.partial > before.coverage.files.partial;
  for (const [key, prior] of old) {
    beforeEvidence[prior.relation.id] = [...prior.relation.evidence];
    const next = current.get(key);
    if (!next) {
      if (coverageFell)
        indeterminate.push({ id: prior.relation.id, reason: "after-side coverage is incomplete" });
      else removed.push(prior.relation);
      continue;
    }
    const fields = ["basis", "contract"].filter(
      (field) =>
        JSON.stringify(prior.relation[field as "basis" | "contract"]) !==
        JSON.stringify(next.relation[field as "basis" | "contract"]),
    );
    if (fields.length) changed.push({ before: prior.relation, after: next.relation, fields });
    const oldLocations = prior.relation.evidence
      .map((id) => {
        const e = before.evidence.find((item) => item.id === id);
        return e ? [e.path, e.start, e.end] : null;
      })
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
    const newLocations = next.relation.evidence
      .map((id) => {
        const e = after.evidence.find((item) => item.id === id);
        return e ? [e.path, e.start, e.end] : null;
      })
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
    if (JSON.stringify(oldLocations) !== JSON.stringify(newLocations))
      evidenceMoved.push({ key, before: prior.relation.evidence, after: next.relation.evidence });
  }
  for (const [key, next] of current) if (!old.has(key)) added.push(next.relation);
  const oldNodes = new Set(before.nodes.map((node) => `${node.kind}:${node.label}`));
  const newNodes = new Set(after.nodes.map((node) => `${node.kind}:${node.label}`));
  for (const node of before.nodes)
    if (!newNodes.has(`${node.kind}:${node.label}`)) removed.push(node);
  for (const node of after.nodes) if (!oldNodes.has(`${node.kind}:${node.label}`)) added.push(node);
  return {
    added,
    removed,
    changed,
    indeterminate,
    evidenceMoved,
    beforeEvidence,
    formerConsumers,
    currentConsumers,
  };
}

/** Immutable tree source. Entries come only from the commit tree and blobs are read by object ID. */
export async function gitCommitSource(
  rootPath: string,
  commit: string,
  limits = {
    maxFiles: 25_000,
    maxBytes: 128 * 1024 * 1024,
    maxFileBytes: 2 * 1024 * 1024,
    timeoutMs: 30_000,
  },
): Promise<VirtualSource> {
  if (!OID.test(commit)) throw new Error("Invalid committed tree identity");
  const root = await realpath(rootPath);
  const git = (args: string[]) => runBoundedGit(root, args, limits.maxBytes, limits.timeoutMs);
  const listing = await git(["ls-tree", "-r", "-z", "--full-tree", commit]);
  const records = listing.toString("utf8").split("\0").filter(Boolean);
  if (
    records.length > limits.maxFiles ||
    listing.toString("utf8").includes("\ufffd") ||
    records.some((record) => record.includes("\n"))
  )
    throw new Error("Committed tree inventory is invalid or too large");
  const entries: Array<VirtualEntry & { oid: string }> = [];
  let totalBytes = 0;
  for (const record of records) {
    const tab = record.indexOf("\t");
    if (tab < 0) throw new Error("Committed tree record is invalid");
    const metadata = /^(\d{6}) (blob|tree|commit) ([0-9a-f]{40}|[0-9a-f]{64})$/.exec(
      record.slice(0, tab),
    );
    if (!metadata) throw new Error("Committed tree record is invalid");
    const path = record.slice(tab + 1);
    if (
      !path ||
      path.startsWith("/") ||
      path.split("/").some((part) => !part || part === "." || part === ".." || part.includes("\\"))
    )
      throw new Error("Committed tree contains an unsafe path");
    // Only ordinary regular-file blobs are source. Symlinks and gitlinks are never followed.
    if (!(metadata[1] === "100644" || metadata[1] === "100755") || metadata[2] !== "blob") continue;
    const oid = metadata[3]!;
    const sizeResult = await git(["cat-file", "-s", oid]);
    const size = Number(sizeResult.toString("utf8").trim());
    if (!Number.isSafeInteger(size) || size < 0 || size > limits.maxFileBytes)
      throw new Error("Committed blob size is invalid or exceeds the file limit");
    totalBytes += size;
    if (totalBytes > limits.maxBytes)
      throw new Error("Committed tree exceeds the source byte limit");
    entries.push({ path, size, oid });
  }
  const cache = new Map<string, Uint8Array>();
  return {
    entries: async function* () {
      for (const { path, size, oid } of entries) yield { path, size, hash: oid };
    },
    read: async (entry) => {
      const oid = entries.find((item) => item.path === entry.path)?.oid;
      if (!oid) throw new Error("Committed file is unavailable");
      let bytes = cache.get(oid);
      if (!bytes) {
        bytes = await runBoundedGit(
          root,
          ["cat-file", "blob", oid],
          limits.maxFileBytes,
          limits.timeoutMs,
        );
        const entrySize = entries.find((item) => item.oid === oid)?.size;
        if (bytes.byteLength > limits.maxFileBytes || bytes.byteLength !== entrySize)
          throw new Error("Committed file size did not match its verified object size");
        cache.set(oid, bytes);
      }
      return bytes;
    },
  };
}

export async function analyzeCommit(
  root: string,
  commit: string,
  policy: Parameters<typeof paint>[1]["policy"],
  signal: AbortSignal,
): Promise<EvidenceGraphV2> {
  return (await paint(await gitCommitSource(root, commit), { policy, signal })).graph;
}

export async function publishTaskComparison(
  dataRoot: string,
  input: {
    projectId: string;
    taskId: string;
    generation: number;
    base: TaskBase;
    before: EvidenceGraphV2;
    after: EvidenceGraphV2;
    liveFiles?: {
      observedAt: string;
      files: Array<{ path: string; oldPath?: string; status: string }>;
    };
    stillAuthorized: () => Promise<boolean>;
  },
) {
  if (
    !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(input.projectId) ||
    !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(input.taskId)
  )
    throw new Error("Invalid task publication identity");
  const taskRoot = resolve(dataRoot, "painter", input.projectId, "tasks", input.taskId);
  const id = randomUUID();
  const staging = resolve(taskRoot, `.staging-${id}`);
  const target = resolve(taskRoot, id);
  const authorize = async () => {
    if (!(await input.stillAuthorized())) throw new Error("Task comparison authorization expired");
  };
  await authorize();
  await mkdir(taskRoot, { recursive: true, mode: 0o700 });
  try {
    await authorize();
    await mkdir(staging, { mode: 0o700 });
    const before = Buffer.from(JSON.stringify(input.before));
    const after = Buffer.from(JSON.stringify(input.after));
    const delta = Buffer.from(JSON.stringify(compareCommittedGraphs(input.before, input.after)));
    const liveFiles = input.liveFiles ? Buffer.from(JSON.stringify(input.liveFiles)) : undefined;
    const stamp = {
      id,
      projectId: input.projectId,
      taskId: input.taskId,
      generation: input.generation,
      base: input.base,
      beforeCommit: input.base.state === "available" ? input.base.base : null,
      headCommit: input.base.head,
      digests: {
        before: createHash("sha256").update(before).digest("hex"),
        after: createHash("sha256").update(after).digest("hex"),
        delta: createHash("sha256").update(delta).digest("hex"),
      },
      createdAt: new Date().toISOString(),
    };
    // Each write re-checks authorization immediately before it (writes may run concurrently).
    const guardedWrite = async (name: string, data: Buffer | string) => {
      await authorize();
      await writeFile(resolve(staging, name), data, { mode: 0o600, flag: "wx" });
    };
    // Wait for every write to settle before any failure cleanup, so cleanup cannot race a pending write.
    const settled = await Promise.allSettled([
      guardedWrite("before.json", before),
      guardedWrite("after.json", after),
      guardedWrite("delta.json", delta),
      ...(liveFiles ? [guardedWrite("live-files.json", liveFiles)] : []),
      guardedWrite("manifest.json", `${JSON.stringify(stamp)}\n`),
    ]);
    for (const result of settled) if (result.status === "rejected") throw result.reason;
    await authorize();
    await rename(staging, target);
    return {
      ...stamp,
      delta: JSON.parse(delta.toString("utf8")) as ReturnType<typeof compareCommittedGraphs>,
      ...(input.liveFiles ? { liveFiles: input.liveFiles } : {}),
    };
  } catch (error) {
    // Intentionally NOT authorization-guarded: this removes only Painter's own private derived
    // staging data, and a revoked run must still be able to clean up after itself.
    // Best effort: a cleanup failure must never mask the original error.
    await rm(staging, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
}

import { createHash } from "node:crypto";
import { enableCompileCache } from "node:module";
import { performance } from "node:perf_hooks";
import { constants } from "node:fs";
import { mkdir, open, readFile, readdir, realpath, rm, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep, join } from "node:path";
import {
  buildFileIndex,
  buildProjection,
  resolveConnectionDetail,
  queryPair,
  queryImpact,
  searchGraph,
  type SyntaxFactsCache,
  type EvidenceGraphV2,
  type ScanPolicy,
  type VirtualSource,
  directorySource,
  javascriptAdapter,
} from "@boof/painter";
import { dataRootPaths, type Project, type Settings } from "@boof/heart";
import { OpError } from "../api/errors.js";
import { PainterOwnerStore, type PainterReattachUndo } from "./owner-store.js";
import { publishPainterSnapshot, validatePainterManifest } from "./publication.js";
import { git } from "@boof/heart";
import { analyzeCommit, publishTaskComparison, resolveTaskBase } from "./task-comparison.js";
import { registeredGitDirectorySource } from "./git-inventory.js";
import { looksSecret, readExcerptSource } from "./excerpt.js";
import { PainterCoordinator } from "./coordinator.js";
import {
  readPainterCaptureSnapshot,
  readPainterCaptureData,
  readPainterFactsCache,
  writePainterCaptureData,
  writePainterCaptureSnapshot,
  writePainterFactsCache,
  type PainterCaptureSnapshot,
} from "./facts-cache.js";
import { createAuthorizedCheckoutWatcher, PainterFollowController } from "./follow.js";
import { paintSourceInWorker, warmPainterWorker } from "@boof/painter/worker-client";

const COMPILE_CACHE_MAX_BYTES = 32 * 1024 * 1024;

async function enablePainterCompileCache(root: string): Promise<void> {
  const directory = join(dataRootPaths(root).painter, "compile-cache");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  // Node's on-disk V8 cache has no size limit. Remove it before enabling when an
  // older cache has grown past our bound; the current process then writes a fresh one.
  let bytes = 0;
  const visit = async (path: string): Promise<void> => {
    for (const entry of await readdir(path, { withFileTypes: true }).catch(() => [])) {
      const child = join(path, entry.name);
      if (entry.isDirectory()) await visit(child);
      else if (entry.isFile()) bytes += (await stat(child)).size;
      if (bytes > COMPILE_CACHE_MAX_BYTES) return;
    }
  };
  await visit(directory);
  if (bytes > COMPILE_CACHE_MAX_BYTES) {
    await rm(directory, { recursive: true, force: true });
    await mkdir(directory, { recursive: true, mode: 0o700 });
  }
  // Worker threads inherit this setting when they start; the service's bundled
  // modules have already loaded by the time PainterService is constructed.
  process.env.NODE_COMPILE_CACHE = directory;
  try {
    enableCompileCache(directory);
  } catch {
    // Compilation cache support is optional in embedded/older Node runtimes.
  }
}

const POLICY: ScanPolicy = {
  maxFiles: 25_000,
  maxBytes: 128 * 1024 * 1024,
  maxFileBytes: 2 * 1024 * 1024,
  maxDepth: 64,
  maxTimeMs: 60_000,
  includeExtensions: [".js", ".jsx", ".mjs", ".cjs", ".ts", ".tsx", ".mts", ".cts"],
  excludedPrefixes: [],
};
const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const ENGINE_VERSION = "painter-engine-v1";
const ADAPTER_VERSION = `${javascriptAdapter.id}:${javascriptAdapter.version}`;
const policyHash = digest(Buffer.from(JSON.stringify(POLICY)));
const fail = (status: number, message: string, code: ConstructorParameters<typeof OpError>[2]) =>
  new OpError(status, message, code);

async function validateCaptureSnapshot(
  dataRoot: string,
  projectId: string,
  projectRoot: string,
  ownerKey: string,
  signal: AbortSignal,
  source: VirtualSource,
  stages: Record<string, number>,
): Promise<
  | {
      snapshot: PainterCaptureSnapshot;
      entries: import("@boof/painter").VirtualEntry[];
      changed: boolean;
      reusablePaths: Set<string>;
      data?: Awaited<ReturnType<typeof readPainterCaptureData>>;
    }
  | undefined
> {
  const inventoryStarted = performance.now();
  const [cached, entries] = await Promise.all([
    readPainterCaptureSnapshot(dataRoot, projectId, stages),
    (async () => {
      const inventory = [];
      for await (const entry of source.entries(signal)) inventory.push(entry);
      stages.captureSnapshotInventory = performance.now() - inventoryStarted;
      return inventory;
    })(),
  ]);
  if (
    !cached ||
    cached.ownerKeyHash !== digest(Buffer.from(ownerKey)) ||
    cached.engineVersion !== ENGINE_VERSION ||
    cached.adapterVersion !== ADAPTER_VERSION ||
    cached.policyHash !== policyHash
  )
    return undefined;
  try {
    let validationStart = performance.now();
    const rootRealpath = await realpath(projectRoot);
    const rootInfo = await stat(rootRealpath, { bigint: true });
    if (cached.rootRealpath !== rootRealpath || cached.rootDev !== String(rootInfo.dev))
      return undefined;
    stages.captureSnapshotRootIdentity = performance.now() - validationStart;
    let changed = entries.length !== Object.keys(cached.files).length;
    const reusablePaths = new Set<string>();
    for (const entry of entries) {
      const previous = cached.files[entry.path];
      if (!previous || !entry.statKey || previous.statKey !== entry.statKey) {
        changed = true;
        continue;
      }
      // Files touched within two seconds of snapshot capture can still be racing a
      // writer whose timestamps have low resolution or are being restored by git.
      // Re-read these files through the normal paint path instead of trusting stats.
      const mtimeNs = entry.statKey.split(":")[3];
      if (
        !mtimeNs ||
        BigInt(mtimeNs) >= BigInt(Math.max(0, cached.capturedAtMs - 2_000)) * 1_000_000n
      ) {
        changed = true;
        continue;
      }
      reusablePaths.add(entry.path);
    }
    // Authentication and inventory have completed. Read/decompress the authenticated
    // companion while the source performs its own inventory validation.
    const dataPromise = cached.captureDataDigest
      ? readPainterCaptureData(dataRoot, projectId, cached.captureDataDigest, stages)
      : Promise.resolve(undefined);
    await source.validate?.(entries, signal);
    const data = await dataPromise;
    stages.captureSnapshotSourceValidate = performance.now() - validationStart;
    validationStart = performance.now();
    const graphBytes = Buffer.from(cached.graphText);
    if (digest(graphBytes) !== cached.graphDigest) return undefined;
    stages.captureSnapshotGraphCheck = performance.now() - validationStart;
    if (changed && !data) return undefined;
    return { snapshot: cached, entries, changed, reusablePaths, ...(data ? { data } : {}) };
  } catch {
    return undefined;
  }
}

export type PainterRunRequest =
  | { action: "status" }
  | { action: "follow"; enabled: boolean }
  | { action: "changes"; taskId: string }
  | { action: "paint"; mode: "check" | "rebuild" }
  | {
      action: "view";
      at: string;
      inside?: string;
      mode?: "systems" | "packages" | "files";
      servicesOnly?: boolean;
      cursor?: string;
    }
  | {
      action: "node";
      at: string;
      nodeId: string;
      section: "summary" | "inside" | "uses" | "usedBy" | "tests" | "removed";
      cursor?: string;
    }
  | {
      action: "connection";
      at: string;
      fromId: string;
      toId: string;
      relationId?: string;
      cursor?: string;
    }
  | { action: "pair"; at: string; a: string; b: string; depth?: number }
  | {
      action: "impact";
      at: string;
      nodeId?: string;
      relationId?: string;
      depth?: number;
    }
  | { action: "search"; at: string; term: string; cursor?: string }
  | { action: "coverage"; at: string }
  | { action: "evidence"; at: string; evidenceId: string; excerpt?: boolean }
  | {
      action: "save";
      at: string;
      expectedRevision: number;
      patch:
        | {
            scope: string;
            target: `n_${string}`;
            note?: string | null;
            x?: number;
            y?: number;
            pinned?: boolean;
          }
        | { scope: string; target: `n_${string}`; reset: true };
    }
  | {
      action: "reattach";
      at: string;
      expectedRevision: number;
      from: `n_${string}`;
      to: `n_${string}`;
    }
  | { action: "undoReattach"; at: string; expectedRevision: number; undo: PainterReattachUndo };

type Stamp = { id: string; generation: number; digest: string; bytes: number };
type Pointer = { id: string; generation: number; digest: string };

function safeRelative(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function safeExcerpt(bytes: Uint8Array, startLine: number, endLine: number): string | undefined {
  let source: string;
  try {
    source = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
  const lines = source
    .split(/\r?\n/)
    .slice(Math.max(0, startLine - 1), endLine)
    .slice(0, 12);
  const excerpt = lines.join("\n");
  if (looksSecret(excerpt)) return undefined;
  const escaped = excerpt
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "�")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\"/g, "&quot;")
    .replace(/'/g, "&#39;");
  if (Buffer.byteLength(escaped, "utf8") > 4096) return undefined;
  return escaped;
}

function validGraphMembership(graph: EvidenceGraphV2): boolean {
  if (
    graph.nodes.length > 100_000 ||
    graph.relations.length > 250_000 ||
    graph.evidence.length > 500_000
  )
    return false;
  const nodes = new Map<string, EvidenceGraphV2["nodes"][number]>();
  const relations = new Map<string, EvidenceGraphV2["relations"][number]>();
  const evidence = new Set<string>();
  for (const item of graph.nodes) {
    if (!/^n_[a-z0-9_-]{1,250}$/.test(item.id) || nodes.has(item.id)) return false;
    nodes.set(item.id, item);
  }
  for (const item of graph.evidence) {
    if (
      !/^v_[a-z0-9_-]{1,250}$/.test(item.id) ||
      evidence.has(item.id) ||
      !item.path ||
      item.path.startsWith("/") ||
      item.path.split(/[\\/]/).includes("..")
    )
      return false;
    evidence.add(item.id);
  }
  for (const item of graph.nodes) if (item.parent && !nodes.has(item.parent)) return false;
  for (const item of graph.relations) {
    if (
      !/^r_[a-z0-9_-]{1,250}$/.test(item.id) ||
      relations.has(item.id) ||
      !nodes.has(item.from) ||
      !nodes.has(item.to) ||
      item.evidence.some((id) => !evidence.has(id))
    )
      return false;
    relations.set(item.id, item);
  }
  return graph.nodes.every((item) => item.evidence.every((id) => evidence.has(id)));
}

function pairDetail(graph: EvidenceGraphV2, fromId: `n_${string}`, toId: `n_${string}`) {
  const byId = new Map(graph.nodes.map((node) => [node.id, node]));
  const within = (id: string, root: string) => {
    for (let node = byId.get(id as `n_${string}`), hops = 0; node && hops < 64; hops++) {
      if (node.id === root) return true;
      node = node.parent ? byId.get(node.parent) : undefined;
    }
    return false;
  };
  const relations = graph.relations.filter(
    (relation) => within(relation.from, fromId) && within(relation.to, toId),
  );
  if (!relations.length) return undefined;
  const keep = new Set<string>();
  for (const relation of relations)
    for (const end of [relation.from, relation.to])
      for (let node = byId.get(end), hops = 0; node && hops < 64; hops++) {
        keep.add(node.id);
        node = node.parent ? byId.get(node.parent) : undefined;
      }
  const sub: EvidenceGraphV2 = {
    ...graph,
    nodes: graph.nodes.filter((node) => keep.has(node.id)),
    relations,
  };
  const scopeId = sub.nodes.find((node) => node.kind === "project")?.id;
  if (!scopeId) return undefined;
  const projection = buildProjection(sub, {
    scopeId,
    mode: "files",
    maxRelations: 10_000,
    maxBundles: 2_000,
  });
  const bundle = projection.bundles.find((item) => item.fromId === fromId && item.toId === toId);
  return bundle ? resolveConnectionDetail(sub, projection, bundle.id) : undefined;
}

export class PainterService {
  private readonly workerReady: Promise<void>;
  private readonly coordinator = new PainterCoordinator<unknown>();
  private readonly followers = new Map<string, PainterFollowController>();
  private readonly followSeen = new Map<string, number>();
  private readonly followAuth = new Map<string, () => Promise<boolean>>();
  private readonly lastFacts = new Map<string, SyntaxFactsCache>();
  private readonly primes = new Map<string, AbortController>();
  private readonly primeTasks = new Map<string, Promise<void>>();
  private leaseTimer?: ReturnType<typeof setInterval>;
  /** Last paint/check service-stage timings, in milliseconds. Kept for diagnostics and benchmarks. */
  lastPaintStages: Record<string, number> = {};
  lastPaintDigest?: string;
  /**
   * Follow saves is a lease: the open page polls status while following, so a viewer that vanished
   * (closed tab, hard navigation, crashed browser) cannot leave a watcher running past `followLeaseMs`.
   */
  constructor(
    private readonly root: string,
    private readonly followLeaseMs = 15_000,
  ) {
    this.workerReady = enablePainterCompileCache(root).then(() => warmPainterWorker());
  }

  private stopFollower(key: string): Promise<void> {
    const controller = this.followers.get(key);
    this.followers.delete(key);
    this.followSeen.delete(key);
    this.followAuth.delete(key);
    if (this.followers.size === 0 && this.leaseTimer) {
      clearInterval(this.leaseTimer);
      this.leaseTimer = undefined;
    }
    return controller?.stop() ?? Promise.resolve();
  }

  private startLease(): void {
    if (this.leaseTimer) return;
    this.leaseTimer = setInterval(
      () => {
        const now = Date.now();
        for (const [key, seen] of this.followSeen)
          if (now - seen > this.followLeaseMs) void this.stopFollower(key);
        void this.revalidateFollowers();
      },
      Math.max(50, Math.min(1_000, Math.floor(this.followLeaseMs / 3))),
    );
    this.leaseTimer.unref?.();
  }

  /**
   * Re-evaluates every follower's authorization (feature switch, client revocation, project
   * generation) and closes any that is no longer allowed. The lease is only the fallback.
   */
  async revalidateFollowers(): Promise<void> {
    await Promise.all(
      [...this.followAuth].map(async ([key, authorized]) => {
        let allowed = false;
        try {
          allowed = await authorized();
        } catch {
          allowed = false;
        }
        if (!allowed) await this.stopFollower(key);
      }),
    );
  }

  close(): void {
    if (this.leaseTimer) clearInterval(this.leaseTimer);
    this.leaseTimer = undefined;
    this.followSeen.clear();
    this.followAuth.clear();
    this.coordinator.close();
    for (const controller of this.primes.values()) controller.abort();
    this.primes.clear();
    this.primeTasks.clear();
    this.lastFacts.clear();
    for (const controller of this.followers.values()) void controller.stop();
    this.followers.clear();
  }

  private paths(projectId: string) {
    const base = join(dataRootPaths(this.root).painter, projectId);
    return { base, pointer: join(base, "current.json") };
  }

  private async publication(
    projectId: string,
    generation: number,
  ): Promise<{ stamp: Stamp; graph: EvidenceGraphV2 }> {
    const { base, pointer: pointerPath } = this.paths(projectId);
    let pointer: Pointer;
    try {
      pointer = JSON.parse(await readFile(pointerPath, "utf8")) as Pointer;
    } catch {
      throw fail(
        404,
        "No current Painter publication; run paint first",
        "painter_publication_missing",
      );
    }
    if (!/^[0-9a-f-]{36}$/.test(pointer.id) || pointer.generation !== generation)
      throw fail(409, "Painter publication is stale for this project", "painter_publication_stale");
    const dir = join(base, "snapshots", pointer.id);
    try {
      const stamp = JSON.parse(await readFile(join(dir, "manifest.json"), "utf8")) as Stamp;
      if (
        !validatePainterManifest(stamp) ||
        stamp.id !== pointer.id ||
        stamp.generation !== generation ||
        stamp.digest !== pointer.digest ||
        stamp.bytes > 256 * 1024 * 1024
      )
        throw new Error("invalid manifest");
      const bytes = await readFile(join(dir, "graph.json"));
      if (bytes.byteLength !== stamp.bytes || digest(bytes) !== stamp.digest)
        throw new Error("invalid graph");
      for (const shard of stamp.shards ?? []) {
        const shardBytes = await readFile(join(dir, `${shard.name}.json`));
        if (shardBytes.byteLength !== shard.bytes || digest(shardBytes) !== shard.digest)
          throw new Error("invalid graph shard");
      }
      const graph = JSON.parse(bytes.toString("utf8")) as EvidenceGraphV2;
      if (
        graph.schema !== 2 ||
        !Array.isArray(graph.nodes) ||
        !Array.isArray(graph.relations) ||
        !Array.isArray(graph.evidence) ||
        !validGraphMembership(graph)
      )
        throw new Error("invalid graph schema");
      return { stamp, graph };
    } catch {
      throw fail(
        409,
        "Painter publication is unavailable or invalid",
        "painter_publication_invalid",
      );
    }
  }

  async run(
    projectId: string,
    projectRoot: string | undefined,
    generation: number,
    ownerKey: string,
    request: PainterRunRequest,
    signal: AbortSignal | undefined,
    stillAuthorized: () => Promise<boolean>,
    task?: { id: string; baseSha?: string; baseRef?: string },
    sourceContext?: {
      project: Project;
      settings: Settings;
      registeredProjectRoots: readonly string[];
    },
    readTaskFiles?: (
      expectedBase: string,
      expectedHead: string,
    ) => Promise<{
      base: string;
      head: string;
      files: Array<{ path: string; oldPath?: string; status: string }>;
    } | null>,
    internalFollowPass = false,
  ): Promise<unknown> {
    // Published-map reads, status and other local queries do not use the paint
    // worker. Let them open the last snapshot while the worker warms in parallel.
    if (request.action === "paint") await this.workerReady;
    if (typeof stillAuthorized !== "function")
      throw new Error("Painter run requires an authorization check");
    if (request.action === "status" && projectRoot && sourceContext)
      this.schedulePrime(
        projectId,
        projectRoot,
        generation,
        ownerKey,
        stillAuthorized,
        sourceContext,
      );
    if (request.action === "changes") {
      if (!task || task.id !== request.taskId)
        throw fail(404, "Task comparison is unavailable", "not_found");
      if (!projectRoot) throw fail(404, "Project has no working directory", "project_not_found");
      const branch = await git(projectRoot, [
        "rev-parse",
        "--verify",
        "--quiet",
        `refs/heads/boof-runner/${request.taskId}^{commit}`,
      ]);
      const head = branch.code === 0 ? branch.out.toLowerCase() : "";
      if (!head)
        return {
          action: "changes",
          taskId: request.taskId,
          state: "unavailable",
          reason: "branch-missing",
        };
      const run = async (args: string[]) => {
        const result = await git(projectRoot, args);
        return { code: result.code, out: result.out };
      };
      const base = await resolveTaskBase({
        head,
        candidate: task.baseSha,
        baseRef: task.baseRef,
        run,
      });
      if (base.state !== "available")
        return {
          action: "changes",
          taskId: request.taskId,
          state: "unavailable",
          head,
          reason: base.reason,
        };
      const abort = signal ?? new AbortController().signal;
      try {
        const [before, after] = await Promise.all([
          analyzeCommit(projectRoot, base.base, POLICY, abort),
          analyzeCommit(projectRoot, head, POLICY, abort),
        ]);
        let liveFiles:
          | {
              observedAt: string;
              files: Array<{ path: string; oldPath?: string; status: string }>;
            }
          | undefined;
        if (readTaskFiles) {
          try {
            const observation = await readTaskFiles(base.base, head);
            if (observation?.base === base.base && observation.head === head) {
              liveFiles = { observedAt: new Date().toISOString(), files: observation.files };
            }
          } catch {
            // Runner metadata is a separate, optional file overlay. It cannot change or suppress
            // committed graph claims when a worktree is absent, corrupt, legacy or moving.
          }
        }
        const publication = await publishTaskComparison(this.root, {
          projectId,
          taskId: task.id,
          generation,
          base,
          before,
          after,
          ...(liveFiles ? { liveFiles } : {}),
          stillAuthorized,
        });
        return { action: "changes", taskId: task.id, state: "available", publication };
      } catch (error) {
        if (error instanceof Error && error.message.includes("cancelled"))
          throw fail(503, "Task comparison was cancelled", "painter_worker_unavailable");
        throw fail(409, "Task committed comparison is unavailable", "painter_publication_invalid");
      }
    }
    if (!internalFollowPass && this.followers.has(ownerKey))
      this.followSeen.set(ownerKey, Date.now());
    if (request.action === "follow") {
      const key = ownerKey;
      const existing = this.followers.get(key);
      if (!request.enabled) {
        await this.stopFollower(key);
        return { action: "follow", following: false };
      }
      if (existing) return { action: "follow", following: true };
      if (!projectRoot || !sourceContext)
        throw fail(
          409,
          "Follow saves is unavailable for this checkout",
          "painter_worker_unavailable",
        );
      const rel = relative(projectRoot, this.root);
      if (rel === "")
        throw fail(
          409,
          "Follow saves cannot watch the Painter data root",
          "painter_worker_unavailable",
        );
      const exclusions =
        rel && rel !== ".." && !rel.startsWith(`..${sep}`) ? [resolve(this.root)] : [];
      let controller: PainterFollowController | undefined;
      const watcher = await createAuthorizedCheckoutWatcher(
        projectRoot,
        stillAuthorized,
        () => controller?.hint(),
        exclusions,
        () => void this.stopFollower(key),
      );
      controller = new PainterFollowController(
        () => watcher,
        async () => "registered-checkout",
        async (_version, abort) => {
          await this.run(
            projectId,
            projectRoot,
            generation,
            ownerKey,
            { action: "paint", mode: "rebuild" },
            abort,
            stillAuthorized,
            undefined,
            sourceContext,
            undefined,
            true,
          );
        },
        { onError: () => undefined },
      );
      this.followers.set(key, controller);
      this.followAuth.set(key, stillAuthorized);
      this.followSeen.set(key, Date.now());
      this.startLease();
      controller.start();
      return { action: "follow", following: true };
    }
    if (request.action === "status") {
      try {
        const { stamp, graph } = await this.publication(projectId, generation);
        const ownerState = await new PainterOwnerStore(this.root, projectId, ownerKey, {
          stillAuthorized,
        }).read();
        const nodeIds = new Set(graph.nodes.map((node) => node.id));
        return {
          action: "status",
          publication: stamp,
          coverage: graph.coverage,
          ownerState,
          removedTargets: ownerState.edits
            .filter((edit) => !nodeIds.has(edit.target))
            .map((edit) => edit.target),
        };
      } catch (error) {
        if (error instanceof OpError && error.status === 404)
          return {
            action: "status",
            publication: null,
            coverage: null,
            ownerState: await new PainterOwnerStore(this.root, projectId, ownerKey, {
              stillAuthorized,
            }).read(),
            removedTargets: [],
          };
        throw error;
      }
    }
    if (request.action === "paint") {
      if (!projectRoot) throw fail(404, "Project has no working directory", "project_not_found");
      if (signal?.aborted)
        throw fail(503, "Painter refresh was cancelled", "painter_worker_unavailable");
      const requestStart = performance.now();
      const stages: Record<string, number> = {};
      this.lastPaintStages = stages;
      const result = await this.coordinator.run(
        projectId,
        generation,
        async ({ signal: captureSignal }) => {
          const runStart = performance.now();
          let stageStart = performance.now();
          const currentAuthorization = async () =>
            !captureSignal.aborted && (await stillAuthorized());
          let incrementalSource: VirtualSource | undefined;
          let incrementalFacts: SyntaxFactsCache | undefined;
          if (request.mode === "check") {
            stageStart = performance.now();
            const snapshotSource = sourceContext
              ? await registeredGitDirectorySource({
                  project: sourceContext.project,
                  settings: sourceContext.settings,
                  dataRoot: this.root,
                  scanPolicy: POLICY,
                  gitPolicy: {
                    maxFiles: POLICY.maxFiles * 5,
                    maxOutputBytes: 64 * 1024 * 1024,
                    timeoutMs: POLICY.maxTimeMs ?? 60_000,
                  },
                  registeredProjectRoots: sourceContext.registeredProjectRoots,
                })
              : await directorySource(projectRoot, POLICY);
            stages.captureSnapshotSourceCreate = performance.now() - stageStart;
            stageStart = performance.now();
            const persisted = await validateCaptureSnapshot(
              this.root,
              projectId,
              projectRoot,
              ownerKey,
              captureSignal,
              snapshotSource,
              stages,
            );
            stages.captureSnapshotValidate = performance.now() - stageStart;
            if (persisted) {
              const { stamp } = await this.publication(projectId, generation);
              if (!persisted.changed && stamp.digest === persisted.snapshot.graphDigest) {
                this.lastPaintDigest = persisted.snapshot.graphDigest;
                stages.coordinatorTask = performance.now() - runStart;
                return {
                  action: "paint",
                  publication: stamp,
                  changed: false,
                  coverage: (JSON.parse(persisted.snapshot.graphText) as EvidenceGraphV2).coverage,
                };
              }
              if (persisted.changed && persisted.data) {
                stageStart = performance.now();
                const savedFacts = JSON.parse(persisted.data.facts) as SyntaxFactsCache;
                stages.captureDataFactsParse = performance.now() - stageStart;
                const savedFiles = persisted.data.files;
                incrementalFacts = savedFacts;
                incrementalSource = {
                  ...snapshotSource,
                  entries: async function* () {
                    yield* persisted.entries;
                  },
                  read: async (entry, readSignal) => {
                    if (persisted.reusablePaths.has(entry.path)) {
                      const encoded = savedFiles[entry.path];
                      if (typeof encoded === "string") return Buffer.from(encoded, "base64");
                    }
                    return snapshotSource.read(entry, readSignal);
                  },
                };
                stages.captureSnapshotChangedOnly = 1;
              }
            }
          }
          // Rebuilds still relink against the latest source, but syntax facts are reusable by
          // content hash. This keeps a one-file save from reparsing every unchanged file.
          stageStart = performance.now();
          const factsKey = `${projectId}\0${projectRoot}`;
          const previousFacts =
            incrementalFacts ??
            this.lastFacts.get(factsKey) ??
            (sourceContext ? await readPainterFactsCache(this.root, projectId) : undefined);
          const engineStages: Record<string, number> = {};
          stages.factsCacheRead = performance.now() - stageStart;
          stageStart = performance.now();
          const runSource =
            incrementalSource ??
            (sourceContext
              ? await registeredGitDirectorySource({
                  project: sourceContext.project,
                  settings: sourceContext.settings,
                  dataRoot: this.root,
                  scanPolicy: POLICY,
                  gitPolicy: {
                    maxFiles: POLICY.maxFiles * 5,
                    maxOutputBytes: 64 * 1024 * 1024,
                    timeoutMs: POLICY.maxTimeMs ?? 60_000,
                  },
                  registeredProjectRoots: sourceContext.registeredProjectRoots,
                })
              : await directorySource(projectRoot, POLICY));
          const result = await paintSourceInWorker(runSource, `${projectId}\0${projectRoot}`, {
            policy: POLICY,
            signal: captureSignal,
            ...(previousFacts ? { previousFacts } : {}),
            stageTimings: engineStages,
            includeGraph: request.mode !== "check",
            includeFacts: request.mode === "rebuild",
          });
          stages.sourceAndEngine = performance.now() - stageStart;
          this.lastPaintDigest = result.digest;
          for (const [name, value] of Object.entries(engineStages))
            stages[`engine.${name}`] = value;
          if (!result.serializedFacts) {
            this.lastFacts.set(factsKey, result.facts);
            while (this.lastFacts.size > 4)
              this.lastFacts.delete(this.lastFacts.keys().next().value!);
          }
          stageStart = performance.now();
          const graphBytes =
            request.mode === "check"
              ? undefined
              : Buffer.from(result.serializedGraph ?? JSON.stringify(result.graph));
          stages.graphJsonSerialize = graphBytes ? performance.now() - stageStart : 0;
          if (request.mode === "rebuild") {
            // Revocation can land at any point during a long scan: recheck right before the write.
            if (!(await currentAuthorization()))
              throw fail(403, "Painter access was withdrawn during the scan", "forbidden_scope");
            stageStart = performance.now();
            await writePainterFactsCache(
              this.root,
              projectId,
              result.serializedFacts ?? result.facts,
              currentAuthorization,
            );
            if (result.serializedGraph) {
              const source = sourceContext
                ? await registeredGitDirectorySource({
                    project: sourceContext.project,
                    settings: sourceContext.settings,
                    dataRoot: this.root,
                    scanPolicy: POLICY,
                    gitPolicy: {
                      maxFiles: POLICY.maxFiles * 5,
                      maxOutputBytes: 64 * 1024 * 1024,
                      timeoutMs: POLICY.maxTimeMs ?? 60_000,
                    },
                    registeredProjectRoots: sourceContext.registeredProjectRoots,
                  })
                : await directorySource(projectRoot, POLICY);
              const inventory = [];
              for await (const entry of source.entries(captureSignal)) inventory.push(entry);
              await source.validate?.(inventory, captureSignal);
              const rootRealpath = await realpath(projectRoot);
              const rootInfo = await stat(rootRealpath, { bigint: true });
              const snapshotFiles: PainterCaptureSnapshot["files"] = {};
              const captureBytes: Record<string, string> = {};
              for (const entry of inventory) {
                const bytes = await source.read(entry, captureSignal);
                const hash = result.facts.entries[entry.path]?.fileHash ?? digest(bytes);
                captureBytes[entry.path] = Buffer.from(bytes).toString("base64");
                if (!entry.statKey) continue;
                snapshotFiles[entry.path] = { statKey: entry.statKey, hash };
              }
              const captureDataDigest = await writePainterCaptureData(
                this.root,
                projectId,
                {
                  files: captureBytes,
                  facts: result.serializedFacts ?? JSON.stringify(result.facts),
                },
                currentAuthorization,
              );
              await writePainterCaptureSnapshot(
                this.root,
                projectId,
                {
                  version: 1,
                  capturedAtMs: Date.now(),
                  ownerKeyHash: digest(Buffer.from(ownerKey)),
                  rootRealpath,
                  rootDev: String(rootInfo.dev),
                  engineVersion: ENGINE_VERSION,
                  adapterVersion: ADAPTER_VERSION,
                  policyHash,
                  graphDigest: result.digest,
                  graphText: result.serializedGraph,
                  files: snapshotFiles,
                  ...(captureDataDigest ? { captureDataDigest } : {}),
                },
                currentAuthorization,
              );
            }
            stages.factsCacheWrite = performance.now() - stageStart;
          }
          const { pointer } = this.paths(projectId);
          stageStart = performance.now();
          const previous = await readFile(pointer)
            .then((bytes) => ({ bytes, value: JSON.parse(bytes.toString("utf8")) as Pointer }))
            .catch(() => undefined);
          stages.pointerReadParse = performance.now() - stageStart;
          stageStart = performance.now();
          const graphDigest = result.digest;
          stages.graphDigest = performance.now() - stageStart;
          if (
            previous &&
            previous.value.generation === generation &&
            previous.value.digest === graphDigest
          ) {
            stageStart = performance.now();
            const { stamp } = await this.publication(projectId, generation);
            stages.existingPublicationReadAndValidate = performance.now() - stageStart;
            stages.coordinatorTask = performance.now() - runStart;
            return {
              action: "paint",
              publication: stamp,
              changed: false,
              coverage: result.graph.coverage,
            };
          }
          if (request.mode === "check") {
            stageStart = performance.now();
            const current = previous
              ? await this.publication(projectId, generation)
                  .then(({ stamp }) => stamp)
                  .catch(() => null)
              : null;
            stages.existingPublicationReadAndValidate = performance.now() - stageStart;
            stages.coordinatorTask = performance.now() - runStart;
            return {
              action: "paint",
              publication: current,
              changed:
                !previous ||
                previous.value.generation !== generation ||
                previous.value.digest !== graphDigest,
              coverage: result.graph.coverage,
            };
          }
          stageStart = performance.now();
          const stamp = await publishPainterSnapshot(this.root, {
            projectId,
            generation,
            graphBytes: graphBytes!,
            stillAuthorized: currentAuthorization,
          });
          stages.publicationWrite = performance.now() - stageStart;
          stages.coordinatorTask = performance.now() - runStart;
          return {
            action: "paint",
            publication: stamp,
            changed: true,
            coverage: result.graph.coverage,
          };
        },
        signal,
      );
      stages.serviceWall = performance.now() - requestStart;
      stages.coordinatorWait = Math.max(0, stages.serviceWall - (stages.coordinatorTask ?? 0));
      return result;
    }
    const { stamp, graph } = await this.publication(projectId, generation);
    if (request.at !== stamp.id)
      throw fail(409, "Selected Painter publication has expired", "painter_publication_stale");
    if (request.action === "view" && request.cursor)
      throw fail(400, "View continuation is not available for this query", "invalid_input");
    if (request.action === "connection" && request.cursor)
      throw fail(400, "Connection continuation is not available for this query", "invalid_input");
    const byId = new Map(graph.nodes.map((node) => [node.id, node]));
    if (request.action === "view") {
      const inside =
        (request.inside as `n_${string}` | undefined) ??
        graph.nodes.find((node) => node.kind === "project")?.id;
      if (!inside || !byId.has(inside))
        throw fail(404, "Painter selection is unavailable", "not_found");
      const query = {
        scopeId: inside,
        mode: request.mode ?? "systems",
        servicesOnly: request.servicesOnly,
      };
      if (query.mode === "files") {
        // The Files index is a flat, path-labelled list so any file's relations are one click away.
        const page = buildFileIndex(graph, {
          scopeId: inside,
          servicesOnly: request.servicesOnly,
          pageSize: 200,
        });
        const arrows = buildProjection(graph, query);
        const listed = new Set<string>(page.items.map((item) => item.id));
        const endpoints = new Set(arrows.bundles.flatMap((bundle) => [bundle.fromId, bundle.toId]));
        // Keep HTTP caller/receiver files addressable even when bundle and node caps fold their
        // relation into an overflow group. The Details query still validates the pair on the graph.
        if (!request.servicesOnly)
          for (const relation of graph.relations)
            if (relation.kind === "http") {
              endpoints.add(relation.from);
              endpoints.add(relation.to);
            }
        const projectionNodes = new Map(arrows.nodes.map((item) => [item.id, item]));
        const evidenceById = new Map(graph.evidence.map((item) => [item.id, item]));
        const extra = [...endpoints]
          .filter((id) => !listed.has(id))
          .map((id) => {
            const item = projectionNodes.get(id) ?? byId.get(id as `n_${string}`);
            if (!item) return undefined;
            if (item.kind !== "file") return item;
            const path = item.evidence
              .map((evidenceId) => evidenceById.get(evidenceId)?.path)
              .find((value) => !!value);
            return path ? { ...item, label: path.split("/").at(-1) ?? path, path } : item;
          })
          .filter((item): item is NonNullable<typeof item> => !!item);
        return {
          action: "view",
          publication: stamp,
          projection: {
            nodes: [
              ...page.items.map((item) => ({
                id: item.id,
                label: item.path.split("/").at(-1) ?? item.path,
                path: item.path,
                kind: "file",
              })),
              ...extra,
            ],
            bundles: arrows.bundles,
            internalRelationIds: arrows.internalRelationIds,
            overflowRelationIds: arrows.overflowRelationIds,
            overflowCount: arrows.overflowCount,
            hiddenNonServiceCount: arrows.hiddenNonServiceCount,
            withheld: Math.max(0, page.total - page.items.length),
            query: { scopeId: inside },
          },
        };
      }
      const projection = buildProjection(graph, query);
      // Partial/synthetic publications may contain systems without workspace manifests.
      // Keep those maps useful while real workspace projects still open on package boundaries.
      if (request.mode === "packages" && !request.servicesOnly && projection.nodes.length === 0)
        return {
          action: "view",
          publication: stamp,
          projection: buildProjection(graph, { ...query, mode: "systems" }),
        };
      return { action: "view", publication: stamp, projection };
    }
    if (request.action === "node") {
      const node = byId.get(request.nodeId as `n_${string}`);
      if (!node) throw fail(404, "Painter node is unavailable", "not_found");
      const pageSize = 100;
      const facts =
        request.section === "uses"
          ? graph.relations.filter((r) => r.from === node.id)
          : request.section === "usedBy"
            ? graph.relations.filter((r) => r.to === node.id)
            : [];
      if (request.cursor && request.section !== "uses" && request.section !== "usedBy")
        throw fail(400, "This node section does not support continuation", "invalid_input");
      const offset = request.cursor === undefined ? 0 : Number(request.cursor);
      if (!Number.isSafeInteger(offset) || offset < 0 || offset > facts.length)
        throw fail(400, "Painter continuation is invalid", "invalid_input");
      const page = facts.slice(offset, offset + pageSize);
      return {
        action: "node",
        publication: stamp,
        node,
        relations: page,
        total: facts.length,
        ...(offset + page.length < facts.length
          ? { nextCursor: String(offset + page.length) }
          : {}),
      };
    }
    if (request.action === "connection") {
      const virtualOverflowEndpoint = (id: string) => /^n_overflow_[a-z0-9_-]+$/.test(id);
      if (
        (!byId.has(request.fromId as `n_${string}`) && !virtualOverflowEndpoint(request.fromId)) ||
        (!byId.has(request.toId as `n_${string}`) && !virtualOverflowEndpoint(request.toId))
      )
        throw fail(404, "Painter endpoint is unavailable", "not_found");
      const scopeId = graph.nodes.find((n) => n.kind === "project")?.id;
      if (!scopeId)
        throw fail(409, "Painter graph has no project scope", "painter_publication_invalid");
      const projection = buildProjection(graph, {
        scopeId: scopeId as `n_${string}`,
        mode: "files",
        maxRelations: 10_000,
        maxBundles: 2_000,
      });
      const bundle = projection.bundles.find(
        (b) =>
          b.fromId === request.fromId &&
          b.toId === request.toId &&
          (!request.relationId || b.relationIds.includes(request.relationId as `r_${string}`)),
      );
      if (!bundle) {
        // Large publications cap projected nodes; resolve the pair on a graph cut to just these two subtrees.
        const detail = pairDetail(
          graph,
          request.fromId as `n_${string}`,
          request.toId as `n_${string}`,
        );
        if (detail && detail.total > 0)
          return { action: "connection", publication: stamp, ...detail };
      }
      if (!bundle)
        return {
          action: "connection",
          publication: stamp,
          items: [],
          total: 0,
          gaps: ["No verified relationship in this publication"],
        };
      return {
        action: "connection",
        publication: stamp,
        ...resolveConnectionDetail(graph, projection, bundle.id),
      };
    }
    if (request.action === "pair") {
      try {
        return {
          action: "pair",
          publication: stamp,
          answer: queryPair(graph, request.a as `n_${string}`, request.b as `n_${string}`, {
            maxHops: request.depth,
          }),
        };
      } catch (error) {
        throw fail(
          404,
          error instanceof Error ? error.message : "Pair endpoints are unavailable",
          "not_found",
        );
      }
    }
    if (request.action === "impact") {
      const target = request.nodeId
        ? request.nodeId
        : graph.relations.find((relation) => relation.id === request.relationId)?.from;
      if (!target) throw fail(404, "Painter impact target is unavailable", "not_found");
      try {
        return {
          action: "impact",
          publication: stamp,
          target,
          answer: queryImpact(graph, target as `n_${string}`, { maxDepth: request.depth }),
        };
      } catch (error) {
        throw fail(
          404,
          error instanceof Error ? error.message : "Painter impact target is unavailable",
          "not_found",
        );
      }
    }
    if (request.action === "search") {
      try {
        return {
          action: "search",
          publication: stamp,
          ...searchGraph(graph, { term: request.term, cursor: request.cursor }),
        };
      } catch (error) {
        throw fail(
          400,
          error instanceof Error ? error.message : "Painter search failed",
          "invalid_input",
        );
      }
    }
    if (request.action === "coverage")
      return { action: "coverage", publication: stamp, coverage: graph.coverage };
    if (request.action === "evidence") {
      const item = graph.evidence.find((e) => e.id === request.evidenceId);
      if (!item) throw fail(404, "Painter evidence is unavailable", "not_found");
      const result: Record<string, unknown> = {
        action: "evidence",
        publication: stamp,
        evidence: { ...item, fileHash: undefined },
      };
      if (request.excerpt) {
        if (!projectRoot)
          throw fail(409, "Evidence source is no longer available", "painter_evidence_stale");
        const absolute = resolve(projectRoot, item.path);
        const root = await realpath(projectRoot);
        const actual = await realpath(absolute).catch(() => "");
        if (!actual || !safeRelative(root, actual))
          throw fail(409, "Evidence source is no longer available", "painter_evidence_stale");
        const handle = await open(
          actual,
          constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
        );
        try {
          const bytes = await readExcerptSource(handle);
          if (digest(bytes) !== item.fileHash)
            throw fail(409, "Evidence changed since paint", "painter_evidence_stale");
          const excerpt = safeExcerpt(bytes, item.start[0], item.end[0]);
          if (excerpt === undefined)
            throw fail(409, "Evidence source is not safe to display", "painter_evidence_stale");
          result.excerpt = excerpt;
        } finally {
          await handle.close();
        }
      }
      return result;
    }
    const owner = new PainterOwnerStore(this.root, projectId, ownerKey, { stillAuthorized });
    if (
      (request.action === "save" ||
        request.action === "reattach" ||
        request.action === "undoReattach") &&
      !(await stillAuthorized())
    )
      throw fail(403, "Painter access was withdrawn", "forbidden_scope");
    if (request.action === "save") {
      if (!byId.has(request.patch.target))
        throw fail(409, "Cannot save an edit for a missing node", "painter_edit_target_stale");
      try {
        return {
          action: "save",
          publication: stamp,
          state: await owner.save(request.expectedRevision, request.patch),
        };
      } catch (error) {
        if (error instanceof Error && error.name === "PainterOwnerUnauthorized")
          throw fail(403, "Painter access was withdrawn", "forbidden_scope");
        if (error instanceof Error && error.name === "PainterEditConflict")
          throw fail(409, error.message, "painter_edit_conflict");
        throw error;
      }
    }
    if (request.action === "reattach") {
      try {
        const result = await owner.reattach(
          request.expectedRevision,
          request.from,
          request.to,
          (id) => byId.has(id),
        );
        return { action: "reattach", publication: stamp, state: result.state, undo: result.undo };
      } catch (error) {
        if (error instanceof Error && error.name === "PainterOwnerUnauthorized")
          throw fail(403, "Painter access was withdrawn", "forbidden_scope");
        if (error instanceof Error && error.name === "PainterEditConflict")
          throw fail(409, error.message, "painter_edit_conflict");
        throw error;
      }
    }
    if (request.action === "undoReattach") {
      try {
        return {
          action: "undoReattach",
          publication: stamp,
          state: await owner.undoReattach(request.expectedRevision, request.undo),
        };
      } catch (error) {
        if (error instanceof Error && error.name === "PainterOwnerUnauthorized")
          throw fail(403, "Painter access was withdrawn", "forbidden_scope");
        if (error instanceof Error && error.name === "PainterEditConflict")
          throw fail(409, error.message, "painter_edit_conflict");
        throw error;
      }
    }
    throw fail(400, "Unsupported Painter action", "invalid_input");
  }

  private schedulePrime(
    projectId: string,
    projectRoot: string,
    generation: number,
    ownerKey: string,
    stillAuthorized: () => Promise<boolean>,
    sourceContext: {
      project: Project;
      settings: Settings;
      registeredProjectRoots: readonly string[];
    },
  ): void {
    if (this.primes.has(projectId) || this.coordinator.activeJobs > 0) return;
    const controller = new AbortController();
    this.primes.set(projectId, controller);
    const task = new Promise<void>((resolve) => {
      setImmediate(() => {
        void (async () => {
          try {
            if (controller.signal.aborted || !(await stillAuthorized())) return;
            if (this.coordinator.activeJobs > 0) return;
            await this.run(
              projectId,
              projectRoot,
              generation,
              ownerKey,
              { action: "paint", mode: "check" },
              controller.signal,
              stillAuthorized,
              undefined,
              sourceContext,
            );
          } catch {
            // A background prime is opportunistic and may be cancelled or lose authorization.
          } finally {
            if (this.primes.get(projectId) === controller) this.primes.delete(projectId);
            resolve();
          }
        })();
      });
    });
    this.primeTasks.set(projectId, task);
  }

  /** Wait for an already-scheduled background prime; primarily useful to lifecycle diagnostics. */
  async waitForPrime(projectId: string): Promise<void> {
    await this.primeTasks.get(projectId);
  }
}

const services = new WeakMap<object, Map<string, PainterService>>();
export function painterService(
  root: string,
  servicesKey: object,
  projectId: string,
): PainterService {
  let map = services.get(servicesKey);
  if (!map) {
    map = new Map();
    services.set(servicesKey, map);
  }
  let service = map.get(projectId);
  if (!service) {
    service = new PainterService(root);
    map.set(projectId, service);
  }
  return service;
}

/** Closes followers that are no longer authorized; call after settings or client changes. */
export async function revalidatePainterFollowers(servicesKey: object): Promise<void> {
  const map = services.get(servicesKey);
  if (!map) return;
  await Promise.all([...map.values()].map((service) => service.revalidateFollowers()));
}

export function closePainterServices(servicesKey: object): void {
  const map = services.get(servicesKey);
  if (!map) return;
  for (const service of map.values()) service.close();
  map.clear();
  services.delete(servicesKey);
}

export function ownerKeyFor(principalId: string): string {
  return `owner_${createHash("sha256").update(principalId).digest("hex").slice(0, 32)}`;
}

import { createHash } from "node:crypto";
import {
  validateEnvelope,
  type DirectoryEnvelopeV2,
  type EvidenceGraphV2,
  type EvidenceId,
} from "../contracts.js";

const sort = <T>(items: T[], key: (item: T) => string): T[] =>
  [...items].sort((a, b) => key(a).localeCompare(key(b), "en"));

/** Reconciles generated facts without mutating either input. Owner edits stay separate from graph bytes. */
export function reconcileEnvelope(
  previous: DirectoryEnvelopeV2 | undefined,
  graph: EvidenceGraphV2,
  maxRemoved = 10_000,
): DirectoryEnvelopeV2 {
  if (!Number.isInteger(maxRemoved) || maxRemoved < 0 || maxRemoved > 100_000)
    throw new Error("invalid removed history limit");
  if (previous) validateEnvelope(previous);
  const live = new Set([
    ...graph.nodes.map((item) => item.id),
    ...graph.relations.map((item) => item.id),
  ]);
  const removed = new Map<string, DirectoryEnvelopeV2["removed"][number]>();
  for (const item of previous?.removed ?? []) if (!live.has(item.id)) removed.set(item.id, item);
  const before = previous?.graph;
  if (before) {
    for (const node of before.nodes)
      if (!live.has(node.id))
        removed.set(node.id, {
          id: node.id,
          kind: "node",
          removedAtGraph: graph.inputHash,
          lastKnown: structuredClone(node),
        });
    for (const relation of before.relations)
      if (!live.has(relation.id))
        removed.set(relation.id, {
          id: relation.id,
          kind: "relation",
          removedAtGraph: graph.inputHash,
          lastKnown: structuredClone(relation),
        });
  }
  const kept = sort([...removed.values()], (item) => `${item.kind}:${item.id}`).slice(-maxRemoved);
  const envelope: DirectoryEnvelopeV2 = {
    version: 2,
    graph,
    removed: kept,
    edits: previous ? structuredClone(previous.edits) : [],
  };
  validateEnvelope(envelope);
  return envelope;
}

/** Converts the supported legacy nodes/edges shape; private layout and notes become owner edits. */
export function migrateV1Envelope(value: unknown): DirectoryEnvelopeV2 {
  if (
    !isRecord(value) ||
    value.version !== 1 ||
    !Array.isArray(value.nodes) ||
    !Array.isArray(value.edges)
  )
    throw new Error("invalid Painter v1 envelope");
  const oldNodes = value.nodes;
  const oldEdges = value.edges;
  if (oldNodes.length > 100_000 || oldEdges.length > 250_000)
    throw new Error("Painter v1 limits exceeded");
  const idMap = new Map<string, `n_${string}`>();
  const oldNodeMap = new Map<string, Record<string, unknown>>();
  for (const [index, raw] of oldNodes.entries()) {
    if (!isRecord(raw) || typeof raw.id !== "string" || oldNodeMap.has(raw.id))
      throw new Error(`invalid or duplicate Painter v1 node ${index}`);
    oldNodeMap.set(raw.id, raw);
  }
  const nodes = oldNodes.map((raw, index) => {
    if (
      !isRecord(raw) ||
      typeof raw.id !== "string" ||
      !raw.id ||
      typeof (raw.name ?? raw.label) !== "string"
    )
      throw new Error(`invalid Painter v1 node ${index}`);
    const id = stableId("n", raw.id);
    idMap.set(raw.id, id);
    const x = raw.x;
    const y = raw.y;
    if ([x, y].some((n) => n !== undefined && (!Number.isFinite(n) || !Number.isInteger(n))))
      throw new Error(`invalid Painter v1 coordinates at node ${index}`);
    const label = typeof raw.name === "string" ? raw.name : (raw.label as string);
    const kinds = {
      package: "package",
      service: "service",
      module: "module",
      external: "system",
    } as const;
    const oldKind = raw.kind;
    if (oldKind !== undefined && (typeof oldKind !== "string" || !(oldKind in kinds)))
      throw new Error(`invalid Painter v1 node kind ${index}`);
    if (raw.parent !== undefined && (typeof raw.parent !== "string" || !oldNodeMap.has(raw.parent)))
      throw new Error(`invalid Painter v1 parent at node ${index}`);
    if (raw.status !== undefined && raw.status !== "present" && raw.status !== "removed")
      throw new Error(`invalid Painter v1 status at node ${index}`);
    return {
      id,
      kind: oldKind === undefined ? "module" : kinds[oldKind as keyof typeof kinds],
      label,
      ...(typeof raw.parent === "string" ? { parent: stableId("n", raw.parent) } : {}),
      evidence: [] as EvidenceId[],
    };
  });
  const relations = oldEdges.map((raw, index) => {
    if (
      !isRecord(raw) ||
      typeof raw.from !== "string" ||
      typeof raw.to !== "string" ||
      !idMap.has(raw.from) ||
      !idMap.has(raw.to) ||
      (raw.kind !== undefined && raw.kind !== "imports" && raw.kind !== "depends") ||
      (raw.status !== undefined && raw.status !== "present" && raw.status !== "removed")
    )
      throw new Error(`invalid Painter v1 edge ${index}`);
    return {
      id: stableId("r", typeof raw.id === "string" ? raw.id : [raw.from, raw.to, index]),
      from: idMap.get(raw.from)!,
      to: idMap.get(raw.to)!,
      kind: "import" as const,
      operationKey: "legacy",
      basis: "declared" as const,
      evidence: [] as EvidenceId[],
    };
  });
  const edits = oldNodes.flatMap((raw) => {
    if (!isRecord(raw)) return [];
    const target = idMap.get(String(raw.id));
    if (
      !target ||
      (typeof raw.note !== "string" &&
        raw.x === undefined &&
        raw.y === undefined &&
        raw.pinned === undefined)
    )
      return [];
    if (raw.note !== undefined && typeof raw.note !== "string")
      throw new Error("invalid Painter v1 note");
    return [
      {
        scope: "project",
        target,
        ...(typeof raw.note === "string" ? { note: raw.note } : {}),
        ...(raw.x !== undefined ? { x: raw.x as number } : {}),
        ...(raw.y !== undefined ? { y: raw.y as number } : {}),
        ...(typeof raw.pinned === "boolean" ? { pinned: raw.pinned } : {}),
      },
    ];
  });
  const graph: EvidenceGraphV2 = {
    schema: 2,
    engine: "painter-v1-migration/1",
    rules: [{ name: "legacy-conversion", version: "1" }],
    inputHash: stableDigest(value),
    nodes,
    relations,
    evidence: [],
    coverage: {
      files: {
        eligible: 0,
        parsed: 0,
        partial: 0,
        unsupported: 0,
        excluded: 0,
        skipped: 0,
        failed: 0,
      },
      unresolved: [
        { rule: "migration", reason: "legacy-evidence-unavailable", count: nodes.length },
      ],
    },
  };
  const removed: DirectoryEnvelopeV2["removed"] = [];
  oldNodes.forEach((raw, index) => {
    if (isRecord(raw) && raw.status === "removed") {
      const node = nodes[index]!;
      removed.push({ id: node.id, kind: "node", removedAtGraph: graph.inputHash, lastKnown: node });
    }
  });
  relations.forEach((relation, index) => {
    const raw = oldEdges[index];
    if (isRecord(raw) && raw.status === "removed")
      removed.push({
        id: relation.id,
        kind: "relation",
        removedAtGraph: graph.inputHash,
        lastKnown: relation,
      });
  });
  const currentNodeIds = new Set(
    nodes
      .filter((_, index) => !isRecord(oldNodes[index]) || oldNodes[index]!.status !== "removed")
      .map((node) => node.id),
  );
  const currentRelationIds = new Set(
    relations
      .filter((_, index) => !isRecord(oldEdges[index]) || oldEdges[index]!.status !== "removed")
      .map((relation) => relation.id),
  );
  graph.nodes = nodes.filter((node) => currentNodeIds.has(node.id));
  graph.relations = relations.filter(
    (relation) =>
      currentRelationIds.has(relation.id) &&
      currentNodeIds.has(relation.from) &&
      currentNodeIds.has(relation.to),
  );
  const envelope: DirectoryEnvelopeV2 = { version: 2, graph, removed, edits };
  validateEnvelope(envelope);
  return envelope;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function stableDigest(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}
function stableId(prefix: "n", value: unknown): `n_${string}`;
function stableId(prefix: "r", value: unknown): `r_${string}`;
function stableId(prefix: "n" | "r", value: unknown): `n_${string}` | `r_${string}` {
  return `${prefix}_${stableDigest(value).slice(0, 32)}` as `n_${string}` | `r_${string}`;
}

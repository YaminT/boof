import { createHash } from "node:crypto";
import type { EvidenceGraphV2, NodeId, RelationFact, RelationId } from "../contracts.js";
import { buildProjection, graphSnapshot, type Projection } from "./projection.js";

const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
export interface DetailOptions {
  pageSize?: number;
  cursor?: string;
}
export interface ConnectionDetailPage {
  items: RelationFact[];
  total: number;
  nextCursor?: string;
  relationCount: number;
  operationCount: number;
  siteCount: number;
  declarationCount: number;
}
function encode(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}
function decode(value: string): unknown {
  try {
    return JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
  } catch {
    throw new Error("invalid cursor");
  }
}
export function resolveConnectionDetail(
  graph: EvidenceGraphV2,
  projection: Projection,
  bundleId: string,
  options: DetailOptions = {},
): ConnectionDetailPage {
  if (projection.snapshot !== graphSnapshot(graph))
    throw new Error("projection does not belong to this graph snapshot");
  const bundle = projection.bundles.find((item) => item.id === bundleId);
  let relationIds: RelationId[] = bundle?.relationIds ?? [];
  if (projection.overflowGroupId === bundleId) relationIds = projection.overflowRelationIds;
  else if (bundle) {
    const expanded = buildProjection(graph, {
      ...projection.query,
      maxRelations: 10_000,
      maxBundles: 2_000,
      maxNodes: projection.query.maxNodes ?? 200,
    });
    const complete = expanded.bundles.find((item) => item.id === bundleId);
    if (complete) relationIds = complete.relationIds;
  } else throw new Error("bundle is not a member of this projection");
  const limit = Math.max(1, Math.min(200, Math.floor(options.pageSize ?? 50)));
  const relationMap = new Map(graph.relations.map((relation) => [relation.id, relation]));
  const relations = relationIds
    .map((id) => relationMap.get(id))
    .filter((item): item is RelationFact => !!item)
    .sort((a, b) => {
      const rank = (relation: RelationFact) =>
        relation.basis === "matched"
          ? 0
          : relation.basis === "parsed"
            ? 1
            : relation.basis === "declared"
              ? 2
              : 3;
      return (
        rank(a) - rank(b) ||
        compareText(a.kind, b.kind) ||
        compareText(a.operationKey, b.operationKey) ||
        compareText(a.id, b.id)
      );
    });
  const fingerprint = createHash("sha256")
    .update(JSON.stringify([projection.snapshot, bundleId, relationIds]))
    .digest("hex");
  let offset = 0;
  if (options.cursor) {
    const cursor = decode(options.cursor) as { fingerprint?: string; offset?: number };
    if (
      cursor.fingerprint !== fingerprint ||
      !Number.isInteger(cursor.offset) ||
      Number(cursor.offset) < 0 ||
      Number(cursor.offset) > relations.length
    )
      throw new Error("cursor does not match this projection");
    offset = Number(cursor.offset);
  }
  const items = relations.slice(offset, offset + limit);
  const evidenceById = new Map(graph.evidence.map((item) => [item.id, item]));
  const siteCount = new Set(
    relations.flatMap((relation) =>
      relation.evidence.filter((id) => {
        const role = evidenceById.get(id)?.role;
        return role === "caller" || role === "declaration";
      }),
    ),
  ).size;
  const operations = new Set(
    relations
      .filter((rel) => ["call", "http", "stream", "event", "ipc"].includes(rel.kind))
      .map((rel) => `${rel.kind}\0${rel.operationKey}`),
  );
  const next = offset + items.length;
  return {
    items,
    total: relations.length,
    ...(next < relations.length ? { nextCursor: encode({ fingerprint, offset: next }) } : {}),
    relationCount: relations.length,
    operationCount: operations.size,
    siteCount,
    declarationCount: relations.filter((rel) => rel.kind === "package-dependency").length,
  };
}
export function validateTransientMembers(
  graph: EvidenceGraphV2,
  scopeId: NodeId,
  memberIds: NodeId[],
): void {
  if (new Set(memberIds).size !== memberIds.length) throw new Error("duplicate group member");
  const nodeIds = new Set(graph.nodes.map((node) => node.id));
  if (!nodeIds.has(scopeId) || memberIds.some((id) => !nodeIds.has(id)))
    throw new Error("invalid group membership");
  const byId = new Map(graph.nodes.map((node) => [node.id, node]));
  for (const id of memberIds) {
    let current = byId.get(id),
      belongs = id === scopeId;
    const seen = new Set<NodeId>();
    while (current?.parent && !seen.has(current.id)) {
      seen.add(current.id);
      if (current.parent === scopeId) belongs = true;
      current = byId.get(current.parent);
    }
    if (!belongs) throw new Error("group member is outside projection scope");
  }
}

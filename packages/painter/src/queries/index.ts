import { createHash } from "node:crypto";
import type { EvidenceGraphV2, NodeFact, NodeId, RelationFact, RelationId } from "../contracts.js";
import { resolveConnectionDetail, validateTransientMembers } from "./detail.js";
export { resolveConnectionDetail, validateTransientMembers };
export type { ConnectionDetailPage, DetailOptions } from "./detail.js";
import { graphSnapshot } from "./projection.js";
export { queryPair, searchGraph, queryImpact } from "./answers.js";
export type {
  PairAnswer,
  PairDirection,
  PairOptions,
  QueryPath,
  SearchQuery,
  SearchRow,
  ImpactRow,
  ImpactTest,
} from "./answers.js";
export * from "./projection.js";
export * from "./detail.js";

const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
export interface FileIndexQuery {
  scopeId: NodeId;
  pageSize?: number;
  cursor?: string;
  term?: string;
  roles?: Array<NonNullable<NodeFact["role"]>>;
  servicesOnly?: boolean;
}
export interface FileIndexRow {
  id: NodeId;
  label: string;
  path: string;
  ancestors: NodeId[];
  outgoing: number;
  incoming: number;
}
export interface FileIndexPage {
  items: FileIndexRow[];
  total: number;
  nextCursor?: string;
}
export function buildFileIndex(graph: EvidenceGraphV2, query: FileIndexQuery): FileIndexPage {
  const byId = new Map(graph.nodes.map((node) => [node.id, node]));
  const scope = byId.get(query.scopeId);
  if (!scope) throw new Error("unknown file index scope");
  const ancestors = (node: NodeFact) => {
    const result: NodeId[] = [];
    let current: NodeFact | undefined = node;
    const seen = new Set<NodeId>();
    while (current && !seen.has(current.id)) {
      seen.add(current.id);
      result.unshift(current.id);
      current = current.parent ? byId.get(current.parent) : undefined;
    }
    return result;
  };
  const inScope = (node: NodeFact) => ancestors(node).includes(query.scopeId);
  const term = query.term?.toLocaleLowerCase("en-US");
  const files = graph.nodes
    .filter(
      (node) =>
        node.kind === "file" &&
        inScope(node) &&
        (!query.servicesOnly ||
          (node.codeRole === "service" && node.role !== "test" && node.role !== "build")) &&
        (!query.roles?.length || query.roles.includes(node.role ?? "unknown")) &&
        (!term ||
          `${node.label} ${node.id} ${ancestors(node)
            .map((id) => byId.get(id)?.label ?? "")
            .join(" ")}`
            .toLocaleLowerCase("en-US")
            .includes(term)),
    )
    .sort(
      (a, b) =>
        compareText(
          ancestors(a)
            .map((id) => byId.get(id)?.label ?? "")
            .join("/"),
          ancestors(b)
            .map((id) => byId.get(id)?.label ?? "")
            .join("/"),
        ) || compareText(a.id, b.id),
    );
  if (files.length > 100_000) throw new Error("file index exceeds bounded membership limit");
  const fingerprint = createHash("sha256")
    .update(
      JSON.stringify([
        graphSnapshot(graph),
        query.scopeId,
        query.term ?? "",
        [...(query.roles ?? [])].sort(),
        !!query.servicesOnly,
      ]),
    )
    .digest("hex");
  const pageSize = Math.max(1, Math.min(200, Math.floor(query.pageSize ?? 50)));
  let offset = 0;
  if (query.cursor) {
    let cursor: any;
    try {
      cursor = JSON.parse(Buffer.from(query.cursor, "base64url").toString("utf8"));
    } catch {
      throw new Error("invalid cursor");
    }
    if (
      cursor.fingerprint !== fingerprint ||
      !Number.isInteger(cursor.offset) ||
      cursor.offset < 0 ||
      cursor.offset > files.length
    )
      throw new Error("cursor does not match index filters or snapshot");
    offset = cursor.offset;
  }
  const items = files.slice(offset, offset + pageSize).map((node) => {
    let outgoing = 0,
      incoming = 0;
    for (const relation of graph.relations) {
      if (relation.from === node.id) outgoing++;
      if (relation.to === node.id) incoming++;
    }
    return {
      id: node.id,
      label: node.label,
      path: ancestors(node)
        .map((id) => byId.get(id)?.label ?? id)
        .join("/"),
      ancestors: ancestors(node),
      outgoing,
      incoming,
    };
  });
  const next = offset + items.length;
  return {
    items,
    total: files.length,
    ...(next < files.length
      ? {
          nextCursor: Buffer.from(JSON.stringify({ fingerprint, offset: next })).toString(
            "base64url",
          ),
        }
      : {}),
  };
}
export interface LeafSummary {
  nodeId: NodeId;
  uses: RelationFact[];
  usedBy: RelationFact[];
  self: RelationFact[];
  outgoingCount: number;
  incomingCount: number;
}
export function buildLeafSummary(graph: EvidenceGraphV2, nodeId: NodeId): LeafSummary {
  if (!graph.nodes.some((node) => node.id === nodeId)) throw new Error("unknown leaf");
  const self = graph.relations
    .filter((relation) => relation.from === nodeId && relation.to === nodeId)
    .sort((a, b) => compareText(a.id, b.id));
  const uses = graph.relations
    .filter((relation) => relation.from === nodeId && relation.to !== nodeId)
    .sort((a, b) => compareText(a.id, b.id));
  const usedBy = graph.relations
    .filter((relation) => relation.to === nodeId && relation.from !== nodeId)
    .sort((a, b) => compareText(a.id, b.id));
  return {
    nodeId,
    uses,
    usedBy,
    self,
    outgoingCount: uses.length + self.length,
    incomingCount: usedBy.length + self.length,
  };
}
export interface RemovedHistoryRow {
  id: NodeId | RelationId;
  kind: "node" | "relation";
  removedAtGraph: string;
  lastKnown?: NodeFact | RelationFact;
}
export function buildRemovedHistory(rows: RemovedHistoryRow[], cursor?: string, pageSize = 50) {
  if (rows.length > 100_000) throw new Error("removed history exceeds bounded index limit");
  const ordered = [...rows].sort(
    (a, b) =>
      compareText(a.kind, b.kind) ||
      compareText(a.id, b.id) ||
      compareText(a.removedAtGraph, b.removedAtGraph),
  );
  const fingerprint = createHash("sha256").update(JSON.stringify(ordered)).digest("hex");
  let offset = 0;
  if (cursor) {
    let value: any;
    try {
      value = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    } catch {
      throw new Error("invalid cursor");
    }
    if (
      value.fingerprint !== fingerprint ||
      !Number.isInteger(value.offset) ||
      value.offset < 0 ||
      value.offset > ordered.length
    )
      throw new Error("cursor does not match history");
    offset = value.offset;
  }
  const limit = Math.max(1, Math.min(200, Math.floor(pageSize)));
  const items = ordered.slice(offset, offset + limit),
    next = offset + items.length;
  return {
    items,
    total: ordered.length,
    nextCursor:
      next < ordered.length
        ? Buffer.from(JSON.stringify({ fingerprint, offset: next })).toString("base64url")
        : undefined,
  };
}
export * from "./modules.js";

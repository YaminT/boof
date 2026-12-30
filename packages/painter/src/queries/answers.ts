import type { EvidenceGraphV2, NodeFact, NodeId, RelationFact, RelationId } from "../contracts.js";
import { indexGraph } from "./projection.js";

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const pathChannels = new Set<RelationFact["kind"]>(["call", "http"]);

export interface QueryPath {
  nodeIds: NodeId[];
  relationIds: RelationId[];
  hops: number;
  reason: string;
}
export interface PairDirection {
  fromId: NodeId;
  toId: NodeId;
  direct: RelationFact[];
  paths: QueryPath[];
  truncated: boolean;
  directTruncated: boolean;
}
export interface PairAnswer {
  known: true;
  a: NodeId;
  b: NodeId;
  forward: PairDirection;
  reverse: PairDirection;
  sharedResources: Array<{
    nodeId: NodeId;
    label: string;
    relationIds: RelationId[];
    reason: string;
  }>;
  reasons: string[];
}
export interface PairOptions {
  maxHops?: number;
  maxPaths?: number;
  maxRelations?: number;
}

function shortestPaths(
  graph: EvidenceGraphV2,
  from: NodeId,
  to: NodeId,
  maxHops: number,
  maxPaths: number,
  maxRelations: number,
) {
  const idx = indexGraph(graph);
  const queue: Array<{ nodes: NodeId[]; relations: RelationId[] }> = [
    { nodes: [from], relations: [] },
  ];
  const paths: QueryPath[] = [];
  let examined = 0;
  while (queue.length && paths.length < maxPaths && examined < maxRelations) {
    const current = queue.shift()!;
    if (current.relations.length >= maxHops) continue;
    for (const edge of [...(idx.outgoing.get(current.nodes.at(-1)!) ?? [])].sort((a, b) =>
      cmp(a.id, b.id),
    )) {
      examined++;
      if (!pathChannels.has(edge.kind) || current.nodes.includes(edge.to)) continue;
      const next = {
        nodes: [...current.nodes, edge.to],
        relations: [...current.relations, edge.id],
      };
      if (edge.to === to)
        paths.push({
          nodeIds: next.nodes,
          relationIds: next.relations,
          hops: next.relations.length,
          reason:
            "Continuous call or HTTP relations connect each adjacent node; inspect the listed relation IDs for evidence.",
        });
      else queue.push(next);
      if (examined >= maxRelations) break;
    }
  }
  return {
    paths,
    truncated: examined >= maxRelations || (queue.length > 0 && paths.length >= maxPaths),
  };
}

export function queryPair(
  graph: EvidenceGraphV2,
  a: NodeId,
  b: NodeId,
  options: PairOptions = {},
): PairAnswer {
  const idx = indexGraph(graph);
  if (!idx.nodes.has(a) || !idx.nodes.has(b)) throw new Error("unknown pair endpoint");
  if (a === b) throw new Error("pair endpoints must be distinct");
  const maxHops = Math.max(1, Math.min(5, Math.floor(options.maxHops ?? 3)));
  const maxPaths = Math.max(1, Math.min(5, Math.floor(options.maxPaths ?? 5)));
  const maxRelations = Math.max(1, Math.min(10_000, Math.floor(options.maxRelations ?? 2_000)));
  const direction = (fromId: NodeId, toId: NodeId): PairDirection => {
    const allDirect = (idx.outgoing.get(fromId) ?? [])
      .filter((r) => r.to === toId)
      .sort((x, y) => cmp(x.id, y.id));
    const direct = allDirect.slice(0, maxRelations);
    const found = shortestPaths(graph, fromId, toId, maxHops, maxPaths, maxRelations);
    return { fromId, toId, direct, directTruncated: allDirect.length > direct.length, ...found };
  };
  const shared = new Map<NodeId, RelationId[]>();
  const sharedTargets = (endpoint: NodeId) => {
    const matches = new Map<NodeId, RelationId[]>();
    for (const relation of [
      ...(idx.outgoing.get(endpoint) ?? []),
      ...(idx.incoming.get(endpoint) ?? []),
    ]) {
      const target = relation.from === endpoint ? relation.to : relation.from;
      const targetNode = idx.nodes.get(target);
      const isResourceAccess = relation.kind === "resource" && targetNode?.kind === "resource";
      // Manifest dependencies are directed from the consuming package to the depended-on package.
      const isPackageDependency =
        relation.kind === "package-dependency" &&
        relation.from === endpoint &&
        idx.nodes.get(endpoint)?.kind === "package" &&
        targetNode?.kind === "package";
      if (!isResourceAccess && !isPackageDependency) continue;
      matches.set(target, [...(matches.get(target) ?? []), relation.id]);
    }
    return matches;
  };
  const fromA = sharedTargets(a);
  const fromB = sharedTargets(b);
  for (const [target, leftIds] of fromA) {
    const rightIds = fromB.get(target);
    if (rightIds) shared.set(target, [...new Set([...leftIds, ...rightIds])].sort(cmp));
  }
  const forward = direction(a, b),
    reverse = direction(b, a);
  return {
    known: true,
    a,
    b,
    forward,
    reverse,
    sharedResources: [...shared]
      .sort(([x], [y]) => cmp(x, y))
      .map(([nodeId, relationIds]) => ({
        nodeId,
        label: idx.nodes.get(nodeId)!.label,
        relationIds,
        reason:
          idx.nodes.get(nodeId)?.kind === "package"
            ? "Both packages declare a dependency on this package; this is shared dependency use, not a peer call."
            : "Both endpoints have a static relation to this resource; this is shared access, not a peer call.",
      })),
    reasons: [
      "Direct results contain only relations whose endpoints are the selected nodes.",
      "Paths use bounded call and HTTP relations and retain every supporting relation ID.",
      "Shared resources are reported separately and never count as a peer call.",
    ],
  };
}

export interface SearchQuery {
  term: string;
  match?: "exact" | "prefix" | "substring";
  pageSize?: number;
  cursor?: string;
}
export interface SearchRow {
  nodeId: NodeId;
  label: string;
  path: string;
  field: string;
  score: number;
}
type SearchCandidate = { field: string; value: string };
type SearchRecord = { node: NodeFact; path: string; candidates: SearchCandidate[] };
const searchIndexes = new WeakMap<EvidenceGraphV2, readonly SearchRecord[]>();

function buildSearchIndex(graph: EvidenceGraphV2): readonly SearchRecord[] {
  const cached = searchIndexes.get(graph);
  if (cached) return cached;
  const idx = indexGraph(graph);
  const evidence = new Map(graph.evidence.map((item) => [item.id, item]));
  const records = graph.nodes.map((node) => {
    const labels: string[] = [],
      seen = new Set<NodeId>();
    let current: NodeFact | undefined = node;
    while (current && !seen.has(current.id)) {
      seen.add(current.id);
      labels.unshift(current.label);
      current = current.parent ? idx.nodes.get(current.parent) : undefined;
    }
    const sourcePath =
      node.kind === "file"
        ? node.evidence.map((id) => evidence.get(id)?.path).find((value) => !!value)
        : undefined;
    const path = sourcePath ?? labels.join("/");
    const candidates: SearchCandidate[] = [
      { field: "name", value: node.label },
      { field: "path", value: path },
      { field: "id", value: node.id },
    ];
    for (const evidenceId of node.evidence) {
      const symbol = evidence.get(evidenceId)?.symbol;
      if (symbol) candidates.push({ field: "symbol", value: symbol });
    }
    if (node.kind === "operation") candidates.push({ field: "operation", value: node.label });
    const related = [...(idx.outgoing.get(node.id) ?? []), ...(idx.incoming.get(node.id) ?? [])];
    for (const relation of related)
      candidates.push({
        field:
          relation.kind === "http"
            ? "route"
            : relation.kind === "event" || relation.kind === "stream"
              ? "event"
              : "operation",
        value: relation.operationKey,
      });
    return { node, path, candidates };
  });
  searchIndexes.set(graph, records);
  return records;
}

export function searchGraph(graph: EvidenceGraphV2, query: SearchQuery) {
  const idx = indexGraph(graph),
    term = query.term.trim().toLocaleLowerCase("en-US"),
    mode = query.match ?? "substring";
  if (!term || term.length > 256) throw new Error("search term must contain 1 to 256 characters");
  const rows: SearchRow[] = [];
  let truncated = false;
  const matchScore = (value: string) => {
    const candidate = value.toLocaleLowerCase("en-US");
    return candidate === term
      ? 0
      : candidate.startsWith(term)
        ? 1
        : candidate.includes(term)
          ? 2
          : -1;
  };
  for (const { node, path, candidates } of buildSearchIndex(graph)) {
    const matches = candidates
      .map(({ field, value }) => ({ field, score: matchScore(value) }))
      .filter(
        (row) =>
          row.score >= 0 &&
          (mode === "substring" || row.score === (mode === "exact" ? 0 : Math.min(row.score, 1))),
      );
    if (matches.length) {
      const best = matches.sort((x, y) => x.score - y.score || cmp(x.field, y.field))[0]!;
      rows.push({ nodeId: node.id, label: node.label, path, field: best.field, score: best.score });
      if (rows.length >= 10_000) {
        truncated = true;
        break;
      }
    }
  }
  rows.sort((a, b) => a.score - b.score || cmp(a.path, b.path) || cmp(a.nodeId, b.nodeId));
  const fingerprint = JSON.stringify([idx.snapshot, term, mode]);
  let offset = 0;
  if (query.cursor) {
    try {
      const cursor = JSON.parse(Buffer.from(query.cursor, "base64url").toString());
      if (
        cursor.fingerprint !== fingerprint ||
        !Number.isInteger(cursor.offset) ||
        cursor.offset < 0 ||
        cursor.offset > rows.length
      )
        throw Error();
      offset = cursor.offset;
    } catch {
      throw new Error("invalid or stale search cursor");
    }
  }
  const size = Math.max(1, Math.min(100, Math.floor(query.pageSize ?? 25))),
    items = rows.slice(offset, offset + size),
    next = offset + items.length;
  return {
    items,
    total: rows.length,
    truncated,
    nextCursor:
      next < rows.length
        ? Buffer.from(JSON.stringify({ fingerprint, offset: next })).toString("base64url")
        : undefined,
  };
}

export interface ImpactRow {
  nodeId: NodeId;
  label: string;
  distance: number;
  kind: "direct" | "transitive";
  relationIds: RelationId[];
}
export interface ImpactTest {
  nodeId: NodeId;
  label: string;
  kind: "linked" | "suggestion";
  relationIds: RelationId[];
  reason: string;
}
export function queryImpact(
  graph: EvidenceGraphV2,
  target: NodeId,
  options: { maxDepth?: number; maxItems?: number; maxRelations?: number } = {},
) {
  const idx = indexGraph(graph);
  if (!idx.nodes.has(target)) throw new Error("unknown impact target");
  const maxDepth = Math.max(1, Math.min(10, Math.floor(options.maxDepth ?? 5))),
    maxItems = Math.max(1, Math.min(500, Math.floor(options.maxItems ?? 100))),
    cap = Math.max(1, Math.min(10_000, Math.floor(options.maxRelations ?? 2_000)));
  const distance = new Map<NodeId, number>(),
    support = new Map<NodeId, RelationId[]>(),
    queue = [target];
  distance.set(target, 0);
  let visitedRelations = 0,
    truncated = false;
  while (queue.length) {
    const current = queue.shift()!,
      d = distance.get(current)!;
    if (d >= maxDepth) continue;
    for (const relation of [...(idx.incoming.get(current) ?? [])].sort((a, b) => cmp(a.id, b.id))) {
      visitedRelations++;
      if (visitedRelations > cap) {
        truncated = true;
        break;
      }
      if (relation.from === target) continue;
      const nextDistance = d + 1,
        previous = distance.get(relation.from);
      if (previous === undefined || nextDistance < previous) {
        distance.set(relation.from, nextDistance);
        support.set(relation.from, [relation.id]);
        queue.push(relation.from);
      } else if (previous === nextDistance)
        support.set(
          relation.from,
          [...new Set([...(support.get(relation.from) ?? []), relation.id])].sort(cmp),
        );
    }
    if (truncated) break;
  }
  const items = [...distance]
    .filter(([id, d]) => id !== target && d > 0)
    .sort((a, b) => a[1] - b[1] || cmp(a[0], b[0]))
    .map(([nodeId, distance]) => ({
      nodeId,
      label: idx.nodes.get(nodeId)!.label,
      distance,
      kind: distance === 1 ? ("direct" as const) : ("transitive" as const),
      relationIds: support.get(nodeId) ?? [],
    }));
  const linked = graph.nodes
    .filter(
      (node) =>
        node.role === "test" &&
        graph.relations.some(
          (r) => (r.from === node.id && r.to === target) || (r.to === node.id && r.from === target),
        ),
    )
    .map((node) => ({
      nodeId: node.id,
      label: node.label,
      kind: "linked" as const,
      relationIds: graph.relations
        .filter(
          (r) => (r.from === node.id && r.to === target) || (r.to === node.id && r.from === target),
        )
        .map((r) => r.id)
        .sort(cmp),
      reason: "A static relation directly links this test-role file to the selected target.",
    }));
  const linkedIds = new Set(linked.map((item) => item.nodeId));
  const contains = (ancestorId: NodeId, descendantId: NodeId) => {
    let current = idx.nodes.get(descendantId);
    const seen = new Set<NodeId>();
    while (current && !seen.has(current.id)) {
      if (current.id === ancestorId) return true;
      seen.add(current.id);
      current = current.parent ? idx.nodes.get(current.parent) : undefined;
    }
    return false;
  };
  const suggestions = graph.nodes
    .filter(
      (node) =>
        node.kind === "file" &&
        node.role === "test" &&
        !linkedIds.has(node.id) &&
        (contains(target, node.id) ||
          node.parent === idx.nodes.get(target)?.parent ||
          items.some((item) => item.nodeId === node.parent)),
    )
    .map((node) => ({
      nodeId: node.id,
      label: node.label,
      kind: "suggestion" as const,
      relationIds: [],
      reason: "This test-role file is nearby in the containment tree; no test link is evidenced.",
    }));
  return {
    items: items.slice(0, maxItems),
    tests: [...linked, ...suggestions]
      .sort((a, b) => cmp(a.kind, b.kind) || cmp(a.nodeId, b.nodeId))
      .slice(0, maxItems),
    truncated: truncated || items.length > maxItems,
    limits: { maxDepth, maxItems, maxRelations: cap },
  };
}

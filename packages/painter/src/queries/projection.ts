import { createHash } from "node:crypto";
import type { EvidenceGraphV2, NodeFact, NodeId, RelationFact, RelationId } from "../contracts.js";

export type QueryMode = "systems" | "packages" | "files";
const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
export interface ProjectionQuery {
  scopeId: NodeId;
  mode: QueryMode;
  roles?: Array<NonNullable<NodeFact["role"]>>;
  channels?: RelationFact["kind"][];
  servicesOnly?: boolean;
  maxNodes?: number;
  maxBundles?: number;
  maxRelations?: number;
}
export interface ProjectionNode extends NodeFact {
  synthetic?: "package" | "overflow";
  memberIds?: NodeId[];
}
export interface RelationBundle {
  id: string;
  fromId: NodeId;
  toId: NodeId;
  relationIds: RelationId[];
  relationCount: number;
  operationCount: number;
  siteCount: number;
  declarationCount: number;
  importPairCount: number;
  channelCounts: Partial<Record<RelationFact["kind"], number>>;
  hiddenCount: number;
}
export interface Projection {
  snapshot: string;
  query: ProjectionQuery;
  nodes: ProjectionNode[];
  bundles: RelationBundle[];
  internalRelationIds: RelationId[];
  overflowRelationIds: RelationId[];
  overflowCount: number;
  overflowGroupId?: string;
  hiddenNonServiceCount: number;
}

export function graphSnapshot(graph: EvidenceGraphV2): string {
  const stable = {
    schema: graph.schema,
    inputHash: graph.inputHash,
    nodes: [...graph.nodes].sort((a, b) => compareText(a.id, b.id)),
    relations: [...graph.relations].sort((a, b) => compareText(a.id, b.id)),
    evidence: [...graph.evidence].sort((a, b) => compareText(a.id, b.id)),
  };
  return createHash("sha256").update(JSON.stringify(stable)).digest("hex");
}
export interface QueryIndex {
  snapshot: string;
  nodes: ReadonlyMap<NodeId, NodeFact>;
  children: ReadonlyMap<NodeId, readonly NodeFact[]>;
  outgoing: ReadonlyMap<NodeId, readonly RelationFact[]>;
  incoming: ReadonlyMap<NodeId, readonly RelationFact[]>;
  descendants(scopeId: NodeId): NodeId[];
  touching(scopeId: NodeId): RelationFact[];
}
const queryIndexes = new WeakMap<EvidenceGraphV2, QueryIndex>();
export function indexGraph(graph: EvidenceGraphV2): QueryIndex {
  const cached = queryIndexes.get(graph);
  if (cached) return cached;
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
  const children = new Map<NodeId, NodeFact[]>();
  for (const node of graph.nodes) {
    if (!node.parent) continue;
    let rows = children.get(node.parent);
    if (!rows) children.set(node.parent, (rows = []));
    rows.push(node);
  }
  const outgoing = new Map<NodeId, RelationFact[]>(),
    incoming = new Map<NodeId, RelationFact[]>();
  for (const relation of graph.relations) {
    let from = outgoing.get(relation.from);
    if (!from) outgoing.set(relation.from, (from = []));
    from.push(relation);
    let to = incoming.get(relation.to);
    if (!to) incoming.set(relation.to, (to = []));
    to.push(relation);
  }
  const isDescendant = (id: NodeId, scope: NodeId) => {
    let current = nodes.get(id);
    const seen = new Set<NodeId>();
    while (current && !seen.has(current.id)) {
      if (current.id === scope) return true;
      seen.add(current.id);
      current = current.parent ? nodes.get(current.parent) : undefined;
    }
    return false;
  };
  const index: QueryIndex = {
    snapshot: graphSnapshot(graph),
    nodes,
    children,
    outgoing,
    incoming,
    descendants(scopeId) {
      return graph.nodes.filter((node) => isDescendant(node.id, scopeId)).map((node) => node.id);
    },
    touching(scopeId) {
      const ids = new Set(this.descendants(scopeId));
      const found = new Map<RelationId, RelationFact>();
      for (const id of ids)
        for (const relation of [...(outgoing.get(id) ?? []), ...(incoming.get(id) ?? [])])
          found.set(relation.id, relation);
      return [...found.values()].sort((a, b) => compareText(a.id, b.id));
    },
  };
  queryIndexes.set(graph, index);
  return index;
}

function ancestors(node: NodeFact, byId: Map<NodeId, NodeFact>): NodeFact[] {
  const result: NodeFact[] = [];
  let current: NodeFact | undefined = node;
  const visited = new Set<NodeId>();
  while (current && !visited.has(current.id)) {
    visited.add(current.id);
    result.push(current);
    current = current.parent ? byId.get(current.parent) : undefined;
  }
  return result;
}
function visibleOwner(
  nodeId: NodeId,
  scope: NodeId,
  mode: QueryMode,
  byId: Map<NodeId, NodeFact>,
): NodeId | undefined {
  const node = byId.get(nodeId);
  if (!node) return undefined;
  if (mode === "files") return node.id;
  if (mode === "packages") {
    const pkg = ancestors(node, byId).find((item) => item.kind === "package");
    const key = pkg?.packageKey ?? node.packageKey;
    return pkg?.id ?? (key ? (`n_${key}` as NodeId) : undefined);
  }
  const path = ancestors(node, byId);
  if (path.some((item) => item.id === scope)) {
    const child = path
      .filter(
        (item) =>
          item.id !== scope && ancestors(item, byId).some((ancestor) => ancestor.id === scope),
      )
      .at(-1);
    if (byId.get(scope)?.kind === "package" && child?.kind === "system") {
      if (node.kind === "system") return undefined;
      return path
        .filter(
          (item) =>
            item.id !== scope &&
            item.kind !== "system" &&
            ancestors(item, byId).some((ancestor) => ancestor.id === scope),
        )
        .at(-1)?.id;
    }
    return child?.id ?? scope;
  }
  const project = path.find((item) => item.kind === "project");
  return project ? path.filter((item) => item.id !== project.id).at(-1)?.id : node.id;
}
function bundleId(
  snapshot: string,
  query: ProjectionQuery,
  fromId: NodeId,
  toId: NodeId,
  relationIds: RelationId[],
): string {
  const identity = JSON.stringify([
    snapshot,
    query.scopeId,
    query.mode,
    [...(query.roles ?? [])].sort(),
    [...(query.channels ?? [])].sort(),
    !!query.servicesOnly,
    fromId,
    toId,
    relationIds,
  ]);
  return `g_${createHash("sha256").update(identity).digest("hex").slice(0, 32)}`;
}
function factsFor(graph: EvidenceGraphV2, query: ProjectionQuery, members: Set<NodeId>) {
  const byId = new Map(graph.nodes.map((node) => [node.id, node]));
  const filtered = graph.relations
    .filter((rel) => {
      if (query.channels && !query.channels.includes(rel.kind)) return false;
      if (query.roles?.length) {
        const a = byId.get(rel.from),
          b = byId.get(rel.to);
        if (
          !a ||
          !b ||
          !query.roles.includes(a.role ?? "unknown") ||
          !query.roles.includes(b.role ?? "unknown")
        )
          return false;
      }
      return members.has(rel.from) || members.has(rel.to);
    })
    .sort((a, b) => compareText(a.id, b.id));
  return { byId, filtered };
}
export function buildProjection(graph: EvidenceGraphV2, input: ProjectionQuery): Projection {
  if (!graph.nodes.some((node) => node.id === input.scopeId))
    throw new Error("unknown projection scope");
  const query: ProjectionQuery = {
    ...input,
    roles: input.roles ? [...new Set(input.roles)].sort() : undefined,
    channels: input.channels ? [...new Set(input.channels)].sort() : undefined,
  };
  const index = indexGraph(graph);
  // Bundle IDs share the same graph snapshot; hashing the full graph once per bundle turns
  // large file projections into quadratic work.
  const snapshot = index.snapshot;
  const byId = index.nodes as Map<NodeId, NodeFact>;
  const memberList = index.descendants(query.scopeId);
  const members = new Set(memberList);
  const { filtered } = factsFor(
    { ...graph, relations: index.touching(query.scopeId) },
    query,
    members,
  );
  const visible = new Map<NodeId, ProjectionNode>();
  if (query.servicesOnly) {
    for (const id of memberList) {
      const node = byId.get(id)!;
      if (
        node.kind === "file" &&
        node.codeRole === "service" &&
        node.role !== "test" &&
        node.role !== "build"
      )
        visible.set(node.id, node);
    }
  } else if (query.mode === "systems") {
    for (const id of memberList) {
      const owner = visibleOwner(id, query.scopeId, query.mode, byId);
      const node = owner ? byId.get(owner) : undefined;
      if (node && owner !== query.scopeId)
        visible.set(
          owner!,
          byId.get(query.scopeId)?.kind === "package" ? { ...node, parent: query.scopeId } : node,
        );
    }
    for (const relation of filtered)
      for (const id of [relation.from, relation.to]) {
        if (!members.has(id)) {
          const owner = visibleOwner(id, query.scopeId, query.mode, byId);
          const node = owner ? byId.get(owner) : undefined;
          if (node) visible.set(owner!, node);
        }
      }
  } else if (query.mode === "packages") {
    for (const id of memberList) {
      const node = byId.get(id)!;
      const pkg = ancestors(node, byId).find((item) => item.kind === "package");
      if (pkg) visible.set(pkg.id, pkg);
      else if (node.packageKey)
        visible.set(`n_${node.packageKey}` as NodeId, {
          id: `n_${node.packageKey}` as NodeId,
          kind: "package",
          label: node.packageKey,
          packageKey: node.packageKey,
          evidence: [],
          synthetic: "package",
        });
    }
    if (byId.get(query.scopeId)?.kind === "project") {
      const rootFiles = memberList
        .map((id) => byId.get(id)!)
        .filter(
          (node) => node.kind === "file" && node.parent === query.scopeId && !node.packageKey,
        );
      if (rootFiles.length) {
        const groupId = `n_root_files_${query.scopeId.slice(2)}` as NodeId;
        visible.set(groupId, {
          id: groupId,
          parent: query.scopeId,
          kind: "unknown",
          label: `root files · ${rootFiles.length}`,
          evidence: [],
          synthetic: "overflow",
          memberIds: rootFiles.map((node) => node.id),
        });
        for (const node of rootFiles) visible.set(node.id, { ...node, parent: groupId });
      }
    }
  } else for (const node of graph.nodes) if (members.has(node.id)) visible.set(node.id, node);

  const fileOwner = (id: NodeId) =>
    ancestors(byId.get(id)!, byId).find((item) => item.kind === "file");
  const accepted: RelationFact[] = [];
  let hiddenNonServiceCount = 0;
  for (const relation of filtered) {
    if (query.servicesOnly) {
      const from = byId.get(relation.from),
        to = byId.get(relation.to);
      const fromFile = from && (from.kind === "file" ? from : fileOwner(from.id));
      const toFile = to && (to.kind === "file" ? to : fileOwner(to.id));
      if (
        fromFile?.codeRole !== "service" ||
        fromFile.role === "test" ||
        fromFile.role === "build" ||
        toFile?.codeRole !== "service" ||
        toFile.role === "test" ||
        toFile.role === "build"
      ) {
        hiddenNonServiceCount++;
        continue;
      }
    }
    accepted.push(relation);
  }
  const ownerFor = (id: NodeId) => {
    if (!query.servicesOnly) return visibleOwner(id, query.scopeId, query.mode, byId);
    const node = byId.get(id);
    const file = node && (node.kind === "file" ? node : fileOwner(node.id));
    return file?.id;
  };
  const internalRelationIds: RelationId[] = [];
  const grouped = new Map<string, { fromId: NodeId; toId: NodeId; relations: RelationFact[] }>();
  for (const relation of accepted) {
    const from = ownerFor(relation.from);
    const to = ownerFor(relation.to);
    if (!from || !to) continue;
    if (from === to) {
      if (members.has(relation.from) && members.has(relation.to))
        internalRelationIds.push(relation.id);
      continue;
    }
    const key = `${from}\0${to}`;
    const group = grouped.get(key) ?? { fromId: from, toId: to, relations: [] };
    group.relations.push(relation);
    grouped.set(key, group);
  }
  const evidenceById = new Map(graph.evidence.map((item) => [item.id, item]));
  const siteCount = (relations: RelationFact[]) =>
    new Set(
      relations.flatMap((relation) =>
        relation.evidence.filter((id) => {
          const role = evidenceById.get(id)?.role;
          return role === "caller" || role === "declaration";
        }),
      ),
    ).size;
  let bundles = [...grouped.values()]
    .sort((a, b) => compareText(a.fromId, b.fromId) || compareText(a.toId, b.toId))
    .map((group) => {
      const relationIds = group.relations.map((r) => r.id).sort();
      const channels: RelationBundle["channelCounts"] = {};
      for (const rel of group.relations) channels[rel.kind] = (channels[rel.kind] ?? 0) + 1;
      const operations = new Set(
        group.relations
          .filter((r) => ["call", "http", "stream", "event", "ipc"].includes(r.kind))
          .map((r) => `${r.kind}\0${r.operationKey}`),
      );
      const declarations = group.relations.filter((r) => r.kind === "package-dependency").length;
      return {
        id: bundleId(snapshot, query, group.fromId, group.toId, relationIds),
        fromId: group.fromId,
        toId: group.toId,
        relationIds,
        relationCount: relationIds.length,
        operationCount: operations.size,
        siteCount: siteCount(group.relations),
        declarationCount: declarations,
        importPairCount: new Set(
          group.relations
            .filter((r) => r.kind === "import" || r.kind === "import-type")
            .map((r) => `${r.from}\0${r.to}`),
        ).size,
        channelCounts: channels,
        hiddenCount: 0,
      };
    });
  for (const bundle of bundles)
    for (const id of [bundle.fromId, bundle.toId]) {
      if (id.startsWith("n_") && !visible.has(id)) {
        if (query.mode === "packages") {
          const packageNode = byId.get(id);
          visible.set(
            id,
            packageNode?.kind === "package"
              ? packageNode
              : {
                  id,
                  kind: "package",
                  label: id.slice(2),
                  packageKey: id.slice(2),
                  evidence: [],
                  synthetic: "package",
                },
          );
        } else {
          const node = byId.get(id);
          if (node) visible.set(id, node);
        }
      }
    }
  const maxNodes = Math.max(1, Math.min(500, query.maxNodes ?? 40));
  const maxBundles = Math.max(1, Math.min(2000, query.maxBundles ?? 500));
  const maxRelations = Math.max(1, Math.min(10000, query.maxRelations ?? 5000));
  const priorityNodes = new Set<NodeId>();
  for (const relation of accepted) {
    if (relation.kind !== "http") continue;
    const from = ownerFor(relation.from);
    const to = ownerFor(relation.to);
    if (from) priorityNodes.add(from);
    if (to) priorityNodes.add(to);
  }
  const visibleIds = [...visible.keys()].sort(
    (a, b) => Number(priorityNodes.has(b)) - Number(priorityNodes.has(a)) || compareText(a, b),
  );
  const nodeCapacity = visibleIds.length > maxNodes ? maxNodes - 1 : maxNodes;
  const overflowNodes = visibleIds.slice(nodeCapacity);
  const overflowNodeId = `n_overflow_${query.scopeId.slice(2)}` as NodeId;
  const overflowSet = new Set(overflowNodes);
  const relationById = new Map(graph.relations.map((relation) => [relation.id, relation]));
  if (overflowNodes.length) {
    const merged = new Map<string, { fromId: NodeId; toId: NodeId; ids: RelationId[] }>();
    for (const bundle of bundles) {
      const fromId = overflowSet.has(bundle.fromId) ? overflowNodeId : bundle.fromId;
      const toId = overflowSet.has(bundle.toId) ? overflowNodeId : bundle.toId;
      const key = `${fromId}\0${toId}`;
      const group = merged.get(key) ?? { fromId, toId, ids: [] };
      group.ids.push(...bundle.relationIds);
      merged.set(key, group);
    }
    bundles = [...merged.values()]
      .sort((a, b) => compareText(a.fromId, b.fromId) || compareText(a.toId, b.toId))
      .map((group) => {
        const relationFacts = [...new Set(group.ids)]
          .map((id) => relationById.get(id))
          .filter((item): item is RelationFact => !!item);
        const ids = relationFacts.map((item) => item.id).sort();
        const channelCounts: RelationBundle["channelCounts"] = {};
        for (const item of relationFacts)
          channelCounts[item.kind] = (channelCounts[item.kind] ?? 0) + 1;
        const operations = new Set(
          relationFacts
            .filter((item) => ["call", "http", "stream", "event", "ipc"].includes(item.kind))
            .map((item) => `${item.kind}\0${item.operationKey}`),
        );
        return {
          id: bundleId(snapshot, query, group.fromId, group.toId, ids),
          fromId: group.fromId,
          toId: group.toId,
          relationIds: ids,
          relationCount: ids.length,
          operationCount: operations.size,
          siteCount: siteCount(relationFacts),
          declarationCount: relationFacts.filter((item) => item.kind === "package-dependency")
            .length,
          importPairCount: new Set(
            relationFacts
              .filter((item) => item.kind === "import" || item.kind === "import-type")
              .map((item) => `${item.from}\0${item.to}`),
          ).size,
          channelCounts,
          hiddenCount: 0,
        };
      });
  }
  const nodes = visibleIds.slice(0, nodeCapacity).map((id) => visible.get(id)!);
  if (overflowNodes.length)
    nodes.push({
      id: overflowNodeId,
      parent: query.scopeId,
      kind: "unknown",
      label: `${overflowNodes.length} more nodes`,
      evidence: [],
      synthetic: "overflow",
      memberIds: overflowNodes,
    });
  const relationOverflow = bundles.slice(maxBundles).flatMap((bundle) => bundle.relationIds);
  const displayBundles = bundles.slice(0, maxBundles);
  let overflowRelationIds = [...new Set(relationOverflow)].sort();
  const orderedInternal = internalRelationIds.sort();
  let relationBudget = maxRelations;
  const kept: typeof displayBundles = [];
  for (const bundle of displayBundles) {
    if (relationBudget <= 0) {
      overflowRelationIds.push(...bundle.relationIds);
      continue;
    }
    if (bundle.relationIds.length > relationBudget) {
      const retained = bundle.relationIds.slice(0, relationBudget);
      const withheld = bundle.relationIds.slice(relationBudget);
      overflowRelationIds.push(...withheld);
      kept.push({ ...bundle, relationIds: retained, hiddenCount: withheld.length });
      relationBudget = 0;
    } else {
      kept.push(bundle);
      relationBudget -= bundle.relationIds.length;
    }
  }
  bundles = kept;
  const visibleInternal = orderedInternal.slice(0, relationBudget);
  if (orderedInternal.length > visibleInternal.length)
    overflowRelationIds.push(...orderedInternal.slice(visibleInternal.length));
  overflowRelationIds = [...new Set(overflowRelationIds)].sort();
  const overflowGroupId = overflowRelationIds.length
    ? `g_${createHash("sha256")
        .update(
          JSON.stringify([snapshot, query.scopeId, query.mode, "overflow", overflowRelationIds]),
        )
        .digest("hex")
        .slice(0, 32)}`
    : undefined;
  return {
    snapshot,
    query,
    nodes,
    bundles,
    internalRelationIds: visibleInternal,
    overflowRelationIds,
    overflowCount: overflowRelationIds.length,
    ...(overflowGroupId ? { overflowGroupId } : {}),
    hiddenNonServiceCount,
  };
}

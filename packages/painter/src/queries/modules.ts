import { createHash } from "node:crypto";
import type { EvidenceGraphV2, NodeId, RelationFact } from "../contracts.js";

export interface ModuleSection {
  id: string;
  label: string;
  purpose?: string;
  parentId?: string | null;
}
export interface ModuleGroup {
  id: string;
  parentId: string;
  label: string;
  memberIds: string[];
}
export interface ModuleOwnership {
  sections: ModuleSection[];
  /** One direct section owner per canonical file. Ancestors are derived, never duplicated. */
  fileOwners: Record<string, string>;
  groups?: ModuleGroup[];
}
export interface ModuleViewQuery {
  scope: "overview" | string;
  density?: "all" | "strongest" | "selected";
  selectedIds?: string[];
  /** Structural reads set this false to skip bundle and boundary construction. */
  includeRelationships?: boolean;
}
export interface ModuleTreeMetadata {
  /** The requested scope, including a `sec_auto_*` group. */
  displayParentId: string;
  /** Semantic section parent; the direct owner for a file; null at project level. */
  ownerParentId: string | null;
  /** Immediate display children after automatic grouping. */
  childCount: number;
  /** Immediate real sections plus directly owned files, through any nested groups. */
  semanticChildCount: number;
  directFileCount: number;
}
export interface ModuleScopeSummary {
  id: string;
  kind: "project" | "module" | "group";
  label: string;
  ownerParentId: string | null;
  childCount: number;
  semanticChildCount: number;
  directFileCount: number;
  fileCount: number;
}
export interface ModuleCard extends ModuleTreeMetadata {
  id: string;
  kind: "module" | "group" | "file";
  label: string;
  purpose: string;
  fileCount: number;
  incoming: number;
  outgoing: number;
  taskSummary: { state: "unavailable" };
  path?: string;
  role?: "Source" | "Test";
  automatic?: boolean;
}
export interface ModuleBoundary {
  id: string;
  kind: "boundary" | "more";
  label: string;
  sectionIds: string[];
  incoming: number;
  outgoing: number;
}
export interface ModuleBundle {
  id: string;
  fromId: string;
  toId: string;
  relationIds: string[];
  relationCount: number;
  operationCount: number;
  siteCount: number;
  channels: Record<string, number>;
}
export interface ModuleProjection {
  scope: string;
  ancestors: Array<{ id: string; label: string }>;
  cards: ModuleCard[];
  boundaries: ModuleBoundary[];
  bundles: ModuleBundle[];
  totalBundles: number;
  hiddenBundles: number;
  density: "all" | "strongest" | "selected";
  limits: { content: 12; boundary: 4; strongestBundles: 12 };
  scopeSummary: ModuleScopeSummary;
  /** Present (false) only when the caller skipped relationship work. */
  relationshipsIncluded?: false;
}
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const hash = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 24);
interface GraphPathIndex {
  nodes: EvidenceGraphV2["nodes"];
  evidence: EvidenceGraphV2["evidence"];
  nodeCount: number;
  evidenceCount: number;
  nodeById: Map<string, EvidenceGraphV2["nodes"][number]>;
  pathByEvidence: Map<string, string | undefined>;
  pathByNode: Map<string, string>;
}
const pathIndexes = new WeakMap<EvidenceGraphV2, GraphPathIndex>();
/** One id index per graph object: path lookups stay O(1) instead of scanning every node and evidence row. */
function graphPathIndex(graph: EvidenceGraphV2): GraphPathIndex {
  const cached = pathIndexes.get(graph);
  if (
    cached &&
    cached.nodes === graph.nodes &&
    cached.evidence === graph.evidence &&
    cached.nodeCount === graph.nodes.length &&
    cached.evidenceCount === graph.evidence.length
  )
    return cached;
  const nodeById = new Map<string, EvidenceGraphV2["nodes"][number]>();
  // `find` returned the first match, so keep the first node for a duplicated id.
  for (const node of graph.nodes) if (!nodeById.has(node.id)) nodeById.set(node.id, node);
  const pathByEvidence = new Map<string, string | undefined>();
  for (const item of graph.evidence)
    if (!pathByEvidence.has(item.id)) pathByEvidence.set(item.id, item.path);
  const index: GraphPathIndex = {
    nodes: graph.nodes,
    evidence: graph.evidence,
    nodeCount: graph.nodes.length,
    evidenceCount: graph.evidence.length,
    nodeById,
    pathByEvidence,
    pathByNode: new Map(),
  };
  pathIndexes.set(graph, index);
  return index;
}
export function moduleFilePath(graph: EvidenceGraphV2, id: string): string {
  const index = graphPathIndex(graph);
  const known = index.pathByNode.get(id);
  if (known !== undefined) return known;
  const node = index.nodeById.get(id);
  const path =
    node?.evidence.map((e) => index.pathByEvidence.get(e)).find(Boolean) ?? node?.label ?? id;
  index.pathByNode.set(id, path);
  return path;
}
export function moduleAncestors(ownership: ModuleOwnership, id: string): ModuleSection[] {
  const byId = new Map(ownership.sections.map((s) => [s.id, s]));
  const result: ModuleSection[] = [];
  const seen = new Set<string>();
  for (let s = byId.get(id); s; s = s.parentId ? byId.get(s.parentId) : undefined) {
    if (seen.has(s.id)) throw new Error("module hierarchy cycle");
    seen.add(s.id);
    result.unshift(s);
  }
  return result;
}
export function moduleFiles(
  graph: EvidenceGraphV2,
  ownership: ModuleOwnership,
  scope: string,
): NodeId[] {
  const group = ownership.groups?.find((g) => g.id === scope);
  if (group)
    return [...new Set(group.memberIds.flatMap((id) => moduleFiles(graph, ownership, id)))].sort(
      cmp,
    );
  if (scope !== "overview" && !ownership.sections.some((s) => s.id === scope)) {
    const file = graph.nodes.find((n) => n.id === scope && n.kind === "file");
    if (file) return [file.id];
    throw new Error("unknown module scope");
  }
  return graph.nodes
    .filter(
      (n) =>
        n.kind === "file" &&
        (scope === "overview" ||
          moduleAncestors(ownership, ownership.fileOwners[n.id]).some((s) => s.id === scope)),
    )
    .map((n) => n.id)
    .sort(cmp);
}
/** Persistent groups only split an overflowing level; existing sibling assignments do not rebalance. */
export function prepareModuleGroups(
  graph: EvidenceGraphV2,
  ownership: ModuleOwnership,
): ModuleGroup[] {
  const sections = new Map(ownership.sections.map((s) => [s.id, s]));
  const files = new Map(
    graph.nodes.filter((n) => n.kind === "file").map((n) => [n.id as string, n]),
  );
  const key = (id: string) =>
    sections.has(id)
      ? sections.get(id)!.label.toLowerCase() + "/" + id
      : moduleFilePath(graph, id).toLowerCase() + "/" + id;
  const groups: ModuleGroup[] = structuredClone(ownership.groups ?? []);
  const valid = new Set([...sections.keys(), ...files.keys()]);
  for (const g of groups) valid.add(g.id);
  for (const g of groups) g.memberIds = g.memberIds.filter((id) => valid.has(id));
  const process = (scope: string, members: string[], depth = 0) => {
    if (depth > 32) throw new Error("module grouping depth exceeds limit");
    let children = groups.filter((g) => g.parentId === scope);
    if (children.length) {
      const assigned = new Set(children.flatMap((g) => g.memberIds));
      for (const id of members
        .filter((id) => !assigned.has(id))
        .sort((a, b) => cmp(key(a), key(b)))) {
        const matching = children.find((g) =>
          g.memberIds.some(
            (m) =>
              key(m).split("/").slice(0, -1).join("/") ===
              key(id).split("/").slice(0, -1).join("/"),
          ),
        );
        (matching ?? children.at(-1)!).memberIds.push(id);
      }
      for (const g of children) {
        g.memberIds = g.memberIds.filter((id) => members.includes(id));
        process(g.id, g.memberIds, depth + 1);
      }
      return;
    }
    if (members.length <= 12) return;
    const sorted = [...members].sort((a, b) => cmp(key(a), key(b)));
    // Prefer existing folder/namespace prefixes when they give a useful bounded partition.
    const prefixes = new Map<string, string[]>();
    for (const id of sorted) {
      const k = sections.has(id)
        ? sections.get(id)!.label.split(/[/.]/)[0]
        : moduleFilePath(graph, id).split("/").slice(0, -1).join("/");
      const bucket = prefixes.get(k) ?? [];
      bucket.push(id);
      prefixes.set(k, bucket);
    }
    const buckets =
      prefixes.size > 1 && prefixes.size <= 12
        ? [...prefixes.values()]
        : Array.from({ length: Math.min(12, Math.ceil(sorted.length / 12)) }, (_, i) =>
            sorted.slice(
              Math.floor((i * sorted.length) / Math.min(12, Math.ceil(sorted.length / 12))),
              Math.floor(((i + 1) * sorted.length) / Math.min(12, Math.ceil(sorted.length / 12))),
            ),
          );
    for (const bucket of buckets) {
      const labelFor = (id: string) =>
        sections.get(id)?.label ?? moduleFilePath(graph, id).split("/").at(-1)!;
      const g = {
        id: `sec_auto_${hash([scope, bucket])}`,
        parentId: scope,
        label: `${scope === "overview" ? "Modules" : "Group"} ${labelFor(bucket[0])}–${labelFor(bucket.at(-1)!)} · ${bucket.length}`,
        memberIds: bucket,
      };
      groups.push(g);
      process(g.id, bucket, depth + 1);
    }
  };
  process(
    "overview",
    ownership.sections.filter((s) => !s.parentId).map((s) => s.id),
  );
  for (const s of ownership.sections)
    process(s.id, [
      ...ownership.sections.filter((c) => c.parentId === s.id).map((c) => c.id),
      ...Object.keys(ownership.fileOwners).filter(
        (id) => ownership.fileOwners[id] === s.id && files.has(id),
      ),
    ]);
  return groups.filter((g) => g.memberIds.length > 0).sort((a, b) => cmp(a.id, b.id));
}
/** Endpoint symbols/operations inherit their canonical file; external and unresolved nodes stay in lists. */
export function moduleNodeFiles(graph: EvidenceGraphV2): Map<string, NodeId> {
  const nodes = new Map(graph.nodes.map((n) => [n.id, n]));
  const result = new Map<string, NodeId>();
  for (const node of graph.nodes) {
    const seen = new Set<string>();
    for (
      let n: typeof node | undefined = node;
      n && !seen.has(n.id);
      n = n.parent ? nodes.get(n.parent) : undefined
    ) {
      seen.add(n.id);
      if (n.kind === "file") {
        result.set(node.id, n.id);
        break;
      }
    }
  }
  return result;
}
/** Exact immediate-child counts for sections, groups and files, derived once per projection. */
function treeMetadata(
  graph: EvidenceGraphV2,
  ownership: ModuleOwnership & { groups: ModuleGroup[] },
  sections: Map<string, ModuleSection>,
  groups: ModuleGroup[],
) {
  const fileIds = new Set(graph.nodes.filter((n) => n.kind === "file").map((n) => n.id as string));
  const childSections = new Map<string, string[]>();
  for (const s of ownership.sections) {
    const key = s.parentId ?? "overview";
    (childSections.get(key) ?? childSections.set(key, []).get(key)!).push(s.id);
  }
  const directFiles = new Map<string, string[]>();
  for (const [file, owner] of Object.entries(ownership.fileOwners))
    if (fileIds.has(file))
      (directFiles.get(owner) ?? directFiles.set(owner, []).get(owner)!).push(file);
  const groupById = new Map(groups.map((g) => [g.id, g]));
  const childGroups = new Map<string, number>();
  for (const g of groups) childGroups.set(g.parentId, (childGroups.get(g.parentId) ?? 0) + 1);
  const realMembers = (id: string, seen = new Set<string>()): string[] => {
    const g = groupById.get(id);
    if (!g || seen.has(id)) return [id];
    seen.add(id);
    return g.memberIds.flatMap((m) => realMembers(m, seen));
  };
  const semanticParent = (id: string): string | null => {
    let g = groupById.get(id);
    if (!g) return null;
    const seen = new Set<string>();
    while (groupById.has(g.parentId) && !seen.has(g.id)) {
      seen.add(g.id);
      g = groupById.get(g.parentId)!;
    }
    return g.parentId === "overview" ? null : g.parentId;
  };
  return (id: string, scope: string) => {
    let semantic: string[];
    let displayCount: number;
    let ownerParentId: string | null;
    if (id === "overview") {
      semantic = childSections.get("overview") ?? [];
      displayCount = childGroups.get("overview") || semantic.length;
      ownerParentId = null;
    } else if (groupById.has(id)) {
      semantic = [...new Set(realMembers(id).filter((m) => !groupById.has(m)))];
      displayCount = childGroups.get(id) || groupById.get(id)!.memberIds.length;
      ownerParentId = semanticParent(id);
    } else if (sections.has(id)) {
      semantic = [...(childSections.get(id) ?? []), ...(directFiles.get(id) ?? [])];
      displayCount = childGroups.get(id) || semantic.length;
      ownerParentId = sections.get(id)!.parentId ?? null;
    } else {
      semantic = [];
      displayCount = 0;
      ownerParentId = ownership.fileOwners[id] ?? null;
    }
    return {
      displayParentId: scope,
      ownerParentId,
      childCount: displayCount,
      semanticChildCount: semantic.length,
      directFileCount: semantic.filter((m) => !sections.has(m)).length,
    };
  };
}
export function buildModuleProjection(
  graph: EvidenceGraphV2,
  input: ModuleOwnership,
  query: ModuleViewQuery,
): ModuleProjection {
  const ownership = { ...input, groups: input.groups ?? prepareModuleGroups(graph, input) };
  const { scope } = query;
  const groups = ownership.groups;
  const bySection = new Map(ownership.sections.map((s) => [s.id, s]));
  const group = groups.find((g) => g.id === scope);
  if (scope !== "overview" && !bySection.has(scope) && !group)
    throw new Error("unknown module scope");
  let ids = group
    ? group.memberIds
    : [
        ...ownership.sections.filter((s) => (s.parentId ?? "overview") === scope).map((s) => s.id),
        ...(scope === "overview"
          ? []
          : Object.keys(ownership.fileOwners).filter((id) => ownership.fileOwners[id] === scope)),
      ];
  const childGroups = groups.filter((g) => g.parentId === scope);
  if (childGroups.length) ids = childGroups.map((g) => g.id);
  ids = [...ids].sort(cmp);
  if (ids.length > 12) throw new Error("module groups require synchronization");
  const fileSets = new Map(ids.map((id) => [id, new Set(moduleFiles(graph, ownership, id))]));
  const local = new Map<string, string>();
  for (const [id, files] of fileSets)
    for (const f of files) {
      if (local.has(f)) throw new Error("overlapping module cards");
      local.set(f, id);
    }
  const nodeFiles = moduleNodeFiles(graph);
  const semanticScope = group
    ? (() => {
        let g = group;
        while (groups.some((x) => x.id === g.parentId))
          g = groups.find((x) => x.id === g.parentId)!;
        return g.parentId;
      })()
    : scope;
  const scopeChain = moduleAncestors(ownership, semanticScope);
  const outside = (file: string) => {
    const chain = moduleAncestors(ownership, ownership.fileOwners[file]);
    if (!chain.length) return undefined;
    let i = 0;
    while (i < scopeChain.length && chain[i]?.id === scopeChain[i].id) i++;
    return chain[i]?.id ?? chain.at(-1)?.id;
  };
  const relations = [...new Map(graph.relations.map((r) => [r.id, r])).values()].sort((a, b) =>
    cmp(a.id, b.id),
  );
  const withRelationships = query.includeRelationships !== false;
  const touching = new Map<string, Set<string>>();
  for (const r of withRelationships ? relations : []) {
    const a = nodeFiles.get(r.from),
      b = nodeFiles.get(r.to);
    if (!a || !b) continue;
    for (const [inside, out] of [
      [a, b],
      [b, a],
    ])
      if (local.has(inside) && !local.has(out)) {
        const id = outside(out);
        if (id) {
          const set = touching.get(id) ?? new Set();
          set.add(r.id);
          touching.set(id, set);
        }
      }
  }
  const ranked = [...touching.keys()].sort(
    (a, b) =>
      Number(query.selectedIds?.includes(b) ?? false) -
        Number(query.selectedIds?.includes(a) ?? false) ||
      touching.get(b)!.size - touching.get(a)!.size ||
      cmp(a, b),
  );
  const boundaries: ModuleBoundary[] =
    scope === "overview"
      ? []
      : ranked.slice(0, ranked.length > 4 ? 3 : 4).map((id) => ({
          id: `boundary_${id}`,
          kind: "boundary",
          label: bySection.get(id)!.label,
          sectionIds: [id],
          incoming: 0,
          outgoing: 0,
        }));
  if (scope !== "overview" && ranked.length > 4)
    boundaries.push({
      id: `boundary_more_${hash(scope)}`,
      kind: "more",
      label: `More modules · ${ranked.length - 3}`,
      sectionIds: ranked.slice(3),
      incoming: 0,
      outgoing: 0,
    });
  const proxy = new Map(boundaries.flatMap((b) => b.sectionIds.map((id) => [id, b.id] as const)));
  const buckets = new Map<string, { fromId: string; toId: string; relations: RelationFact[] }>();
  for (const r of withRelationships ? relations : []) {
    const a = nodeFiles.get(r.from),
      b = nodeFiles.get(r.to);
    if (!a || !b || (!local.has(a) && !local.has(b))) continue;
    const fromId = local.get(a) ?? proxy.get(outside(a) ?? ""),
      toId = local.get(b) ?? proxy.get(outside(b) ?? "");
    if (!fromId || !toId || fromId === toId) continue;
    const key = JSON.stringify([fromId, toId]);
    const bucket = buckets.get(key) ?? { fromId, toId, relations: [] };
    bucket.relations.push(r);
    buckets.set(key, bucket);
  }
  const all: ModuleBundle[] = [...buckets.values()]
    .map((b) => ({
      id: `bundle_${hash([scope, b.fromId, b.toId])}`,
      fromId: b.fromId,
      toId: b.toId,
      relationIds: b.relations.map((r) => r.id),
      relationCount: b.relations.length,
      operationCount: new Set(b.relations.map((r) => r.operationKey)).size,
      siteCount: new Set(b.relations.flatMap((r) => r.evidence)).size,
      channels: Object.fromEntries(
        [...new Set(b.relations.map((r) => r.kind))]
          .sort(cmp)
          .map((k) => [k, b.relations.filter((r) => r.kind === k).length]),
      ),
    }))
    .sort((a, b) => b.relationCount - a.relationCount || cmp(a.id, b.id));
  const meta = treeMetadata(graph, ownership, bySection, groups);
  const cards: ModuleCard[] = ids.map((id) => {
    const s = bySection.get(id),
      g = groups.find((g) => g.id === id),
      file = graph.nodes.find((n) => n.id === id);
    return {
      id,
      kind: s ? "module" : g ? "group" : "file",
      label: s?.label ?? g?.label ?? moduleFilePath(graph, id).split("/").at(-1)!,
      purpose: s?.purpose ?? (g ? "Automatic group" : ""),
      fileCount: fileSets.get(id)!.size,
      incoming: all.filter((b) => b.toId === id).length,
      outgoing: all.filter((b) => b.fromId === id).length,
      taskSummary: { state: "unavailable" },
      ...meta(id, scope),
      ...(g ? { automatic: true } : {}),
      ...(!s && !g
        ? {
            path: moduleFilePath(graph, id),
            role: file?.role === "test" ? ("Test" as const) : ("Source" as const),
          }
        : {}),
    };
  });
  for (const b of boundaries) {
    b.incoming = all.filter((r) => r.toId === b.id).length;
    b.outgoing = all.filter((r) => r.fromId === b.id).length;
  }
  const trail: Array<{ id: string; label: string }> = [
    { id: "overview", label: graph.nodes.find((n) => n.kind === "project")?.label ?? "Project" },
    ...scopeChain.map((s) => ({ id: s.id, label: s.label })),
  ];
  if (group) {
    const chain: ModuleGroup[] = [];
    for (let g: ModuleGroup | undefined = group; g; g = groups.find((x) => x.id === g!.parentId))
      chain.unshift(g);
    trail.push(...chain.map((g) => ({ id: g.id, label: g.label })));
  }
  const density = query.density ?? (all.length > 12 ? "strongest" : "all");
  const bundles =
    density === "strongest"
      ? all.slice(0, 12)
      : density === "selected"
        ? all.filter((b) => query.selectedIds?.some((id) => id === b.fromId || id === b.toId))
        : all;
  return {
    scope,
    ancestors: trail,
    cards,
    boundaries,
    bundles,
    totalBundles: all.length,
    hiddenBundles: all.length - bundles.length,
    density,
    limits: { content: 12, boundary: 4, strongestBundles: 12 },
    scopeSummary: {
      id: scope,
      kind: scope === "overview" ? "project" : group ? "group" : "module",
      label: group?.label ?? bySection.get(scope)?.label ?? trail[0].label,
      ownerParentId: scope === "overview" ? null : (meta(scope, scope).ownerParentId ?? null),
      childCount: meta(scope, scope).childCount,
      semanticChildCount: meta(scope, scope).semanticChildCount,
      directFileCount: meta(scope, scope).directFileCount,
      fileCount: moduleFiles(graph, ownership, scope).filter(
        (f) => scope !== "overview" || ownership.fileOwners[f],
      ).length,
    },
    ...(withRelationships ? {} : { relationshipsIncluded: false as const }),
  };
}

/** Set expansion preserves every real endpoint and intermediate hop in pair/impact answers. */
export function moduleTargetNodes(
  graph: EvidenceGraphV2,
  ownership: ModuleOwnership,
  id: string,
): Set<NodeId> {
  if (id.startsWith("sec_")) {
    const files = new Set(moduleFiles(graph, ownership, id));
    return new Set(
      [...moduleNodeFiles(graph)]
        .filter(([, file]) => files.has(file))
        .map(([node]) => node as NodeId),
    );
  }
  const node = graph.nodes.find((n) => n.id === id);
  if (!node) throw new Error("unknown module endpoint");
  const result = new Set<NodeId>([node.id]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const n of graph.nodes)
      if (n.parent && result.has(n.parent) && !result.has(n.id)) {
        result.add(n.id);
        changed = true;
      }
  }
  return result;
}
export function queryModulePair(
  graph: EvidenceGraphV2,
  ownership: ModuleOwnership,
  a: string,
  b: string,
  depth = 3,
) {
  const left = moduleTargetNodes(graph, ownership, a),
    right = moduleTargetNodes(graph, ownership, b);
  if ([...left].some((id) => right.has(id))) throw new Error("comparison groups overlap");
  const relations = [...new Map(graph.relations.map((r) => [r.id, r])).values()].sort((a, b) =>
    cmp(a.id, b.id),
  );
  const maxHops = Math.max(1, Math.min(5, depth)),
    maxRelations = 2000,
    maxPaths = 5;
  const direction = (from: Set<NodeId>, to: Set<NodeId>, fromId: string, toId: string) => {
    const direct = relations.filter((r) => from.has(r.from) && to.has(r.to));
    const outgoing = new Map<NodeId, RelationFact[]>();
    for (const r of relations) {
      const list = outgoing.get(r.from) ?? [];
      list.push(r);
      outgoing.set(r.from, list);
    }
    const queue = [...from].sort(cmp).map((id) => ({ nodeIds: [id], relationIds: [] as string[] }));
    const paths: Array<{ nodeIds: NodeId[]; relationIds: string[]; hops: number; reason: string }> =
      [];
    let examined = 0,
      index = 0;
    while (index < queue.length && paths.length < maxPaths && examined < maxRelations) {
      const current = queue[index++];
      if (current.relationIds.length >= maxHops) continue;
      for (const r of outgoing.get(current.nodeIds.at(-1)!) ?? []) {
        if (examined++ >= maxRelations) break;
        if (current.nodeIds.includes(r.to)) continue;
        const next = {
          nodeIds: [...current.nodeIds, r.to],
          relationIds: [...current.relationIds, r.id],
        };
        if (to.has(r.to)) {
          if (next.relationIds.length > 1)
            paths.push({
              ...next,
              hops: next.relationIds.length,
              reason: "Continuous canonical relations; no intermediate hops omitted.",
            });
        } else queue.push(next);
        if (paths.length >= maxPaths) break;
      }
    }
    return {
      fromId,
      toId,
      direct: direct.slice(0, maxRelations),
      directTruncated: direct.length > maxRelations,
      paths,
      truncated: index < queue.length || examined >= maxRelations,
    };
  };
  const sharedResources = graph.nodes
    .filter(
      (n) =>
        !left.has(n.id) &&
        !right.has(n.id) &&
        relations.some((r) => left.has(r.from) && r.to === n.id) &&
        relations.some((r) => right.has(r.from) && r.to === n.id),
    )
    .slice(0, 100)
    .map((n) => ({
      nodeId: n.id,
      label: n.label,
      relationIds: relations
        .filter((r) => (left.has(r.from) || right.has(r.from)) && r.to === n.id)
        .slice(0, 2000)
        .map((r) => r.id),
      reason: "Both groups have a direct relation to this endpoint.",
    }));
  return {
    known: true,
    a,
    b,
    forward: direction(left, right, a, b),
    reverse: direction(right, left, b, a),
    sharedResources,
    reasons: [],
    limits: { maxHops, maxRelations, maxPaths },
  };
}
export function queryModuleImpact(
  graph: EvidenceGraphV2,
  ownership: ModuleOwnership,
  id: string,
  depth = 5,
) {
  const targets = moduleTargetNodes(graph, ownership, id),
    distance = new Map<NodeId, number>([...targets].map((id) => [id, 0]));
  const support = new Map<NodeId, string[]>(),
    queue = [...targets].sort(cmp);
  let examined = 0,
    index = 0;
  const incoming = new Map<NodeId, RelationFact[]>();
  for (const r of [...new Map(graph.relations.map((r) => [r.id, r])).values()].sort((a, b) =>
    cmp(a.id, b.id),
  )) {
    const list = incoming.get(r.to) ?? [];
    list.push(r);
    incoming.set(r.to, list);
  }
  while (index < queue.length && examined < 2000) {
    const node = queue[index++],
      d = distance.get(node)!;
    if (d >= depth) continue;
    for (const r of incoming.get(node) ?? []) {
      if (examined++ >= 2000) break;
      if (!distance.has(r.from)) {
        distance.set(r.from, d + 1);
        support.set(r.from, [r.id]);
        queue.push(r.from);
      } else if (distance.get(r.from) === d + 1) support.get(r.from)?.push(r.id);
    }
  }
  const items = [...distance]
    .filter(([, d]) => d > 0)
    .sort((a, b) => a[1] - b[1] || cmp(a[0], b[0]))
    .map(([nodeId, distance]) => ({
      nodeId,
      label: graph.nodes.find((n) => n.id === nodeId)!.label,
      distance,
      kind: distance === 1 ? "direct" : "transitive",
      relationIds: support.get(nodeId) ?? [],
    }));
  return {
    items: items.slice(0, 100),
    tests: items
      .filter((i) => graph.nodes.find((n) => n.id === i.nodeId)?.role === "test")
      .slice(0, 100),
    truncated: items.length > 100 || index < queue.length || examined >= 2000,
    limits: { maxDepth: depth, maxItems: 100, maxRelations: 2000 },
  };
}

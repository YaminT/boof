import { createHash } from "node:crypto";
import type { EvidenceGraphV2, RelationFact } from "../contracts.js";
import {
  moduleAncestors,
  moduleFiles,
  moduleFilePath,
  moduleNodeFiles,
  type ModuleGroup,
  type ModuleOwnership,
} from "./modules.js";

/** A requested dependency matrix has at most this many axis members. */
export const MAX_DEPENDENCY_AXES = 64;
export const DEPENDENCY_MATRIX_PAGE = 256;
export const DEPENDENCY_NEIGHBOR_PAGE = 50;

export interface DependencyCounts {
  relationCount: number;
  operationCount: number;
  siteCount: number;
  channels: Record<string, number>;
}
export interface DependencyAxis {
  id: string;
  kind: "module" | "group" | "file";
  label: string;
  fileCount: number;
  path?: string;
  automatic?: true;
}
export interface DependencyCell extends DependencyCounts {
  fromId: string;
  toId: string;
}
export interface DependencyMatrix {
  scope: string;
  axes: DependencyAxis[];
  /** Ordered nonzero cells: row axis index, then column axis index. Diagonals are omitted. */
  rows: DependencyCell[];
  totalPairs: number;
  totalRelations: number;
  digest: string;
}
export interface DependencyNeighbor extends DependencyCounts {
  neighborId: string;
  kind: "module" | "file";
  label: string;
  path?: string;
  /** Proper semantic ancestors of the neighbour, outermost first, for Reveal in tree. */
  ancestry: Array<{ id: string; label: string }>;
}
export interface DependencyNeighbors {
  targetId: string;
  direction: "uses" | "usedBy";
  rows: DependencyNeighbor[];
  totalNeighbors: number;
  totalRelations: number;
  digest: string;
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const hash = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 32);
/** NFC lowercase, compared by code point, never by browser locale. */
const norm = (value: string) => value.normalize("NFC").toLowerCase();

/** Aggregates one ordered bucket exactly as module bundles do. */
function counts(relations: RelationFact[]): DependencyCounts {
  return {
    relationCount: relations.length,
    operationCount: new Set(relations.map((r) => r.operationKey)).size,
    siteCount: new Set(relations.flatMap((r) => r.evidence)).size,
    channels: Object.fromEntries(
      [...new Set(relations.map((r) => r.kind))]
        .sort(cmp)
        .map((k) => [k, relations.filter((r) => r.kind === k).length]),
    ),
  };
}
const canonicalRelations = (graph: EvidenceGraphV2) =>
  [...new Map(graph.relations.map((r) => [r.id, r])).values()].sort((a, b) => cmp(a.id, b.id));

function groupsOf(ownership: ModuleOwnership) {
  return ownership.groups ?? [];
}
/** Section ids that an axis member covers (itself and its descendants; a group's members). */
function coveredSections(ownership: ModuleOwnership, id: string, seen = new Set<string>()) {
  const covered = new Set<string>();
  const groups = groupsOf(ownership);
  const visit = (current: string) => {
    if (seen.has(current)) return;
    seen.add(current);
    const group = groups.find((g) => g.id === current);
    if (group) {
      covered.add(group.id);
      for (const member of group.memberIds) visit(member);
      return;
    }
    if (ownership.sections.some((s) => s.id === current)) {
      covered.add(current);
      for (const child of ownership.sections.filter((s) => s.parentId === current)) visit(child.id);
    }
  };
  visit(id);
  return covered;
}

export function buildDependencyMatrix(
  graph: EvidenceGraphV2,
  ownership: ModuleOwnership,
  query: { scope: string; axisIds: string[] },
): DependencyMatrix {
  const { scope, axisIds } = query;
  if (!axisIds.length) throw new Error("dependency matrix needs at least one axis member");
  if (axisIds.length > MAX_DEPENDENCY_AXES)
    throw new Error(`dependency matrix allows at most ${MAX_DEPENDENCY_AXES} axis members`);
  if (new Set(axisIds).size !== axisIds.length) throw new Error("duplicate dependency axis id");
  const sections = new Map(ownership.sections.map((s) => [s.id, s]));
  const groups = new Map(groupsOf(ownership).map((g) => [g.id, g]));
  const fileNodes = new Map(graph.nodes.filter((n) => n.kind === "file").map((n) => [n.id, n]));
  if (scope !== "overview" && !sections.has(scope) && !groups.has(scope))
    throw new Error("unknown module scope");
  const scopeFiles = new Set(
    moduleFiles(graph, ownership, scope).filter(
      (f) => scope !== "overview" || ownership.fileOwners[f],
    ),
  );
  const fileOf = new Map<string, number>();
  const axes: DependencyAxis[] = [];
  const claimed = new Set<string>();
  axisIds.forEach((id, index) => {
    const section = sections.get(id),
      group = groups.get(id),
      node = fileNodes.get(id as never);
    if (!section && !group && !(node && ownership.fileOwners[id]))
      throw new Error(`dependency axis ${id} is unknown`);
    const files = moduleFiles(graph, ownership, id);
    for (const file of files) {
      if (!scopeFiles.has(file)) throw new Error(`dependency axis ${id} is outside the scope`);
      if (fileOf.has(file)) throw new Error(`dependency axes overlap at ${id}`);
      fileOf.set(file, index);
    }
    // Empty ancestors and descendants share no file, so overlap is also checked structurally.
    for (const covered of section || group ? coveredSections(ownership, id) : [id]) {
      if (claimed.has(covered)) throw new Error(`dependency axes overlap at ${id}`);
      claimed.add(covered);
    }
    axes.push({
      id,
      kind: section ? "module" : group ? "group" : "file",
      label: section?.label ?? group?.label ?? moduleFilePath(graph, id).split("/").at(-1)!,
      fileCount: files.length,
      ...(group ? { automatic: true as const } : {}),
      ...(!section && !group ? { path: moduleFilePath(graph, id) } : {}),
    });
  });
  if (fileOf.size !== scopeFiles.size)
    throw new Error("dependency axes are an incomplete partition");
  const nodeFiles = moduleNodeFiles(graph);
  const buckets = new Map<number, RelationFact[]>();
  const width = axisIds.length;
  for (const r of canonicalRelations(graph)) {
    const a = nodeFiles.get(r.from),
      b = nodeFiles.get(r.to);
    const i = a === undefined ? undefined : fileOf.get(a),
      j = b === undefined ? undefined : fileOf.get(b);
    if (i === undefined || j === undefined || i === j) continue;
    const key = i * width + j;
    (buckets.get(key) ?? buckets.set(key, []).get(key)!).push(r);
  }
  const rows: DependencyCell[] = [...buckets.keys()]
    .sort((a, b) => a - b)
    .map((key) => ({
      fromId: axisIds[Math.floor(key / width)],
      toId: axisIds[key % width],
      ...counts(buckets.get(key)!),
    }));
  const totalRelations = rows.reduce((n, r) => n + r.relationCount, 0);
  return {
    scope,
    axes,
    rows,
    totalPairs: rows.length,
    totalRelations,
    digest: hash([
      scope,
      axisIds,
      rows.map((r) => [r.fromId, r.toId, r.relationCount, r.operationCount, r.siteCount]),
    ]),
  };
}

export function buildDependencyNeighbors(
  graph: EvidenceGraphV2,
  ownership: ModuleOwnership,
  query: { targetId: string; direction: "uses" | "usedBy" },
): DependencyNeighbors {
  const { targetId, direction } = query;
  const sections = new Map(ownership.sections.map((s) => [s.id, s]));
  const groupList = groupsOf(ownership);
  const groups = new Map(groupList.map((g) => [g.id, g]));
  const fileNodes = new Map(graph.nodes.filter((n) => n.kind === "file").map((n) => [n.id, n]));
  const isFile = fileNodes.has(targetId as never);
  if (!sections.has(targetId) && !groups.has(targetId) && !isFile)
    throw new Error("unknown dependency target");
  const targetFiles = new Set<string>(moduleFiles(graph, ownership, targetId));
  // `levels` walk the semantic ancestor path: at each container, the siblings off the path are outside neighbours.
  const levels: Array<{ container: string; skip: Set<string> }> = [];
  const chainOf = (sectionId: string | undefined) =>
    sectionId && sections.has(sectionId)
      ? moduleAncestors(ownership, sectionId).map((s) => s.id)
      : [];
  const pushChain = (chain: string[], last: Set<string>) => {
    chain.forEach((id, i) =>
      levels.push({ container: i ? chain[i - 1] : "overview", skip: new Set([id]) }),
    );
    levels.push({ container: chain.at(-1) ?? "overview", skip: last });
  };
  if (sections.has(targetId)) {
    const chain = chainOf(targetId);
    pushChain(chain.slice(0, -1), new Set([targetId]));
  } else if (groups.has(targetId)) {
    let g: ModuleGroup = groups.get(targetId)!;
    const seen = new Set<string>();
    while (groups.has(g.parentId) && !seen.has(g.id)) {
      seen.add(g.id);
      g = groups.get(g.parentId)!;
    }
    const container = g.parentId;
    const members = new Set<string>();
    const walk = (id: string, guard = new Set<string>()) => {
      const group = groups.get(id);
      if (!group || guard.has(id)) return void members.add(id);
      guard.add(id);
      for (const m of group.memberIds) walk(m, guard);
    };
    walk(targetId);
    pushChain(chainOf(container === "overview" ? undefined : container), members);
  } else {
    const owner = ownership.fileOwners[targetId];
    pushChain(chainOf(owner), new Set([targetId]));
  }
  // Disjoint candidate partition of every file outside the target.
  const candidate = new Map<string, string>();
  const candidates = new Map<string, DependencyNeighbor>();
  const nodeFilesOwned = (id: string) => moduleFiles(graph, ownership, id);
  const addCandidate = (id: string) => {
    const section = sections.get(id);
    const ancestry = section
      ? moduleAncestors(ownership, id)
          .slice(0, -1)
          .map((s) => ({ id: s.id, label: s.label }))
      : chainOf(ownership.fileOwners[id]).map((sid) => ({
          id: sid,
          label: sections.get(sid)!.label,
        }));
    candidates.set(id, {
      neighborId: id,
      kind: section ? "module" : "file",
      label: section?.label ?? moduleFilePath(graph, id).split("/").at(-1)!,
      ...(!section ? { path: moduleFilePath(graph, id) } : {}),
      ancestry,
      relationCount: 0,
      operationCount: 0,
      siteCount: 0,
      channels: {},
    });
    for (const f of nodeFilesOwned(id))
      if (!targetFiles.has(f) && !candidate.has(f)) candidate.set(f, id);
  };
  for (const { container, skip } of levels) {
    for (const s of ownership.sections)
      if ((s.parentId ?? "overview") === container && !skip.has(s.id)) addCandidate(s.id);
    if (container !== "overview")
      for (const [file, owner] of Object.entries(ownership.fileOwners))
        if (owner === container && !skip.has(file) && fileNodes.has(file as never))
          addCandidate(file);
  }
  for (const node of fileNodes.values())
    if (!ownership.fileOwners[node.id] && !targetFiles.has(node.id)) addCandidate(node.id);
  const nodeFiles = moduleNodeFiles(graph);
  const buckets = new Map<string, RelationFact[]>();
  for (const r of canonicalRelations(graph)) {
    const a = nodeFiles.get(r.from),
      b = nodeFiles.get(r.to);
    if (!a || !b) continue;
    const [inside, outside] = direction === "uses" ? [a, b] : [b, a];
    if (!targetFiles.has(inside) || targetFiles.has(outside)) continue;
    const id = candidate.get(outside);
    if (!id) continue;
    (buckets.get(id) ?? buckets.set(id, []).get(id)!).push(r);
  }
  const rows = [...buckets]
    .map(([id, rels]) => ({ ...candidates.get(id)!, ...counts(rels) }))
    .sort(
      (a, b) =>
        (a.kind === b.kind ? 0 : a.kind === "module" ? -1 : 1) ||
        cmp(norm(a.path ?? a.label), norm(b.path ?? b.label)) ||
        cmp(a.neighborId, b.neighborId),
    );
  return {
    targetId,
    direction,
    rows,
    totalNeighbors: rows.length,
    totalRelations: rows.reduce((n, r) => n + r.relationCount, 0),
    digest: hash([
      targetId,
      direction,
      rows.map((r) => [r.neighborId, r.relationCount, r.operationCount, r.siteCount]),
    ]),
  };
}

import { createHash } from "node:crypto";
import {
  moduleFilePath,
  prepareModuleGroups,
  type EvidenceGraphV2,
  type ModuleOwnership,
  type NodeId,
  type ModuleGroup,
} from "@boof/painter";
import type { PainterSection } from "./owner-store.js";
export interface AssignmentConflict {
  fileId: NodeId;
  path: string;
  winner: string;
  candidates: string[];
}
export function safeModuleFolder(path: string): boolean {
  return (
    path.length > 0 &&
    path.length <= 1024 &&
    !path.startsWith("/") &&
    !path.includes("\\") &&
    !path.includes(":") &&
    !/[\x00-\x1f]/.test(path) &&
    !path
      .split("/")
      .some(
        (p) =>
          !p ||
          p === "." ||
          p === ".." ||
          p === ".git" ||
          /^(\.env(?:\..*)?|\.ssh|\.aws|secrets?|credentials?)$/i.test(p),
      )
  );
}
export function validateSections(sections: PainterSection[]): void {
  if (sections.length > 5000) throw new Error("too many Painter sections");
  const ids = new Map(sections.map((s) => [s.id, s]));
  if (ids.size !== sections.length) throw new Error("duplicate sections");
  const bindings = new Map<string, string>(),
    assignments = new Map<string, string>();
  for (const s of sections) {
    if (s.parentId && !ids.has(s.parentId)) throw new Error("unknown section parent");
    const seen = new Set<string>();
    for (
      let p: PainterSection | undefined = s;
      p;
      p = p.parentId ? ids.get(p.parentId) : undefined
    ) {
      if (seen.has(p.id)) throw new Error("section hierarchy cycle");
      seen.add(p.id);
      if (seen.size > 64) throw new Error("section hierarchy depth limit");
    }
    for (const path of s.bindings ?? []) {
      if (!safeModuleFolder(path)) throw new Error("invalid section binding");
      if (bindings.has(path) && bindings.get(path) !== s.id)
        throw new Error("competing section binding");
      bindings.set(path, s.id);
    }
    for (const id of s.assignments ?? []) {
      if (assignments.has(id) && assignments.get(id) !== s.id)
        throw new Error("competing file assignment");
      assignments.set(id, s.id);
    }
  }
}
const stableId = (path: string) =>
  `sec_${createHash("sha256").update(path).digest("hex").slice(0, 24)}`;
function application(path: string): boolean {
  return (
    !/(^|\/)(node_modules|dist|build|\.git)\//.test(path) &&
    !/^(?:README(?:\.[^/]*)?|LICENSE(?:\.[^/]*)?|[^/]*\.(?:json|md|yaml|yml|lock)|(?:vite|vitest|eslint|prettier|webpack|rollup|tsup)\.config\.[^/]+)$/i.test(
      path,
    )
  );
}
function seed(graph: EvidenceGraphV2): PainterSection[] {
  const files = graph.nodes.filter(
    (n) => n.kind === "file" && application(moduleFilePath(graph, n.id)),
  );
  const packages = graph.nodes.filter((n) => n.kind === "package" || n.kind === "service");
  const nodes = new Map(graph.nodes.map((n) => [n.id, n]));
  const roots = packages
    .map((n) => {
      const delimiter = n.packageKey?.lastIndexOf("@") ?? -1;
      let path = n.kind === "package" && delimiter > 0 ? n.packageKey!.slice(delimiter + 1) : "";
      if (!path && n.kind === "service") {
        const paths = files
          .filter((f) => {
            const seen = new Set<string>();
            for (
              let p: typeof f | undefined = f;
              p && !seen.has(p.id);
              p = p.parent ? nodes.get(p.parent) : undefined
            ) {
              if (p.id === n.id) return true;
              seen.add(p.id);
            }
            return false;
          })
          .map((f) => moduleFilePath(graph, f.id).split("/").slice(0, -1));
        const prefix = paths[0] ?? [];
        while (prefix.length && paths.some((p) => prefix.some((part, i) => p[i] !== part)))
          prefix.pop();
        path = prefix.join("/");
      }
      if (!path && n.evidence.length)
        path = moduleFilePath(graph, n.id)
          .replace(/(?:^|\/)package\.json$/, "")
          .replace(/\/$/, "");
      return { node: n, path };
    })
    .filter(
      (p, i, all) => p.path && p.path !== "." && all.findIndex((q) => q.path === p.path) === i,
    );
  const sections: PainterSection[] = [];
  for (const p of roots.filter((p) => p.path && p.path !== ".")) {
    const parents = roots
      .filter((q) => q !== p && q.path && p.path.startsWith(q.path + "/"))
      .sort((a, b) => b.path.length - a.path.length);
    sections.push({
      id: stableId(p.path),
      label: p.node.label,
      parentId: parents[0] ? stableId(parents[0].path) : null,
      purpose: `Code in ${p.path}`,
      members: [],
      bindings: [p.path],
      assignments: [],
      exclusions: [],
      seedOrigin: "packages",
    });
  }
  if (sections.filter((s) => !s.parentId).length > 1 || sections.some((s) => s.parentId))
    return sections;
  // A single app passes through conventional structural wrappers and one-child wrappers.
  const paths = files.map((n) => moduleFilePath(graph, n.id));
  let prefix = sections[0]?.bindings?.[0] ?? "";
  for (let depth = 0; depth < 32; depth++) {
    const relative = paths
      .filter((p) => !prefix || p.startsWith(prefix + "/"))
      .map((p) => (prefix ? p.slice(prefix.length + 1) : p));
    const dirs = [...new Set(relative.filter((p) => p.includes("/")).map((p) => p.split("/")[0]))];
    if (
      dirs.length === 1 &&
      (relative.every((p) => p.includes("/")) || /^(src|lib|app|source)$/.test(dirs[0]))
    ) {
      prefix = [prefix, dirs[0]].filter(Boolean).join("/");
      continue;
    }
    break;
  }
  const dirs = [
    ...new Set(
      paths
        .filter((p) => !prefix || p.startsWith(prefix + "/"))
        .map((p) => (prefix ? p.slice(prefix.length + 1) : p))
        .filter((p) => p.includes("/"))
        .map((p) => p.split("/")[0]),
    ),
  ].sort();
  return dirs.map((dir) => {
    const path = [prefix, dir].filter(Boolean).join("/");
    return {
      id: stableId(path),
      label: dir,
      parentId: null,
      purpose: `Code in ${path}`,
      members: [],
      bindings: [path],
      assignments: [],
      exclusions: [],
      seedOrigin: "folders",
    };
  });
}
/** Resolve only authorized canonical facts. Existing metadata is never inferred from import topology. */
export function resolveSections(
  graph: EvidenceGraphV2,
  existing?: PainterSection[],
  groups: ModuleGroup[] = [],
) {
  const sections: PainterSection[] = structuredClone(existing ?? seed(graph));
  validateSections(sections);
  const files = graph.nodes.filter((n) => n.kind === "file");
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const conflicts: AssignmentConflict[] = [];
  const fileOwners: Record<string, string> = {};
  const legacy = sections.filter(
    (s) => s.parentId === undefined && s.bindings === undefined && s.assignments === undefined,
  );
  for (const s of sections) if (!legacy.includes(s)) s.parentId ??= null;
  for (const s of legacy) {
    s.legacyMembers ??= [...s.members];
    s.assignments = [];
    s.bindings = [];
    s.exclusions = [];
    s.purpose ??= "Owner-defined module";
  }
  for (const file of files) {
    const path = moduleFilePath(graph, file.id);
    const candidates: Array<{ section: PainterSection; distance: number }> = [];
    for (const s of legacy) {
      let distance = 0;
      const seen = new Set<string>();
      for (
        let n: typeof file | undefined = file;
        n && !seen.has(n.id);
        n = n.parent ? byId.get(n.parent) : undefined
      ) {
        seen.add(n.id);
        if (s.legacyMembers!.includes(n.id)) {
          candidates.push({ section: s, distance });
          break;
        }
        distance++;
      }
    }
    candidates.sort((a, b) => a.distance - b.distance || a.section.id.localeCompare(b.section.id));
    if (candidates.length) {
      const winner = candidates[0].section;
      winner.assignments!.push(file.id);
      if (candidates.length > 1)
        conflicts.push({
          fileId: file.id,
          path,
          winner: winner.id,
          candidates: candidates.map((c) => c.section.id),
        });
    }
  }
  for (const s of legacy) s.parentId = null;
  validateSections(sections);
  for (const file of files) {
    const path = moduleFilePath(graph, file.id);
    const explicit = sections.find((s) => s.assignments?.includes(file.id));
    const bound = sections
      .flatMap((s) =>
        (s.exclusions?.includes(file.id) ? [] : (s.bindings ?? []))
          .filter((p) => path.startsWith(p + "/"))
          .map((p) => ({ s, length: p.length })),
      )
      .sort((a, b) => b.length - a.length || a.s.id.localeCompare(b.s.id));
    const owner = explicit ?? bound[0]?.s;
    if (owner) fileOwners[file.id] = owner.id;
    else if ((existing === undefined || sections.length > 0) && application(path)) {
      let general = sections.find((s) => s.id === "sec_general");
      if (!general) {
        general = {
          id: "sec_general",
          label: "General",
          parentId: null,
          purpose: "Application files without a folder binding",
          members: [],
          bindings: [],
          assignments: [],
          exclusions: [],
          seedOrigin: "general",
        };
        sections.push(general);
      }
      fileOwners[file.id] = general.id;
    }
  }
  for (const s of sections)
    s.members = Object.keys(fileOwners)
      .filter((id) => fileOwners[id] === s.id)
      .sort() as NodeId[];
  const ownership: ModuleOwnership = { sections, fileOwners, groups };
  ownership.groups = prepareModuleGroups(graph, ownership);
  return {
    sections,
    ownership,
    conflicts,
    projectFileIds: files
      .filter((f) => !fileOwners[f.id])
      .map((f) => f.id)
      .sort(),
  };
}

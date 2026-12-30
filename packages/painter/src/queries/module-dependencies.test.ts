import { describe, it, expect } from "vitest";
import type { EvidenceGraphV2, NodeId } from "../contracts.js";
import {
  buildDependencyMatrix,
  buildDependencyNeighbors,
  MAX_DEPENDENCY_AXES,
} from "./module-dependencies.js";
import { prepareModuleGroups, type ModuleOwnership } from "./modules.js";

const file = (id: string, path: string) => ({
  id: id as NodeId,
  kind: "file" as const,
  label: path,
  evidence: [],
});
const rel = (id: string, from: string, to: string, kind = "import", ev: string[] = []) => ({
  id,
  from,
  to,
  kind,
  operationKey: `op_${id}`,
  basis: "parsed",
  evidence: ev,
});
function fixture() {
  const sections = [
    { id: "sec_a", label: "A", parentId: null },
    { id: "sec_b", label: "B", parentId: null },
    { id: "sec_c", label: "C", parentId: null },
    { id: "sec_c1", label: "C1", parentId: "sec_c" },
    { id: "sec_c2", label: "C2", parentId: "sec_c" },
  ];
  const fileOwners: Record<string, string> = {
    n_a1: "sec_a",
    n_a2: "sec_a",
    n_b1: "sec_b",
    n_c0: "sec_c",
    n_c1f: "sec_c1",
  };
  const graph = {
    schema: 2,
    engine: "test",
    rules: [],
    inputHash: "x",
    evidence: [],
    coverage: { files: {}, unresolved: [] },
    nodes: [
      file("n_a1", "src/a/a1.ts"),
      file("n_a2", "src/a/a2.ts"),
      file("n_b1", "src/b/b1.ts"),
      file("n_c0", "src/c/c0.ts"),
      file("n_c1f", "src/c/one/c1f.ts"),
      file("n_loose", "README.md"),
    ],
    relations: [
      rel("r1", "n_a1", "n_b1", "import", ["e1"]),
      rel("r2", "n_a2", "n_b1", "import", ["e2"]),
      rel("r3", "n_b1", "n_c1f"),
      rel("r4", "n_c0", "n_a1"),
      rel("r5", "n_c1f", "n_a1"),
      rel("r6", "n_a1", "n_c1f", "http"),
      rel("r7", "n_loose", "n_a1"),
    ],
  } as unknown as EvidenceGraphV2;
  graph.relations.push(graph.relations[0]);
  return { graph, ownership: { sections, fileOwners, groups: [] } as ModuleOwnership };
}
const pairs = (m: { rows: Array<{ fromId: string; toId: string; relationCount: number }> }) =>
  m.rows.map((r) => `${r.fromId}>${r.toId}:${r.relationCount}`);

describe("dependency matrix", () => {
  it("counts each canonical relation once per ordered cell, in axis order", () => {
    const { graph, ownership } = fixture();
    const m = buildDependencyMatrix(graph, ownership, {
      scope: "overview",
      axisIds: ["sec_a", "sec_b", "sec_c"],
    });
    expect(pairs(m)).toEqual(["sec_a>sec_b:2", "sec_a>sec_c:1", "sec_b>sec_c:1", "sec_c>sec_a:2"]);
    expect(m.totalPairs).toBe(4);
    expect(m.totalRelations).toBe(6);
    expect(m.axes.map((a) => [a.id, a.fileCount])).toEqual([
      ["sec_a", 2],
      ["sec_b", 1],
      ["sec_c", 2],
    ]);
    expect(m.rows[0]).toMatchObject({ operationCount: 2, siteCount: 2, channels: { import: 2 } });
    expect(m.rows[1].channels).toEqual({ http: 1 });
    // root project files (unowned) never become matrix cells
    expect(m.rows.some((r) => r.fromId === "n_loose" || r.toId === "n_loose")).toBe(false);
  });
  it("expands an axis into children, direct files and empty modules", () => {
    const { graph, ownership } = fixture();
    const m = buildDependencyMatrix(graph, ownership, {
      scope: "overview",
      axisIds: ["sec_a", "sec_b", "sec_c1", "sec_c2", "n_c0"],
    });
    expect(pairs(m)).toEqual([
      "sec_a>sec_b:2",
      "sec_a>sec_c1:1",
      "sec_b>sec_c1:1",
      "sec_c1>sec_a:1",
      "n_c0>sec_a:1",
    ]);
    expect(m.axes.find((a) => a.id === "sec_c2")?.fileCount).toBe(0);
  });
  it("is deterministic and digests the partition and results", () => {
    const { graph, ownership } = fixture();
    const q = { scope: "overview", axisIds: ["sec_a", "sec_b", "sec_c"] };
    const a = buildDependencyMatrix(graph, ownership, q);
    const b = buildDependencyMatrix(graph, ownership, q);
    const other = buildDependencyMatrix(graph, ownership, {
      scope: "overview",
      axisIds: ["sec_c", "sec_b", "sec_a"],
    });
    expect(a.digest).toBe(b.digest);
    expect(a.digest).not.toBe(other.digest);
  });
  it("supports a section scope and automatic groups", () => {
    const { graph, ownership } = fixture();
    const m = buildDependencyMatrix(graph, ownership, {
      scope: "sec_c",
      axisIds: ["sec_c1", "sec_c2", "n_c0"],
    });
    expect(m.rows).toEqual([]);
    expect(m.totalPairs).toBe(0);
    const many = fixture();
    for (let i = 0; i < 14; i++) {
      many.ownership.sections.push({ id: `sec_x${i}`, label: `X${i}`, parentId: null });
      many.graph.nodes.push(file(`n_x${i}`, `src/x${i}.ts`));
      many.ownership.fileOwners[`n_x${i}`] = `sec_x${i}`;
    }
    many.graph.relations.push(rel("rx", "n_x13", "n_a1") as never);
    const prepared = prepareModuleGroups(many.graph, many.ownership);
    many.ownership.groups = prepared;
    const groups = prepared.filter((g) => g.parentId === "overview");
    expect(groups.length).toBeGreaterThan(0);
    const m2 = buildDependencyMatrix(many.graph, many.ownership, {
      scope: "overview",
      axisIds: groups.map((g) => g.id),
    });
    expect(m2.axes).toHaveLength(groups.length);
    expect(m2.totalRelations).toBeGreaterThan(0);
  });
  it("rejects overlaps, duplicates, unknown ids, incomplete cuts and oversize partitions", () => {
    const { graph, ownership } = fixture();
    const bad =
      (axisIds: string[], scope = "overview") =>
      () =>
        buildDependencyMatrix(graph, ownership, { scope, axisIds });
    expect(bad(["sec_a", "sec_b", "sec_c", "sec_c1"])).toThrow(/overlap/);
    expect(bad(["sec_a", "sec_b", "sec_c", "sec_c2"])).toThrow(/overlap/);
    expect(bad(["sec_a", "sec_a", "sec_b", "sec_c"])).toThrow(/duplicate/);
    expect(bad(["sec_a", "sec_b", "sec_nope"])).toThrow(/unknown/);
    expect(bad(["sec_a", "sec_b"])).toThrow(/incomplete/);
    expect(bad(["n_loose", "sec_a", "sec_b", "sec_c"])).toThrow(/unknown/);
    expect(bad(["sec_a"], "sec_c")).toThrow(/outside/);
    expect(bad([])).toThrow(/axis/);
    expect(MAX_DEPENDENCY_AXES).toBe(64);
    expect(bad(Array.from({ length: 65 }, (_, i) => `sec_${i}`))).toThrow(/64/);
  });
});

describe("dependency neighbours", () => {
  it("partitions outside neighbours along the ancestor path", () => {
    const { graph, ownership } = fixture();
    const uses = buildDependencyNeighbors(graph, ownership, {
      targetId: "sec_c1",
      direction: "uses",
    });
    expect(uses.rows.map((r) => [r.neighborId, r.relationCount])).toEqual([["sec_a", 1]]);
    const usedBy = buildDependencyNeighbors(graph, ownership, {
      targetId: "sec_c1",
      direction: "usedBy",
    });
    expect(usedBy.rows.map((r) => [r.neighborId, r.relationCount])).toEqual([
      ["sec_a", 1],
      ["sec_b", 1],
    ]);
    expect(usedBy.totalNeighbors).toBe(2);
    expect(usedBy.totalRelations).toBe(2);
    const c = buildDependencyNeighbors(graph, ownership, { targetId: "sec_c", direction: "uses" });
    expect(c.rows.map((r) => [r.neighborId, r.relationCount])).toEqual([["sec_a", 2]]);
  });
  it("lists directly owned sibling files and child modules for a file or module", () => {
    const { graph, ownership } = fixture();
    graph.relations.push(rel("r8", "n_c1f", "n_c0") as never, rel("r9", "n_c2x", "n_c1f") as never);
    graph.nodes.push(file("n_c2x", "src/c/two/c2x.ts"));
    ownership.fileOwners["n_c2x"] = "sec_c2";
    const uses = buildDependencyNeighbors(graph, ownership, {
      targetId: "sec_c1",
      direction: "uses",
    });
    expect(uses.rows.map((r) => [r.neighborId, r.kind])).toEqual([
      ["sec_a", "module"],
      ["n_c0", "file"],
    ]);
    const usedBy = buildDependencyNeighbors(graph, ownership, {
      targetId: "n_c1f",
      direction: "usedBy",
    });
    expect(usedBy.rows.map((r) => r.neighborId)).toEqual(["sec_a", "sec_b", "sec_c2"]);
    expect(usedBy.rows[2].ancestry.map((a) => a.id)).toEqual(["sec_c"]);
  });
  it("names unowned files as file neighbours and rejects unknown targets", () => {
    const { graph, ownership } = fixture();
    const usedBy = buildDependencyNeighbors(graph, ownership, {
      targetId: "sec_a",
      direction: "usedBy",
    });
    expect(usedBy.rows.map((r) => r.neighborId)).toEqual(["sec_c", "n_loose"]);
    expect(() =>
      buildDependencyNeighbors(graph, ownership, { targetId: "sec_zz", direction: "uses" }),
    ).toThrow(/unknown/);
  });
});

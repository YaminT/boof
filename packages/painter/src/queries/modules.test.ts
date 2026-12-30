import { describe, it, expect } from "vitest";
import type { EvidenceGraphV2, NodeId } from "../contracts.js";
import { buildModuleProjection, prepareModuleGroups, moduleFiles } from "./modules.js";
function fixture(count = 8) {
  const sections = Array.from({ length: count }, (_, i) => ({
    id: `sec_${i}`,
    label: `Module ${i}`,
    purpose: `Purpose ${i}`,
    parentId: null,
  }));
  const fileOwners = Object.fromEntries(sections.map((s, i) => [`n_${i}`, s.id]));
  const graph = {
    schema: 2,
    engine: "test",
    rules: [],
    inputHash: "x",
    evidence: [],
    coverage: { files: {}, unresolved: [] },
    nodes: sections.map((_s, i) => ({
      id: `n_${i}`,
      kind: "file",
      label: `src/${i}/file.ts`,
      evidence: [],
    })),
    relations: sections.slice(1).map((_s, i) => ({
      id: `r_${i}`,
      from: "n_0",
      to: `n_${i + 1}`,
      kind: "import",
      operationKey: `site${i}`,
      basis: "parsed",
      evidence: [],
    })),
  } as unknown as EvidenceGraphV2;
  return { graph, ownership: { sections, fileOwners, groups: [] } };
}
describe("bounded module projection", () => {
  it("bundles canonical relations once and reports complete directional counts", () => {
    const { graph, ownership } = fixture();
    graph.relations.push(graph.relations[0]);
    const view = buildModuleProjection(graph, ownership, { scope: "overview" });
    expect(view.cards).toHaveLength(8);
    expect(view.boundaries).toEqual([]);
    expect(view.bundles).toHaveLength(7);
    expect(view.cards[0]).toMatchObject({
      label: "Module 0",
      purpose: "Purpose 0",
      fileCount: 1,
      incoming: 0,
      outgoing: 7,
      taskSummary: { state: "unavailable" },
    });
    expect(view.bundles[0].relationCount).toBe(1);
  });
  it("keeps four boundary proxies with directional More and priority", () => {
    const { graph, ownership } = fixture();
    const view = buildModuleProjection(graph, ownership, {
      scope: "sec_0",
      selectedIds: ["sec_7"],
    });
    expect(view.cards).toHaveLength(1);
    expect(view.boundaries).toHaveLength(4);
    expect(
      view.boundaries.some((b) => b.sectionIds.includes("sec_7") && b.sectionIds.length === 1),
    ).toBe(true);
    expect(view.boundaries.find((b) => b.kind === "more")?.sectionIds).toHaveLength(4);
    expect(view.ancestors.map((a) => a.id)).toEqual(["overview", "sec_0"]);
  });
  it("bounds 240 files and 13+ modules without dropping members; groups survive repaint", () => {
    const { graph, ownership } = fixture(25);
    ownership.groups = prepareModuleGroups(graph, ownership) as never;
    const first = buildModuleProjection(graph, ownership, { scope: "overview" });
    expect(first.cards.length).toBeLessThanOrEqual(12);
    expect(first.cards.reduce((n, c) => n + c.fileCount, 0)).toBe(25);
    expect(prepareModuleGroups({ ...graph, relations: [] }, ownership)).toEqual(ownership.groups);
    const large = fixture(1);
    for (let i = 1; i < 240; i++) {
      large.graph.nodes.push({
        id: `n_${i}` as NodeId,
        kind: "file",
        label: `src/f${String(i).padStart(3, "0")}.ts`,
        evidence: [],
      });
      large.ownership.fileOwners[`n_${i}`] = "sec_0";
    }
    large.ownership.groups = prepareModuleGroups(large.graph, large.ownership) as never;
    expect(
      buildModuleProjection(large.graph, large.ownership, { scope: "sec_0" }).cards.length,
    ).toBeLessThanOrEqual(12);
    expect(moduleFiles(large.graph, large.ownership, "sec_0")).toHaveLength(240);
    for (const g of large.ownership.groups as { id: string }[])
      expect(
        buildModuleProjection(large.graph, large.ownership, { scope: g.id }).cards.length,
      ).toBeLessThanOrEqual(12);
  });
});

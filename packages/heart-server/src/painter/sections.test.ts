import { describe, expect, it } from "vitest";
import type { EvidenceGraphV2 } from "@boof/painter";
import { resolveSections, validateSections } from "./sections.js";
const graph = {
  schema: 2,
  engine: "test",
  rules: [],
  inputHash: "x",
  evidence: [],
  relations: [],
  coverage: { files: {}, unresolved: [] },
  nodes: [
    { id: "n_p", kind: "package", label: "app", evidence: [] },
    { id: "n_a", kind: "file", parent: "n_p", label: "src/cart/a.ts", evidence: [] },
    {
      id: "n_b",
      kind: "file",
      parent: "n_p",
      label: "src/cart/tests/b.test.ts",
      role: "test",
      evidence: [],
    },
    { id: "n_c", kind: "file", parent: "n_p", label: "src/new/c.vue", evidence: [] },
    { id: "n_readme", kind: "file", parent: "n_p", label: "README.md", evidence: [] },
  ],
} as unknown as EvidenceGraphV2;
describe("module ownership", () => {
  it("migrates overlapping legacy members by specificity and retains recovery", () => {
    const result = resolveSections(graph, [
      { id: "sec_a", label: "A", members: ["n_p"] },
      { id: "sec_b", label: "B", members: ["n_b"] },
    ]);
    expect(result.ownership.fileOwners.n_b).toBe("sec_b");
    expect(result.sections[0].legacyMembers).toEqual(["n_p"]);
    expect(result.conflicts).toEqual([
      expect.objectContaining({ fileId: "n_b", winner: "sec_b", candidates: ["sec_b", "sec_a"] }),
    ]);
  });
  it("uses longest binding, explicit assignment and exclusion, counting unsupported files", () => {
    const result = resolveSections(graph, [
      {
        id: "sec_a",
        label: "Cart",
        members: [],
        parentId: null,
        purpose: "Code",
        bindings: ["src/cart"],
        assignments: ["n_c"],
        exclusions: ["n_b"],
      },
      {
        id: "sec_b",
        label: "Tests",
        members: [],
        parentId: "sec_a",
        purpose: "Tests",
        bindings: ["src/cart/tests"],
        assignments: [],
        exclusions: [],
      },
    ]);
    expect(result.ownership.fileOwners).toEqual({ n_a: "sec_a", n_b: "sec_b", n_c: "sec_a" });
    expect(result.projectFileIds).toEqual(["n_readme"]);
  });
  it("rejects cycles and equal bindings atomically", () => {
    expect(() =>
      validateSections([
        { id: "sec_a", label: "A", members: [], parentId: "sec_b" },
        { id: "sec_b", label: "B", members: [], parentId: "sec_a" },
      ]),
    ).toThrow(/cycle/);
    expect(() =>
      validateSections([
        { id: "sec_a", label: "A", members: [], bindings: ["src"] },
        { id: "sec_b", label: "B", members: [], bindings: ["src"] },
      ]),
    ).toThrow(/binding/);
  });
  it("seeds feature folders and leaves an intentionally empty map empty", () => {
    expect(resolveSections(graph, undefined).sections.map((s) => s.label)).toEqual(
      expect.arrayContaining(["cart", "new"]),
    );
    expect(resolveSections(graph, []).ownership.fileOwners).toEqual({});
  });
});

it("uses real workspace package keys and nests services without overlapping root modules", () => {
  const workspace = {
    ...graph,
    nodes: [
      {
        id: "n_a_pkg",
        kind: "package",
        label: "@app/a",
        packageKey: "@app/a@packages/a",
        evidence: [],
      },
      {
        id: "n_b_pkg",
        kind: "package",
        label: "@app/b",
        packageKey: "@app/b@packages/b",
        evidence: [],
      },
      { id: "n_a", kind: "file", parent: "n_a_pkg", label: "packages/a/src/a.ts", evidence: [] },
      { id: "n_b", kind: "file", parent: "n_b_pkg", label: "packages/b/src/b.ts", evidence: [] },
    ],
  } as EvidenceGraphV2;
  const result = resolveSections(workspace);
  expect(
    result.sections
      .filter((s) => !s.parentId)
      .map((s) => s.label)
      .sort(),
  ).toEqual(["@app/a", "@app/b"]);
});

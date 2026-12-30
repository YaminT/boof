import { describe, expect, it } from "vitest";
import { moduleFilePath, type EvidenceGraphV2 } from "@boof/painter";
import { resolveSections } from "./sections.js";

/** A graph about the size of the owner's demo (800+ files, tens of thousands of evidence rows). */
function syntheticGraph(files: number, evidencePerFile: number): EvidenceGraphV2 {
  const nodes: unknown[] = [{ id: "n_project", kind: "project", label: "big", evidence: [] }];
  const evidence: unknown[] = [];
  for (let f = 0; f < files; f++) {
    const path = `packages/pkg${f % 40}/src/area${f % 7}/file${f}.ts`;
    const ids: string[] = [];
    for (let e = 0; e < evidencePerFile; e++) {
      const id = `v_${f}_${e}`;
      ids.push(id);
      evidence.push({ id, path, kind: "syntax", span: { start: e, end: e + 1 } });
    }
    nodes.push({ id: `n_f${f}`, kind: "file", parent: "n_project", label: path, evidence: ids });
  }
  return {
    schema: 2,
    engine: "bench",
    rules: [],
    inputHash: "x",
    nodes,
    relations: [],
    evidence,
    coverage: { files: {}, unresolved: [] },
  } as unknown as EvidenceGraphV2;
}

describe("large graph regression", () => {
  it("resolves every file path and seeds sections in linear time", () => {
    const graph = syntheticGraph(3000, 12);
    const started = performance.now();
    for (const node of graph.nodes) moduleFilePath(graph, node.id);
    const paths = performance.now() - started;
    const seeded = performance.now();
    const result = resolveSections(graph, undefined);
    const seed = performance.now() - seeded;
    expect(result.sections.length).toBeGreaterThan(0);
    // The old per-call linear scans took tens of seconds at this size.
    expect(paths).toBeLessThan(500);
    expect(seed).toBeLessThan(2_000);
  });

  it("keeps lookups correct: first evidence path, label fallback, id fallback", () => {
    const graph = {
      ...syntheticGraph(2, 1),
      nodes: [
        { id: "n_a", kind: "file", label: "label.ts", evidence: ["v_missing", "v_0_0"] },
        { id: "n_b", kind: "file", label: "only-label.ts", evidence: [] },
      ],
    } as unknown as EvidenceGraphV2;
    expect(moduleFilePath(graph, "n_a")).toBe("packages/pkg0/src/area0/file0.ts");
    expect(moduleFilePath(graph, "n_b")).toBe("only-label.ts");
    expect(moduleFilePath(graph, "n_unknown")).toBe("n_unknown");
  });
});

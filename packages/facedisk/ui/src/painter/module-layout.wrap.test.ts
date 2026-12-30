import { describe, expect, it } from "vitest";
import { layoutBounds, layoutModules, type LayoutEdge, type LayoutNode } from "./module-layout.js";

const chain = (n: number) => {
  const nodes: LayoutNode[] = Array.from({ length: n }, (_, i) => ({
    id: `m${String(i).padStart(2, "0")}`,
    kind: "module",
  }));
  const edges: LayoutEdge[] = nodes
    .slice(1)
    .map((node, i) => ({ id: `e${i}`, fromId: nodes[i]!.id, toId: node.id }));
  return { nodes, edges };
};

describe("layout wrapping", () => {
  it("keeps a long chain on one row without a target aspect", () => {
    const { nodes, edges } = chain(8);
    const { positions } = layoutModules(nodes, edges);
    expect(new Set([...positions.values()].map((p) => p.y)).size).toBe(1);
  });

  it("folds a long chain into bands that are closer to the canvas aspect", () => {
    const { nodes, edges } = chain(8);
    const flat = layoutBounds(nodes, layoutModules(nodes, edges).positions);
    const wrapped = layoutModules(nodes, edges, new Map(), undefined, 1.7);
    const box = layoutBounds(nodes, wrapped.positions);
    expect(box.width).toBeLessThan(flat.width);
    expect(Math.abs(Math.log(box.width / box.height / 1.7))).toBeLessThan(
      Math.abs(Math.log(flat.width / flat.height / 1.7)),
    );
    // Same inputs give the same coordinates, and no two cards overlap.
    expect([...layoutModules(nodes, edges, new Map(), undefined, 1.7).positions]).toEqual([
      ...wrapped.positions,
    ]);
    const list = [...wrapped.positions.values()];
    for (let i = 0; i < list.length; i++)
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i]!;
        const b = list[j]!;
        expect(Math.abs(a.x - b.x) >= 232 || Math.abs(a.y - b.y) >= 120).toBe(true);
      }
    // Arrows that cross bands lose their route; those inside a band keep theirs.
    expect(wrapped.routes.size).toBeLessThan(nodes.length - 1);
  });
});

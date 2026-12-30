import { describe, expect, it } from "vitest";
import {
  BUS_OFFSET,
  COLUMN_STEP,
  NODE_H,
  NODE_W,
  SIBLING_GAP,
  branchSegments,
  codePointCompare,
  compareSiblings,
  compensate,
  fitViewport,
  isAxisAligned,
  layoutTree,
  segmentEntersRect,
  segmentsPath,
  segmentsTouch,
  type Segment,
  type TreeLayout,
} from "./module-layout.js";

/** Builds children lookups from `parent: [children]`. */
const tree = (shape: Record<string, string[]>) => (id: string) => shape[id];

/** The design's geometry oracle, on pure layout output. */
function oracle(layout: TreeLayout) {
  const rects = [...layout.nodes.values()];
  let nodeOverlaps = 0;
  for (const [i, a] of rects.entries())
    for (const b of rects.slice(i + 1))
      if (
        a.x < b.x + b.width &&
        b.x < a.x + a.width &&
        a.y < b.y + b.height &&
        b.y < a.y + a.height
      )
        nodeOverlaps++;
  const families = layout.branches.map((branch) => ({
    parentId: branch.parentId,
    segments: branchSegments(branch),
  }));
  let crossings = 0;
  let throughCards = 0;
  let skew = 0;
  for (const [i, a] of families.entries()) {
    for (const s of a.segments) {
      if (!isAxisAligned(s)) skew++;
      for (const rect of rects) if (segmentEntersRect(s, rect)) throughCards++;
    }
    for (const b of families.slice(i + 1))
      for (const s of a.segments) for (const t of b.segments) if (segmentsTouch(s, t)) crossings++;
  }
  return { nodeOverlaps, crossings, throughCards, skew };
}

const wide = (): Record<string, string[]> => {
  const shape: Record<string, string[]> = { root: ["a", "b", "c", "d"] };
  shape.a = ["a1", "a2", "a3"];
  shape.b = ["b1"];
  shape.c = ["c1", "c2"];
  shape.a1 = ["a1x", "a1y"];
  shape.c2 = ["c2x", "c2y", "c2z"];
  return shape;
};

describe("layoutTree", () => {
  it("places columns by depth, parents at the middle of their interval", () => {
    const layout = layoutTree("root", tree({ root: ["a", "b"], a: ["a1", "a2"] }));
    expect(layout.order).toEqual(["root", "a", "a1", "a2", "b"]);
    const at = (id: string) => layout.nodes.get(id)!;
    expect(at("root").x).toBe(0);
    expect(at("a").x).toBe(COLUMN_STEP);
    expect(at("a1").x).toBe(2 * COLUMN_STEP);
    expect(at("a").width).toBe(NODE_W);
    expect(at("a").height).toBe(NODE_H);
    // a spans two leaves + a gap; its centre is halfway between their centres.
    expect(at("a").y + NODE_H / 2).toBe((at("a1").y + at("a2").y + NODE_H) / 2);
    expect(at("a2").y - at("a1").y).toBe(NODE_H + SIBLING_GAP);
    expect(at("b").y - at("a2").y).toBeGreaterThanOrEqual(NODE_H + SIBLING_GAP);
  });

  it("has no unrelated crossings, no card overlaps and no connector through a card", () => {
    const layout = layoutTree("root", tree(wide()));
    expect(oracle(layout)).toEqual({ nodeOverlaps: 0, crossings: 0, throughCards: 0, skew: 0 });
    // One logical parent-child record per child.
    const records = layout.branches.flatMap((branch) => branch.children.map((c) => c.childId));
    expect(records.sort()).toEqual([...layout.order].filter((id) => id !== "root").sort());
  });

  it("keeps the oracle clean for a long chain, a wide fan and a mixed tree", () => {
    const chain: Record<string, string[]> = {};
    for (let i = 0; i < 6; i++) chain[`n${i}`] = [`n${i + 1}`];
    const fan: Record<string, string[]> = {
      root: Array.from({ length: 12 }, (_, i) => `k${i}`),
    };
    for (let i = 0; i < 12; i += 2) fan[`k${i}`] = ["x", "y"].map((n) => `${n}${i}`);
    for (const layout of [layoutTree("n0", tree(chain)), layoutTree("root", tree(fan))])
      expect(oracle(layout)).toEqual({ nodeOverlaps: 0, crossings: 0, throughCards: 0, skew: 0 });
  });

  it("routes straight M/L paths through the parent's right port, a bus and the child's left port", () => {
    const layout = layoutTree("root", tree({ root: ["a", "b"] }));
    const branch = layout.branches[0]!;
    const root = layout.nodes.get("root")!;
    const [stem, bus] = branch.trunk as [Segment, Segment];
    expect(stem).toEqual({
      x1: root.x + NODE_W,
      y1: root.y + NODE_H / 2,
      x2: root.x + NODE_W + BUS_OFFSET,
      y2: root.y + NODE_H / 2,
    });
    expect(bus.x1).toBe(bus.x2);
    for (const child of branch.children) {
      const node = layout.nodes.get(child.childId)!;
      expect(child.stub.x1).toBe(bus.x1);
      expect(child.stub.x2).toBe(node.x);
      expect(child.stub.y1).toBe(node.y + NODE_H / 2);
    }
    expect(segmentsPath(branchSegments(branch))).toMatch(
      /^M [\d. -]+ L [\d. -]+( M [\d. -]+ L [\d. -]+)*$/,
    );
    expect(segmentsPath(branchSegments(branch))).not.toMatch(/C|Q/);
  });

  it("is deterministic: the same visible tree has the same coordinates", () => {
    const a = layoutTree("root", tree(wide()));
    const b = layoutTree("root", tree(wide()));
    expect([...a.nodes.values()]).toEqual([...b.nodes.values()]);
    expect(a.branches).toEqual(b.branches);
    // Expanding then collapsing back gives the identical layout.
    const open = layoutTree("root", tree({ ...wide(), b1: ["b1x", "b1y"] }));
    expect(open.nodes.get("b1")!.y).not.toBe(a.nodes.get("b1")!.y);
    const closed = layoutTree("root", tree(wide()));
    expect([...closed.nodes.values()]).toEqual([...a.nodes.values()]);
  });

  it("rejects a cycle or a duplicate node", () => {
    expect(() => layoutTree("a", tree({ a: ["b"], b: ["a"] }))).toThrow(/twice/);
    expect(() => layoutTree("a", tree({ a: ["b", "b"] }))).toThrow(/twice/);
  });

  it("flags the geometry the oracle exists to catch", () => {
    const a: Segment = { x1: 0, y1: 0, x2: 10, y2: 0 };
    const crossing: Segment = { x1: 5, y1: -5, x2: 5, y2: 5 };
    const endpoint: Segment = { x1: 10, y1: 0, x2: 10, y2: 8 };
    expect(segmentsTouch(a, crossing)).toBe(true);
    expect(segmentsTouch(a, endpoint)).toBe(true);
    expect(segmentsTouch(a, { x1: 0, y1: 20, x2: 10, y2: 20 })).toBe(false);
    expect(segmentEntersRect(a, { x: 4, y: -4, width: 4, height: 8 })).toBe(true);
    // Touching the border port from outside is allowed.
    expect(segmentEntersRect(a, { x: 10, y: -4, width: 20, height: 8 })).toBe(false);
  });
});

describe("sibling order", () => {
  const item = (id: string, kind: string, label: string, path?: string) => ({
    id,
    kind,
    label,
    path,
  });
  it("orders modules, then groups, then files; case-folded NFC; id breaks ties", () => {
    const sorted = [
      item("f2", "file", "b.ts", "src/b.ts"),
      item("g1", "group", "Modules A–D · 11"),
      item("m2", "module", "payments"),
      item("f1", "file", "z.ts", "src/a.ts"),
      item("m1", "module", "Auth"),
      item("m3", "module", "Auth"),
      item("m0", "module", "Éclair"),
      item("m9", "module", "Éclair"),
    ].sort(compareSiblings);
    expect(sorted.map((s) => s.id)).toEqual(["m1", "m3", "m2", "m0", "m9", "g1", "f1", "f2"]);
  });
  it("compares by code point, not locale", () => {
    expect(codePointCompare("Z", "a")).toBe(-1);
    expect(codePointCompare("a", "ab")).toBe(-1);
    expect(codePointCompare("\u{1F600}", "～")).toBe(1);
  });
});

describe("viewport", () => {
  it("fits at a readable zoom and never shrinks a large tree below 0.85", () => {
    const small = fitViewport(
      { x: 0, y: 0, width: 600, height: 300 },
      { width: 1200, height: 800 },
    );
    expect(small.zoom).toBe(1);
    const large = fitViewport(
      { x: 0, y: 0, width: 3000, height: 4000 },
      { width: 1200, height: 800 },
    );
    expect(large.zoom).toBe(0.85);
    expect(large.x).toBe(24);
    expect(large.y).toBe(24);
  });
  it("keeps a node on the same screen spot when a relayout moves it", () => {
    const view = { x: 10, y: 20, zoom: 0.9 };
    const next = compensate(view, { x: 304, y: 100 }, { x: 304, y: 160 });
    const screen = (v: typeof view, p: { x: number; y: number }) => ({
      x: v.x + p.x * v.zoom,
      y: v.y + p.y * v.zoom,
    });
    expect(screen(next, { x: 304, y: 160 })).toEqual(screen(view, { x: 304, y: 100 }));
  });
});

export type { TreeLayout };

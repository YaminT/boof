import { describe, expect, it } from "vitest";
import { MAX_DEPTH, MAX_NODES, capCheck, materialize } from "./usePainterTree.js";

const kids = (n: number, prefix: string) => Array.from({ length: n }, (_, i) => `${prefix}${i}`);

describe("materialize", () => {
  it("shows only the root's children until something is expanded", () => {
    const children = new Map([
      ["root", ["a", "b"]],
      ["a", ["a1"]],
    ]);
    const m = materialize("root", children, new Set());
    expect(m.order).toEqual(["root", "a", "b"]);
    expect(m.depthOf.get("a")).toBe(1);
  });

  it("opens one level per expansion in preorder and remembers descendant preferences", () => {
    const children = new Map([
      ["root", ["a", "b"]],
      ["a", ["a1", "a2"]],
      ["a1", ["x"]],
    ]);
    const open = materialize("root", children, new Set(["a", "a1"]));
    expect(open.order).toEqual(["root", "a", "a1", "x", "a2", "b"]);
    // Collapsing a keeps the preference for a1: re-expanding a restores a1's children.
    const closed = materialize("root", children, new Set(["a1"]));
    expect(closed.order).toEqual(["root", "a", "b"]);
    expect(materialize("root", children, new Set(["a", "a1"])).order).toEqual(open.order);
  });

  it("marks expanded ids whose children are not read yet as pending", () => {
    const m = materialize("root", new Map([["root", ["a"]]]), new Set(["a"]));
    expect([...m.pending]).toEqual(["a"]);
  });

  it("refuses an expansion that would pass 64 nodes, whole", () => {
    // root + 12 + 12*4 = 61 nodes, plus a later 12-child branch.
    const children = new Map<string, string[]>([["root", kids(12, "m")]]);
    for (let i = 0; i < 12; i++) children.set(`m${i}`, kids(i < 11 ? 4 : 12, `c${i}_`));
    const expanded = new Set(Array.from({ length: 11 }, (_, i) => `m${i}`));
    const fits = materialize("root", children, expanded);
    expect(fits.order).toHaveLength(1 + 12 + 44);
    const refused = materialize("root", children, new Set([...expanded, "m11"]));
    // 57 + 12 = 69 > 64: m11 stays closed and nothing partial appears.
    expect(refused.skipped.has("m11")).toBe(true);
    expect(refused.order).toHaveLength(57);
  });

  it("accepts exactly 64 and refuses 65", () => {
    expect(capCheck(53, 2, 11)).toEqual({ ok: true });
    expect(capCheck(53, 2, 12)).toEqual({ ok: false, reason: "nodes" });
    expect(MAX_NODES).toBe(64);
    const children = new Map<string, string[]>([["root", kids(12, "m")]]);
    for (let i = 0; i < 12; i++) children.set(`m${i}`, kids(4, `c${i}_`));
    // 1 + 12 + 4*12 = 61 with all expanded: fine; one more branch of 4 would be 65.
    expect(materialize("root", children, new Set(kids(12, "m"))).order).toHaveLength(61);
    children.set("m0", kids(7, "c0_"));
    expect(materialize("root", children, new Set(kids(12, "m"))).order).toHaveLength(64);
    children.set("m0", kids(8, "c0_"));
    const over = materialize("root", children, new Set(kids(12, "m")));
    expect(over.order.length).toBeLessThanOrEqual(64);
    expect(over.skipped.size).toBeGreaterThan(0);
  });

  it("refuses an expansion deeper than 6 below the root", () => {
    const children = new Map<string, string[]>();
    for (let i = 0; i <= MAX_DEPTH + 1; i++)
      children.set(i === 0 ? "root" : `n${i}`, [`n${i + 1}`]);
    const all = new Set(Array.from({ length: MAX_DEPTH + 2 }, (_, i) => `n${i + 1}`));
    const m = materialize("root", children, all);
    expect(Math.max(...m.depthOf.values())).toBe(MAX_DEPTH);
    expect(m.skipped.has(`n${MAX_DEPTH}`)).toBe(true);
    expect(capCheck(7, MAX_DEPTH + 1, 1)).toEqual({ ok: false, reason: "depth" });
  });
});

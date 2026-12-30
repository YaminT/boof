import { describe, expect, it } from "vitest";
import {
  layoutModules,
  MODULE_H,
  MODULE_W,
  RANK_SEP,
  NODE_SEP,
  type LayoutNode,
} from "./module-layout.js";

const mod = (id: string): LayoutNode => ({ id, kind: "module" });
const shop = ["auth", "cart", "catalog", "checkout", "notifications", "payments"].map(mod);
const edges = [
  ["checkout", "cart"],
  ["checkout", "payments"],
  ["checkout", "auth"],
  ["checkout", "notifications"],
  ["cart", "catalog"],
  ["payments", "auth"],
  ["notifications", "auth"],
].map(([fromId, toId]) => ({ id: `${fromId}->${toId}`, fromId, toId }));

describe("module layout", () => {
  it("is deterministic regardless of input order", () => {
    const a = layoutModules(shop, edges).positions;
    const b = layoutModules([...shop].reverse(), [...edges].reverse()).positions;
    expect([...a]).toEqual(
      [...b]
        .sort(([x], [y]) => x.localeCompare(y))
        .map(([k, v]) => [k, v])
        .sort(),
    );
    expect(Object.fromEntries(a)).toEqual(Object.fromEntries(b));
  });

  it("places every dependency's source left of its destination with the rank separation", () => {
    const at = layoutModules(shop, edges).positions;
    for (const edge of edges)
      expect(at.get(edge.fromId)!.x + MODULE_W + RANK_SEP).toBeLessThanOrEqual(
        at.get(edge.toId)!.x,
      );
  });

  it("never overlaps cards and keeps at least the sibling separation", () => {
    const at = layoutModules(shop, edges).positions;
    const ids = [...at.keys()];
    for (const [i, first] of ids.entries())
      for (const second of ids.slice(i + 1)) {
        const a = at.get(first)!;
        const b = at.get(second)!;
        const apartX = Math.abs(a.x - b.x) >= MODULE_W + RANK_SEP - 1;
        const apartY = Math.abs(a.y - b.y) >= MODULE_H + NODE_SEP - 1;
        expect(apartX || apartY).toBe(true);
      }
  });

  it("packs disconnected components into compact rows instead of one tall column", () => {
    const loose = Array.from({ length: 12 }, (_, i) => mod(`m${String(i).padStart(2, "0")}`));
    const at = layoutModules(loose, []).positions;
    const bottom = Math.max(...[...at.values()].map((p) => p.y + MODULE_H));
    const right = Math.max(...[...at.values()].map((p) => p.x + MODULE_W));
    expect(bottom).toBeLessThanOrEqual(3 * MODULE_H + 2 * 40);
    expect(right).toBeLessThanOrEqual(1100);
    expect(at.get("m00")).toEqual({ x: 0, y: 0 });
  });

  it("keeps an owner-placed position and tolerates a cycle", () => {
    const cyc = [
      { id: "a->b", fromId: "a", toId: "b" },
      { id: "b->a", fromId: "b", toId: "a" },
    ];
    const at = layoutModules([mod("a"), mod("b")], cyc, new Map([["a", { x: 5, y: 7 }]])).positions;
    expect(at.get("a")).toEqual({ x: 5, y: 7 });
    expect(at.get("b")).toBeDefined();
  });
});

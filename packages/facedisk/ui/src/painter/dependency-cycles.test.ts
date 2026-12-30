import { describe, expect, it } from "vitest";
import { dependencyCycles } from "./dependency-cycles.js";

describe("dependency cycles", () => {
  it("finds the complete three-node SCC and a separate reciprocal pair in stable order", () => {
    const ids = ["a", "b", "c", "d", "e", "f"];
    const rows = [
      ["c", "a"],
      ["a", "b"],
      ["b", "c"],
      ["c", "d"],
      ["d", "e"],
      ["e", "d"],
      ["e", "f"],
    ].map(([fromId, toId]) => ({ fromId: fromId!, toId: toId! }));
    expect(dependencyCycles(ids, rows)).toEqual([
      ["a", "b", "c"],
      ["d", "e"],
    ]);
    expect(dependencyCycles(ids, [...rows].reverse())).toEqual([
      ["a", "b", "c"],
      ["d", "e"],
    ]);
  });
  it("does not report internal diagonals or acyclic paths as cycles", () => {
    expect(
      dependencyCycles(
        ["a", "b", "c"],
        [
          { fromId: "a", toId: "a" },
          { fromId: "a", toId: "b" },
          { fromId: "b", toId: "c" },
        ],
      ),
    ).toEqual([]);
  });
});

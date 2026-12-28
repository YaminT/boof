import { describe, expect, it } from "vitest";
import { visibleHierarchy } from "./PainterPage.js";

const projection = {
  nodes: [
    { id: "pkg", label: "pkg", kind: "package" },
    { id: "src", parent: "pkg", label: "src", kind: "module" },
    { id: "z.ts", parent: "src", label: "z.ts", kind: "file" },
    { id: "a.ts", parent: "src", label: "a.ts", kind: "file" },
    { id: "other.ts", parent: "pkg", label: "other.ts", kind: "file" },
  ],
  bundles: [
    {
      id: "z-a",
      fromId: "z.ts",
      toId: "a.ts",
      relationIds: ["r-z-a"],
      relationCount: 1,
      operationCount: 0,
      siteCount: 1,
      channelCounts: { import: 1 },
    },
    {
      id: "other-z",
      fromId: "other.ts",
      toId: "z.ts",
      relationIds: ["r-other-z"],
      relationCount: 1,
      operationCount: 0,
      siteCount: 1,
      channelCounts: { import: 1 },
    },
  ],
} as const;

describe("Painter one-level hierarchy", () => {
  it("collapses descendants into their visible group and sorts children deterministically", () => {
    const collapsed = visibleHierarchy(projection, new Set());
    expect(collapsed.nodes.map((node) => node.id)).toEqual(["pkg"]);
    expect(collapsed.groups.map((node) => node.id)).toEqual(["pkg", "src"]);
    expect(collapsed.bundles).toEqual([]);

    const packageOpen = visibleHierarchy(projection, new Set(["pkg"]));
    expect(packageOpen.nodes.map((node) => node.id)).toEqual(["other.ts", "pkg", "src"]);
    expect(packageOpen.bundles).toHaveLength(1);
    expect(packageOpen.bundles[0]).toMatchObject({ fromId: "other.ts", toId: "src" });

    const nestedOpen = visibleHierarchy(projection, new Set(["pkg", "src"]));
    expect(nestedOpen.nodes.map((node) => node.id)).toEqual([
      "a.ts",
      "other.ts",
      "pkg",
      "src",
      "z.ts",
    ]);
    expect(nestedOpen.bundles.map((bundle) => bundle.id)).toEqual(["other.ts->z.ts", "z.ts->a.ts"]);
  });
});

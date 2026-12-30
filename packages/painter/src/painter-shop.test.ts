import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { paintDirectory } from "./engine.js";
import type { NodeFact, ScanPolicy } from "./contracts.js";

const sample = fileURLToPath(new URL("../../../examples/painter-shop", import.meta.url));
const policy: ScanPolicy = {
  maxFiles: 1000,
  maxBytes: 16 * 1024 * 1024,
  maxFileBytes: 1024 * 1024,
  maxDepth: 32,
  maxTimeMs: 60_000,
  includeExtensions: [".ts"],
  excludedPrefixes: [],
};

describe("Painter Shop sample", () => {
  let dir = "";
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it("yields 32 files and exactly the seven documented cross-module import pairs", async () => {
    dir = await mkdtemp(join(tmpdir(), "painter-shop-"));
    await cp(sample, dir, { recursive: true });
    const { graph } = await paintDirectory(dir, { policy, signal: new AbortController().signal });
    const pathOf = (n: NodeFact | undefined) =>
      n?.evidence.length ? graph.evidence.find((e) => e.id === n.evidence[0])?.path : undefined;
    const files = graph.nodes.filter((n) => n.kind === "file" && pathOf(n)?.endsWith(".ts"));
    expect(files).toHaveLength(32);
    const byId = new Map(files.map((n) => [n.id, pathOf(n)!]));
    const nodes = new Map(graph.nodes.map((n) => [n.id, n]));
    const moduleOf = (path: string) => path.split("/")[1]!;
    const pairs = new Set<string>();
    for (const r of graph.relations) {
      if (r.kind !== "import") continue;
      // Import relations connect symbol nodes; roll each up to its owning file.
      const from = byId.get(r.from) ?? byId.get(nodes.get(r.from)?.parent ?? ("" as never));
      const to = byId.get(r.to) ?? byId.get(nodes.get(r.to)?.parent ?? ("" as never));
      if (from && to && moduleOf(from) !== moduleOf(to))
        pairs.add(`${moduleOf(from)}->${moduleOf(to)}`);
    }
    expect([...pairs].sort()).toEqual(
      [
        "cart->catalog",
        "checkout->auth",
        "checkout->cart",
        "checkout->notifications",
        "checkout->payments",
        "notifications->auth",
        "payments->auth",
      ].sort(),
    );
  });
});

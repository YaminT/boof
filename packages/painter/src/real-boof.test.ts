import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { paintDirectory } from "./engine.js";
import { searchGraph } from "./queries/answers.js";
import type { NodeFact, ScanPolicy } from "./contracts.js";

const realTree = process.env.BOOF_PAINTER_REAL_TREE;
const policy: ScanPolicy = {
  maxFiles: 25_000,
  maxBytes: 128 * 1024 * 1024,
  maxFileBytes: 2 * 1024 * 1024,
  maxDepth: 64,
  maxTimeMs: 60_000,
  includeExtensions: [".js", ".jsx", ".mjs", ".cjs", ".ts", ".tsx", ".mts", ".cts"],
  excludedPrefixes: [],
};

const skipped = !realTree || !existsSync(realTree);
describe.skipIf(skipped)("real Boof checkout analysis", () => {
  it("maps the checked-in workspaces, services, candidates, and tasks.diff proof", async () => {
    const result = await paintDirectory(realTree!, {
      policy,
      signal: new AbortController().signal,
    });
    const graph = result.graph;
    const pathOf = (node: NodeFact | undefined) =>
      node?.evidence.length
        ? graph.evidence.find((item) => item.id === node.evidence[0])?.path
        : undefined;
    const files = new Map(
      graph.nodes.filter((node) => node.kind === "file").map((node) => [pathOf(node), node]),
    );
    const packages = graph.nodes.filter((node) => node.kind === "package");
    expect(packages.map((node) => node.packageKey).sort()).toEqual(
      [
        "@boof/desktop@packages/desktop",
        "@boof/facedisk@packages/facedisk",
        "@boof/gateway@packages/gateway",
        "@boof/heart-server@packages/heart-server",
        "@boof/heart@packages/heart",
        "@boof/owlish@packages/owlish",
        "@boof/runner@packages/runner",
        "@boof/boof@bin",
      ].sort(),
    );
    const dependencies = graph.relations.filter(
      (relation) => relation.kind === "package-dependency",
    );
    expect(dependencies).toHaveLength(18);

    const servicePaths = graph.nodes
      .filter((node) => node.kind === "file" && node.codeRole === "service" && node.role !== "test")
      .map(pathOf)
      .filter((path) => path?.startsWith("packages/heart-server/src/api/services/"))
      .sort();
    expect(servicePaths).toEqual([
      "packages/heart-server/src/api/services/doctor.ts",
      "packages/heart-server/src/api/services/model-details.ts",
      "packages/heart-server/src/api/services/plan-service.ts",
      "packages/heart-server/src/api/services/service.ts",
    ]);

    const byPath = (path: string) => files.get(path)!;
    const has = (from: string, to: string, kind: string, specifier: string) =>
      graph.relations.some((relation) => {
        const target = graph.nodes.find((node) => node.id === relation.to);
        return (
          relation.from === byPath(from)?.id &&
          pathOf(target) === to &&
          relation.kind === kind &&
          relation.operationKey.startsWith(specifier)
        );
      });
    expect(
      has(
        "packages/heart-server/src/api/services/service.ts",
        "packages/heart-server/src/api/services/doctor.ts",
        "import",
        "./doctor.js",
      ),
    ).toBe(true);
    expect(
      has(
        "packages/heart-server/src/api/services/service.ts",
        "packages/heart-server/src/api/services/plan-service.ts",
        "import",
        "./plan-service.js",
      ),
    ).toBe(true);
    expect(
      has(
        "packages/heart-server/src/api/services/plan-service.ts",
        "packages/heart-server/src/api/services/service.ts",
        "import-type",
        "./service.js",
      ),
    ).toBe(true);

    const serviceFile = byPath("packages/heart-server/src/api/services/service.ts");
    expect(
      searchGraph(graph, { term: "packages/heart-server/src/api/services/service.ts" }).items.map(
        (item) => item.nodeId,
      ),
    ).toContain(serviceFile?.id);

    const ui = byPath("packages/facedisk/ui/src/components/ChangesPanel.tsx");
    const receiver = byPath("packages/heart-server/src/api/services/service.ts");
    const diff = graph.relations.find(
      (relation) =>
        relation.from === ui?.id &&
        relation.to === receiver?.id &&
        relation.kind === "http" &&
        relation.operationKey.includes("tasks.diff"),
    );
    expect(diff).toBeDefined();
    const proof = diff!.evidence.map((id) => graph.evidence.find((item) => item.id === id)!);
    expect(proof.map((item) => item.path)).toEqual(
      expect.arrayContaining([
        "packages/facedisk/ui/src/components/ChangesPanel.tsx",
        "packages/facedisk/ui/src/api.ts",
        "packages/heart-server/src/api/ops/tasks.ts",
        "packages/heart-server/src/api/services/service.ts",
      ]),
    );
    expect(proof.map((item) => item.rule)).toEqual(
      expect.arrayContaining([
        "http:ui-caller",
        "http:client-member",
        "http:route",
        "http:service-receiver",
      ]),
    );
    expect(diff!.contract).toMatchObject({ scope: { state: "known", value: "tasks:read" } });
    expect(graph.evidence.every((item) => item.path && !item.path.startsWith("/"))).toBe(true);
    expect(new Set(graph.evidence.map((item) => item.id)).size).toBe(graph.evidence.length);
  }, 120_000);

  it("matches clean digests after seeded random edits on a disposable real-tree copy", async () => {
    const scratch = await mkdtemp(join(tmpdir(), "painter-real-incremental-"));
    const root = join(scratch, "boof");
    try {
      await cp(realTree!, root, { recursive: true });
      const path = join(root, "packages/heart-server/src/api/services/service.ts");
      const original = await readFile(path);
      let seed = 0x4f1bbcdc;
      const next = () => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return seed;
      };
      let incremental = await paintDirectory(root, {
        policy,
        signal: new AbortController().signal,
      });
      for (let round = 0; round < 4; round += 1) {
        await writeFile(
          path,
          Buffer.concat([original, Buffer.from(`\n// seeded real edit ${next()}\n`)]),
        );
        const updated = await paintDirectory(root, {
          policy,
          signal: new AbortController().signal,
          previousFacts: incremental.facts,
        });
        const full = await paintDirectory(root, {
          policy,
          signal: new AbortController().signal,
        });
        expect(updated.digest).toBe(full.digest);
        expect(updated.graph).toEqual(full.graph);
        expect(JSON.stringify(updated.graph)).toBe(JSON.stringify(full.graph));
        incremental = updated;
      }
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  }, 240_000);

  it("matches a clean real-copy rebuild across file and resolution changes", async () => {
    const scratch = await mkdtemp(join(tmpdir(), "painter-real-mutations-"));
    const root = join(scratch, "boof");
    const fixture = join(root, "packages/painter-incremental-fixture");
    try {
      await cp(realTree!, root, { recursive: true });
      await mkdir(join(fixture, "src"), { recursive: true });
      await writeFile(
        join(fixture, "package.json"),
        JSON.stringify({ name: "incremental-fixture" }),
      );
      await writeFile(
        join(fixture, "tsconfig.json"),
        JSON.stringify({ compilerOptions: { paths: { "@/*": ["src/*"] } } }),
      );
      await writeFile(
        join(fixture, "src/a.ts"),
        'import { value } from "@/b"; export const a = value;',
      );
      await writeFile(join(fixture, "src/b.ts"), "export const value = 1;");
      const scan = (previousFacts?: Parameters<typeof paintDirectory>[1]["previousFacts"]) =>
        paintDirectory(root, {
          policy,
          signal: new AbortController().signal,
          ...(previousFacts ? { previousFacts } : {}),
        });
      let incremental = await scan();
      await writeFile(
        join(fixture, "src/a.ts"),
        'import { value } from "@/c"; export const a = value + 1;',
      );
      await writeFile(join(fixture, "src/c.ts"), "export const value = 2;");
      await rename(join(fixture, "src/b.ts"), join(fixture, "src/renamed.ts"));
      await writeFile(
        join(fixture, "package.json"),
        JSON.stringify({ name: "incremental-fixture-renamed", exports: { "./*": "./src/*.js" } }),
      );
      await writeFile(
        join(fixture, "tsconfig.json"),
        JSON.stringify({ compilerOptions: { paths: { "@/*": ["src/*"] }, baseUrl: "." } }),
      );
      const updated = await scan(incremental.facts);
      const full = await scan();
      expect(updated.digest).toBe(full.digest);
      expect(updated.graph).toEqual(full.graph);
      expect(JSON.stringify(updated.graph)).toBe(JSON.stringify(full.graph));
      incremental = updated;
      await writeFile(join(fixture, "src/c.ts"), new Uint8Array([0xff, 0xfe]));
      await expect(scan(incremental.facts)).rejects.toThrow();
      await expect(scan()).rejects.toThrow();
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  }, 240_000);
});

if (skipped)
  console.info("Skipping real Boof analysis: set BOOF_PAINTER_REAL_TREE to the checkout path.");

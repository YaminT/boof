import { writeFile } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import { paint } from "../src/engine.js";
import { canonicalDigest } from "../src/canonical.js";
import { createF11Fixture, graphImportRelations, scoreLabeledRelations } from "../src/bench/f11.js";
import { buildProjection, resolveConnectionDetail } from "../src/queries/index.js";

const args = process.argv.slice(2);
const value = (name: string, fallback: number) => {
  const index = args.indexOf(name);
  if (index < 0) return fallback;
  const parsed = Number(args[index + 1]);
  if (!Number.isInteger(parsed) || parsed < 1) throw new Error(`Invalid ${name}`);
  return parsed;
};
const runs = value("--runs", 20);
const files = value("--files", 10_000);
const boundaries = value("--boundaries", 100);
const relationsPerFile = value("--relations-per-file", 5);
const outputAt = args.indexOf("--out");
const fixture = createF11Fixture({ files, boundaries, relationsPerFile });
const policy = {
  maxFiles: Math.max(files + 10, 20_000),
  maxBytes: 128 * 1024 * 1024,
  maxFileBytes: 1024 * 1024,
  maxDepth: 48,
  maxTimeMs: 60_000,
  includeExtensions: [".ts", ".tsx", ".js", ".jsx", ".json"],
  excludedPrefixes: [],
};
const scan = (previousFacts?: Parameters<typeof paint>[1]["previousFacts"]) =>
  paint(fixture.source, {
    policy,
    signal: new AbortController().signal,
    ...(previousFacts ? { previousFacts } : {}),
  });
const times: Record<string, number[]> = {
  cold: [],
  warm: [],
  noop: [],
  ordinarySaveAndProjection: [],
  burstSaveAndProjection: [],
};
let cacheHits = 0;
let cacheLookups = 0;
let scanBytes = 0;
let outputBytes = 0;
let stableNoopBytes = true;
let accuracy: ReturnType<typeof scoreLabeledRelations> = [];
const startRss = process.memoryUsage().rss;
const baseline = await scan();
const baselineBytes = Buffer.from(JSON.stringify(baseline.graph));
accuracy = scoreLabeledRelations(graphImportRelations(baseline.graph), fixture.labels);
scanBytes = [...fixture.files.values()].reduce((total, item) => total + item.byteLength, 0);
outputBytes = baselineBytes.byteLength;
const cacheEntries = Object.keys(baseline.facts.entries).length;
const root = baseline.graph.nodes.find((node) => node.kind === "project");
if (!root) throw new Error("Synthetic graph is missing its project node");
const overview = buildProjection(baseline.graph, { scopeId: root.id, mode: "systems" });
const overviewBytes = Buffer.byteLength(JSON.stringify(overview));
const detail = overview.bundles[0]
  ? resolveConnectionDetail(baseline.graph, overview, overview.bundles[0].id, { pageSize: 50 })
  : undefined;
const detailBytes = detail ? Buffer.byteLength(JSON.stringify(detail)) : 0;

for (let i = 0; i < runs; i++) {
  const coldStart = performance.now();
  const cold = await scan();
  times.cold.push(performance.now() - coldStart);

  const warmStart = performance.now();
  const warm = await scan(baseline.facts);
  times.warm.push(performance.now() - warmStart);
  cacheHits += Object.keys(warm.facts.entries).length;
  cacheLookups += cacheEntries;

  const noopStart = performance.now();
  const noop = await scan(warm.facts);
  times.noop.push(performance.now() - noopStart);
  stableNoopBytes &&= canonicalDigest(noop.graph) === canonicalDigest(warm.graph);
  stableNoopBytes &&= Buffer.from(JSON.stringify(noop.graph)).equals(
    Buffer.from(JSON.stringify(warm.graph)),
  );
  if (canonicalDigest(cold.graph) !== canonicalDigest(baseline.graph))
    throw new Error("Synthetic clean generation changed graph bytes");

  const path = [...fixture.files.keys()][0]!;
  const original = fixture.files.get(path)!;
  fixture.files.set(path, new TextEncoder().encode(`export const item0 = ${i + 1};\n`));
  const ordinaryStart = performance.now();
  const ordinary = await scan(baseline.facts);
  const ordinaryRoot = ordinary.graph.nodes.find((node) => node.kind === "project");
  if (!ordinaryRoot) throw new Error("Ordinary-save graph is missing its project node");
  buildProjection(ordinary.graph, { scopeId: ordinaryRoot.id, mode: "systems" });
  times.ordinarySaveAndProjection.push(performance.now() - ordinaryStart);
  fixture.files.set(path, original);

  const burstPaths = [...fixture.files.keys()].slice(0, Math.min(100, files));
  const burstOriginals = burstPaths.map(
    (burstPath) => [burstPath, fixture.files.get(burstPath)!] as const,
  );
  for (const [index, burstPath] of burstPaths.entries())
    fixture.files.set(
      burstPath,
      new TextEncoder().encode(`export const burst${index} = ${i + 1};\n`),
    );
  const burstStart = performance.now();
  const burst = await scan(baseline.facts);
  const burstRoot = burst.graph.nodes.find((node) => node.kind === "project");
  if (!burstRoot) throw new Error("Burst-save graph is missing its project node");
  buildProjection(burst.graph, { scopeId: burstRoot.id, mode: "systems" });
  times.burstSaveAndProjection.push(performance.now() - burstStart);
  for (const [burstPath, bytes] of burstOriginals) fixture.files.set(burstPath, bytes);
}
const sorted = (samples: number[]) => [...samples].sort((a, b) => a - b);
const percentile = (samples: number[], p: number) =>
  sorted(samples)[Math.ceil(samples.length * p) - 1] ?? 0;
const report = {
  format: "painter-synthetic-benchmark-v1",
  fixture: {
    label: "F11 synthetic",
    files,
    boundaries,
    relations: fixture.labels.length,
    scanBytes,
  },
  hardware: {
    platform: process.platform,
    arch: process.arch,
    cpuCount: process.availableParallelism?.() ?? 1,
    cpuModel: "not captured by portable Node API",
    node: process.version,
    bunLockfilePinned: true,
  },
  runsPerCase: runs,
  cases: Object.fromEntries(
    Object.entries(times).map(([name, samples]) => [
      name,
      {
        p50Ms: percentile(samples, 0.5),
        p95Ms: percentile(samples, 0.95),
        samplesMs: samples.map((sample) => Math.round(sample * 100) / 100),
      },
    ]),
  ),
  memory: {
    startRssBytes: startRss,
    endRssBytes: process.memoryUsage().rss,
    endHeapUsedBytes: process.memoryUsage().heapUsed,
    endExternalBytes: process.memoryUsage().external,
    peakRssBytes: process.resourceUsage().maxRSS * 1024,
    limitation:
      "Process-wide RSS high-water mark; worker-only JS heap and external-buffer peak are unavailable in this in-process harness.",
  },
  bytes: {
    scannedPerRun: scanBytes,
    serializedWholeGraph: outputBytes,
    firstOverviewPage: overviewBytes,
    firstConnectionDetailPage: detailBytes,
  },
  cache: {
    hits: cacheHits,
    lookups: cacheLookups,
    hitRate: cacheLookups ? cacheHits / cacheLookups : 0,
  },
  correctness: {
    cleanAndIncrementalBytesEqual: stableNoopBytes,
    labeledRelationAccuracy: accuracy,
  },
  unavailable: [
    "UI main-thread stall",
    "first readable canvas",
    "browser-rendered save-to-visible-update (save benchmarks include projection generation only)",
    "worker-only memory",
    "real repository predictions",
  ],
};
const json = `${JSON.stringify(report, null, 2)}\n`;
if (outputAt >= 0) await writeFile(args[outputAt + 1]!, json, { flag: "wx" });
process.stdout.write(json);

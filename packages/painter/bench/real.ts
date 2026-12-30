import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { clearSyntaxFactsCache, paintDirectory } from "../src/engine.js";
import { canonicalDigest } from "../src/canonical.js";
import type { ScanPolicy } from "../src/contracts.js";
import { PainterService } from "../../heart-server/src/painter/service.js";

const source = process.env.BOOF_PAINTER_REAL_TREE;
if (!source) throw new Error("Set BOOF_PAINTER_REAL_TREE to the Boof checkout path");
const serviceOnly = process.env.BOOF_PAINTER_SERVICE_ONLY === "1";
const configuredRuns = Number(process.env.BOOF_PAINTER_BENCH_RUNS ?? 20);
if (!Number.isSafeInteger(configuredRuns) || configuredRuns < 1 || configuredRuns > 100)
  throw new Error("BOOF_PAINTER_BENCH_RUNS must be an integer from 1 to 100");
const runs = configuredRuns;
const scratch = await mkdtemp(join(tmpdir(), "painter-real-bench-"));
const root = join(scratch, "boof");
await cp(source, root, { recursive: true });
const policy: ScanPolicy = {
  maxFiles: 25_000,
  maxBytes: 128 * 1024 * 1024,
  maxFileBytes: 2 * 1024 * 1024,
  maxDepth: 64,
  maxTimeMs: 60_000,
  includeExtensions: [".js", ".jsx", ".mjs", ".cjs", ".ts", ".tsx", ".mts", ".cts"],
  excludedPrefixes: [],
};
const scan = (
  previousFacts?: Parameters<typeof paintDirectory>[1]["previousFacts"],
  stageTimings?: Record<string, number>,
) =>
  paintDirectory(root, {
    policy,
    signal: new AbortController().signal,
    ...(previousFacts ? { previousFacts } : {}),
    ...(stageTimings ? { stageTimings } : {}),
  });
const samples = {
  cold: [] as number[],
  noop: [] as number[],
  oneFileEdit: [] as number[],
  burst100: [] as number[],
};
const stageSamples: Record<string, Record<string, number[]>> = Object.fromEntries(
  Object.keys(samples).map((name) => [name, {}]),
);
const correctness = { coldStable: true, noopStable: true, editChanged: true };
let coldPaintEventLoopDelayMaxMs = 0;
const serviceSamples = {
  cold: [] as number[],
  noop: [] as number[],
  oneFileEdit: [] as number[],
  burst100: [] as number[],
};
const serviceStageSamples: Record<string, Record<string, number[]>> = Object.fromEntries(
  Object.keys(serviceSamples).map((name) => [name, {}]),
);
const serviceLoopDelay = monitorEventLoopDelay({ resolution: 10 });
const recordServiceStages = (name: keyof typeof serviceSamples, service: PainterService) => {
  for (const [stage, value] of Object.entries(service.lastPaintStages))
    (serviceStageSamples[name]![stage] ??= []).push(value);
};
const cold = async () => {
  clearSyntaxFactsCache();
  const loopDelay = monitorEventLoopDelay({ resolution: 10 });
  loopDelay.enable();
  const start = performance.now();
  const stages: Record<string, number> = {};
  const result = await scan(undefined, stages);
  await new Promise((resolve) => setTimeout(resolve, 20));
  loopDelay.disable();
  coldPaintEventLoopDelayMaxMs = Math.max(coldPaintEventLoopDelayMaxMs, loopDelay.max / 1e6);
  samples.cold.push(performance.now() - start);
  for (const [name, value] of Object.entries(stages)) (stageSamples.cold[name] ??= []).push(value);
  if (baselineDigest && canonicalDigest(result.graph) !== baselineDigest)
    correctness.coldStable = false;
  return result;
};
let baselineDigest = "";
let baseline = await cold();
baselineDigest = canonicalDigest(baseline.graph);
if (!serviceOnly) for (let run = 1; run < runs; run++) await cold();
if (!serviceOnly) {
  for (let run = 0; run < runs; run++) {
    const start = performance.now();
    const stages: Record<string, number> = {};
    const next = await scan(baseline.facts, stages);
    samples.noop.push(performance.now() - start);
    for (const [name, value] of Object.entries(stages))
      (stageSamples.noop[name] ??= []).push(value);
    if (canonicalDigest(next.graph) !== baselineDigest) correctness.noopStable = false;
    baseline = next;
  }
}
const editPath = join(root, "packages/heart-server/src/api/services/service.ts");
const original = await readFile(editPath);
try {
  if (!serviceOnly) {
    for (let run = 0; run < runs; run++) {
      await writeFile(editPath, Buffer.concat([original, Buffer.from(`\n// bench edit ${run}\n`)]));
      const start = performance.now();
      const stages: Record<string, number> = {};
      const changed = await scan(baseline.facts, stages);
      samples.oneFileEdit.push(performance.now() - start);
      for (const [name, value] of Object.entries(stages))
        (stageSamples.oneFileEdit[name] ??= []).push(value);
      if (canonicalDigest(changed.graph) === baselineDigest) correctness.editChanged = false;
      await writeFile(editPath, original);
    }
    const burst = await Promise.all(
      Object.keys(baseline.facts.entries)
        .slice(0, 100)
        .map(async (path) => ({ path: join(root, path), bytes: await readFile(join(root, path)) })),
    );
    for (let run = 0; run < runs; run++) {
      await Promise.all(
        burst.map(({ path, bytes }) =>
          writeFile(path, Buffer.concat([bytes, Buffer.from(`\n// bench burst ${run}\n`)])),
        ),
      );
      const start = performance.now();
      const stages: Record<string, number> = {};
      const changed = await scan(baseline.facts, stages);
      samples.burst100.push(performance.now() - start);
      for (const [name, value] of Object.entries(stages))
        (stageSamples.burst100[name] ??= []).push(value);
      if (canonicalDigest(changed.graph) === baselineDigest) correctness.editChanged = false;
      await Promise.all(burst.map(({ path, bytes }) => writeFile(path, bytes)));
    }
  }
  // The UI's `painter.run` operation reaches this same service method with action paint/check.
  // Keep the measurements in-process so the bounded capture/result caches match the server.
  let service = new PainterService(join(scratch, "service-data"));
  serviceLoopDelay.enable();
  const serviceCheck = () =>
    service.run(
      "fix9-bench",
      root,
      1,
      "owner_fix9",
      { action: "paint", mode: "check" },
      undefined,
      async () => true,
    );
  for (let run = 0; run < runs; run++) {
    service.close();
    service = new PainterService(join(scratch, "service-data"));
    clearSyntaxFactsCache();
    const start = performance.now();
    await serviceCheck();
    serviceSamples.cold.push(performance.now() - start);
    recordServiceStages("cold", service);
  }
  for (let run = 0; run < runs; run++) {
    const start = performance.now();
    await serviceCheck();
    serviceSamples.noop.push(performance.now() - start);
    recordServiceStages("noop", service);
  }
  for (let run = 0; run < runs; run++) {
    await writeFile(editPath, Buffer.concat([original, Buffer.from(`\n// service edit ${run}\n`)]));
    const start = performance.now();
    await serviceCheck();
    serviceSamples.oneFileEdit.push(performance.now() - start);
    recordServiceStages("oneFileEdit", service);
    await writeFile(editPath, original);
  }
  const serviceBurst = await Promise.all(
    Object.keys(baseline.facts.entries)
      .slice(0, 100)
      .map(async (path) => ({ path: join(root, path), bytes: await readFile(join(root, path)) })),
  );
  for (let run = 0; run < runs; run++) {
    await Promise.all(
      serviceBurst.map(({ path, bytes }) =>
        writeFile(path, Buffer.concat([bytes, Buffer.from(`\n// service burst ${run}\n`)])),
      ),
    );
    const start = performance.now();
    await serviceCheck();
    serviceSamples.burst100.push(performance.now() - start);
    recordServiceStages("burst100", service);
    await Promise.all(serviceBurst.map(({ path, bytes }) => writeFile(path, bytes)));
  }
  service.close();
  await new Promise((resolve) => setTimeout(resolve, 20));
  serviceLoopDelay.disable();
} finally {
  await writeFile(editPath, original);
  await rm(scratch, { recursive: true, force: true });
}
const percentile = (values: number[], p: number) =>
  [...values].sort((a, b) => a - b)[Math.ceil(values.length * p) - 1] ?? 0;
process.stdout.write(
  `${JSON.stringify(
    {
      cases: Object.fromEntries(
        Object.entries(samples).map(([name, values]) => [
          name,
          { p50Ms: percentile(values, 0.5), p95Ms: percentile(values, 0.95), samplesMs: values },
        ]),
      ),
      correctness,
      coldPaintEventLoopDelayMaxMs,
      servicePaintEventLoopDelay: {
        maxMs: serviceLoopDelay.max / 1e6,
        p99Ms: serviceLoopDelay.percentile(99) / 1e6,
      },
      serviceCases: Object.fromEntries(
        Object.entries(serviceSamples).map(([name, values]) => [
          name,
          { p50Ms: percentile(values, 0.5), p95Ms: percentile(values, 0.95), samplesMs: values },
        ]),
      ),
      stageMediansMs: Object.fromEntries(
        Object.entries(stageSamples).map(([name, stages]) => [
          name,
          Object.fromEntries(
            Object.entries(stages).map(([stage, values]) => [stage, percentile(values, 0.5)]),
          ),
        ]),
      ),
      serviceStageMediansMs: Object.fromEntries(
        Object.entries(serviceStageSamples).map(([name, stages]) => [
          name,
          Object.fromEntries(
            Object.entries(stages).map(([stage, values]) => [stage, percentile(values, 0.5)]),
          ),
        ]),
      ),
    },
    null,
    2,
  )}\n`,
);

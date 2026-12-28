import { spawnSync } from "node:child_process";
import { cp, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";
import { PainterService } from "../../heart-server/src/painter/service.ts";
import type { Project, Settings } from "../../heart/src/schema.ts";

const projectRoot = process.env.PAINTER_BENCH_PROJECT_ROOT ?? process.env.BOOF_PAINTER_REAL_TREE;
const childMode = process.argv[2];
const sharedRoot = process.env.PAINTER_BENCH_DATA_ROOT;

async function sample(mode: "A" | "B" | "S" | "E") {
  if (!projectRoot) throw new Error("BOOF_PAINTER_REAL_TREE is required");
  const root = sharedRoot ?? (await mkdtemp(join(tmpdir(), "painter-prime-data-")));
  const project = { id: "prime-bench", workingDirectory: projectRoot } as Project;
  const sourceContext = {
    project,
    settings: {} as Settings,
    registeredProjectRoots: [projectRoot],
  };
  const service = new PainterService(root);
  const run = (action: "status" | "paint") =>
    service.run(
      project.id,
      projectRoot,
      1,
      "owner_primebench",
      action === "status" ? { action: "status" } : { action: "paint", mode: "check" },
      undefined,
      async () => true,
      undefined,
      sourceContext,
    );
  try {
    if (mode === "S") {
      await service.run(
        project.id,
        projectRoot,
        1,
        "owner_primebench",
        { action: "paint", mode: "rebuild" },
        undefined,
        async () => true,
        undefined,
        sourceContext,
      );
      return { mode };
    }
    let openMs: number | undefined;
    if (mode === "B") {
      const pointer = JSON.parse(
        await readFile(join(root, "painter", project.id, "current.json"), "utf8"),
      ) as { id: string };
      const start = performance.now();
      await service.run(
        project.id,
        projectRoot,
        1,
        "owner_primebench",
        { action: "view", at: pointer.id, mode: "systems" },
        undefined,
        async () => true,
        undefined,
        sourceContext,
      );
      openMs = performance.now() - start;
    }
    const start = performance.now();
    await run("paint");
    const directoryBytes = async (directory: string): Promise<number> => {
      let total = 0;
      for (const entry of await readdir(directory, { withFileTypes: true }).catch(() => [])) {
        const path = join(directory, entry.name);
        total += entry.isDirectory() ? await directoryBytes(path) : (await stat(path)).size;
      }
      return total;
    };
    return {
      mode,
      firstPaintMs: performance.now() - start,
      ...(openMs !== undefined ? { openMs } : {}),
      compileCacheBytes: await directoryBytes(join(root, "painter", "compile-cache")),
      factsCacheBytes: await stat(join(root, "painter", project.id, "cache", "syntax-facts.json"))
        .then((info) => info.size)
        .catch(() => 0),
      stages: service.lastPaintStages,
    };
  } finally {
    service.close();
    if (!sharedRoot) await rm(root, { recursive: true, force: true });
  }
}

function percentile(samples: number[], p: number): number {
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.ceil(p * sorted.length) - 1]!;
}

async function directoryBytes(directory: string): Promise<number> {
  let total = 0;
  for (const entry of await readdir(directory, { withFileTypes: true }).catch(() => [])) {
    const path = join(directory, entry.name);
    total += entry.isDirectory() ? await directoryBytes(path) : (await stat(path)).size;
  }
  return total;
}

if (childMode === "A" || childMode === "B" || childMode === "S" || childMode === "E") {
  process.stdout.write(`${JSON.stringify(await sample(childMode))}\n`);
} else {
  const script = fileURLToPath(import.meta.url);
  const rows: Array<{
    mode: string;
    firstPaintMs?: number;
    openMs?: number;
    compileCacheBytes?: number;
    factsCacheBytes?: number;
  }> = [];
  const arm = process.env.PAINTER_BENCH_ARM;
  const modes =
    arm === "B"
      ? (["B"] as const)
      : arm === "A"
        ? (["A"] as const)
        : arm === "E"
          ? (["E"] as const)
          : (["A", "B"] as const);
  const runs = Number(process.env.PAINTER_BENCH_RUNS ?? 20);
  for (const mode of modes) {
    for (let i = 0; i < runs; i++) {
      const dataRoot = await mkdtemp(join(tmpdir(), "painter-open-data-"));
      let sampleProjectRoot = projectRoot;
      let editedSource: string | undefined;
      let originalSource: Buffer | undefined;
      if (mode === "E") {
        sampleProjectRoot = await mkdtemp(join(tmpdir(), "painter-edit-project-"));
        await cp(projectRoot!, sampleProjectRoot, { recursive: true });
        editedSource = join(sampleProjectRoot, "packages/heart-server/src/api/services/service.ts");
      }
      const sampleEnv = {
        ...process.env,
        PAINTER_BENCH_DATA_ROOT: dataRoot,
        PAINTER_BENCH_PROJECT_ROOT: sampleProjectRoot,
      };
      if (mode === "B" || mode === "E") {
        const seed = spawnSync(process.execPath, [script, "S"], {
          env: sampleEnv,
          encoding: "utf8",
          maxBuffer: 8 * 1024 * 1024,
        });
        if (seed.status !== 0)
          throw new Error(`Second-open seed ${i + 1} failed: ${seed.stderr || seed.stdout}`);
      }
      if (mode === "E") {
        originalSource = await readFile(editedSource!);
        await writeFile(
          editedSource!,
          Buffer.concat([originalSource, Buffer.from("\n// inter-process edit sample\n")]),
        );
      }
      // This file is bundled into a scratch ESM artifact before measurement. Child
      // samples must not load tsx (or any TypeScript loader) themselves.
      const child = spawnSync(process.execPath, [script, mode], {
        env: sampleEnv,
        encoding: "utf8",
        maxBuffer: 8 * 1024 * 1024,
      });
      if (child.status !== 0) {
        await rm(dataRoot, { recursive: true, force: true });
        if (mode === "E") await rm(sampleProjectRoot, { recursive: true, force: true });
        throw new Error(`Prime sample ${mode} ${i + 1} failed: ${child.stderr || child.stdout}`);
      }
      const row = JSON.parse(child.stdout.trim().split("\n").at(-1)!) as (typeof rows)[number];
      row.compileCacheBytes = await directoryBytes(join(dataRoot, "painter", "compile-cache"));
      row.factsCacheBytes = await stat(
        join(dataRoot, "painter", "prime-bench", "cache", "syntax-facts.json"),
      )
        .then((info) => info.size)
        .catch(() => 0);
      rows.push(row);
      await rm(dataRoot, { recursive: true, force: true });
      if (mode === "E") await rm(sampleProjectRoot, { recursive: true, force: true });
    }
  }
  const group = (mode: "A" | "B" | "E") => rows.filter((row) => row.mode === mode);
  const a = group("A").map((row) => row.firstPaintMs!);
  const b = group("B").map((row) => row.firstPaintMs!);
  const edited = group("E").map((row) => row.firstPaintMs!);
  const opens = group("B").map((row) => row.openMs!);
  process.stdout.write(
    `${JSON.stringify(
      {
        samples: rows,
        A: { p50: percentile(a, 0.5), p95: percentile(a, 0.95) },
        B: { p50: percentile(b, 0.5), p95: percentile(b, 0.95) },
        E: { p50: percentile(edited, 0.5), p95: percentile(edited, 0.95) },
        open: { p50: percentile(opens, 0.5), p95: percentile(opens, 0.95) },
      },
      null,
      2,
    )}\n`,
  );
}

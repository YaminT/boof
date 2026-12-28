import { createHash } from "node:crypto";
import {
  chmod,
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { clearSyntaxFactsCache, paintDirectory } from "@boof/painter";
import { readPainterCaptureSnapshot } from "./facts-cache.js";
import { PainterService } from "./service.js";

const policy = {
  maxFiles: 25_000,
  maxBytes: 128 * 1024 * 1024,
  maxFileBytes: 2 * 1024 * 1024,
  maxDepth: 64,
  maxTimeMs: 60_000,
  includeExtensions: [".js", ".jsx", ".mjs", ".cjs", ".ts", ".tsx", ".mts", ".cts"],
  excludedPrefixes: [],
};
const hash = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
const projectId = "snapshot-parity";
const owner = "owner_parity";
const dataPath = (root: string) =>
  join(root, "painter", projectId, "cache", "capture-snapshot.json");

function random(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

async function seedProject(root: string, count = 60) {
  await mkdir(join(root, "packages", "api", "src"), { recursive: true });
  await mkdir(join(root, "packages", "web", "src"), { recursive: true });
  await writeFile(
    join(root, "package.json"),
    JSON.stringify({ name: "snapshot-fixture", private: true, workspaces: ["packages/*"] }),
  );
  await writeFile(
    join(root, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: { baseUrl: ".", paths: { "@api/*": ["packages/api/src/*"] } },
    }),
  );
  await writeFile(join(root, "packages/api/package.json"), '{"name":"@fixture/api"}');
  await writeFile(join(root, "packages/web/package.json"), '{"name":"@fixture/web"}');
  await writeFile(
    join(root, "packages/api/src/route.ts"),
    'import { Hono } from "hono";\nexport const app = new Hono().get("/", (c) => c.text("ok"));\n',
  );
  await writeFile(
    join(root, "packages/web/src/client.ts"),
    'export const load = () => fetch("/api");\n',
  );
  for (let i = 0; i < count; i++) {
    const dir = i % 2 ? "api" : "web";
    const next = `file-${(i + 1) % count}`;
    const body = `export const file${i} = "${"x".repeat(300)}";\nimport { file${(i + 1) % count} } from "./${next}";\nvoid file${(i + 1) % count};\n`;
    await writeFile(join(root, `packages/${dir}/src/file-${i}.ts`), body);
  }
  const old = new Date(Date.now() - 10_000);
  for (const dir of ["packages/api/src", "packages/web/src"]) {
    for (const file of await readdir(join(root, dir)))
      await utimes(join(root, dir, file), old, old);
  }
}

async function graphBytes(dataRoot: string) {
  return Buffer.from((await readPainterCaptureSnapshot(dataRoot, projectId))!.graphText);
}

async function freshGraph(projectRoot: string) {
  clearSyntaxFactsCache();
  const result = await paintDirectory(projectRoot, {
    policy,
    signal: new AbortController().signal,
  });
  return Buffer.from(result.serializedGraph);
}

async function paint(dataRoot: string, projectRoot: string, mode: "check" | "rebuild") {
  clearSyntaxFactsCache();
  const service = new PainterService(dataRoot);
  try {
    const result = (await service.run(
      projectId,
      projectRoot,
      1,
      owner,
      { action: "paint", mode },
      undefined,
      async () => true,
    )) as { changed: boolean };
    return { result, stages: { ...service.lastPaintStages }, digest: service.lastPaintDigest };
  } finally {
    service.close();
  }
}

async function applyMutation(root: string, mutation: number, step: number, rand: () => number) {
  const files = (await listTs(root)).filter((file) => !file.endsWith("/route.ts"));
  const pick = files[Math.floor(rand() * files.length)] ?? join(root, "packages/web/src/file-0.ts");
  const body = await readFile(pick, "utf8").catch(() => "export const replacement = 0;\n");
  switch (mutation) {
    case 0:
      await writeFile(pick, body.replace(/file\d+ =/, `file${step} =`));
      break;
    case 1:
      await writeFile(pick, `${body}// mutation-${step}\n`);
      break;
    case 2: {
      const target = join(root, `packages/web/src/added-${step}.ts`);
      await writeFile(
        target,
        `import { client } from "./client";\nexport const added${step} = client;\n`,
      );
      break;
    }
    case 3:
      if (files.length > 10) await rm(pick, { force: true });
      break;
    case 4:
      if (files.length > 10) await rename(pick, `${pick}.renamed.ts`);
      break;
    case 5: {
      const now = new Date(Date.now() - 10_000);
      await utimes(pick, now, new Date(now.getTime() + 1));
      break;
    }
    case 6:
      await chmod(pick, (await lstat(pick)).mode ^ 0o100);
      break;
    case 7: {
      const info = await lstat(pick);
      const next = body.replace(
        /(mutation|file)(\d+)/,
        (_m, a: string, n: string) => `${a}${Number(n) + 1}`,
      );
      await writeFile(pick, next);
      await utimes(pick, info.atime, info.mtime);
      break;
    }
    case 8:
      await mkdir(join(root, `packages/web/src/dir-${step}`), { recursive: true });
      break;
    case 9:
      await rm(join(root, `packages/web/src/dir-${step - 1}`), { recursive: true, force: true });
      break;
    case 10:
      await writeFile(
        join(root, "package.json"),
        JSON.stringify({
          name: "snapshot-fixture",
          private: true,
          workspaces: ["packages/*"],
          mutation: step,
        }),
      );
      break;
    case 11:
      await writeFile(
        join(root, "tsconfig.json"),
        JSON.stringify({
          compilerOptions: {
            baseUrl: ".",
            paths: { "@api/*": [`packages/api/src/*`, `packages/web/src/*`] },
          },
        }),
      );
      break;
    case 12: {
      const backup = `${pick}.symlink-target`;
      await rm(backup, { force: true });
      await rename(pick, backup);
      await symlink(backup.split(/[\\/]/).at(-1)!, pick);
      break;
    }
    case 13:
      await writeFile(pick, "export const = ;\n");
      break;
    default:
      await writeFile(pick, `export const restored${step} = "${"z".repeat(300)}";\n`);
  }
}

async function listTs(root: string): Promise<string[]> {
  const result: string[] = [];
  const walk = async (dir: string) => {
    for (const item of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, item.name);
      if (item.isDirectory()) await walk(path);
      else if (item.isFile() && item.name.endsWith(".ts")) result.push(path);
    }
  };
  await walk(root);
  return result;
}

async function listSuffix(root: string, suffix: string): Promise<string[]> {
  const result: string[] = [];
  const walk = async (dir: string) => {
    for (const item of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, item.name);
      if (item.isDirectory()) await walk(path);
      else if (item.name.endsWith(suffix)) result.push(path);
    }
  };
  await walk(root);
  return result;
}

describe("persisted capture snapshot graph parity", () => {
  const temps: string[] = [];
  afterEach(async () => {
    await Promise.all(temps.splice(0).map((path) => rm(path, { recursive: true, force: true })));
  });

  it("matches clean graphs across seeded process-boundary mutation sequences", async () => {
    let fastPaths = 0;
    let fallbacks = 0;
    let changedOnlyPaths = 0;
    let incrementalLinkFiles = 0;
    const mutationKindsSeen = new Set<number>();
    for (const seed of [29, 2901, 2902, 2903, 2904]) {
      const project = await mkdtemp(join(tmpdir(), "painter-parity-project-"));
      const data = await mkdtemp(join(tmpdir(), "painter-parity-data-"));
      temps.push(project, data);
      await seedProject(project);
      await paint(data, project, "rebuild");
      const unchanged = await paint(data, project, "check");
      if (unchanged.stages.sourceAndEngine === undefined) fastPaths++;
      else fallbacks++;
      const rand = random(seed);
      const mutationKinds = Array.from({ length: 15 }, (_, index) => index);
      for (let i = mutationKinds.length - 1; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1));
        [mutationKinds[i], mutationKinds[j]] = [mutationKinds[j]!, mutationKinds[i]!];
      }
      for (let step = 0; step < 30; step++) {
        const mutation = mutationKinds[step % mutationKinds.length]!;
        mutationKindsSeen.add(mutation);
        await applyMutation(project, mutation, step, rand);
        if (mutation === 12) {
          await expect(paint(data, project, "check")).rejects.toThrow(/symlink/i);
          const target = (await listSuffix(project, ".symlink-target"))[0];
          if (target) {
            const original = target.slice(0, -".symlink-target".length);
            await rm(original, { force: true });
            await rename(target, original);
          }
          fallbacks++;
          continue;
        }
        const cleanData = await mkdtemp(join(tmpdir(), "painter-parity-clean-"));
        temps.push(cleanData);
        await paint(cleanData, project, "rebuild");
        const clean = await graphBytes(cleanData);
        const checked = await paint(data, project, "check");
        if (checked.stages.captureSnapshotChangedOnly === 1) changedOnlyPaths++;
        incrementalLinkFiles += checked.stages["engine.incrementalLinkFiles"] ?? 0;
        expect(checked.digest, `seed ${seed} step ${step} changed-only digest`).toBe(hash(clean));
        // A no-op new-process check is expected to exercise the exact persisted path.
        if (checked.stages.sourceAndEngine === undefined) fastPaths++;
        else fallbacks++;
        // Check mode reports a delta; rebuild publishes the graph so the exact
        // serialized bytes and digest can be compared with the clean empty-root run.
        await paint(data, project, "rebuild");
        const noOp = await paint(data, project, "check");
        if (noOp.stages.sourceAndEngine === undefined) fastPaths++;
        const persisted = await graphBytes(data);
        expect(hash(persisted), `seed ${seed} step ${step} digest`).toBe(hash(clean));
        expect(persisted.toString(), `seed ${seed} step ${step} graph bytes`).toBe(
          clean.toString(),
        );
      }
    }
    expect(fastPaths).toBeGreaterThan(0);
    expect(fallbacks).toBeGreaterThan(0);
    expect(changedOnlyPaths).toBeGreaterThan(0);
    expect(incrementalLinkFiles).toBeGreaterThan(0);
    expect(mutationKindsSeen.size).toBe(15);
  }, 300_000);

  it("rejects malformed, oversized, foreign-version, foreign-owner, and forged snapshots", async () => {
    const project = await mkdtemp(join(tmpdir(), "painter-hostile-project-"));
    const data = await mkdtemp(join(tmpdir(), "painter-hostile-data-"));
    temps.push(project, data);
    await seedProject(project, 2);
    await paint(data, project, "rebuild");
    const snapshotFile = dataPath(data);
    const initial = await readPainterCaptureSnapshot(data, projectId);
    expect(initial).toBeDefined();
    const assertFallback = async () => {
      const checked = await paint(data, project, "check");
      expect(checked.stages.sourceAndEngine).toBeGreaterThan(0);
      await paint(data, project, "rebuild");
      const actual = await graphBytes(data);
      const clean = await freshGraph(project);
      expect(hash(actual)).toBe(hash(clean));
      expect(actual.toString()).toBe(clean.toString());
    };
    for (const bad of [
      "{",
      JSON.stringify(initial).slice(0, -20),
      " ".repeat(64 * 1024 * 1024 + 8),
    ]) {
      await writeFile(snapshotFile, bad);
      await assertFallback();
      await paint(data, project, "rebuild");
    }
    const otherProject = await mkdtemp(join(tmpdir(), "painter-hostile-other-project-"));
    const otherData = await mkdtemp(join(tmpdir(), "painter-hostile-other-data-"));
    temps.push(otherProject, otherData);
    await cp(project, otherProject, { recursive: true });
    await cp(data, otherData, { recursive: true });
    const otherCheck = await paint(otherData, otherProject, "check");
    expect(otherCheck.stages.sourceAndEngine).toBeGreaterThan(0);
    await paint(otherData, otherProject, "rebuild");
    const otherGraph = await graphBytes(otherData);
    const otherClean = await freshGraph(otherProject);
    expect(hash(otherGraph)).toBe(hash(otherClean));
    expect(otherGraph.toString()).toBe(otherClean.toString());

    const snapshot = await readPainterCaptureSnapshot(data, projectId);
    expect(snapshot).toBeDefined();
    for (const mutate of [
      (value: NonNullable<typeof snapshot>) => ({ ...value, ownerKeyHash: hash("wrong-owner") }),
      (value: NonNullable<typeof snapshot>) => ({ ...value, engineVersion: "other-engine" }),
      (value: NonNullable<typeof snapshot>) => ({ ...value, adapterVersion: "other-adapter" }),
      (value: NonNullable<typeof snapshot>) => ({ ...value, policyHash: hash("other-policy") }),
    ]) {
      await writeFile(snapshotFile, JSON.stringify(mutate(snapshot!)));
      await assertFallback();
      await paint(data, project, "rebuild");
    }
    const tamperedText = `${snapshot!.graphText} `;
    const tampered = { ...snapshot!, graphText: tamperedText, graphDigest: hash(tamperedText) };
    await writeFile(snapshotFile, JSON.stringify(tampered));
    await assertFallback();
    await paint(data, project, "rebuild");

    // A write in the two-second capture window must not reuse a snapshot.
    const racyFile = (await listTs(project))[0]!;
    await writeFile(racyFile, `${await readFile(racyFile, "utf8")}\n// racy write\n`);
    const now = new Date();
    await utimes(racyFile, now, now);
    await assertFallback();

    // Forged stat key models an old timestamp restored after content replacement.
    const source = (await listTs(project)).find((file) => file.endsWith("file-0.ts"))!;
    const before = await readPainterCaptureSnapshot(data, projectId);
    const old = await readFile(source, "utf8");
    const oldInfo = await lstat(source);
    const changed = old.replace("xxx", "yxx");
    await writeFile(source, changed);
    await utimes(source, oldInfo.atime, oldInfo.mtime);
    const afterInfo = await lstat(source, { bigint: true });
    const statKey = `${afterInfo.dev}:${afterInfo.ino}:${afterInfo.size}:${afterInfo.mtimeNs}:${afterInfo.ctimeNs}`;
    const forged = structuredClone(before!);
    const sourceKey = relative(project, source).split("\\").join("/");
    expect(forged.files[sourceKey]).toBeDefined();
    expect(hash(changed)).not.toBe(forged.files[sourceKey]!.hash);
    forged.files[sourceKey]!.statKey = statKey;
    await writeFile(snapshotFile, JSON.stringify(forged));
    const clean = await freshGraph(project);
    expect(hash(clean)).not.toBe(before!.graphDigest);
    const forgedCheck = await paint(data, project, "check");
    expect(forgedCheck.stages.sourceAndEngine).toBeGreaterThan(0);
    await paint(data, project, "rebuild");
    const actual = await graphBytes(data);
    expect(actual.toString()).toBe(clean.toString());
    expect(hash(actual)).toBe(hash(clean));
  }, 60_000);

  it.skipIf(!process.env.BOOF_PAINTER_REAL_TREE)(
    "keeps parity on disposable real-tree copies",
    async () => {
      const source = process.env.BOOF_PAINTER_REAL_TREE!;
      for (const seed of [2907, 2908]) {
        const project = await mkdtemp(join(tmpdir(), "painter-real-parity-project-"));
        const data = await mkdtemp(join(tmpdir(), "painter-real-parity-data-"));
        temps.push(project, data);
        await cp(source, project, { recursive: true, dereference: true });
        await paint(data, project, "rebuild");
        const rand = random(seed);
        for (let step = 0; step < 12; step++) {
          const originals = (await listTs(project)).slice(0, 20);
          const target = originals[Math.floor(rand() * originals.length)]!;
          const text = await readFile(target, "utf8").catch(() => "// restored file\n");
          switch (step % 6) {
            case 0:
              await writeFile(target, `${text}\n// real-tree-${seed}-${step}\n`);
              break;
            case 1:
              await writeFile(
                target,
                `${text.replace(/\s*$/, "")}\nexport const parity_${step} = ${step};\n`,
              );
              break;
            case 2:
              await writeFile(
                join(project, `parity-added-${seed}-${step}.ts`),
                `export const added = ${step};\n`,
              );
              break;
            case 3:
              await rm(target, { force: true });
              break;
            case 4:
              await rename(target, `${target}.parity-${step}.ts`);
              break;
            case 5: {
              const info = await lstat(target).catch(() => undefined);
              if (info) await utimes(target, info.atime, new Date(info.mtime.getTime() - 10_000));
              if (info && text.length > 0) {
                const before = await lstat(target);
                await writeFile(target, `${text.slice(0, -1)}${text.endsWith(" ") ? "x" : " "}`);
                await utimes(target, before.atime, before.mtime);
              }
              break;
            }
          }
          const cleanData = await mkdtemp(join(tmpdir(), "painter-real-clean-"));
          temps.push(cleanData);
          await paint(cleanData, project, "rebuild");
          const clean = await graphBytes(cleanData);
          await paint(data, project, "rebuild");
          const actual = await graphBytes(data);
          expect(hash(actual), `real seed ${seed} step ${step}`).toBe(hash(clean));
          expect(actual.toString()).toBe(clean.toString());
        }
      }
    },
    900_000,
  );
});

it("rejects a tampered large-file hash and forged matching stat key", async () => {
  const project = await mkdtemp(join(tmpdir(), "painter-large-tamper-project-"));
  const data = await mkdtemp(join(tmpdir(), "painter-large-tamper-data-"));
  const cleanup: string[] = [project, data];
  try {
    await seedProject(project, 2);
    const largeFile = join(project, "packages/api/src/large.ts");
    await writeFile(largeFile, `export const large = "${"a".repeat(8_000)}";\n`);
    await paint(data, project, "rebuild");
    const snapshotFile = dataPath(data);
    const raw = await readFile(snapshotFile, "utf8");
    const [mac, ...payloadLines] = raw.split("\n");
    const saved = JSON.parse(payloadLines.join("\n")) as {
      files: Record<string, { statKey: string; hash: string }>;
    };
    const relativePath = relative(project, largeFile).replaceAll("\\", "/");
    const forgedSource = `export const large = "${"b".repeat(8_000)}";\n`;
    await writeFile(largeFile, forgedSource);
    const currentStatKey = (await import("node:fs/promises"))
      .stat(largeFile, { bigint: true })
      .then((info) => `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`);
    saved.files[relativePath]!.statKey = await currentStatKey;
    saved.files[relativePath]!.hash = hash(forgedSource);
    await writeFile(snapshotFile, `${mac}\n${JSON.stringify(saved)}`);
    const cleanData = await mkdtemp(join(tmpdir(), "painter-large-tamper-clean-"));
    cleanup.push(cleanData);
    await paint(cleanData, project, "rebuild");
    const clean = await graphBytes(cleanData);
    const checked = await paint(data, project, "check");
    expect(checked.stages.captureSnapshotChangedOnly).toBeUndefined();
    expect(checked.digest).toBe(hash(clean));
  } finally {
    await Promise.all(cleanup.map((path) => rm(path, { recursive: true, force: true })));
  }
});

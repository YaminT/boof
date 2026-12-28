import { cp, mkdtemp, mkdir, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { execSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { execCommand, type Project, type Settings } from "@boof/heart";
import { publishPainterSnapshot } from "./publication.js";
import { readPainterCaptureSnapshot, readPainterFactsCache } from "./facts-cache.js";
import { PainterService } from "./service.js";
import { paint } from "@boof/painter";
import { paintSourceInWorker, warmPainterWorker } from "@boof/painter/worker-client";
import { registeredGitDirectorySource } from "./git-inventory.js";

const graph = {
  schema: 2 as const,
  engine: "fixture",
  rules: [],
  inputHash: "fixture-hash",
  nodes: [
    { id: "n_project", kind: "project" as const, label: "Fixture", evidence: [] },
    {
      id: "n_source",
      parent: "n_project",
      kind: "file" as const,
      label: "source.ts",
      evidence: [],
    },
    {
      id: "n_target",
      parent: "n_project",
      kind: "file" as const,
      label: "target.ts",
      evidence: [],
    },
    {
      id: "n_resource",
      parent: "n_project",
      kind: "resource" as const,
      label: "Shared store",
      evidence: [],
    },
    {
      id: "n_test",
      parent: "n_project",
      kind: "file" as const,
      role: "test" as const,
      label: "source.test.ts",
      evidence: [],
    },
  ],
  relations: [
    {
      id: "r_fixture",
      from: "n_source",
      to: "n_target",
      kind: "import" as const,
      operationKey: "fixture",
      basis: "parsed" as const,
      evidence: [],
    },
    {
      id: "r_shared_a",
      from: "n_source",
      to: "n_resource",
      kind: "resource" as const,
      operationKey: "read",
      basis: "declared" as const,
      evidence: [],
    },
    {
      id: "r_shared_b",
      from: "n_target",
      to: "n_resource",
      kind: "resource" as const,
      operationKey: "read",
      basis: "declared" as const,
      evidence: [],
    },
    {
      id: "r_test",
      from: "n_test",
      to: "n_source",
      kind: "import" as const,
      operationKey: "test",
      basis: "parsed" as const,
      evidence: [],
    },
  ],
  evidence: [],
  coverage: {
    files: {
      eligible: 2,
      parsed: 2,
      partial: 0,
      unsupported: 0,
      excluded: 0,
      skipped: 0,
      failed: 0,
    },
    unresolved: [],
  },
};

describe("Painter service publication queries", () => {
  let root = "";
  let projectRoot = "";
  afterEach(async () => {
    await Promise.all(
      [root, projectRoot].filter(Boolean).map((path) => rm(path, { recursive: true, force: true })),
    );
    root = "";
    projectRoot = "";
  });

  it("expires Follow saves when the viewer stops calling, and keeps it alive while it polls", async () => {
    root = await mkdtemp(join(tmpdir(), "painter-lease-data-"));
    projectRoot = await mkdtemp(join(tmpdir(), "painter-lease-project-"));
    await execCommand("git", ["init", "-q"], { launch: { kind: "direct" }, cwd: projectRoot });
    await writeFile(join(projectRoot, "a.ts"), "export const a = 1;\n");
    await execCommand("git", ["add", "a.ts"], { launch: { kind: "direct" }, cwd: projectRoot });
    await execCommand(
      "git",
      ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "fx"],
      { launch: { kind: "direct" }, cwd: projectRoot },
    );
    const service = new PainterService(root, 400);
    const ctx = {
      project: { id: "lease", workingDirectory: projectRoot } as Project,
      settings: { worktree: { root: undefined } } as Settings,
      registeredProjectRoots: [projectRoot],
    };
    const call = (request: Record<string, unknown>) =>
      service.run(
        "lease",
        projectRoot,
        1,
        "owner_lease",
        request as never,
        undefined,
        async () => true,
        undefined,
        ctx,
      ) as Promise<any>;
    await call({ action: "paint", mode: "rebuild" });
    expect((await call({ action: "follow", enabled: true })).following).toBe(true);
    for (let i = 0; i < 5; i++) {
      await new Promise((r) => setTimeout(r, 150));
      await call({ action: "status" }); // a polling viewer renews the lease
    }
    expect((service as any).followers.size).toBe(1);
    await new Promise((r) => setTimeout(r, 1_200)); // the viewer vanished
    expect((service as any).followers.size).toBe(0);
    expect((service as any).leaseTimer).toBeUndefined();
    service.close();
  });

  async function gitFixture() {
    root = await mkdtemp(join(tmpdir(), "painter-auth-data-"));
    projectRoot = await mkdtemp(join(tmpdir(), "painter-auth-project-"));
    await execCommand("git", ["init", "-q"], { launch: { kind: "direct" }, cwd: projectRoot });
    await writeFile(join(projectRoot, "a.ts"), "export const a = 1;\n");
    await execCommand("git", ["add", "a.ts"], { launch: { kind: "direct" }, cwd: projectRoot });
    await execCommand(
      "git",
      ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "fx"],
      { launch: { kind: "direct" }, cwd: projectRoot },
    );
    return {
      project: { id: "auth", workingDirectory: projectRoot } as Project,
      settings: { worktree: { root: undefined } } as Settings,
      registeredProjectRoots: [projectRoot],
    };
  }

  it("deduplicates authorized primes, keeps them non-publishing, and skips denied or active work", async () => {
    const ctx = await gitFixture();
    const service = new PainterService(root);
    let paintCalls = 0;
    const originalRun = service.run.bind(service);
    (service as any).run = (...args: Parameters<PainterService["run"]>) => {
      if (args[4]?.action === "paint") paintCalls += 1;
      return originalRun(...args);
    };
    const call = (allowed: boolean) =>
      service.run(
        "auth",
        projectRoot,
        1,
        "owner_auth",
        { action: "status" },
        undefined,
        async () => allowed,
        undefined,
        ctx,
      );

    const statuses = Promise.all([call(true), call(true)]);
    await statuses;
    const completion = service.waitForPrime("auth");
    await completion;
    expect(paintCalls).toBe(1);
    expect(existsSync(join(root, "painter", "auth", "current.json"))).toBe(false);

    await call(false); // Disabled capability or revoked/unauthorized project skips the prime.
    await service.waitForPrime("auth");
    expect(paintCalls).toBe(1);

    Object.defineProperty((service as any).coordinator, "activeJobs", {
      configurable: true,
      get: () => 1,
    });
    await call(true);
    await service.waitForPrime("auth");
    expect(paintCalls).toBe(1);
    delete (service as any).coordinator.activeJobs;

    const otherRoot = await mkdtemp(join(tmpdir(), "painter-prime-other-project-"));
    try {
      await execCommand("git", ["init", "-q"], { launch: { kind: "direct" }, cwd: otherRoot });
      await writeFile(join(otherRoot, "other.ts"), "export const other = true;\n");
      await execCommand("git", ["add", "other.ts"], { launch: { kind: "direct" }, cwd: otherRoot });
      const otherContext = {
        project: { id: "other", workingDirectory: otherRoot } as Project,
        settings: {} as Settings,
        registeredProjectRoots: [otherRoot],
      };
      await service.run(
        "other",
        otherRoot,
        1,
        "owner_other",
        { action: "status" },
        undefined,
        async () => true,
        undefined,
        otherContext,
      );
      await service.waitForPrime("other");
      expect((service as any).lastFacts.has(`auth\0${projectRoot}`)).toBe(true);
      expect((service as any).lastFacts.has(`other\0${otherRoot}`)).toBe(true);
      expect(paintCalls).toBe(2);
    } finally {
      await rm(otherRoot, { recursive: true, force: true });
    }
    service.close();
  });

  it("cancels a scheduled prime on service close without publishing", async () => {
    const ctx = await gitFixture();
    const service = new PainterService(root);
    await service.run(
      "auth",
      projectRoot,
      1,
      "owner_auth",
      { action: "status" },
      undefined,
      async () => true,
      undefined,
      ctx,
    );
    const completion = service.waitForPrime("auth");
    service.close();
    await completion;
    expect(existsSync(join(root, "painter", "auth", "current.json"))).toBe(false);
  });

  it("stops an existing follower promptly when authorization is withdrawn (feature switch off)", async () => {
    const ctx = await gitFixture();
    let allowed = true;
    const service = new PainterService(root, 60_000);
    const call = (request: Record<string, unknown>) =>
      service.run(
        "auth",
        projectRoot,
        1,
        "owner_auth",
        request as never,
        undefined,
        async () => allowed,
        undefined,
        ctx,
      ) as Promise<any>;
    await call({ action: "paint", mode: "rebuild" });
    expect((await call({ action: "follow", enabled: true })).following).toBe(true);
    expect((service as any).followers.size).toBe(1);
    allowed = false; // painter.enabled closed, or the client revoked
    await service.revalidateFollowers();
    expect((service as any).followers.size).toBe(0);
    expect((service as any).leaseTimer).toBeUndefined();
    service.close();
  });

  it("also drops an unauthorized follower on the background tick, without any request", async () => {
    const ctx = await gitFixture();
    let allowed = true;
    const service = new PainterService(root, 300);
    const call = (request: Record<string, unknown>) =>
      service.run(
        "auth",
        projectRoot,
        1,
        "owner_auth",
        request as never,
        undefined,
        async () => allowed,
        undefined,
        ctx,
      ) as Promise<any>;
    await call({ action: "paint", mode: "rebuild" });
    await call({ action: "follow", enabled: true });
    allowed = false;
    await new Promise((r) => setTimeout(r, 250));
    expect((service as any).followers.size).toBe(0);
    service.close();
  });

  it("writes no syntax-fact cache when authorization is revoked during a scan", async () => {
    const ctx = await gitFixture();
    const service = new PainterService(root);
    // The client is revoked by the time the scan finishes: every recheck fails.
    const authorized = async () => false;
    await expect(
      service.run(
        "auth",
        projectRoot,
        1,
        "owner_auth",
        { action: "paint", mode: "rebuild" },
        undefined,
        authorized,
        undefined,
        ctx,
      ),
    ).rejects.toBeTruthy();
    expect(await readPainterFactsCache(root, "auth")).toBeUndefined();
    service.close();
  });

  it("keeps event-loop delay below 200 ms during a large synthetic paint", async () => {
    root = await mkdtemp(join(tmpdir(), "painter-delay-data-"));
    projectRoot = await mkdtemp(join(tmpdir(), "painter-delay-project-"));
    for (let index = 0; index < 140; index++) {
      const directory = join(projectRoot, `pkg-${index % 10}`);
      await mkdir(directory, { recursive: true });
      await writeFile(
        join(directory, `file-${index}.ts`),
        `export const value${index} = ${index};\n` +
          `export function read${index}() { return value${index}; }\n`,
      );
    }
    const service = new PainterService(root);
    const delay = monitorEventLoopDelay({ resolution: 10 });
    delay.enable();
    await new Promise((resolve) => setTimeout(resolve, 50));
    try {
      await service.run(
        "delay-fixture",
        projectRoot,
        1,
        "owner_delay",
        { action: "paint", mode: "check" },
        undefined,
        async () => true,
      );
      await new Promise((resolve) => setTimeout(resolve, 30));
    } finally {
      delay.disable();
      service.close();
    }
    expect(delay.max / 1e6).toBeLessThan(200);
  });

  it.skipIf(!process.env.BOOF_PAINTER_REAL_TREE)(
    "keeps event-loop delay below 200 ms during a real-tree paint",
    async () => {
      // The worker bundle must exist; on a clean checkout it is not built yet.
      const painterDir = fileURLToPath(new URL("../../../painter/", import.meta.url));
      if (!existsSync(join(painterDir, "dist/painter-worker.cjs")))
        execSync("npx tsup", { cwd: painterDir, stdio: "pipe" });
      root = await mkdtemp(join(tmpdir(), "painter-real-delay-data-"));
      const service = new PainterService(root);
      const delay = monitorEventLoopDelay({ resolution: 10 });
      delay.enable();
      try {
        await service.run(
          "real-delay-fixture",
          process.env.BOOF_PAINTER_REAL_TREE!,
          1,
          "owner_delay",
          { action: "paint", mode: "check" },
          undefined,
          async () => true,
        );
        await new Promise((resolve) => setTimeout(resolve, 30));
      } finally {
        delay.disable();
        service.close();
      }
      expect(delay.max / 1e6).toBeLessThan(200);
    },
    240_000,
  );

  it("uses registered Git capture inputs for checkout paint", async () => {
    root = await mkdtemp(join(tmpdir(), "painter-service-data-"));
    projectRoot = await mkdtemp(join(tmpdir(), "painter-service-project-"));
    await execCommand("git", ["init", "-q"], { launch: { kind: "direct" }, cwd: projectRoot });
    await writeFile(join(projectRoot, ".gitignore"), "ignored.ts\n");
    await writeFile(join(projectRoot, "source.ts"), "export const value = true;\n");
    await writeFile(join(projectRoot, "ignored.ts"), "FAKE_SECRET=never parsed\n");
    await execCommand("git", ["add", ".gitignore", "source.ts"], {
      launch: { kind: "direct" },
      cwd: projectRoot,
    });
    await execCommand(
      "git",
      ["-c", "user.name=test", "-c", "user.email=test@example.invalid", "commit", "-qm", "fixture"],
      { launch: { kind: "direct" }, cwd: projectRoot },
    );
    await mkdir(join(projectRoot, "custom-tasks"));
    await writeFile(join(projectRoot, "custom-tasks", "task.ts"), "export const task = true;\n");

    const service = new PainterService(root);
    const result = (await service.run(
      "fixture-project",
      projectRoot,
      7,
      "owner_abcdef",
      { action: "paint", mode: "check" },
      undefined,
      async () => true,
      undefined,
      {
        project: {
          id: "fixture-project",
          workingDirectory: projectRoot,
          worktree: { root: "custom-tasks" },
        } as Project,
        settings: { worktree: { root: undefined } } as Settings,
        registeredProjectRoots: [projectRoot],
      },
    )) as { coverage: { files: { eligible: number } } };
    expect(result.coverage.files.eligible).toBe(1);
  });

  it("reuses only an exact persisted capture and invalidates same-size edits across service processes", async () => {
    root = await mkdtemp(join(tmpdir(), "painter-capture-data-"));
    projectRoot = await mkdtemp(join(tmpdir(), "painter-capture-project-"));
    const sourcePath = join(projectRoot, "source.ts");
    await writeFile(sourcePath, "export const value = 1;\n");
    await utimes(sourcePath, new Date(Date.now() - 5_000), new Date(Date.now() - 5_000));
    const rebuildService = new PainterService(root);
    await rebuildService.run(
      "capture-fixture",
      projectRoot,
      1,
      "owner_capture",
      { action: "paint", mode: "rebuild" },
      undefined,
      async () => true,
    );
    rebuildService.close();
    expect(await readPainterCaptureSnapshot(root, "capture-fixture")).toBeDefined();

    const unchangedService = new PainterService(root);
    const unchanged = (await unchangedService.run(
      "capture-fixture",
      projectRoot,
      1,
      "owner_capture",
      { action: "paint", mode: "check" },
      undefined,
      async () => true,
    )) as { changed: boolean };
    expect(unchanged.changed).toBe(false);
    expect(unchangedService.lastPaintStages.sourceAndEngine).toBeUndefined();
    unchangedService.close();

    const before = await stat(sourcePath);
    await writeFile(sourcePath, "export const value = 2;\n");
    await utimes(sourcePath, before.atime, before.mtime);
    const changedService = new PainterService(root);
    const changed = (await changedService.run(
      "capture-fixture",
      projectRoot,
      1,
      "owner_capture",
      { action: "paint", mode: "check" },
      undefined,
      async () => true,
    )) as { changed: boolean };
    expect(changed.changed).toBe(true);
    expect(changedService.lastPaintStages.sourceAndEngine).toBeGreaterThan(0);
    changedService.close();
  });

  it("re-reads files with racy timestamps near snapshot capture", async () => {
    root = await mkdtemp(join(tmpdir(), "painter-racy-data-"));
    projectRoot = await mkdtemp(join(tmpdir(), "painter-racy-project-"));
    const sourcePath = join(projectRoot, "source.ts");
    await writeFile(sourcePath, "export const value = 1;\n");
    await utimes(sourcePath, new Date(Date.now() - 5_000), new Date(Date.now() - 5_000));
    const seed = new PainterService(root);
    await seed.run(
      "racy-fixture",
      projectRoot,
      1,
      "owner_racy",
      { action: "paint", mode: "rebuild" },
      undefined,
      async () => true,
    );
    seed.close();

    const snapshot = await readPainterCaptureSnapshot(root, "racy-fixture");
    expect(snapshot).toBeDefined();
    const now = new Date(Date.now());
    await writeFile(sourcePath, "export const value = 2;\n");
    await utimes(sourcePath, now, now);
    const check = new PainterService(root);
    const result = (await check.run(
      "racy-fixture",
      projectRoot,
      1,
      "owner_racy",
      { action: "paint", mode: "check" },
      undefined,
      async () => true,
    )) as { changed: boolean };
    expect(result.changed).toBe(true);
    expect(check.lastPaintStages.sourceAndEngine).toBeGreaterThan(0);
    check.close();
  });

  it("rejects capture snapshots from another checkout or owner", async () => {
    root = await mkdtemp(join(tmpdir(), "painter-snapshot-identity-data-"));
    projectRoot = await mkdtemp(join(tmpdir(), "painter-snapshot-identity-project-"));
    const sourcePath = join(projectRoot, "source.ts");
    await writeFile(sourcePath, "export const value = 1;\n");
    await utimes(sourcePath, new Date(Date.now() - 5_000), new Date(Date.now() - 5_000));
    const seed = new PainterService(root);
    await seed.run(
      "identity-fixture",
      projectRoot,
      1,
      "owner_identity",
      { action: "paint", mode: "rebuild" },
      undefined,
      async () => true,
    );
    seed.close();

    const wrongOwner = new PainterService(root);
    await wrongOwner.run(
      "identity-fixture",
      projectRoot,
      1,
      "owner_other",
      { action: "paint", mode: "check" },
      undefined,
      async () => true,
    );
    expect(wrongOwner.lastPaintStages.sourceAndEngine).toBeGreaterThan(0);
    wrongOwner.close();

    const otherProjectRoot = await mkdtemp(join(tmpdir(), "painter-snapshot-other-project-"));
    const otherDataRoot = await mkdtemp(join(tmpdir(), "painter-snapshot-other-data-"));
    await cp(projectRoot, otherProjectRoot, { recursive: true });
    await cp(root, otherDataRoot, { recursive: true });
    const otherRootService = new PainterService(otherDataRoot);
    await otherRootService.run(
      "identity-fixture",
      otherProjectRoot,
      1,
      "owner_identity",
      { action: "paint", mode: "check" },
      undefined,
      async () => true,
    );
    expect(otherRootService.lastPaintStages.sourceAndEngine).toBeGreaterThan(0);
    otherRootService.close();
    await rm(otherProjectRoot, { recursive: true, force: true });
    await rm(otherDataRoot, { recursive: true, force: true });
  });

  it("keeps registered Git worker output byte-identical across ignored and worktree changes", async () => {
    root = await mkdtemp(join(tmpdir(), "painter-git-parity-data-"));
    projectRoot = await mkdtemp(join(tmpdir(), "painter-git-parity-project-"));
    await execCommand("git", ["init", "-q"], { launch: { kind: "direct" }, cwd: projectRoot });
    await writeFile(join(projectRoot, ".gitignore"), "ignored.ts\n");
    await writeFile(join(projectRoot, "kept.ts"), "export const kept = 1;\n");
    await writeFile(join(projectRoot, "deleted.ts"), "export const deleted = 1;\n");
    await writeFile(join(projectRoot, "modified.ts"), "export const modified = 1;\n");
    await writeFile(join(projectRoot, "ignored.ts"), "export const secret = 'canary';\n");
    await execCommand("git", ["add", ".gitignore", "kept.ts", "deleted.ts", "modified.ts"], {
      launch: { kind: "direct" },
      cwd: projectRoot,
    });
    await execCommand(
      "git",
      ["-c", "user.name=test", "-c", "user.email=test@example.invalid", "commit", "-qm", "fixture"],
      {
        launch: { kind: "direct" },
        cwd: projectRoot,
      },
    );
    await rm(join(projectRoot, "deleted.ts"));
    await writeFile(join(projectRoot, "modified.ts"), "export const modified = 2;\n");
    await writeFile(join(projectRoot, "untracked.ts"), "export const untracked = true;\n");
    const sourceContext = {
      project: { id: "git-parity", workingDirectory: projectRoot } as Project,
      settings: {} as Settings,
      registeredProjectRoots: [projectRoot],
    };
    const policy = {
      maxFiles: 25_000,
      maxBytes: 128 * 1024 * 1024,
      maxFileBytes: 2 * 1024 * 1024,
      maxDepth: 64,
      maxTimeMs: 60_000,
      includeExtensions: [".js", ".jsx", ".mjs", ".cjs", ".ts", ".tsx", ".mts", ".cts"],
      excludedPrefixes: [],
    };
    const source = () =>
      registeredGitDirectorySource({
        ...sourceContext,
        dataRoot: root,
        scanPolicy: policy,
        gitPolicy: { maxFiles: 125_000, maxOutputBytes: 64 * 1024 * 1024, timeoutMs: 60_000 },
      });
    const signal = new AbortController().signal;
    const oldPath = await paint(await source(), { policy, signal });
    const workerPath = await paintSourceInWorker(await source(), "git-parity", { policy, signal });
    expect(workerPath.serializedGraph).toBe(oldPath.serializedGraph);
    expect(workerPath.digest).toBe(oldPath.digest);
  });

  it("keeps event-loop delay below 200 ms during a 300-file registered Git paint", async () => {
    root = await mkdtemp(join(tmpdir(), "painter-git-delay-data-"));
    projectRoot = await mkdtemp(join(tmpdir(), "painter-git-delay-project-"));
    await execCommand("git", ["init", "-q"], { launch: { kind: "direct" }, cwd: projectRoot });
    for (let index = 0; index < 300; index++)
      await writeFile(
        join(projectRoot, `file-${index}.ts`),
        `export const value${index} = ${index};\n`,
      );
    await execCommand("git", ["add", "."], { launch: { kind: "direct" }, cwd: projectRoot });
    await warmPainterWorker();
    const service = new PainterService(root);
    const delay = monitorEventLoopDelay({ resolution: 10 });
    delay.enable();
    await new Promise((resolve) => setTimeout(resolve, 50));
    try {
      await service.run(
        "git-delay",
        projectRoot,
        1,
        "owner_git_delay",
        { action: "paint", mode: "check" },
        undefined,
        async () => true,
        undefined,
        {
          project: { id: "git-delay", workingDirectory: projectRoot } as Project,
          settings: {} as Settings,
          registeredProjectRoots: [projectRoot],
        },
      );
      await new Promise((resolve) => setTimeout(resolve, 30));
    } finally {
      delay.disable();
      expect(service.lastPaintStages["engine.workerBundleCopyMaxSlice"]).toBeLessThan(40);
      service.close();
    }
    expect(delay.max / 1e6).toBeLessThan(200);
  }, 240_000);

  it("serves scoped views, connections and revision-checked private edits", async () => {
    root = await mkdtemp(join(tmpdir(), "painter-service-"));
    const bytes = Buffer.from(JSON.stringify(graph));
    const publication = await publishPainterSnapshot(root, {
      projectId: "fixture-project",
      generation: 7,
      graphBytes: bytes,
      stillAuthorized: async () => true,
    });
    const service = new PainterService(root);
    const view = (await service.run(
      "fixture-project",
      undefined,
      7,
      "owner_abcdef",
      {
        action: "view",
        at: publication.id,
        inside: "n_project",
      },
      undefined,
      async () => true,
    )) as { projection: { nodes: unknown[] } };
    expect(view.projection.nodes.length).toBeGreaterThan(0);
    const files = (await service.run(
      "fixture-project",
      undefined,
      7,
      "owner_abcdef",
      {
        action: "view",
        at: publication.id,
        mode: "files",
      },
      undefined,
      async () => true,
    )) as { projection: { nodes: Array<{ id: string; kind: string }>; bundles: unknown[] } };
    expect(files.projection.nodes.length).toBeGreaterThan(0);
    expect(files.projection.nodes.map((item) => item.id)).toContain("n_source");
    expect(files.projection.bundles.length).toBeGreaterThan(0);
    const connection = (await service.run(
      "fixture-project",
      undefined,
      7,
      "owner_abcdef",
      {
        action: "connection",
        at: publication.id,
        fromId: "n_source",
        toId: "n_target",
      },
      undefined,
      async () => true,
    )) as { total: number };
    expect(connection.total).toBe(1);
    const saved = (await service.run(
      "fixture-project",
      undefined,
      7,
      "owner_abcdef",
      {
        action: "save",
        at: publication.id,
        expectedRevision: 0,
        patch: { scope: "overview", target: "n_source", note: "fixture note" },
      },
      undefined,
      async () => true,
    )) as { state: { revision: number } };
    expect(saved.state.revision).toBe(1);
    const status = (await service.run(
      "fixture-project",
      undefined,
      7,
      "owner_abcdef",
      {
        action: "status",
      },
      undefined,
      async () => true,
    )) as { ownerState: { revision: number; edits: Array<{ target: string; note?: string }> } };
    expect(status.ownerState).toMatchObject({
      revision: 1,
      edits: [{ target: "n_source", note: "fixture note" }],
    });
    const reset = (await service.run(
      "fixture-project",
      undefined,
      7,
      "owner_abcdef",
      {
        action: "save",
        at: publication.id,
        expectedRevision: 1,
        patch: { scope: "overview", target: "n_source", reset: true },
      },
      undefined,
      async () => true,
    )) as { state: { revision: number; edits: unknown[] } };
    expect(reset.state).toEqual({ schema: 1, revision: 2, edits: [] });
    await expect(
      service.run(
        "fixture-project",
        undefined,
        7,
        "owner_abcdef",
        {
          action: "save",
          at: publication.id,
          expectedRevision: 0,
          patch: { scope: "overview", target: "n_source", pinned: true },
        },
        undefined,
        async () => true,
      ),
    ).rejects.toMatchObject({ code: "painter_edit_conflict" });
  });

  it("reattaches a removed node edit only to a current node and restores it with guarded undo", async () => {
    root = await mkdtemp(join(tmpdir(), "painter-service-owner-lifecycle-"));
    const first = await publishPainterSnapshot(root, {
      projectId: "fixture-project",
      generation: 7,
      graphBytes: Buffer.from(JSON.stringify(graph)),
      stillAuthorized: async () => true,
    });
    const service = new PainterService(root);
    await service.run(
      "fixture-project",
      undefined,
      7,
      "owner_abcdef",
      {
        action: "save",
        at: first.id,
        expectedRevision: 0,
        patch: {
          scope: "project",
          target: "n_source",
          note: "keep through rename",
          x: 41,
          y: 29,
          pinned: true,
        },
      },
      undefined,
      async () => true,
    );
    const nextGraph = {
      ...graph,
      nodes: graph.nodes.filter((node) => node.id !== "n_source"),
      relations: [],
    };
    const next = await publishPainterSnapshot(root, {
      projectId: "fixture-project",
      generation: 7,
      graphBytes: Buffer.from(JSON.stringify(nextGraph)),
      stillAuthorized: async () => true,
    });
    const moved = (await service.run(
      "fixture-project",
      undefined,
      7,
      "owner_abcdef",
      {
        action: "reattach",
        at: next.id,
        expectedRevision: 1,
        from: "n_source",
        to: "n_target",
      },
      undefined,
      async () => true,
    )) as {
      state: { revision: number; edits: Array<{ target: string; note?: string }> };
      undo: { from: string; to: string };
    };
    expect(moved.state).toMatchObject({
      revision: 2,
      edits: [{ target: "n_target", note: "keep through rename", x: 41, y: 29, pinned: true }],
    });
    const restored = (await service.run(
      "fixture-project",
      undefined,
      7,
      "owner_abcdef",
      {
        action: "undoReattach",
        at: next.id,
        expectedRevision: 2,
        undo: moved.undo,
      },
      undefined,
      async () => true,
    )) as { state: { revision: number; edits: Array<{ target: string; note?: string }> } };
    expect(restored.state).toMatchObject({
      revision: 3,
      edits: [{ target: "n_source", note: "keep through rename" }],
    });
  });

  it("refuses stale publication selections without substituting current data", async () => {
    root = await mkdtemp(join(tmpdir(), "painter-service-"));
    const publication = await publishPainterSnapshot(root, {
      projectId: "fixture-project",
      generation: 7,
      graphBytes: Buffer.from(JSON.stringify(graph)),
      stillAuthorized: async () => true,
    });
    await expect(
      new PainterService(root).run(
        "fixture-project",
        undefined,
        7,
        "owner_abcdef",
        {
          action: "coverage",
          at: "00000000-0000-0000-0000-000000000000",
        },
        undefined,
        async () => true,
      ),
    ).rejects.toMatchObject({ code: "painter_publication_stale" });
    expect(publication.id).not.toBe("00000000-0000-0000-0000-000000000000");
  });

  it("answers pair, present-publication impact, and search with source-linked facts", async () => {
    root = await mkdtemp(join(tmpdir(), "painter-service-queries-"));
    const publication = await publishPainterSnapshot(root, {
      projectId: "fixture-project",
      generation: 7,
      graphBytes: Buffer.from(JSON.stringify(graph)),
      stillAuthorized: async () => true,
    });
    const service = new PainterService(root);
    const pair = (await service.run(
      "fixture-project",
      undefined,
      7,
      "owner_abcdef",
      {
        action: "pair",
        at: publication.id,
        a: "n_source",
        b: "n_target",
      },
      undefined,
      async () => true,
    )) as {
      publication: { id: string };
      answer: { forward: { direct: Array<{ id: string }> }; sharedResources: unknown[] };
    };
    expect(pair.publication.id).toBe(publication.id);
    expect(pair.answer.forward.direct.map((item) => item.id)).toEqual(["r_fixture"]);
    expect(pair.answer.sharedResources).toHaveLength(1);

    const impact = (await service.run(
      "fixture-project",
      undefined,
      7,
      "owner_abcdef",
      {
        action: "impact",
        at: publication.id,
        nodeId: "n_target",
      },
      undefined,
      async () => true,
    )) as {
      publication: { id: string };
      answer: { items: Array<{ nodeId: string; relationIds: string[] }>; tests: unknown[] };
    };
    expect(impact.publication.id).toBe(publication.id);
    expect(impact.answer.items).toContainEqual({
      nodeId: "n_source",
      label: "source.ts",
      distance: 1,
      kind: "direct",
      relationIds: ["r_fixture"],
    });
    expect(impact.answer.tests).toContainEqual({
      nodeId: "n_test",
      label: "source.test.ts",
      kind: "suggestion",
      reason: expect.stringContaining("no test link is evidenced"),
      relationIds: [],
    });

    const search = (await service.run(
      "fixture-project",
      undefined,
      7,
      "owner_abcdef",
      {
        action: "search",
        at: publication.id,
        term: "source",
      },
      undefined,
      async () => true,
    )) as {
      publication: { id: string };
      items: Array<{ nodeId: string; path: string; field: string }>;
    };
    expect(search.publication.id).toBe(publication.id);
    expect(search.items).toContainEqual(
      expect.objectContaining({
        nodeId: "n_source",
        label: "source.ts",
        field: "name",
        path: "Fixture/source.ts",
      }),
    );
  });

  it("rejects continuation tokens on queries without a continuation implementation", async () => {
    root = await mkdtemp(join(tmpdir(), "painter-service-"));
    const publication = await publishPainterSnapshot(root, {
      projectId: "fixture-project",
      generation: 7,
      graphBytes: Buffer.from(JSON.stringify(graph)),
      stillAuthorized: async () => true,
    });
    await expect(
      new PainterService(root).run(
        "fixture-project",
        undefined,
        7,
        "owner_abcdef",
        {
          action: "view",
          at: publication.id,
          cursor: "opaque-from-another-query",
        },
        undefined,
        async () => true,
      ),
    ).rejects.toMatchObject({ code: "invalid_input" });
  });

  it("rejects a tampered snapshot without returning its canary content", async () => {
    root = await mkdtemp(join(tmpdir(), "painter-service-"));
    const publication = await publishPainterSnapshot(root, {
      projectId: "fixture-project",
      generation: 7,
      graphBytes: Buffer.from(JSON.stringify(graph)),
      stillAuthorized: async () => true,
    });
    const canary = "P18_SNAPSHOT_CANARY_6f44";
    await writeFile(
      join(root, "painter", "fixture-project", "snapshots", publication.id, "graph.json"),
      canary,
    );
    let response: unknown;
    try {
      response = await new PainterService(root).run(
        "fixture-project",
        undefined,
        7,
        "owner_abcdef",
        { action: "coverage", at: publication.id },
      );
    } catch (error) {
      response = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    }
    expect(JSON.stringify(response)).not.toContain(canary);
    await expect(
      new PainterService(root).run(
        "fixture-project",
        undefined,
        7,
        "owner_abcdef",
        {
          action: "coverage",
          at: publication.id,
        },
        undefined,
        async () => true,
      ),
    ).rejects.toMatchObject({ code: "painter_publication_invalid" });
  });

  it("walks the task-diff journey on a disposable copy of actual Boof files without an agent", async () => {
    root = await mkdtemp(join(tmpdir(), "painter-journey-data-"));
    projectRoot = await mkdtemp(join(tmpdir(), "painter-journey-project-"));
    const paths = [
      "packages/facedisk/ui/src/api.ts",
      "packages/heart-server/src/server/app.ts",
      "packages/heart-server/src/api/ops/tasks.ts",
      "packages/heart-server/src/api/ops/common.ts",
      "packages/heart-server/src/api/services/service.ts",
      "packages/heart-server/src/server/ui-document.ts",
      "packages/heart-server/src/api/schemas.ts",
      "packages/heart-server/src/server/task-diff.test.ts",
      "packages/heart-server/openapi/openapi.json",
      "packages/heart-server/src/api/registry.ts",
      "packages/heart-server/src/server/rest.ts",
      "packages/facedisk/ui/src/components/ChangesPanel.tsx",
    ];
    const repoRoot = resolve(import.meta.dirname, "../../../..");
    for (const path of paths) {
      await mkdir(dirname(join(projectRoot, path)), { recursive: true });
      await writeFile(join(projectRoot, path), await readFile(join(repoRoot, path)));
    }
    const git = (...args: string[]) =>
      execCommand("git", args, { launch: { kind: "direct" }, cwd: projectRoot });
    await git("init", "-q");
    await git("add", ".");
    await git(
      "-c",
      "user.name=test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "-qm",
      "fx",
    );
    const service = new PainterService(root);
    const run = (body: Record<string, unknown>) =>
      service.run(
        "journey-project",
        projectRoot,
        7,
        "owner_abcdef",
        body as never,
        undefined,
        async () => true,
        undefined,
        {
          project: { id: "journey-project", workingDirectory: projectRoot } as Project,
          settings: { worktree: { root: undefined } } as Settings,
          registeredProjectRoots: [projectRoot],
        },
      ) as Promise<any>;
    // A1: first open paints, then the overview view answers without an agent.
    const painted = await run({ action: "paint", mode: "rebuild" });
    expect(painted.coverage.files.eligible).toBeGreaterThanOrEqual(paths.length - 1);
    const status = await run({ action: "status" });
    const at: string = status.current?.id ?? status.publication?.id ?? painted.publication?.id;
    expect(at).toMatch(/^[0-9a-f-]{36}$/);
    const overview = await run({ action: "view", at });
    expect(overview.projection.nodes.length).toBeGreaterThan(0);
    // A2: find the diff operation through search, then reach its arrow.
    const found = await run({ action: "search", at, term: "getTaskDiff" });
    expect(found.items.map((row: { label: string }) => row.label)).toContain("getTaskDiff");
    // A3: the HTTP arrow is reachable from the file index and carries the traced contract.
    const files = await run({ action: "view", at, mode: "files" });
    const arrow = files.projection.bundles.find(
      (bundle: { channelCounts: Record<string, number> }) => bundle.channelCounts.http === 1,
    );
    expect(arrow, "the file view has one HTTP arrow").toBeTruthy();
    // The bundle's caller side is a collapsed overflow group; the receiver lists the real relation.
    const used = await run({ action: "node", at, nodeId: arrow.toId, section: "usedBy" });
    const relation = used.relations.find((row: { id: string }) => row.id === arrow.relationIds[0]);
    expect(relation).toMatchObject({ kind: "http", operationKey: "tasks.diff" });
    const detail = await run({
      action: "connection",
      at,
      fromId: arrow.fromId,
      toId: arrow.toId,
    });
    expect(detail.total).toBeGreaterThan(0);
    const text = JSON.stringify(detail);
    expect(text).toContain("tasks.diff");
    expect(text).toContain("/api/v1/projects/{projectId}/tasks/{taskId}/diff");
    expect(text).toContain("tasks:read");
    // The relation carries route-declaration and mount proof, not only caller and receiver.
    const rules: string[] = [];
    for (const evidenceId of relation.evidence as string[])
      rules.push((await run({ action: "evidence", at, evidenceId })).evidence.rule);
    expect(rules).toEqual(
      expect.arrayContaining([
        "http:ui-caller",
        "http:service-receiver",
        "http:route",
        "http:mount",
      ]),
    );
    // A5: static evidence never claims runtime traffic.
    expect(text).toContain("static-evidence-only-no-runtime-observation");
    const overviewAgain = await run({ action: "view", at });
    expect(overviewAgain.projection.nodes.length).toBeGreaterThan(0);
  });

  it("serves bounded pair, snapshot-local search and evidence-backed impact queries", async () => {
    root = await mkdtemp(join(tmpdir(), "painter-service-"));
    const publication = await publishPainterSnapshot(root, {
      projectId: "fixture-project",
      generation: 7,
      graphBytes: Buffer.from(JSON.stringify(graph)),
      stillAuthorized: async () => true,
    });
    const service = new PainterService(root);
    const pair = (await service.run(
      "fixture-project",
      undefined,
      7,
      "owner_abcdef",
      {
        action: "pair",
        at: publication.id,
        a: "n_source",
        b: "n_target",
      },
      undefined,
      async () => true,
    )) as { answer: { forward: { direct: unknown[] }; sharedResources: unknown[] } };
    expect(pair.answer.forward.direct).toHaveLength(1);
    expect(pair.answer.sharedResources).toHaveLength(1);
    const search = (await service.run(
      "fixture-project",
      undefined,
      7,
      "owner_abcdef",
      {
        action: "search",
        at: publication.id,
        term: "source.test",
      },
      undefined,
      async () => true,
    )) as { items: Array<{ nodeId: string }> };
    expect(search.items.map((row) => row.nodeId)).toEqual(["n_test"]);
    const impact = (await service.run(
      "fixture-project",
      undefined,
      7,
      "owner_abcdef",
      {
        action: "impact",
        at: publication.id,
        nodeId: "n_source",
      },
      undefined,
      async () => true,
    )) as { answer: { tests: Array<{ nodeId: string; kind: string; relationIds: string[] }> } };
    expect(impact.answer.tests).toContainEqual(
      expect.objectContaining({ nodeId: "n_test", kind: "linked", relationIds: ["r_test"] }),
    );
  });

  it("reuses private syntax facts for checks and keeps check mode read-only", async () => {
    root = await mkdtemp(join(tmpdir(), "painter-service-"));
    const checkout = join(root, "checkout");
    await mkdir(checkout, { recursive: true });
    const sourcePath = join(checkout, "index.ts");
    await writeFile(sourcePath, "export const value = 1;\n");
    const service = new PainterService(root);
    const base = { action: "paint" as const, mode: "rebuild" as const };
    const first = (await service.run(
      "fixture-project",
      checkout,
      7,
      "owner_abcdef",
      base,
      undefined,
      async () => true,
    )) as {
      publication: { id: string };
      changed: boolean;
    };
    expect(first.changed).toBe(true);
    const factsBefore = await readPainterFactsCache(root, "fixture-project");
    expect(factsBefore?.entries["index.ts"]).toBeDefined();
    const warm = (await service.run(
      "fixture-project",
      checkout,
      7,
      "owner_abcdef",
      {
        ...base,
        mode: "check",
      },
      undefined,
      async () => true,
    )) as { publication: { id: string }; changed: boolean };
    expect(warm).toMatchObject({ publication: { id: first.publication.id }, changed: false });
    await writeFile(sourcePath, "export const value = 2;\n");
    const check = (await service.run(
      "fixture-project",
      checkout,
      7,
      "owner_abcdef",
      {
        ...base,
        mode: "check",
      },
      undefined,
      async () => true,
    )) as { publication: { id: string }; changed: boolean };
    expect(check).toMatchObject({ publication: { id: first.publication.id }, changed: true });
    expect(await readPainterFactsCache(root, "fixture-project")).toEqual(factsBefore);
    const rebuilt = (await service.run(
      "fixture-project",
      checkout,
      7,
      "owner_abcdef",
      base,
      undefined,
      async () => true,
    )) as {
      publication: { id: string };
      changed: boolean;
    };
    expect(rebuilt.changed).toBe(true);
    expect(rebuilt.publication.id).not.toBe(first.publication.id);
  });

  it("rejects a tampered shard while leaving the last pointer in place", async () => {
    root = await mkdtemp(join(tmpdir(), "painter-service-"));
    const publication = await publishPainterSnapshot(root, {
      projectId: "fixture-project",
      generation: 7,
      graphBytes: Buffer.from(JSON.stringify(graph)),
      stillAuthorized: async () => true,
    });
    await writeFile(
      join(root, "painter", "fixture-project", "snapshots", publication.id, "nodes.json"),
      "[]\n",
    );
    await expect(
      new PainterService(root).run(
        "fixture-project",
        undefined,
        7,
        "owner_abcdef",
        {
          action: "coverage",
          at: publication.id,
        },
        undefined,
        async () => true,
      ),
    ).rejects.toMatchObject({ code: "painter_publication_invalid" });
    const pointer = JSON.parse(
      await readFile(join(root, "painter", "fixture-project", "current.json"), "utf8"),
    );
    expect(pointer.id).toBe(publication.id);
  });

  it("rejects graph records with duplicate ids or relationships outside the snapshot", async () => {
    root = await mkdtemp(join(tmpdir(), "painter-service-"));
    const invalid = {
      ...graph,
      nodes: [...graph.nodes, graph.nodes[1]!],
    };
    const publication = await publishPainterSnapshot(root, {
      projectId: "fixture-project",
      generation: 7,
      graphBytes: Buffer.from(JSON.stringify(invalid)),
      stillAuthorized: async () => true,
    });
    await expect(
      new PainterService(root).run(
        "fixture-project",
        undefined,
        7,
        "owner_abcdef",
        {
          action: "coverage",
          at: publication.id,
        },
        undefined,
        async () => true,
      ),
    ).rejects.toMatchObject({ code: "painter_publication_invalid" });
  });

  it("returns only escaped, screened excerpts within the documented span", async () => {
    root = await mkdtemp(join(tmpdir(), "painter-service-"));
    projectRoot = await mkdtemp(join(tmpdir(), "painter-source-"));
    const sourcePath = join(projectRoot, "source.ts");
    const source = `export const markup = "<img>";\n${Array.from({ length: 14 }, (_, i) => `// line ${i + 2}`).join("\n")}\n`;
    await writeFile(sourcePath, source);
    const sourceGraph = {
      ...graph,
      evidence: [
        {
          id: "v_source",
          role: "caller" as const,
          path: "source.ts",
          start: [1, 1] as [number, number],
          end: [20, 1] as [number, number],
          fileHash: (await import("node:crypto")).createHash("sha256").update(source).digest("hex"),
          rule: "fixture",
        },
      ],
    };
    const publication = await publishPainterSnapshot(root, {
      projectId: "fixture-project",
      generation: 7,
      graphBytes: Buffer.from(JSON.stringify(sourceGraph)),
      stillAuthorized: async () => true,
    });
    const service = new PainterService(root);
    const result = (await service.run(
      "fixture-project",
      projectRoot,
      7,
      "owner_abcdef",
      {
        action: "evidence",
        at: publication.id,
        evidenceId: "v_source",
        excerpt: true,
      },
      undefined,
      async () => true,
    )) as { excerpt: string };
    expect(result.excerpt).toContain("&lt;img&gt;");
    expect(result.excerpt.split("\n")).toHaveLength(12);
    expect(Buffer.byteLength(result.excerpt)).toBeLessThanOrEqual(4096);
  });

  it("withholds a fresh-hash excerpt when the selected span looks like a credential", async () => {
    root = await mkdtemp(join(tmpdir(), "painter-service-"));
    projectRoot = await mkdtemp(join(tmpdir(), "painter-source-"));
    const source = `const api_key = "a-long-fake-secret-value";\n`;
    await writeFile(join(projectRoot, "source.ts"), source);
    const sourceGraph = {
      ...graph,
      evidence: [
        {
          id: "v_source",
          role: "caller" as const,
          path: "source.ts",
          start: [1, 1] as [number, number],
          end: [1, 35] as [number, number],
          fileHash: (await import("node:crypto")).createHash("sha256").update(source).digest("hex"),
          rule: "fixture",
        },
      ],
    };
    const publication = await publishPainterSnapshot(root, {
      projectId: "fixture-project",
      generation: 7,
      graphBytes: Buffer.from(JSON.stringify(sourceGraph)),
      stillAuthorized: async () => true,
    });
    await expect(
      new PainterService(root).run(
        "fixture-project",
        projectRoot,
        7,
        "owner_abcdef",
        {
          action: "evidence",
          at: publication.id,
          evidenceId: "v_source",
          excerpt: true,
        },
        undefined,
        async () => true,
      ),
    ).rejects.toMatchObject({ code: "painter_evidence_stale" });
  });
});

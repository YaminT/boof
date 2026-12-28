import { afterEach, describe, expect, it } from "vitest";
import { compareCommittedGraphs, resolveTaskBase } from "./task-comparison.js";
import type { EvidenceGraphV2 } from "@boof/painter";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gitCommitSource, publishTaskComparison } from "./task-comparison.js";
import { PainterService } from "./service.js";

const graph = (line: number, relation = true, eligible = 1): EvidenceGraphV2 => ({
  schema: 2,
  engine: "fixture",
  rules: [],
  inputHash: "fixture",
  nodes: [
    { id: "n_project", kind: "project", label: "Fixture", evidence: [] },
    { id: "n_a", parent: "n_project", kind: "file", label: "a.ts", evidence: ["v_a"] },
    { id: "n_b", parent: "n_project", kind: "file", label: "b.ts", evidence: [] },
  ],
  relations: relation
    ? [
        {
          id: "r_ab",
          from: "n_a",
          to: "n_b",
          kind: "import",
          operationKey: "ab",
          basis: "parsed",
          evidence: ["v_a"],
        },
      ]
    : [],
  evidence: [
    {
      id: "v_a",
      role: "caller",
      path: "a.ts",
      start: [line, 1],
      end: [line, 8],
      fileHash: "a".repeat(64),
      rule: "import",
    },
  ],
  coverage: {
    files: {
      eligible,
      parsed: eligible,
      partial: 0,
      unsupported: 0,
      excluded: 0,
      skipped: 0,
      failed: 0,
    },
    unresolved: [],
  },
});

describe("verified task comparison", () => {
  let scratch: string | undefined;
  afterEach(async () => {
    if (scratch) await rm(scratch, { recursive: true, force: true });
    scratch = undefined;
  });
  it("checks a logged candidate against pinned head and labels a no-candidate merge base", async () => {
    const calls: string[][] = [];
    const run = async (args: string[]) => {
      calls.push(args);
      if (args[0] === "rev-parse") return { code: 0, out: "a".repeat(40) };
      if (args[0] === "merge-base") return { code: 0, out: "b".repeat(40) };
      return { code: 0, out: "" };
    };
    const logged = await resolveTaskBase({
      head: "c".repeat(40),
      candidate: "a".repeat(40),
      baseRef: "main",
      run,
    });
    expect(logged).toMatchObject({
      state: "available",
      provenance: "task-log-ancestry-checked",
      base: "a".repeat(40),
    });
    const estimated = await resolveTaskBase({ head: "c".repeat(40), baseRef: "main", run });
    expect(estimated).toMatchObject({
      state: "available",
      provenance: "estimated-merge-base",
      base: "b".repeat(40),
    });
    expect(calls.some((args) => args.includes("--is-ancestor"))).toBe(true);
  });

  it("returns unavailable for unrelated candidates and refuses ambiguous merge bases", async () => {
    const unrelated = await resolveTaskBase({
      head: "c".repeat(40),
      candidate: "a".repeat(40),
      run: async (args) =>
        args.includes("--is-ancestor") ? { code: 1, out: "" } : { code: 0, out: "a".repeat(40) },
    });
    expect(unrelated).toMatchObject({ state: "unavailable", reason: "candidate-not-ancestor" });
    const ambiguous = await resolveTaskBase({
      head: "c".repeat(40),
      baseRef: "main",
      run: async (args) =>
        args[0] === "merge-base"
          ? { code: 0, out: `${"a".repeat(40)}\n${"b".repeat(40)}` }
          : { code: 0, out: "c".repeat(40) },
    });
    expect(ambiguous).toMatchObject({ state: "unavailable", reason: "ambiguous-merge-base" });
  });

  it("ignores line moves as semantic changes and preserves deleted-side evidence as indeterminate when coverage falls", () => {
    const moved = compareCommittedGraphs(graph(2), graph(99));
    expect(moved.changed).toHaveLength(0);
    expect(moved.evidenceMoved).toHaveLength(1);
    const lost = compareCommittedGraphs(graph(2), graph(2, false, 0));
    expect(lost.indeterminate.some((item) => item.id === "r_ab")).toBe(true);
    expect(lost.beforeEvidence.r_ab).toEqual(["v_a"]);
  });

  it("reports contract field changes and former consumers", () => {
    const before = graph(2);
    const after = graph(2);
    before.relations[0]!.contract = { response: { state: "known", value: "old", evidence: [] } };
    after.relations[0]!.contract = { response: { state: "known", value: "new", evidence: [] } };
    const delta = compareCommittedGraphs(before, after);
    expect(delta.changed[0]?.fields).toContain("contract");
    expect(delta.formerConsumers["b.ts"]).toContain("a.ts");
    expect(delta.currentConsumers["b.ts"]).toContain("a.ts");
  });

  it("reads only committed blobs and publishes immutable task-bound sides", async () => {
    scratch = await mkdtemp(join(tmpdir(), "painter-objects-"));
    const repo = join(scratch, "repo");
    await mkdir(repo);
    const run = (args: string[]) =>
      execFileSync("git", args, {
        cwd: repo,
        env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" },
      })
        .toString()
        .trim();
    run(["init", "-q"]);
    run([
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "--allow-empty",
      "-qm",
      "fixture",
    ]);
    await writeFile(join(repo, "source.ts"), "export const value = 1;\n");
    run(["add", "--", "source.ts"]);
    run([
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-qm",
      "committed",
    ]);
    const head = run(["rev-parse", "HEAD"]);
    await writeFile(join(repo, "source.ts"), "export const value = 2;\n");
    const source = await gitCommitSource(repo, head);
    const entries = [];
    for await (const entry of source.entries(new AbortController().signal)) entries.push(entry);
    expect(entries).toHaveLength(1);
    expect(
      Buffer.from(await source.read(entries[0]!, new AbortController().signal)).toString(),
    ).toContain("value = 1");
    const base = {
      state: "available" as const,
      base: "a".repeat(40),
      head,
      provenance: "task-log-ancestry-checked" as const,
    };
    const publication = await publishTaskComparison(scratch, {
      projectId: "fixture-project",
      taskId: "task-one",
      generation: 1,
      base,
      before: graph(1),
      after: graph(2),
      liveFiles: {
        observedAt: "2026-12-21T00:00:00.000Z",
        files: [{ path: "source.ts", status: "modified" }],
      },
      stillAuthorized: async () => true,
    });
    expect(publication.taskId).toBe("task-one");
    expect(publication.liveFiles).toEqual({
      observedAt: "2026-12-21T00:00:00.000Z",
      files: [{ path: "source.ts", status: "modified" }],
    });
    expect(
      JSON.parse(
        await readFile(
          join(
            scratch,
            "painter",
            "fixture-project",
            "tasks",
            "task-one",
            publication.id,
            "before.json",
          ),
          "utf8",
        ),
      ).schema,
    ).toBe(2);
    expect(
      JSON.parse(
        await readFile(
          join(
            scratch,
            "painter",
            "fixture-project",
            "tasks",
            "task-one",
            publication.id,
            "live-files.json",
          ),
          "utf8",
        ),
      ),
    ).toEqual({
      observedAt: "2026-12-21T00:00:00.000Z",
      files: [{ path: "source.ts", status: "modified" }],
    });
  });

  it("rejects a committed source whose declared blob exceeds the per-file cap before reading it", async () => {
    scratch = await mkdtemp(join(tmpdir(), "painter-object-cap-"));
    const repo = join(scratch, "repo");
    await mkdir(repo);
    const run = (args: string[]) =>
      execFileSync("git", args, {
        cwd: repo,
        env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" },
      })
        .toString()
        .trim();
    run(["init", "-q"]);
    await writeFile(join(repo, "large.ts"), "x".repeat(128));
    run(["add", "--", "large.ts"]);
    run([
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.invalid",
      "commit",
      "-qm",
      "large",
    ]);
    const head = run(["rev-parse", "HEAD"]);
    await expect(
      gitCommitSource(repo, head, {
        maxFiles: 10,
        maxBytes: 1024,
        maxFileBytes: 32,
        timeoutMs: 30000,
      }),
    ).rejects.toThrow("exceeds the file limit");
  });

  it("keeps the task head pinned when its branch moves during live metadata collection", async () => {
    scratch = await mkdtemp(join(tmpdir(), "painter-moving-ref-"));
    const repo = join(scratch, "repo");
    const data = join(scratch, "data");
    await mkdir(repo);
    const run = (args: string[]) =>
      execFileSync("git", args, {
        cwd: repo,
        env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" },
      })
        .toString()
        .trim();
    run(["init", "-q", "-b", "main"]);
    run(["config", "user.name", "Fixture"]);
    run(["config", "user.email", "fixture@example.invalid"]);
    await writeFile(join(repo, "source.ts"), "export const value = 1;\n");
    run(["add", "--", "source.ts"]);
    run(["commit", "-qm", "base"]);
    const base = run(["rev-parse", "HEAD"]);
    run(["checkout", "-qb", "boof-runner/task-one"]);
    await writeFile(join(repo, "source.ts"), "export const value = 2;\n");
    run(["commit", "-qam", "head one"]);
    const pinnedHead = run(["rev-parse", "HEAD"]);

    const service = new PainterService(data);
    const result = (await service.run(
      "fixture-project",
      repo,
      1,
      "owner_test",
      { action: "changes", taskId: "task-one" },
      undefined,
      async () => true,
      { id: "task-one", baseSha: base, baseRef: "main" },
      undefined,
      async (expectedBase, expectedHead) => {
        expect(expectedBase).toBe(base);
        expect(expectedHead).toBe(pinnedHead);
        await writeFile(join(repo, "source.ts"), "export const value = 3;\n");
        run(["commit", "-qam", "head two"]);
        return {
          base: expectedBase,
          head: run(["rev-parse", "HEAD"]),
          files: [{ path: "source.ts", status: "modified" }],
        };
      },
    )) as { publication: { id: string; headCommit: string } };
    service.close();
    expect(result.publication.headCommit).toBe(pinnedHead);
    await expect(
      readFile(
        join(
          data,
          "painter",
          "fixture-project",
          "tasks",
          "task-one",
          result.publication.id,
          "live-files.json",
        ),
      ),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("writes nothing when access is revoked before staging or before promotion", async () => {
    const { readdir } = await import("node:fs/promises");
    const base = {
      state: "available" as const,
      base: "a".repeat(40),
      head: "b".repeat(40),
      provenance: "task-log-ancestry-checked" as const,
    };
    let succeeded = false;
    for (let revokeAfter = 0; revokeAfter < 20 && !succeeded; revokeAfter++) {
      const dir = await mkdtemp(join(tmpdir(), "painter-task-revoke-"));
      try {
        let calls = 0;
        const outcome = await publishTaskComparison(dir, {
          projectId: "fixture-project",
          taskId: "task-one",
          generation: 1,
          base,
          before: graph(1),
          after: graph(2),
          stillAuthorized: async () => calls++ < revokeAfter,
        }).then(
          () => "ok",
          (error: Error) => error.message,
        );
        if (outcome === "ok") {
          succeeded = true;
          continue;
        }
        expect(outcome).toContain("authorization expired");
        const tasks = join(dir, "painter", "fixture-project", "tasks", "task-one");
        expect(await readdir(tasks).catch(() => [])).toEqual([]);
        if (revokeAfter === 0) await expect(readdir(join(dir, "painter"))).rejects.toThrow();
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    }
    expect(succeeded).toBe(true);
  });

  it("authorizes before each staged write, and still cleans its own staging after revocation", async () => {
    const { readdir } = await import("node:fs/promises");
    const base = {
      state: "available" as const,
      base: "a".repeat(40),
      head: "b".repeat(40),
      provenance: "task-log-ancestry-checked" as const,
    };
    const input = (stillAuthorized: () => Promise<boolean>) => ({
      projectId: "fixture-project",
      taskId: "task-one",
      generation: 1,
      base,
      before: graph(1),
      after: graph(2),
      liveFiles: { observedAt: "2026-01-01T00:00:00Z", files: [{ path: "a.ts", status: "M" }] },
      stillAuthorized,
    });
    // Count authorizations on a successful run: root, staging dir, 5 writes, promotion.
    const okDir = await mkdtemp(join(tmpdir(), "painter-task-guards-"));
    let total = 0;
    await publishTaskComparison(
      okDir,
      input(async () => (total++, true)),
    );
    await rm(okDir, { recursive: true, force: true });
    expect(total).toBe(8);
    // Revoke at each write guard (calls 2..6): nothing remains, in particular no staging directory.
    for (let revokeAfter = 2; revokeAfter <= 6; revokeAfter++) {
      const dir = await mkdtemp(join(tmpdir(), "painter-task-guard-"));
      try {
        let calls = 0;
        await expect(
          publishTaskComparison(
            dir,
            input(async () => calls++ < revokeAfter),
          ),
        ).rejects.toThrow(/authorization expired/);
        const tasks = join(dir, "painter", "fixture-project", "tasks", "task-one");
        expect(await readdir(tasks)).toEqual([]);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    }
  });

  it("waits for every concurrent guarded write before cleanup and surfaces the original error", async () => {
    const { readdir } = await import("node:fs/promises");
    const base = {
      state: "available" as const,
      base: "a".repeat(40),
      head: "b".repeat(40),
      provenance: "task-log-ancestry-checked" as const,
    };
    const input = (stillAuthorized: () => Promise<boolean>) => ({
      projectId: "fixture-project",
      taskId: "task-one",
      generation: 1,
      base,
      before: graph(1),
      after: graph(2),
      liveFiles: { observedAt: "2026-01-01T00:00:00Z", files: [{ path: "a.ts", status: "M" }] },
      stillAuthorized,
    });
    const dir = await mkdtemp(join(tmpdir(), "painter-task-settle-"));
    try {
      let calls = 0;
      let slowSettled = 0;
      await expect(
        publishTaskComparison(
          dir,
          input(async () => {
            const n = calls++;
            if (n === 2) return false; // first write guard: revoke immediately
            if (n > 2) {
              await new Promise((resolve) => setTimeout(resolve, 40));
              slowSettled++;
            }
            return true;
          }),
        ),
      ).rejects.toThrow(/Task comparison authorization expired/);
      // Every other concurrent guard finished before the failure cleanup ran and returned.
      expect(slowSettled).toBe(4);
      const tasks = join(dir, "painter", "fixture-project", "tasks", "task-one");
      expect(await readdir(tasks)).toEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

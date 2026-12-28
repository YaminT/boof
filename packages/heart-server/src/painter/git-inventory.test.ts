import { chmod, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { execCommand } from "@boof/heart";
import { captureSource } from "@boof/painter";
import {
  committedGitSource,
  gitDirectorySource,
  gitInventoryInternals,
  listGitInventory,
  registeredGitDirectorySource,
} from "./git-inventory.js";

const roots: string[] = [];
async function repo() {
  const path = await mkdtemp(join(tmpdir(), "painter-git-"));
  roots.push(path);
  await execCommand("git", ["init", "-q"], { launch: { kind: "direct" }, cwd: path });
  return path;
}
afterEach(async () => {
  await Promise.all(roots.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

describe("Git inventory adapter", () => {
  it("returns tracked edits and eligible untracked code, excludes ignored content, and leaves index alone", async () => {
    const root = await repo();
    await writeFile(join(root, ".gitignore"), "ignored.ts\n");
    await writeFile(join(root, "tracked.ts"), "export const tracked = 1;\n");
    await execCommand("git", ["add", "tracked.ts"], { launch: { kind: "direct" }, cwd: root });
    await execCommand(
      "git",
      ["-c", "user.name=test", "-c", "user.email=test@example.invalid", "commit", "-qm", "initial"],
      { launch: { kind: "direct" }, cwd: root },
    );
    await writeFile(join(root, "ignored.ts"), "secret marker");
    await writeFile(join(root, "new.ts"), "export const next = 1;\n");
    await writeFile(join(root, "tracked.ts"), "export const tracked = 2;\n");
    const paths = await listGitInventory(root, {
      maxFiles: 50,
      maxOutputBytes: 100_000,
      timeoutMs: 5_000,
      excludedPaths: [],
    });
    expect(paths).toContain("tracked.ts");
    expect(paths).toContain("new.ts");
    expect(paths).not.toContain("ignored.ts");
    const staged = await execCommand("git", ["diff", "--cached", "--name-only"], {
      launch: { kind: "direct" },
      cwd: root,
    });
    expect(staged.stdout.trim()).toBe("");
  });

  it("rejects malformed or non-UTF-8 NUL records", () => {
    expect(() =>
      gitInventoryInternals.decodeNulPaths(Buffer.from("ok.ts\0../escape.ts\0")),
    ).toThrow(/unsafe/i);
    expect(() => gitInventoryInternals.decodeNulPaths(Buffer.from([0xff, 0]))).toThrow(
      /unsafe|UTF-8/i,
    );
    expect(() => gitInventoryInternals.decodeNulPaths(Buffer.from("missing-terminator"))).toThrow(
      /NUL/i,
    );
  });

  it("honors cancellation and bounded output", async () => {
    const root = await repo();
    await writeFile(join(root, "a.ts"), "x");
    const controller = new AbortController();
    controller.abort();
    await expect(
      listGitInventory(
        root,
        { maxFiles: 10, maxOutputBytes: 1000, timeoutMs: 5000, excludedPaths: [] },
        controller.signal,
      ),
    ).rejects.toThrow(/cancel/i);
    await expect(
      listGitInventory(root, {
        maxFiles: 10,
        maxOutputBytes: 1,
        timeoutMs: 5000,
        excludedPaths: [],
      }),
    ).rejects.toThrow(/limit/i);
  });

  it("does not enumerate a nested worktree", async () => {
    const root = await repo();
    const nested = join(root, "nested");
    await mkdir(nested);
    await execCommand("git", ["init", "-q"], { launch: { kind: "direct" }, cwd: nested });
    await writeFile(join(nested, "hidden.ts"), "nested source");
    const paths = await listGitInventory(root, {
      maxFiles: 50,
      maxOutputBytes: 100_000,
      timeoutMs: 5_000,
      excludedPaths: [],
    });
    expect(paths.some((path) => path.startsWith("nested/") || path === "nested")).toBe(false);
  });

  it("captures Git-selected working bytes, including tracked ignored files, through safe reads", async () => {
    const root = await repo();
    await writeFile(join(root, ".gitignore"), "tracked.ts\nignored.ts\n");
    await writeFile(join(root, "tracked.ts"), "export const value = 1;\n");
    await execCommand("git", ["add", ".gitignore"], { launch: { kind: "direct" }, cwd: root });
    await execCommand("git", ["add", "-f", "tracked.ts"], {
      launch: { kind: "direct" },
      cwd: root,
    });
    await execCommand(
      "git",
      ["-c", "user.name=test", "-c", "user.email=test@example.invalid", "commit", "-qm", "initial"],
      { launch: { kind: "direct" }, cwd: root },
    );
    await writeFile(join(root, "tracked.ts"), "export const value = 2;\n");
    await writeFile(join(root, "ignored.ts"), "credential marker");
    await writeFile(join(root, "new.ts"), "export const added = true;\n");
    expect(
      await listGitInventory(root, {
        maxFiles: 50,
        maxOutputBytes: 100_000,
        timeoutMs: 5_000,
        excludedPaths: [],
      }),
    ).toContain("tracked.ts");
    const source = await gitDirectorySource(
      root,
      {
        maxFiles: 50,
        maxBytes: 100_000,
        maxFileBytes: 10_000,
        includeExtensions: [".ts"],
        excludedPrefixes: [],
      },
      { maxFiles: 50, maxOutputBytes: 100_000, timeoutMs: 5_000 },
      [],
    );
    const capture = await captureSource(
      source,
      {
        maxFiles: 50,
        maxBytes: 100_000,
        maxFileBytes: 10_000,
        includeExtensions: [".ts"],
        excludedPrefixes: [],
      },
      new AbortController().signal,
    );
    expect(capture.files.map((file) => file.path)).toEqual(["new.ts", "tracked.ts"]);
    expect(
      Buffer.from(capture.files.find((file) => file.path === "tracked.ts")!.bytes).toString(),
    ).toContain("value = 2");
    expect(JSON.stringify(capture)).not.toContain("credential marker");
  });

  it("captures only a pinned committed tree without checkout, filters, hooks, or index writes", async () => {
    const root = await repo();
    const hooks = join(root, ".git", "hooks");
    const hookMarker = join(root, "hook-ran");
    const hook = join(hooks, "pre-commit");
    await writeFile(join(root, "committed.ts"), "export const value = 'tree';\n");
    await writeFile(join(root, "mutable.ts"), "export const value = 'before';\n");
    await writeFile(join(root, ".env.local"), "FAKE_SECRET=fixture-only\n");
    await mkdir(join(root, "dist"));
    await writeFile(join(root, "dist", "bundle.ts"), "export const generated = true;\n");
    await execCommand(
      "git",
      ["add", "committed.ts", "mutable.ts", ".env.local", "dist/bundle.ts"],
      {
        launch: { kind: "direct" },
        cwd: root,
      },
    );
    await execCommand(
      "git",
      ["-c", "user.name=test", "-c", "user.email=test@example.invalid", "commit", "-qm", "initial"],
      {
        launch: { kind: "direct" },
        cwd: root,
      },
    );
    const head = (
      await execCommand("git", ["rev-parse", "HEAD"], { launch: { kind: "direct" }, cwd: root })
    ).stdout.trim();
    const indexBefore = await readFile(join(root, ".git", "index"));
    await mkdir(hooks, { recursive: true });
    await writeFile(hook, `#!/bin/sh\nprintf ran > '${hookMarker}'\n`);
    await chmod(hook, 0o755);
    await writeFile(join(root, "committed.ts"), "export const value = 'working';\n");
    await writeFile(join(root, "untracked.ts"), "export const value = 'new';\n");
    const source = await committedGitSource(
      root,
      head,
      {
        maxFiles: 50,
        maxOutputBytes: 100_000,
        timeoutMs: 5_000,
        excludedPaths: [],
      },
      {
        maxFiles: 50,
        maxBytes: 100_000,
        maxFileBytes: 10_000,
        includeExtensions: [".ts"],
        excludedPrefixes: [],
      },
    );
    const result = await captureSource(
      source,
      {
        maxFiles: 50,
        maxBytes: 100_000,
        maxFileBytes: 10_000,
        includeExtensions: [".ts"],
        excludedPrefixes: [],
      },
      new AbortController().signal,
    );
    expect(result.files.map((file) => file.path)).toEqual(["committed.ts", "mutable.ts"]);
    expect(JSON.stringify(result)).not.toContain("fixture-only");
    expect(Buffer.from(result.files[0]!.bytes).toString()).toContain("'tree'");
    expect(await readFile(join(root, ".git", "index"))).toEqual(indexBefore);
    expect(await readFile(join(root, "committed.ts"), "utf8")).toContain("'working'");
    await expect(readFile(hookMarker)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("derives hard exclusions from registered project and settings state", async () => {
    const root = await repo();
    const dataRoot = join(root, "runner-data");
    const worktrees = join(root, "custom-tasks");
    await mkdir(dataRoot);
    await mkdir(worktrees);
    await writeFile(join(root, "kept.ts"), "export const kept = true;\n");
    await writeFile(join(dataRoot, "private.ts"), "private marker");
    await writeFile(join(worktrees, "task.ts"), "task marker");
    const source = await registeredGitDirectorySource({
      project: {
        id: "sample",
        workingDirectory: root,
        worktree: { root: "custom-tasks" },
      } as never,
      settings: { worktree: { root: undefined } } as never,
      dataRoot,
      scanPolicy: {
        maxFiles: 50,
        maxBytes: 100_000,
        maxFileBytes: 10_000,
        includeExtensions: [".ts"],
        excludedPrefixes: [],
      },
      gitPolicy: { maxFiles: 50, maxOutputBytes: 100_000, timeoutMs: 5_000 },
      registeredProjectRoots: [root],
    });
    const result = await captureSource(
      source,
      {
        maxFiles: 50,
        maxBytes: 100_000,
        maxFileBytes: 10_000,
        includeExtensions: [".ts"],
        excludedPrefixes: [],
      },
      new AbortController().signal,
    );
    expect(result.files.map((file) => file.path)).toEqual(["kept.ts"]);
    expect(JSON.stringify(result)).not.toContain("private marker");
    expect(JSON.stringify(result)).not.toContain("task marker");
  });

  it("reflects tracked deletion and rename without changing the index", async () => {
    const root = await repo();
    await mkdir(join(root, "old"));
    await writeFile(join(root, "old", "file.ts"), "export const value = true;\n");
    await execCommand("git", ["add", "old/file.ts"], { launch: { kind: "direct" }, cwd: root });
    await execCommand(
      "git",
      ["-c", "user.name=test", "-c", "user.email=test@example.invalid", "commit", "-qm", "initial"],
      {
        launch: { kind: "direct" },
        cwd: root,
      },
    );
    const indexBefore = await readFile(join(root, ".git", "index"));
    await rename(join(root, "old", "file.ts"), join(root, "moved.ts"));
    const paths = await listGitInventory(root, {
      maxFiles: 50,
      maxOutputBytes: 100_000,
      timeoutMs: 5_000,
      excludedPaths: [],
    });
    expect(paths).toContain("moved.ts");
    expect(paths).not.toContain("old/file.ts");
    expect(await readFile(join(root, ".git", "index"))).toEqual(indexBefore);
  });
});

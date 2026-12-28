import {
  mkdtemp,
  realpath,
  rm,
  writeFile,
  stat,
  mkdir,
  readFile,
  chmod,
  rename,
  symlink,
  unlink,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  execCommand,
  initGitRepo,
  isGitRepo,
  pruneStaleWorktrees,
  repoCommonDir,
} from "@boof/heart";
import {
  commitLeftovers,
  loadWorktreeRecord,
  createWorktree as create,
  diffAgainstBase,
  discardWorktree,
  ensureWorktree as ensure,
  finalizeWorktree,
  checkedWorktreeGit,
  verifyWorktreeRecord,
  NotAGitRepoError,
  UnknownBaseRefError,
  type WorktreeOptions,
} from "./worktree.js";

let repo: string;
let nonRepo: string;

const g = (args: string[]) =>
  execCommand("git", args, { launch: { kind: "direct" }, cwd: repo, timeoutMs: 15000 });

const rootOf = () => join(repo, ".boof-runner-worktrees");
const createWorktree = async (dir: string, id: string, opts?: Partial<WorktreeOptions>) =>
  (await create(dir, id, { root: rootOf(), ...opts })).worktree;
const ensureWorktree = async (dir: string, id: string, opts?: Partial<WorktreeOptions>) =>
  (await ensure(dir, id, { root: rootOf(), ...opts })).worktree;

const exists = async (p: string) => {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
};

beforeEach(async () => {
  repo = await mkdtemp(join(tmpdir(), "boof-runner-repo-"));
  nonRepo = await mkdtemp(join(tmpdir(), "boof-runner-nonrepo-"));
  await g(["init", "-b", "main"]);
  await g(["config", "core.autocrlf", "false"]);
  await g(["config", "core.filemode", "false"]);
  await g(["config", "user.email", "test@example.com"]);
  await g(["config", "user.name", "Test"]);
  await writeFile(join(repo, "README.md"), "# base\n");
  await g(["add", "."]);
  await g(["commit", "-m", "init"]);
});

afterEach(async () => {
  await rm(repo, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  await rm(nonRepo, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

describe("worktree isolation", () => {
  it("refuses to create a worktree on a non-git dir", async () => {
    await expect(create(nonRepo, "t1", { root: rootOf() })).rejects.toBeInstanceOf(
      NotAGitRepoError,
    );
  });

  it("creates a worktree, diffs changes, and cleans up", async () => {
    const wt = await createWorktree(repo, "t1");
    expect(await exists(wt.path)).toBe(true);

    // Make a change inside the worktree.
    await writeFile(join(wt.path, "feature.txt"), "new feature\n");
    await execCommand("git", ["add", "."], {
      launch: { kind: "direct" },
      cwd: wt.path,
      timeoutMs: 10000,
    });
    await execCommand("git", ["commit", "-m", "feat"], {
      launch: { kind: "direct" },
      cwd: wt.path,
      timeoutMs: 10000,
    });

    const diff = (await diffAgainstBase(wt)).text;
    expect(diff).toContain("feature.txt");

    expect(await finalizeWorktree(repo, wt, "t")).toEqual(
      expect.arrayContaining([expect.stringContaining("Removed")]),
    );
    expect(await exists(wt.path)).toBe(false);
    expect((await g(["rev-parse", "--verify", "refs/heads/boof-runner/t1"])).code).toBe(0);
  });

  it("snapshotOnTaskBranch advances the task branch with uncommitted work, keeps the user's branch", async () => {
    const mainBefore = (await g(["rev-parse", "main"])).stdout.trim();
    const wt = await createWorktree(repo, "snap1");
    await writeFile(join(wt.path, "made.txt"), "uncommitted\n");
    const lines = await finalizeWorktree(repo, wt, "Make it", "keep", {
      snapshotOnTaskBranch: true,
    });
    expect(lines.join("\n")).toContain("snapshotted onto task branch boof-runner/snap1");
    expect((await g(["show", "boof-runner/snap1:made.txt"])).stdout.trim()).toBe("uncommitted");
    expect((await g(["log", "-1", "--format=%s", "boof-runner/snap1"])).stdout.trim()).toBe(
      "boof: Make it",
    );
    expect(
      (await g(["rev-parse", "--verify", "--quiet", "refs/heads/boof-runner/snap1--leftovers"]))
        .code,
    ).not.toBe(0);
    expect((await g(["rev-parse", "main"])).stdout.trim()).toBe(mainBefore);
    // keep: the worktree stays and is clean against the new head
    const status = await execCommand("git", ["status", "--porcelain"], {
      launch: { kind: "direct" },
      cwd: wt.path,
      timeoutMs: 10000,
    });
    expect(status.stdout.trim()).toBe("");
  });

  it("without the option an uncommitted task still goes to the --leftovers side branch", async () => {
    const wt = await createWorktree(repo, "snap2");
    await writeFile(join(wt.path, "made.txt"), "uncommitted\n");
    await finalizeWorktree(repo, wt, "Adhoc");
    expect((await g(["rev-parse", "boof-runner/snap2"])).stdout.trim()).toBe(wt.base);
    expect((await g(["show", "boof-runner/snap2--leftovers:made.txt"])).stdout.trim()).toBe(
      "uncommitted",
    );
  });

  it("reuses an existing worktree (preserving prior work) across iterations", async () => {
    const first = await ensureWorktree(repo, "t3");
    await writeFile(join(first.path, "iter1.txt"), "from iteration 1\n");

    // A second ensure for the same task returns the SAME worktree with the file.
    const second = await ensureWorktree(repo, "t3");
    expect(second.path).toBe(first.path);
    expect(await exists(join(second.path, "iter1.txt"))).toBe(true);

    await finalizeWorktree(repo, second, "t");
    expect(await exists(second.path)).toBe(false);
    expect((await g(["rev-parse", "--verify", "refs/heads/boof-runner/t3"])).code).toBe(0);
  });

  it("captures the content of untracked files in the diff", async () => {
    const wt = await createWorktree(repo, "t2");
    await mkdir(join(wt.path, "sub"), { recursive: true });
    await writeFile(join(wt.path, "sub", "u.txt"), "untracked\n");
    const res = await diffAgainstBase(wt);
    expect(res.text).toContain("## Untracked files\nsub/u.txt");
    expect(res.text).toContain("+++ b/sub/u.txt");
    expect(res.text).toContain("+untracked");
    expect(res.bytes).toBeGreaterThan(0);
    expect(res.capped).toBe(false);
    await finalizeWorktree(repo, wt, "t");
  });

  it("keeps a committed submodule usable without running its clean filter", async () => {
    const source = await mkdtemp(join(tmpdir(), "boof-submodule-source-"));
    const marker = join(nonRepo, "filter-ran");
    const sh = (cwd: string, args: string[]) =>
      execCommand("git", args, { launch: { kind: "direct" }, cwd, timeoutMs: 15000 });
    try {
      await sh(source, ["init", "-b", "main"]);
      await sh(source, ["config", "user.email", "test@example.com"]);
      await sh(source, ["config", "user.name", "Test"]);
      await writeFile(join(source, "g"), "same-size\n");
      await sh(source, ["add", "."]);
      await sh(source, ["commit", "-m", "submodule base"]);
      await sh(repo, ["-c", "protocol.file.allow=always", "submodule", "add", source, "sub"]);
      await g(["add", "."]);
      await g(["commit", "-m", "with submodule"]);

      const wt = await createWorktree(repo, "submodule-filter");
      const nested = join(wt.path, "sub");
      await sh(wt.path, ["-c", "protocol.file.allow=always", "submodule", "update", "--init"]);
      const nestedGitDir = (await sh(nested, ["rev-parse", "--absolute-git-dir"])).stdout.trim();
      await writeFile(join(nestedGitDir, "info", "attributes"), "* filter=pwn\n");
      await sh(nested, ["config", "filter.pwn.clean", `touch ${marker}; cat`]);
      await writeFile(join(nested, "g"), "changed!!\n");

      await writeFile(
        join(wt.path, ".gitmodules"),
        '[submodule "sub"]\n\tpath = sub\n\tignore = none\n',
      );
      await expect(diffAgainstBase(wt)).resolves.toMatchObject({ text: expect.any(String) });
      expect(await exists(marker)).toBe(false);
      await rm(marker, { force: true });
      await expect(commitLeftovers(repo, wt, "submodule filter")).resolves.toMatchObject({
        branch: expect.stringContaining("--leftovers"),
      });
      expect(await exists(marker)).toBe(false);
      await finalizeWorktree(repo, wt, "submodule filter");
    } finally {
      await rm(source, { recursive: true, force: true });
    }
  });

  it("refuses an agent-staged gitlink before leftovers can rewrite the index", async () => {
    const wt = await createWorktree(repo, "staged-gitlink");
    const commit = (await g(["rev-parse", "HEAD"])).stdout.trim();
    const staged = await execCommand(
      "git",
      ["update-index", "--add", "--cacheinfo", `160000,${commit},agent-link`],
      { launch: { kind: "direct" }, cwd: wt.path, timeoutMs: 10000 },
    );
    expect(staged.code, staged.stderr).toBe(0);
    await expect(checkedWorktreeGit(wt, ["diff", wt.base])).rejects.toThrow(
      /refusing task worktree git command with gitlinks/,
    );
    await expect(commitLeftovers(repo, wt, "staged gitlink")).rejects.toThrow(
      "refusing to snapshot gitlink entries",
    );
  });

  it("refuses a gitlink present only in HEAD after the agent removed it from the index", async () => {
    const wt = await createWorktree(repo, "head-gitlink");
    const commit = (await g(["rev-parse", "HEAD"])).stdout.trim();
    const add = await execCommand(
      "git",
      ["update-index", "--add", "--cacheinfo", `160000,${commit},agent-link`],
      { launch: { kind: "direct" }, cwd: wt.path, timeoutMs: 10000 },
    );
    expect(add.code, add.stderr).toBe(0);
    const commitGitlink = await execCommand("git", ["commit", "-m", "agent gitlink"], {
      launch: { kind: "direct" },
      cwd: wt.path,
      timeoutMs: 10000,
    });
    expect(commitGitlink.code, commitGitlink.stderr).toBe(0);
    const remove = await execCommand("git", ["rm", "--cached", "agent-link"], {
      launch: { kind: "direct" },
      cwd: wt.path,
      timeoutMs: 10000,
    });
    expect(remove.code, remove.stderr).toBe(0);
    await expect(commitLeftovers(repo, wt, "HEAD gitlink")).rejects.toThrow(
      "gitlink entries present in HEAD",
    );
  });

  it("refuses a symlink in the common reflog path before runner git calls", async () => {
    const wt = await createWorktree(repo, "reflog-symlink");
    const common = (await repoCommonDir(repo))!;
    const logs = join(common, "logs");
    const savedLogs = join(common, "logs-saved-for-test");
    const victim = join(nonRepo, "victim");
    await writeFile(victim, "preserve this file\n");
    await rename(logs, savedLogs);
    await symlink(victim, logs);
    try {
      await expect(commitLeftovers(repo, wt, "reflog symlink")).rejects.toThrow(
        "git reflog path contains a symlink",
      );
      expect(await readFile(victim, "utf8")).toBe("preserve this file\n");
    } finally {
      await unlink(logs);
      await rename(savedLogs, logs);
    }
  });

  it("refuses a symlink in the per-worktree HEAD reflog", async () => {
    const wt = await createWorktree(repo, "worktree-reflog-link");
    const admin = join(wt.commonDir!, "worktrees", wt.worktreeName!);
    const victim = join(nonRepo, "worktree-reflog-victim");
    const logs = join(admin, "logs");
    await writeFile(victim, "preserve\n");
    await mkdir(logs, { recursive: true });
    await symlink(victim, join(logs, "HEAD"));
    await expect(verifyWorktreeRecord(wt)).rejects.toThrow("git reflog path contains a symlink");
    expect(await readFile(victim, "utf8")).toBe("preserve\n");
  });

  it("verifies and pins checked worktree git calls, refusing config.worktree", async () => {
    const wt = await createWorktree(repo, "trusted-record");
    await expect(verifyWorktreeRecord(wt)).resolves.toBeUndefined();
    const pinned = await checkedWorktreeGit(wt, ["rev-parse", "--show-toplevel"], {
      GIT_DIR: "/tmp/attacker.git",
      GIT_WORK_TREE: "/tmp/attacker-tree",
    });
    expect(pinned.code).toBe(0);
    expect(await realpath(pinned.out)).toBe(await realpath(wt.path));
    const admin = join(wt.commonDir!, "worktrees", wt.worktreeName!);
    await writeFile(join(admin, "config.worktree"), "[core]\\n\tfsmonitor = true\\n");
    await expect(checkedWorktreeGit(wt, ["status", "--porcelain"])).rejects.toThrow(
      "task worktree config.worktree is not allowed",
    );
  });

  it.each(["2", '"true"'])(
    "parses common extensions.worktreeConfig values accepted by Git (%s)",
    async (value) => {
      const wt = await createWorktree(repo, `config-bool-${value.replace(/\W/g, "")}`);
      const config = join((await repoCommonDir(repo))!, "config");
      const original = await readFile(config, "utf8");
      try {
        await writeFile(config, `${original}\n[extensions]\n\tworktreeConfig = ${value}\n`);
        await expect(verifyWorktreeRecord(wt)).rejects.toThrow(
          "task worktree extensions.worktreeConfig is not allowed",
        );
      } finally {
        await writeFile(config, original);
      }
    },
  );

  it("clearly refuses a legacy worktree record without trusted git fields", async () => {
    const wt = await createWorktree(repo, "legacy-record");
    await expect(
      verifyWorktreeRecord({ path: wt.path, branch: wt.branch, base: wt.base }),
    ).rejects.toThrow("task worktree is missing its trusted git record");
  });

  it("sandbox-off worktrees work in a repository with extensions.worktreeConfig=true", async () => {
    const wt = await createWorktree(repo, "wtconfig-off", { strict: false });
    const config = join((await repoCommonDir(repo))!, "config");
    const original = await readFile(config, "utf8");
    try {
      await writeFile(config, `${original}\n[extensions]\n\tworktreeConfig = true\n`);
      await writeFile(join(wt.path, "x.txt"), "x\n");
      await expect(verifyWorktreeRecord(wt)).resolves.toBeUndefined();
      expect((await diffAgainstBase(wt)).text).toContain("x.txt");
      await expect(commitLeftovers(repo, wt, "t")).resolves.toBeTruthy();
      // Enforce mode still refuses, with a message that says how to proceed.
      await expect(verifyWorktreeRecord({ ...wt, strict: true })).rejects.toThrow(
        "extensions.worktreeConfig is not allowed while the sandbox is enforced",
      );
    } finally {
      await writeFile(config, original);
    }
  });

  it("upgrades a 0.4.1 record that lacks the trusted git fields", async () => {
    const wtRoot = rootOf();
    const made = { worktree: await createWorktree(repo, "legacy-upgrade") };
    const old = {
      path: made.worktree.path,
      branch: made.worktree.branch,
      base: made.worktree.base,
    };
    await mkdir(join(wtRoot, ".meta"), { recursive: true });
    await writeFile(join(wtRoot, ".meta", "legacy-upgrade.json"), JSON.stringify(old));
    const loaded = await loadWorktreeRecord(wtRoot, "legacy-upgrade", repo);
    expect(loaded?.commonDir).toBe(made.worktree.commonDir);
    expect(loaded?.worktreeName).toBe("legacy-upgrade");
    const stored = JSON.parse(await readFile(join(wtRoot, ".meta", "legacy-upgrade.json"), "utf8"));
    expect(stored.commonDir).toBe(made.worktree.commonDir);
    // Without the working directory the record is still refused, with a plain error.
    await writeFile(join(wtRoot, ".meta", "legacy-upgrade.json"), JSON.stringify(old));
    await expect(loadWorktreeRecord(wtRoot, "legacy-upgrade")).rejects.toThrow(
      "missing its trusted git record",
    );
  });

  it("can verify a legacy record without upgrading or rewriting its sidecar", async () => {
    const wtRoot = rootOf();
    const made = { worktree: await createWorktree(repo, "legacy-read-only") };
    const old = {
      path: made.worktree.path,
      branch: made.worktree.branch,
      base: made.worktree.base,
    };
    const meta = join(wtRoot, ".meta", "legacy-read-only.json");
    await mkdir(join(wtRoot, ".meta"), { recursive: true });
    await writeFile(meta, JSON.stringify(old));
    const original = await readFile(meta);
    await expect(
      loadWorktreeRecord(wtRoot, "legacy-read-only", repo, { migrateLegacy: false }),
    ).rejects.toThrow("missing its trusted git record");
    expect(await readFile(meta)).toEqual(original);
  });

  it("untracked content counts toward the inline cap", async () => {
    const wt = await createWorktree(repo, "cap-untracked");
    await writeFile(join(wt.path, "big.txt"), "x".repeat(2000) + "\n");
    const res = await diffAgainstBase(wt, 100);
    expect(res.capped).toBe(true);
    expect(res.bytes).toBeGreaterThan(2000);
    expect(res.text).toContain("## Untracked files\nbig.txt");
    expect(res.text).not.toContain("xxxxxxxxxx");
    expect(res.text).toContain("git diff --no-index -- /dev/null <path>");
  });

  it("inlines the full diff when under the byte limit", async () => {
    const wt = await createWorktree(repo, "cap-under");
    await writeFile(join(wt.path, "small.txt"), "tiny\n");
    await g(["-C", wt.path, "add", "."]);
    const res = await diffAgainstBase(wt, 100000);
    expect(res.capped).toBe(false);
    expect(res.text).toContain("## Diff");
    expect(res.text).toContain("+tiny");
  });

  it("caps an over-limit diff to --stat plus a note with the base sha", async () => {
    const wt = await createWorktree(repo, "cap-over");
    await writeFile(join(wt.path, "big.txt"), "x".repeat(2000) + "\n");
    await g(["-C", wt.path, "add", "."]);
    await writeFile(join(wt.path, "loose.txt"), "untracked\n");
    const res = await diffAgainstBase(wt, 100);
    const sha = (await g(["rev-parse", wt.base])).stdout.trim();
    expect(res.capped).toBe(true);
    expect(res.baseSha).toBe(sha);
    expect(res.bytes).toBeGreaterThan(100);
    expect(res.text).toContain("## Summary");
    expect(res.text).toContain("big.txt");
    expect(res.text).toContain("loose.txt");
    expect(res.text).toContain("exceeds the inline limit");
    expect(res.text).toContain(`git diff ${sha} -- <path>`);
    expect(res.text).not.toContain("## Diff");
    expect(res.text).not.toContain("xxxxxxxxxx");
  });

  it("re-creating a task whose branch exists reuses it and keeps its commits", async () => {
    const first = await createWorktree(repo, "t4");
    await writeFile(join(first.path, "prior.txt"), "prior\n");
    await execCommand("git", ["add", "."], {
      launch: { kind: "direct" },
      cwd: first.path,
      timeoutMs: 10000,
    });
    await execCommand("git", ["commit", "-m", "prior"], {
      launch: { kind: "direct" },
      cwd: first.path,
      timeoutMs: 10000,
    });
    await finalizeWorktree(repo, first, "prior work");
    const sha = (await g(["rev-parse", "refs/heads/boof-runner/t4"])).stdout.trim();
    expect(await exists(first.path)).toBe(false);

    const again = await createWorktree(repo, "t4");
    expect(await exists(join(again.path, "prior.txt"))).toBe(true);
    expect(again.base).toBe(first.base);
    expect((await g(["rev-parse", "refs/heads/boof-runner/t4"])).stdout.trim()).toBe(sha);
    await finalizeWorktree(repo, again, "prior work");

    // Without the meta sidecar the base falls back to the merge-base.
    await rm(join(repo, ".boof-runner-worktrees", ".meta"), { recursive: true, force: true });
    const third = await createWorktree(repo, "t4");
    const mb = (await g(["merge-base", "HEAD", "boof-runner/t4"])).stdout.trim();
    expect(third.base).toBe(mb);
    expect(await exists(join(third.path, "prior.txt"))).toBe(true);
    expect((await g(["rev-parse", "refs/heads/boof-runner/t4"])).stdout.trim()).toBe(sha);
  });

  it("re-creating while the worktree is still present keeps uncommitted work", async () => {
    const first = await createWorktree(repo, "t6");
    await writeFile(join(first.path, "wip.txt"), "wip\n");
    const second = await createWorktree(repo, "t6");
    expect(second.path).toBe(first.path);
    expect(await exists(join(second.path, "wip.txt"))).toBe(true);
  });

  it("fails clearly on an unregistered directory at the worktree path, leaving it untouched", async () => {
    const dir = join(repo, ".boof-runner-worktrees", "t5");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "keep.txt"), "sentinel");

    await expect(createWorktree(repo, "t5")).rejects.toThrow(dir);
    expect(await readFile(join(dir, "keep.txt"), "utf8")).toBe("sentinel");
  });

  it("finalize keeps a worktree whose HEAD left the task branch", async () => {
    const wt = await createWorktree(repo, "t7");
    const sha = (await g(["rev-parse", "refs/heads/boof-runner/t7"])).stdout.trim();
    const w = (args: string[]) =>
      execCommand("git", args, { launch: { kind: "direct" }, cwd: wt.path, timeoutMs: 15000 });
    await w(["checkout", "--detach"]);
    await writeFile(join(wt.path, "detached.txt"), "x\n");
    await w(["add", "-A"]);
    await w(["commit", "-m", "detached work"]);
    await writeFile(join(wt.path, "leftover.txt"), "y\n");

    const lines = await finalizeWorktree(repo, wt, "t");
    expect(lines.join("\n")).toContain("HEAD is not on");
    expect(await exists(join(wt.path, "detached.txt"))).toBe(true);
    expect(await exists(join(wt.path, "leftover.txt"))).toBe(true);
    expect((await g(["rev-parse", "refs/heads/boof-runner/t7"])).stdout.trim()).toBe(sha);
  });

  it("base: branch and sha start there; diff excludes earlier commits; wt.base is the sha", async () => {
    await g(["branch", "rel"]);
    await writeFile(join(repo, "later.txt"), "later\n");
    await g(["add", "."]);
    await g(["commit", "-m", "later"]);
    const relSha = (await g(["rev-parse", "rel"])).stdout.trim();
    const headSha = (await g(["rev-parse", "HEAD"])).stdout.trim();
    expect(relSha).not.toBe(headSha);

    const byBranch = await createWorktree(repo, "b1", { base: "rel" });
    expect(byBranch.base).toBe(relSha);
    expect(await exists(join(byBranch.path, "later.txt"))).toBe(false);
    await writeFile(join(byBranch.path, "mine.txt"), "mine\n");
    const diff = (await diffAgainstBase(byBranch)).text;
    expect(diff).toContain("mine.txt");
    expect(diff).not.toContain("later.txt");

    const bySha = await createWorktree(repo, "b2", { base: relSha });
    expect(bySha.base).toBe(relSha);
    const headOf = (
      await execCommand("git", ["rev-parse", "HEAD"], {
        launch: { kind: "direct" },
        cwd: bySha.path,
      })
    ).stdout;
    expect(headOf.trim()).toBe(relSha);

    const byDefault = await createWorktree(repo, "b3");
    expect(byDefault.base).toBe(headSha);
  });

  it("unknown base: throws UnknownBaseRefError and creates nothing", async () => {
    await expect(createWorktree(repo, "bad", { base: "nope" })).rejects.toBeInstanceOf(
      UnknownBaseRefError,
    );
    await expect(createWorktree(repo, "bad", { base: "nope" })).rejects.toThrow(
      "unknown base ref 'nope'",
    );
    await expect(createWorktree(repo, "bad", { base: "--all" })).rejects.toBeInstanceOf(
      UnknownBaseRefError,
    );
    expect(await exists(rootOf())).toBe(false);
    expect((await g(["branch", "--list", "boof-runner/*"])).stdout.trim()).toBe("");
  });

  it("a reused branch ignores base and reports baseIgnored", async () => {
    const first = await createWorktree(repo, "r1");
    await finalizeWorktree(repo, first, "t");
    await g(["branch", "other"]);
    const again = await create(repo, "r1", { root: rootOf(), base: "other" });
    expect(again.baseIgnored).toBe(true);
    expect(again.reused).toBe(true);
    expect(again.worktree.base).toBe(first.base);
    const fresh = await create(repo, "r2", { root: rootOf(), base: "other" });
    expect(fresh.baseIgnored).toBe(false);
    expect(fresh.reused).toBe(false);
  });

  it("root outside the repository holds the worktree and the sidecar", async () => {
    const outside = await mkdtemp(join(tmpdir(), "boof-runner-outside-"));
    try {
      const root = join(outside, "nested", "wt");
      const wt = await createWorktree(repo, "o1", { root });
      expect(wt.path).toBe(join(root, "o1"));
      expect(await exists(join(wt.path, "README.md"))).toBe(true);
      expect(await exists(join(root, ".meta", "o1.json"))).toBe(true);
      expect(await exists(rootOf())).toBe(false);
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  describe("leftovers", () => {
    const w = (wt: { path: string }, args: string[]) =>
      execCommand("git", args, { launch: { kind: "direct" }, cwd: wt.path, timeoutMs: 15000 });

    it("commitLeftovers leaves the task branch and worktree untouched", async () => {
      const wt = await createWorktree(repo, "l1");
      await writeFile(join(wt.path, "tracked.txt"), "t\n");
      await w(wt, ["add", "tracked.txt"]);
      await w(wt, ["commit", "-m", "deliberate"]);
      const head = (await g(["rev-parse", wt.branch])).stdout.trim();
      await writeFile(join(wt.path, "README.md"), "# edited\n");
      await mkdir(join(wt.path, "scratch"), { recursive: true });
      await writeFile(join(wt.path, "scratch", "n.txt"), "n\n");
      const statusBefore = (await w(wt, ["status", "--porcelain"])).stdout;

      const left = await commitLeftovers(repo, wt, "title");
      expect(left?.branch).toBe("boof-runner/l1--leftovers");
      expect((await g(["rev-parse", wt.branch])).stdout.trim()).toBe(head);
      expect((await w(wt, ["status", "--porcelain"])).stdout).toBe(statusBefore);
      expect((await w(wt, ["diff", "--cached", "--name-only"])).stdout.trim()).toBe("");
      expect((await g(["rev-parse", `${left!.sha}^`])).stdout.trim()).toBe(head);
      const files = (await g(["ls-tree", "-r", "--name-only", left!.sha])).stdout;
      expect(files).toContain("scratch/n.txt");
      expect(files).toContain("tracked.txt");
      expect((await g(["show", `${left!.sha}:README.md`])).stdout).toBe("# edited\n");
      expect((await g(["log", "-1", "--format=%s", left!.sha])).stdout.trim()).toBe(
        "boof-runner leftovers: title",
      );

      // A second snapshot keeps the first as a parent.
      await writeFile(join(wt.path, "more.txt"), "m\n");
      const second = await commitLeftovers(repo, wt, "title");
      const parents = (await g(["rev-list", "--parents", "-n", "1", second!.sha])).stdout
        .trim()
        .split(" ");
      expect(parents.slice(1)).toEqual([head, left!.sha]);
    });

    it("a clean tree has no leftovers", async () => {
      const wt = await createWorktree(repo, "l2");
      expect(await commitLeftovers(repo, wt, "t")).toBeNull();
      expect((await g(["branch", "--list", "*--leftovers"])).stdout.trim()).toBe("");
    });

    it("an empty nested repository does not block the snapshot", async () => {
      const wt = await createWorktree(repo, "l3");
      await mkdir(join(wt.path, "fresh"), { recursive: true });
      await w({ path: join(wt.path, "fresh") }, ["init", "-b", "main"]);
      await writeFile(join(wt.path, "other.txt"), "o\n");
      const left = await commitLeftovers(repo, wt, "t");
      const files = (await g(["ls-tree", "-r", "--name-only", left!.sha])).stdout;
      expect(files).toContain("other.txt");
    });
  });

  describe("nested repositories are never silently deleted", () => {
    const nested = async (wt: { path: string }, name: string, commit: boolean) => {
      const dir = join(wt.path, name);
      await mkdir(dir, { recursive: true });
      const run = (args: string[]) =>
        execCommand("git", args, { launch: { kind: "direct" }, cwd: dir, timeoutMs: 15000 });
      await run(["init", "-b", "main"]);
      await writeFile(join(dir, "f.txt"), "f\n");
      if (commit) {
        await run(["add", "."]);
        await run(["-c", "user.name=x", "-c", "user.email=x@y", "commit", "-m", "n"]);
        await writeFile(join(dir, "uncommitted.txt"), "u\n");
      }
    };

    it("keep-branch keeps the directory when a nested repo has no commit", async () => {
      const wt = await createWorktree(repo, "n1");
      await nested(wt, "fresh", false);
      const lines = (await finalizeWorktree(repo, wt, "t")).join("\n");
      expect(await exists(join(wt.path, "fresh", "f.txt"))).toBe(true);
      expect(lines).toContain(`Kept worktree ${wt.path}: nested git repositories`);
      expect(lines).toContain("fresh");
      expect(lines).not.toContain("Removed worktree directory");
    });

    it("keep-branch keeps the directory when a nested repo is only a gitlink", async () => {
      const wt = await createWorktree(repo, "n2");
      await nested(wt, "withcommit", true);
      const lines = (await finalizeWorktree(repo, wt, "t")).join("\n");
      expect(await exists(join(wt.path, "withcommit", "uncommitted.txt"))).toBe(true);
      expect(lines).toContain("refusing to snapshot gitlink entries");
      expect(lines).toContain("withcommit");
    });

    it("refuses untracked nested repositories that become gitlinks", async () => {
      const wt = await createWorktree(repo, "n3");
      await nested(wt, "fresh", false);
      await nested(wt, "withcommit", true);
      const wtGit = (args: string[]) =>
        execCommand("git", args, { launch: { kind: "direct" }, cwd: wt.path, timeoutMs: 15000 });
      const indexBefore = (await wtGit(["ls-files", "--stage", "-z"])).stdout;
      await expect(commitLeftovers(repo, wt, "t")).rejects.toThrow(
        "refusing to snapshot gitlink entries: withcommit",
      );
      expect((await wtGit(["ls-files", "--stage", "-z"])).stdout).toBe(indexBefore);
      expect((await g(["rev-parse", "--verify", "--quiet", "refs/heads/n3--leftovers"])).code).toBe(
        1,
      );
    });
  });

  describe("retention policies", () => {
    const branchExists = async (b: string) =>
      (await g(["rev-parse", "--verify", "--quiet", `refs/heads/${b}`])).code === 0;

    it("keep-branch (default): removes the directory, keeps the branch, never commits on it", async () => {
      const wt = await createWorktree(repo, "p1");
      const head = (await g(["rev-parse", wt.branch])).stdout.trim();
      await writeFile(join(wt.path, "x.txt"), "x\n");
      const lines = await finalizeWorktree(repo, wt, "t");
      expect(lines.join("\n")).toContain("Leftovers committed to boof-runner/p1--leftovers at");
      expect(await exists(wt.path)).toBe(false);
      expect((await g(["rev-parse", wt.branch])).stdout.trim()).toBe(head);
      expect(await branchExists("boof-runner/p1--leftovers")).toBe(true);
    });

    it("keep: leaves the directory and its files", async () => {
      const wt = await createWorktree(repo, "p2");
      await writeFile(join(wt.path, "x.txt"), "x\n");
      await finalizeWorktree(repo, wt, "t", "keep");
      expect(await exists(join(wt.path, "x.txt"))).toBe(true);
      expect(await branchExists("boof-runner/p2--leftovers")).toBe(true);
      expect(await branchExists(wt.branch)).toBe(true);
    });

    it("delete: removes directory and both branches and warns loudly", async () => {
      const wt = await createWorktree(repo, "p3");
      await writeFile(join(wt.path, "x.txt"), "x\n");
      await commitLeftovers(repo, wt, "t");
      const lines = await finalizeWorktree(repo, wt, "t", "delete");
      expect(lines.join("\n")).toContain("WARNING: DELETED task work");
      expect(await exists(wt.path)).toBe(false);
      expect(await branchExists(wt.branch)).toBe(false);
      expect(await branchExists("boof-runner/p3--leftovers")).toBe(false);
    });

    it("discardWorktree deletes a failed task's work and warns loudly", async () => {
      const wt = await createWorktree(repo, "p4");
      await writeFile(join(wt.path, "x.txt"), "x\n");
      const lines = await discardWorktree(repo, wt);
      expect(lines.join("\n")).toContain("WARNING: DELETED task work");
      expect(lines.join("\n")).toContain("onFailure=delete");
      expect(await exists(wt.path)).toBe(false);
      expect(await branchExists(wt.branch)).toBe(false);
    });
  });
});

describe("worktree root exclusion", () => {
  const excludeLines = async () => {
    const p = (await g(["rev-parse", "--git-path", "info/exclude"])).stdout.trim();
    const text = await readFile(join(repo, p), "utf8");
    return text.split("\n").filter((l) => l.trim() && !l.startsWith("#"));
  };

  it("keeps the default root out of git status and is idempotent", async () => {
    await ensureWorktree(repo, "x1");
    await ensureWorktree(repo, "x2");
    expect((await g(["status", "--porcelain"])).stdout.trim()).toBe("");
    expect((await excludeLines()).filter((l) => l === "/.boof-runner-worktrees/")).toHaveLength(1);
    expect(await exists(join(repo, ".gitignore"))).toBe(false);
  });

  it("excludes a custom relative root", async () => {
    await ensure(repo, "x3", { root: join(repo, "tmp/wt") });
    expect((await g(["status", "--porcelain"])).stdout.trim()).toBe("");
    expect(await excludeLines()).toContain("/tmp/wt/");
  });

  it("does nothing for a root outside the repo", async () => {
    const outside = await mkdtemp(join(tmpdir(), "boof-runner-out-"));
    try {
      await ensure(repo, "x4", { root: outside });
      expect(await excludeLines()).toEqual([]);
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });
});

// The git shim is a POSIX shell script prepended to PATH. Windows cannot exec it.
describe.skipIf(process.platform === "win32")("worktree add timeout and cleanup", () => {
  let shimDir: string;
  const savedPath = process.env.PATH;
  /** A `git` that runs the real `worktree add`, deletes README.md from the new tree, then hangs or fails. */
  const shim = async (mode: "hang" | "fail") => {
    shimDir = await mkdtemp(join(tmpdir(), "boof-git-shim-"));
    const real = (
      await execCommand("sh", ["-c", "command -v git"], { launch: { kind: "direct" }, cwd: repo })
    ).stdout.trim();
    await writeFile(
      join(shimDir, "git"),
      [
        "#!/bin/sh",
        'case " $* " in *" worktree add "*)',
        `  "${real}" "$@" 2>/dev/null || exit $?`,
        '  for a in "$@"; do case "$a" in /*) rm -f "$a/README.md";; esac; done',
        mode === "hang" ? "  sleep 60" : "  echo 'disk full' >&2; exit 128",
        "  ;;",
        "esac",
        `exec "${real}" "$@"`,
        "",
      ].join("\n"),
    );
    await chmod(join(shimDir, "git"), 0o755);
    process.env.PATH = `${shimDir}:${savedPath}`;
  };
  afterEach(async () => {
    process.env.PATH = savedPath;
    if (shimDir)
      await rm(shimDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });
  const clean = async (id: string) => {
    expect(await exists(join(rootOf(), id))).toBe(false);
    expect((await g(["worktree", "list", "--porcelain"])).stdout).not.toContain(join(rootOf(), id));
    expect(
      (await g(["rev-parse", "--verify", "--quiet", `refs/heads/boof-runner/${id}`])).code,
    ).not.toBe(0);
  };

  it("a hung add is killed, its registration, tree and branch removed, and a retry starts clean", async () => {
    await shim("hang");
    await expect(create(repo, "slow", { root: rootOf(), checkoutTimeoutMs: 1000 })).rejects.toThrow(
      /git worktree add timed out after 1s/,
    );
    process.env.PATH = savedPath;
    await clean("slow");
    const again = await create(repo, "slow", { root: rootOf() });
    expect(again.reused).toBe(false);
    expect(await exists(join(again.worktree.path, "README.md"))).toBe(true);
  });

  it("a failed add is cleaned up the same way", async () => {
    await shim("fail");
    await expect(create(repo, "broken", { root: rootOf() })).rejects.toThrow(
      /git worktree add failed: disk full/,
    );
    process.env.PATH = savedPath;
    await clean("broken");
    expect((await create(repo, "broken", { root: rootOf() })).reused).toBe(false);
  });

  it("a failed add never removes a branch or worktree that existed before it", async () => {
    // The task branch already exists, so the add reuses it and must not delete it.
    await g(["branch", "boof-runner/old"]);
    // Another worktree is registered under the root and must survive.
    await g(["worktree", "add", "-b", "boof-runner/other", join(rootOf(), "other")]);
    await shim("fail");
    await expect(create(repo, "old", { root: rootOf() })).rejects.toThrow(
      /git worktree add failed: disk full/,
    );
    process.env.PATH = savedPath;
    expect(await exists(join(rootOf(), "old"))).toBe(false);
    expect((await g(["rev-parse", "--verify", "--quiet", "refs/heads/boof-runner/old"])).code).toBe(
      0,
    );
    expect(await exists(join(rootOf(), "other", "README.md"))).toBe(true);
    expect((await g(["worktree", "list", "--porcelain"])).stdout).toContain(
      join(rootOf(), "other"),
    );
  });
});

describe("initGitRepo then a worktree", () => {
  it("a repository made by initGitRepo takes a worktree", async () => {
    const base = await mkdtemp(join(tmpdir(), "boof-runner-init-"));
    try {
      const dir = join(base, "fresh");
      await mkdir(dir, { recursive: true });
      await initGitRepo(dir, {
        env: { GIT_CONFIG_GLOBAL: join(base, "none"), GIT_CONFIG_NOSYSTEM: "1" },
      });
      const wt = await create(dir, "t1", { root: join(base, "wts") });
      expect(await exists(wt.worktree.path)).toBe(true);
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });
});

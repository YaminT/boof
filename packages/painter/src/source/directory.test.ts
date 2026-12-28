import { link, mkdtemp, mkdir, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { captureSource, clearDirectoryCaptureCache, directorySource } from "./directory.js";

const roots: string[] = [];
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "painter-source-"));
  roots.push(root);
  return root;
}
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const policy = {
  maxFiles: 20,
  maxBytes: 1024,
  maxFileBytes: 256,
  maxDepth: 8,
  maxTimeMs: 2000,
  includeExtensions: [".ts", ".tsx", ".js", ".jsx"],
  excludedPrefixes: [],
};

describe("directory source", () => {
  it("reuses cached bytes only for an unchanged nanosecond stat identity", async () => {
    clearDirectoryCaptureCache();
    const root = await fixture();
    const path = join(root, "source.ts");
    await writeFile(path, "export const value = 1;\n");
    const first = await captureSource(
      await directorySource(root, policy),
      policy,
      new AbortController().signal,
    );
    const unchangedTimings: Record<string, number> = {};
    const unchanged = await captureSource(
      await directorySource(root, policy),
      policy,
      new AbortController().signal,
      unchangedTimings,
    );
    expect(unchangedTimings.read ?? 0).toBe(0);
    expect(unchanged.files[0]!.hash).toBe(first.files[0]!.hash);

    await writeFile(path, "export const value = 2;\n");
    const changedTimings: Record<string, number> = {};
    const changed = await captureSource(
      await directorySource(root, policy),
      policy,
      new AbortController().signal,
      changedTimings,
    );
    expect(changedTimings.read).toBeGreaterThan(0);
    expect(changed.files[0]!.hash).not.toBe(first.files[0]!.hash);
    clearDirectoryCaptureCache();
  });

  it("captures workspace and Painter manifests outside the source extension allowlist", async () => {
    const root = await fixture();
    await mkdir(join(root, "packages", "app"), { recursive: true });
    await mkdir(join(root, ".boof"), { recursive: true });
    await writeFile(join(root, "package.json"), "{}\n");
    await writeFile(join(root, "packages", "app", "package.json"), "{}\n");
    await writeFile(join(root, ".boof", "painter.json"), "{}\n");
    await writeFile(join(root, "metadata.json"), "{}\n");
    const source = await directorySource(root, policy);
    const entries = [];
    for await (const entry of source.entries(new AbortController().signal))
      entries.push(entry.path);
    expect(entries).toEqual([".boof/painter.json", "package.json", "packages/app/package.json"]);
  });

  it("captures sorted eligible files, ignores ignored files and excludes protected paths", async () => {
    const root = await fixture();
    await mkdir(join(root, "src"));
    await writeFile(join(root, ".gitignore"), "ignored.ts\n");
    await writeFile(join(root, "src", "z.ts"), "export const z = 2;\n");
    await writeFile(join(root, "src", "a.ts"), "export const a = 1;\n");
    await writeFile(join(root, "ignored.ts"), "secret marker\n");
    await mkdir(join(root, "painter"));
    await writeFile(join(root, "painter", "private.ts"), "private marker\n");
    const source = await directorySource(root, policy, { excludedPaths: [join(root, "painter")] });
    const entries = [];
    for await (const entry of source.entries(new AbortController().signal))
      entries.push(entry.path);
    expect(entries).toEqual(["src/a.ts", "src/z.ts"]);
    const result = await captureSource(source, policy, new AbortController().signal);
    expect(result.files.map((file) => file.path)).toEqual(entries);
    expect(
      Buffer.concat(result.files.map((file) => Buffer.from(file.bytes))).toString(),
    ).not.toContain("private marker");
  });

  it("applies nested ignore rules and depth bounds", async () => {
    const root = await fixture();
    await mkdir(join(root, "nested"));
    await writeFile(join(root, "nested", ".gitignore"), "blocked.ts\n");
    await writeFile(join(root, "nested", "blocked.ts"), "must not be inventoried");
    await writeFile(join(root, "nested", "kept.ts"), "export const kept = true;\n");
    const source = await directorySource(root, policy);
    const result = await captureSource(source, policy, new AbortController().signal);
    expect(result.files.map((file) => file.path)).toEqual(["nested/kept.ts"]);
    await mkdir(join(root, "nested", "deeper"));
    await writeFile(join(root, "nested", "deeper", "deep.ts"), "x");
    await expect(
      captureSource(
        await directorySource(root, { ...policy, maxDepth: 1 }),
        policy,
        new AbortController().signal,
      ),
    ).rejects.toThrow(/depth/i);
  });

  it("refuses symlinks, hard links, non-code and path escapes before reading", async () => {
    const root = await fixture();
    const outside = await fixture();
    await writeFile(join(outside, "leak.ts"), "outside secret");
    await symlink(join(outside, "leak.ts"), join(root, "escape.ts"));
    await writeFile(join(root, "plain.txt"), "not code");
    const source = await directorySource(root, policy);
    await expect(captureSource(source, policy, new AbortController().signal)).rejects.toThrow(
      /unsafe|symlink|escape/i,
    );
    expect(await readFile(join(outside, "leak.ts"), "utf8")).toBe("outside secret");
  });

  it("rejects FIFO source paths without blocking for data", async () => {
    const root = await fixture();
    execFileSync("mkfifo", [join(root, "pipe.ts")]);
    await expect(
      captureSource(await directorySource(root, policy), policy, new AbortController().signal),
    ).rejects.toThrow(/non-regular|unsafe/i);
  });

  it("rejects a symlink replacement between inventory and descriptor open", async () => {
    const root = await fixture();
    const outside = await fixture();
    await writeFile(join(root, "source.ts"), "export const safe = true;\n");
    await writeFile(join(outside, "leak.ts"), "fixture outside bytes");
    const source = await directorySource(root, policy);
    const iterator = source.entries(new AbortController().signal)[Symbol.asyncIterator]();
    const candidate = await iterator.next();
    expect(candidate.done).toBe(false);
    await rename(join(root, "source.ts"), join(root, "held.ts"));
    await symlink(join(outside, "leak.ts"), join(root, "source.ts"));
    await expect(source.read(candidate.value!, new AbortController().signal)).rejects.toThrow(
      /unsafe|symlink|changed/i,
    );
    expect(await readFile(join(outside, "leak.ts"), "utf8")).toBe("fixture outside bytes");
  });

  it("retries when a file is added during capture and includes it in the returned inventory", async () => {
    clearDirectoryCaptureCache();
    const root = await fixture();
    await writeFile(join(root, "source.ts"), "export const source = 1;\n");
    const base = await directorySource(root, policy);
    let added = false;
    const source = {
      ...base,
      async read(entry: Parameters<typeof base.read>[0], signal: AbortSignal) {
        const bytes = await base.read(entry, signal);
        if (!added) {
          added = true;
          await writeFile(join(root, "added.ts"), "export const added = 2;\n");
        }
        return bytes;
      },
    };
    const captured = await captureSource(source, policy, new AbortController().signal);
    expect(captured.files.map((file) => file.path)).toEqual(["added.ts", "source.ts"]);
  });

  it("retries when an inventoried file is removed during capture", async () => {
    clearDirectoryCaptureCache();
    const root = await fixture();
    await writeFile(join(root, "source.ts"), "export const source = 1;\n");
    await writeFile(join(root, "stable.ts"), "export const stable = 2;\n");
    const base = await directorySource(root, policy);
    let removed = false;
    const source = {
      ...base,
      async read(entry: Parameters<typeof base.read>[0], signal: AbortSignal) {
        const bytes = await base.read(entry, signal);
        if (!removed) {
          removed = true;
          await rm(join(root, "source.ts"));
        }
        return bytes;
      },
    };
    const captured = await captureSource(source, policy, new AbortController().signal);
    expect(captured.files.map((file) => file.path)).toEqual(["stable.ts"]);
  });

  it("fails closed when an inventoried file is replaced by a symlink during capture", async () => {
    clearDirectoryCaptureCache();
    const root = await fixture();
    const outside = await fixture();
    await writeFile(join(root, "source.ts"), "export const source = 1;\n");
    await writeFile(join(outside, "leak.ts"), "private marker\n");
    const base = await directorySource(root, policy);
    const source = {
      ...base,
      async read(entry: Parameters<typeof base.read>[0], signal: AbortSignal) {
        const bytes = await base.read(entry, signal);
        await rm(join(root, "source.ts"), { force: true });
        await symlink(join(outside, "leak.ts"), join(root, "source.ts"));
        return bytes;
      },
    };
    await expect(captureSource(source, policy, new AbortController().signal)).rejects.toThrow(
      /unsafe|symlink/i,
    );
  });

  it("honors cancellation and file and total byte bounds", async () => {
    const root = await fixture();
    await writeFile(join(root, "large.ts"), "x".repeat(300));
    const source = await directorySource(root, policy);
    await expect(captureSource(source, policy, new AbortController().signal)).rejects.toThrow(
      /limit/i,
    );
    const controller = new AbortController();
    controller.abort();
    await expect(captureSource(source, policy, controller.signal)).rejects.toThrow(/cancel/i);
  });

  it("rejects hard-linked eligible source and never exposes ignored credential markers", async () => {
    const root = await fixture();
    await writeFile(join(root, "credential.ts"), "FAKE_API_KEY=fixture-only\n");
    await writeFile(join(root, ".gitignore"), "credential.ts\n");
    const clean = await directorySource(root, policy);
    const captured = await captureSource(clean, policy, new AbortController().signal);
    expect(captured.files).toHaveLength(0);
    expect(JSON.stringify(captured)).not.toContain("fixture-only");
    await writeFile(join(root, "source.ts"), "export const value = 1;\n");
    await link(join(root, "source.ts"), join(root, "alias.ts"));
    const unsafe = await directorySource(root, policy);
    await expect(captureSource(unsafe, policy, new AbortController().signal)).rejects.toThrow(
      /hard-linked/i,
    );
  });

  it("detects same-size, same-mtime replacement, retries once, and refuses repeated instability", async () => {
    let enumerations = 0;
    let reads = 0;
    let value = Buffer.from("before!");
    const source = {
      async *entries() {
        enumerations += 1;
        yield { path: "source.ts", size: value.length };
      },
      async read() {
        reads += 1;
        if (reads === 2) value = Buffer.from("after!!");
        return new Uint8Array(value);
      },
    };
    const accepted = await captureSource(
      source,
      { ...policy, maxFileBytes: 16 },
      new AbortController().signal,
    );
    expect(Buffer.from(accepted.files[0]!.bytes).toString()).toBe("after!!");
    expect(reads).toBe(4);
    expect(enumerations).toBe(4);

    let version = 0;
    const alwaysChanging = {
      async *entries() {
        yield { path: "source.ts", size: 7 };
      },
      async read() {
        version += 1;
        return new TextEncoder().encode(version % 2 ? "before!" : "after!!");
      },
    };
    await expect(
      captureSource(alwaysChanging, { ...policy, maxFileBytes: 16 }, new AbortController().signal),
    ).rejects.toThrow(/unstable/i);
  });
});

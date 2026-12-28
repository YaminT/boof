import { mkdtemp, mkdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  clearPainterFactsCache,
  readPainterCaptureSnapshot,
  readPainterFactsCache,
  writePainterCaptureSnapshot,
  writePainterFactsCache,
} from "./facts-cache.js";

describe("Painter private syntax-facts cache", () => {
  let root = "";
  afterEach(async () => {
    if (root) await rm(root, { recursive: true, force: true });
  });
  it("round-trips facts, clears only cache data, and rejects links or malformed state", async () => {
    root = await mkdtemp(join(tmpdir(), "painter-facts-"));
    const facts = {
      version: 1 as const,
      entries: {
        "src/a.ts": {
          fileHash: "a".repeat(64),
          adapter: "fake",
          adapterVersion: "1",
          facts: { imports: [], declarations: [], calls: [], diagnostics: [] },
        },
      },
    };
    await writePainterFactsCache(root, "demo", facts, async () => true);
    expect(await readPainterFactsCache(root, "demo")).toEqual(facts);
    const cacheFile = join(root, "painter", "demo", "cache", "syntax-facts.json");
    const mtime = (await stat(cacheFile)).mtimeMs;
    await new Promise((resolve) => setTimeout(resolve, 5));
    await writePainterFactsCache(root, "demo", facts, async () => true);
    expect((await stat(cacheFile)).mtimeMs).toBe(mtime);
    await clearPainterFactsCache(root, "demo");
    expect(await readPainterFactsCache(root, "demo")).toBeUndefined();
    const cacheDir = join(root, "painter", "demo", "cache");
    await mkdir(cacheDir, { recursive: true });
    const outside = join(root, "outside.json");
    await writeFile(outside, JSON.stringify(facts));
    await symlink(outside, join(cacheDir, "syntax-facts.json"));
    await expect(readPainterFactsCache(root, "demo")).rejects.toThrow(/unsafe|malformed/);
    await rm(join(cacheDir, "syntax-facts.json"));
    await writeFile(join(cacheDir, "syntax-facts.json"), "{}");
    await expect(readPainterFactsCache(root, "demo")).resolves.toBeUndefined();
    expect(await readFile(outside, "utf8")).toContain("fake");
  });
  it("does not write when access is revoked before the write", async () => {
    root = await mkdtemp(join(tmpdir(), "painter-cache-revoke-"));
    for (const allowed of [0, 1]) {
      let calls = 0;
      await expect(
        writePainterFactsCache(
          root,
          "shop",
          { version: 1, entries: {} } as never,
          async () => calls++ < allowed,
        ),
      ).rejects.toThrow(/no longer authorized/);
      expect(await readPainterFactsCache(root, "shop")).toBeUndefined();
    }
  });
  it("requires an authorization callback for every write", async () => {
    root = await mkdtemp(join(tmpdir(), "painter-cache-required-"));
    await expect(
      // @ts-expect-error stillAuthorized is required
      writePainterFactsCache(root, "shop", { version: 1, entries: {} } as never),
    ).rejects.toThrow(/authorization/);
    expect(await readPainterFactsCache(root, "shop")).toBeUndefined();
  });
  it("round-trips an authorized capture snapshot and ignores corrupt or revoked snapshots", async () => {
    root = await mkdtemp(join(tmpdir(), "painter-capture-snapshot-"));
    const snapshot = {
      version: 1 as const,
      capturedAtMs: Date.now(),
      ownerKeyHash: "d".repeat(64),
      rootRealpath: "/project",
      rootDev: "1",
      engineVersion: "painter-engine-v1",
      adapterVersion: "javascript:1",
      policyHash: "b".repeat(64),
      graphDigest: "a".repeat(64),
      graphText: "{}",
      files: { "src/a.ts": { statKey: "1:2:3:4:5", hash: "c".repeat(64) } },
    };
    await writePainterCaptureSnapshot(root, "demo", snapshot, async () => true);
    expect(await readPainterCaptureSnapshot(root, "demo")).toEqual(snapshot);
    await expect(
      writePainterCaptureSnapshot(root, "demo", snapshot, async () => false),
    ).rejects.toThrow(/no longer authorized/);
    const file = join(root, "painter", "demo", "cache", "capture-snapshot.json");
    await writeFile(file, "not-json");
    expect(await readPainterCaptureSnapshot(root, "demo")).toBeUndefined();
  });
});

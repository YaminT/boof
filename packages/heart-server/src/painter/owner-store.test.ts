import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PainterEditConflict, PainterOwnerStore } from "./owner-store.js";

describe("Painter owner edit store", () => {
  let root = "";
  afterEach(async () => {
    if (root) await rm(root, { recursive: true, force: true });
  });
  it("isolates owners and enforces revision checked edits", async () => {
    root = await mkdtemp(join(tmpdir(), "painter-owner-"));
    const store = new PainterOwnerStore(root, "shop", "owner_a1", {
      stillAuthorized: async () => true,
    });
    const first = await store.save(0, {
      scope: "project",
      target: "n_1",
      note: "private",
      x: 15,
      y: 30,
      pinned: true,
    });
    expect(first.revision).toBe(1);
    expect(first.edits).toHaveLength(1);
    await expect(
      store.save(0, { scope: "project", target: "n_1", note: "stale" }),
    ).rejects.toBeInstanceOf(PainterEditConflict);
    const other = await new PainterOwnerStore(root, "shop", "owner_b2", {
      stillAuthorized: async () => true,
    }).read();
    expect(other).toEqual({ schema: 1, revision: 0, edits: [], sections: [] });
  });
  it("persists editable sections in the owner state", async () => {
    root = await mkdtemp(join(tmpdir(), "painter-owner-sections-"));
    const store = new PainterOwnerStore(root, "shop", "owner_a1", {
      stillAuthorized: async () => true,
    });
    const first = await store.save(0, {
      kind: "section",
      op: "upsert",
      section: { id: "sec_app", label: "Application", members: ["n_app", "n_lib"] },
    });
    expect(first.sections).toEqual([
      { id: "sec_app", label: "Application", members: ["n_app", "n_lib"] },
    ]);
    expect((await store.read()).sections).toEqual(first.sections);
  });
  it("keeps old state intact when a write exceeds the owner quota", async () => {
    root = await mkdtemp(join(tmpdir(), "painter-owner-"));
    const store = new PainterOwnerStore(root, "shop", "owner_a1", {
      maxBytes: 128,
      stillAuthorized: async () => true,
    });
    await expect(
      store.save(0, { scope: "project", target: "n_1", note: "x".repeat(500) }),
    ).rejects.toThrow(/quota/i);
    expect(await store.read()).toEqual({ schema: 1, revision: 0, edits: [], sections: [] });
    const state = await readFile(
      join(root, "painter-edits", "shop", "owners", "owner_a1", "state.json"),
      "utf8",
    ).catch(() => "");
    expect(state).toBe("");
  });
  it("rejects an oversized restored owner state before accepting its edits", async () => {
    root = await mkdtemp(join(tmpdir(), "painter-owner-"));
    const dir = join(root, "painter-edits", "shop", "owners", "owner_a1");
    const { mkdir } = await import("node:fs/promises");
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, "state.json"),
      JSON.stringify({
        schema: 1,
        revision: 1,
        edits: [{ scope: "project", target: "n_1", note: "x".repeat(200) }],
      }),
    );
    const store = new PainterOwnerStore(root, "shop", "owner_a1", {
      maxBytes: 128,
      stillAuthorized: async () => true,
    });
    await expect(store.read()).rejects.toThrow(/malformed/);
  });
  it("refuses an owner-state symlink", async () => {
    root = await mkdtemp(join(tmpdir(), "painter-owner-"));
    const target = join(root, "outside.json");
    await writeFile(target, JSON.stringify({ schema: 1, revision: 1, edits: [] }));
    const dir = join(root, "painter-edits", "shop", "owners", "owner_a1");
    const { mkdir } = await import("node:fs/promises");
    await mkdir(dir, { recursive: true });
    await symlink(target, join(dir, "state.json"));
    await expect(
      new PainterOwnerStore(root, "shop", "owner_a1", { stillAuthorized: async () => true }).read(),
    ).rejects.toThrow(/malformed/);
  });
  it("requires checked orphan reattachment and offers a revision-checked undo", async () => {
    root = await mkdtemp(join(tmpdir(), "painter-owner-"));
    const store = new PainterOwnerStore(root, "shop", "owner_a1", {
      stillAuthorized: async () => true,
    });
    await store.save(0, {
      scope: "project",
      target: "n_old",
      x: 11,
      y: -8,
      pinned: true,
      note: "keep",
    });
    await expect(store.reattach(1, "n_old", "n_live", () => false)).rejects.toThrow(
      "current target",
    );
    const result = await store.reattach(1, "n_old", "n_live", (id) => id === "n_live");
    expect(result.state.edits).toEqual([
      { scope: "project", target: "n_live", x: 11, y: -8, pinned: true, note: "keep" },
    ]);
    const undone = await store.undoReattach(2, result.undo);
    expect(undone.edits).toEqual([
      { scope: "project", target: "n_old", x: 11, y: -8, pinned: true, note: "keep" },
    ]);
    await expect(store.undoReattach(2, result.undo)).rejects.toBeInstanceOf(PainterEditConflict);
  });
});

describe("Painter owner store write-time authorization", () => {
  let scratch = "";
  afterEach(async () => {
    if (scratch) await rm(scratch, { recursive: true, force: true });
  });
  it("writes nothing when revoked before staging, after the lock, or while waiting for it", async () => {
    const { withProcessLock } = await import("@boof/heart");
    const { mkdir, readdir } = await import("node:fs/promises");
    for (const revokeAfter of [0, 1, 2]) {
      scratch = await mkdtemp(join(tmpdir(), "painter-owner-revoke-"));
      let calls = 0;
      const store = new PainterOwnerStore(scratch, "shop", "owner_a1", {
        lock: { lockPollMs: 5 },
        stillAuthorized: async () => calls++ < revokeAfter,
      });
      const edit = { scope: "project", target: "n_1" as const, note: "x" };
      if (revokeAfter === 2) {
        // Hold the lock while the writer waits; revoke happens during the wait.
        await mkdir(join(scratch, "painter", ".locks"), { recursive: true });
        const lockPath = join(scratch, "painter", ".locks", "shop.owner_a1.edit.lock");
        let pending: Promise<unknown> = Promise.resolve();
        await withProcessLock(
          lockPath,
          {},
          async () => {
            pending = store.save(0, edit).catch((error: Error) => error);
            await new Promise((resolve) => setTimeout(resolve, 60));
            calls = 99; // revoked while the writer is queued behind the lock
          },
          () => new Error("busy"),
        );
        expect(await pending).toMatchObject({ name: "PainterOwnerUnauthorized" });
      } else {
        await expect(store.save(0, edit)).rejects.toThrow(/withdrawn/);
      }
      const owners = join(scratch, "painter-edits", "shop", "owners");
      expect(await readdir(owners).catch(() => [])).toEqual([]);
      await rm(scratch, { recursive: true, force: true });
    }
  });

  it("requires a stillAuthorized callback", () => {
    // @ts-expect-error stillAuthorized is required
    expect(() => new PainterOwnerStore("/tmp/unused", "shop", "owner_a1")).toThrow(
      /stillAuthorized/,
    );
    // @ts-expect-error stillAuthorized is required
    expect(() => new PainterOwnerStore("/tmp/unused", "shop", "owner_a1", {})).toThrow(
      /stillAuthorized/,
    );
  });
});

it("does not reseed after deletion and saves a hierarchy atomically", async () => {
  const root = await mkdtemp(join(tmpdir(), "painter-seed-"));
  try {
    const store = new PainterOwnerStore(root, "shop", "owner_a1", {
      stillAuthorized: async () => true,
    });
    await store.seedSections([{ id: "sec_a", label: "A", members: [] }]);
    const deleted = await store.save(0, { kind: "section", op: "delete", id: "sec_a" });
    expect((await store.seedSections([{ id: "sec_a", label: "A", members: [] }])).sections).toEqual(
      [],
    );
    expect(deleted.seedVersion).toBe(1);
    const saved = await store.save(deleted.revision, {
      kind: "sections",
      sections: [
        { id: "sec_a", label: "A", members: [] },
        { id: "sec_b", label: "B", parentId: "sec_a", members: [] },
      ],
    });
    expect(saved.sections).toHaveLength(2);
    await expect(
      store.save(saved.revision, {
        kind: "sections",
        sections: [{ id: "sec_a", label: "A", parentId: "sec_a", members: [] }],
      }),
    ).rejects.toThrow(/cycle/);
    expect((await store.read()).revision).toBe(saved.revision);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PainterDraftStore, draftBatch, type DraftBatch } from "./draft-store.js";

const batch = (over: Partial<DraftBatch> = {}): DraftBatch => ({
  batchId: "batch_00000001",
  prompt: "Do the thing",
  writeFileIds: [],
  contextFileIds: [],
  verify: [],
  intents: [
    {
      id: "int_a",
      kind: "addModule",
      sectionId: "sec_returns",
      name: "Returns",
      purpose: "Refunds",
      parentId: null,
      folder: "src/returns",
      responsibility: "",
    },
  ],
  ...over,
});
let root = "";
afterEach(async () => root && (await rm(root, { recursive: true, force: true })));
const open = async (authorized = async () => true) => {
  root = root || (await mkdtemp(join(tmpdir(), "painter-drafts-")));
  return new PainterDraftStore(root, "p1", "owner_abc", { stillAuthorized: authorized });
};
const never = async () => false;

describe("Painter draft store", () => {
  it("persists a batch privately, revision-checks saves and survives reload", async () => {
    const store = await open();
    expect(await store.read()).toEqual({ schema: 1, revision: 0, batch: null });
    const saved = await store.save(
      0,
      batch(),
      { basis: { publicationId: "x", graphDigest: "g", ownerRevision: 2 } },
      never,
    );
    expect(saved).toMatchObject({ revision: 1, basis: { ownerRevision: 2 } });
    expect((await (await open()).read()).batch).toEqual(batch());
    await expect(store.save(0, batch({ prompt: "other" }), {}, never)).rejects.toMatchObject({
      code: "edit_revision_conflict",
    });
    expect((await store.read()).batch?.prompt).toBe("Do the thing");
    const file = join(store.dir, "drafts.json");
    expect((await stat(file)).mode & 0o077).toBe(0);
    expect(JSON.parse(await readFile(file, "utf8")).revision).toBe(1);
    expect((await store.save(1, null, {}, never)).batch).toBeNull();
  });

  it("rejects an invalid or contradictory batch without touching the saved draft", async () => {
    const store = await open();
    await store.save(0, batch(), {}, never);
    for (const bad of [
      { ...batch(), intents: [], prompt: "" },
      { ...batch(), writeFileIds: ["not-a-node"] },
      { ...batch(), batchId: "x" },
    ])
      await expect(store.save(1, bad as DraftBatch, {}, never)).rejects.toThrow();
    expect((await store.read()).revision).toBe(1);
    expect(draftBatch.safeParse(batch()).success).toBe(true);
  });

  it("refuses a batch id that already produced a task, and unauthorized writes", async () => {
    const store = await open();
    await expect(store.save(0, batch(), {}, async () => true)).rejects.toMatchObject({
      code: "painter_batch_submitted",
    });
    expect((await store.read()).revision).toBe(0);
    await expect((await open(async () => false)).save(0, batch(), {}, never)).rejects.toMatchObject(
      { code: "owner_write_unauthorized" },
    );
  });

  it("clears only the submitted batch and advances the revision", async () => {
    const store = await open();
    await store.save(0, batch(), {}, never);
    await store.locked(async () => {
      const current = await store.read();
      expect((await store.clearLocked(current, "batch_other00")).revision).toBe(1);
      const cleared = await store.clearLocked(current, "batch_00000001");
      expect(cleared).toMatchObject({ revision: 2, batch: null });
    });
  });

  it("keeps a maximum-size batch intact or rejects it loudly (never truncates)", async () => {
    const store = await open();
    const big = batch({
      writeFileIds: Array.from({ length: 500 }, (_, i) => `n_file_${i}`),
      contextFileIds: Array.from({ length: 1000 }, (_, i) => `n_ctx_${i}`),
    });
    expect((await store.save(0, big, {}, never)).batch?.contextFileIds).toHaveLength(1000);
    expect(
      draftBatch.safeParse({ ...big, writeFileIds: [...big.writeFileIds, "n_extra"] }).success,
    ).toBe(false);
  });

  it("validates the moveModule intent shape", () => {
    const intent = {
      id: "int_move",
      kind: "moveModule",
      sectionId: "sec_order",
      destinationParentId: null,
      destinationFolder: "src/order",
      targetPaths: { n_a: "src/order/a.ts" },
      retainedFileIds: ["n_b"],
      purpose: "tidy",
    };
    const ok = (over: object) =>
      draftBatch.safeParse(batch({ intents: [{ ...intent, ...over } as never] })).success;
    expect(ok({})).toBe(true);
    expect(ok({ destinationParentId: "sec_cart" })).toBe(true);
    expect(ok({ destinationParentId: undefined })).toBe(false);
    expect(ok({ targetPaths: { bad: "x" } })).toBe(false);
    expect(ok({ retainedFileIds: ["bad"] })).toBe(false);
    expect(ok({ destinationFolder: "" })).toBe(false);
    expect(ok({ extra: 1 })).toBe(false);
    expect(ok({ retainedFileIds: Array.from({ length: 501 }, (_, i) => `n_${i}`) })).toBe(false);
    expect(
      ok({
        targetPaths: Object.fromEntries(Array.from({ length: 501 }, (_, i) => [`n_${i}`, "p"])),
      }),
    ).toBe(false);
  });
});

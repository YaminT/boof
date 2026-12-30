import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  PainterTaskLinkStore,
  buildTaskScopes,
  summarizeBundle,
  summarizeCard,
  taskState,
  type TaskLink,
} from "./task-links.js";

const link = (over: Partial<TaskLink> = {}): TaskLink => ({
  batchId: "batch_00000001",
  status: "created",
  kind: "batch",
  taskId: "t1",
  createdAt: "2026-12-30T00:00:00.000Z",
  targetSectionIds: ["sec_checkout", "sec_order", "sec_catalog"],
  ownerSectionIds: ["sec_order", "sec_catalog"],
  explicitSectionIds: [],
  files: [{ path: "a.ts", fileId: "n_a", role: "write" }],
  relationIds: [],
  proposedEndpoints: [
    {
      intentId: "int_1",
      kind: "import",
      fromId: "n_a",
      toId: "n_c",
      fromSectionId: "sec_order",
      toSectionId: "sec_catalog",
      fromFileId: "n_a",
      toFileId: "n_c",
      purpose: "",
    },
  ],
  reviewedScope: {
    digest: "d",
    willChange: [],
    contextOnly: [],
    verify: { commands: [], tests: [] },
    summary: [],
    sectionNames: {},
    snapshot: { id: "s", digest: "g" },
    ownerRevision: 0,
  },
  ...over,
});
const task = (id: string, status: string, labels: string[] = [], questions = "none") => ({
  id,
  status,
  labels,
  questions,
});
const set = (...v: string[]) => new Set(v);
let root = "";
afterEach(async () => root && (await rm(root, { recursive: true, force: true })));

describe("task states and roll-up", () => {
  it("maps store statuses; draft is never queued", () => {
    expect(taskState(task("a", "draft"))).toBe("draft");
    expect(taskState(task("a", "pending"))).toBe("queued");
    expect(taskState(task("a", "action"))).toBe("needs_input");
    expect(taskState(task("a", "running", [], "pending"))).toBe("needs_input");
    expect(taskState(task("a", "stopped"))).toBe("failed");
    expect(taskState(task("a", "archived"))).toBeNull();
  });

  it("rolls a task onto its endpoint modules and parents, deduping ids, by priority", () => {
    const scopes = buildTaskScopes(
      [link(), link({ batchId: "batch_00000002", taskId: "t2" })],
      [task("t1", "draft"), task("t2", "failed")],
      () => undefined,
    );
    const checkout = summarizeCard(scopes, {
      subtree: set("sec_checkout", "sec_order"),
      ancestors: set(),
      files: set("n_a"),
    });
    expect(checkout).toMatchObject({ state: "failed", total: 2, taskIds: ["t1", "t2"] });
    expect(checkout.counts).toMatchObject({ draft: 1, failed: 1, queued: 0 });
    const catalog = summarizeCard(scopes, {
      subtree: set("sec_catalog"),
      ancestors: set(),
      files: set("n_c"),
    });
    expect(catalog).toMatchObject({ state: "failed", total: 2 });
    expect(
      summarizeCard(scopes, { subtree: set("sec_cart"), ancestors: set(), files: set("n_z") }),
    ).toMatchObject({ state: "none", total: 0 });
    expect(
      summarizeBundle(scopes, { relationIds: [], fromFiles: set("n_a"), toFiles: set("n_c") })
        .total,
    ).toBe(2);
  });

  it("marks parent-targeted tasks as inherited and counts legacy label tasks", () => {
    const scopes = buildTaskScopes(
      [link({ explicitSectionIds: ["sec_checkout"], ownerSectionIds: ["sec_checkout"] })],
      [
        task("t1", "pending"),
        task("old", "running", ["painter", "painter-sec_cart", "painter-n_q"]),
      ],
      (target) =>
        target === "sec_cart"
          ? { sectionId: "sec_cart" }
          : target === "n_q"
            ? { fileIds: ["n_q"] }
            : undefined,
    );
    const child = summarizeCard(scopes, {
      subtree: set("sec_order"),
      ancestors: set("sec_checkout"),
      files: set(),
    });
    expect(child).toMatchObject({ state: "queued", inherited: true });
    const cart = summarizeCard(scopes, {
      subtree: set("sec_cart"),
      ancestors: set(),
      files: set(),
    });
    expect(cart).toMatchObject({ state: "running", legacy: true, taskIds: ["old"] });
    expect(
      summarizeCard(scopes, { subtree: set(), ancestors: set(), files: set("n_q") }).total,
    ).toBe(1);
  });
});

describe("task link store", () => {
  it("persists more than 49 targets and never downgrades a created link", async () => {
    root = await mkdtemp(join(tmpdir(), "painter-links-"));
    const store = new PainterTaskLinkStore(root, "p1", "owner_abc", {
      stillAuthorized: async () => true,
    });
    const many = Array.from({ length: 300 }, (_, i) => `sec_x${i}`);
    await store.put(link({ status: "creating", taskId: undefined, targetSectionIds: many }));
    expect((await store.find("batch_00000001"))?.status).toBe("creating");
    await store.put(link({ targetSectionIds: many }));
    const stored = await store.put(link({ status: "creating", taskId: undefined }));
    expect(stored.status).toBe("created");
    const read = await store.find("batch_00000001");
    expect(read?.taskId).toBe("t1");
    expect(read?.targetSectionIds).toHaveLength(300);
    await expect(
      new PainterTaskLinkStore(root, "p1", "owner_abc", { stillAuthorized: async () => false }).put(
        link({ batchId: "batch_00000009" }),
      ),
    ).rejects.toMatchObject({ code: "owner_write_unauthorized" });
  });
});

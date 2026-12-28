import { rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AuthStore, type Scope } from "@boof/heart";
import { MockTool, ToolRegistry } from "@boof/runner";
import { TaskService } from "../api/index.js";
import {
  createPainterLab,
  PAINTER_RO,
  PAINTER_RW,
  type PainterLab,
} from "./test-support/test-lab.js";

// A11–A14 lifecycle driven through the real operation path: REST -> auth -> painter.run -> service,
// with a disposable data root, a disposable git checkout and locally minted scoped keys. No model, no network.
type Json = Record<string, any>;
let lab: PainterLab;
let repo: string;
let service: TaskService;
let authStore: AuthStore;
const RW = PAINTER_RW;
const RO = PAINTER_RO;
const git = (...args: string[]) => lab.git(...args);
const commit = (msg: string) => lab.commit(msg);

beforeEach(async () => {
  lab = await createPainterLab({
    "src/a.ts": 'import { b } from "./b";\nexport const a = b + 1;\n',
    "src/b.ts": "export const b = 1;\n",
  });
  ({ repo, service, authStore } = lab);
});
afterEach(async () => {
  await lab.close();
});

const mint = (scopes: Scope[]) => lab.mint(scopes);
const appFor = (svc: TaskService, store: AuthStore) => lab.app(svc, store);
function client(app: ReturnType<typeof appFor>, key: string | null) {
  return async (request: Json): Promise<{ status: number; body: Json }> => {
    const res = await app.request("http://localhost/api/v1/projects/shop/painter", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(key ? { authorization: `Bearer ${key}` } : {}),
      },
      body: JSON.stringify({ projectId: "shop", request }),
    });
    return { status: res.status, body: (await res.json().catch(() => ({}))) as Json };
  };
}
const ok = (r: { status: number; body: Json }, label: string) => {
  expect(r.status, `${label}: ${JSON.stringify(r.body)}`).toBe(200);
  return r.body.result as Json;
};
const nodeId = (view: Json, label: string): string => {
  const node = view.projection.nodes.find((n: Json) => n.label === label);
  expect(node, `node ${label}`).toBeTruthy();
  return node.id;
};

describe("Painter A11-A14 owner lifecycle over the real operation path", () => {
  it("paints, saves, repaints, restores, reattaches, enforces read-only and conflicts", async () => {
    const app = appFor(service, authStore);
    const rwKey = await mint(RW);
    const rw = client(app, rwKey);
    const ro = client(app, await mint(RO));
    const other = client(app, await mint(RW));
    const keyless = client(app, null);

    // Keyless is refused before any work happens.
    expect([401, 403]).toContain((await keyless({ action: "status" })).status);

    // A1/A11: paint, then reach both directions of the import from the file index.
    const painted = ok(await rw({ action: "paint", mode: "rebuild" }), "paint");
    const first = painted.publication.id as string;
    const view1 = ok(await rw({ action: "view", at: first, mode: "files" }), "files view");
    const aId = nodeId(view1, "a.ts");
    const bId = nodeId(view1, "b.ts");
    const uses = ok(await rw({ action: "node", at: first, nodeId: aId, section: "uses" }), "uses");
    const usedBy = ok(
      await rw({
        action: "node",
        at: first,
        nodeId: view1.projection.nodes.find((n: Json) => n.parent === bId).id,
        section: "usedBy",
      }),
      "usedBy",
    );
    expect(uses.relations.some((r: Json) => r.from === aId)).toBe(true);
    expect(usedBy.relations.some((r: Json) => r.from === aId)).toBe(true);

    // A12: save a note, position and pin; a second pin stays isolated from the first.
    const s1 = ok(
      await rw({
        action: "save",
        at: first,
        expectedRevision: 0,
        patch: { scope: "files", target: aId, note: "owner note", x: 120, y: 80, pinned: true },
      }),
      "save a",
    );
    expect(s1.state.revision).toBe(1);
    const s2 = ok(
      await rw({
        action: "save",
        at: first,
        expectedRevision: 1,
        patch: { scope: "files", target: bId, x: 10, y: 20 },
      }),
      "save b",
    );
    expect(s2.state.revision).toBe(2);

    // Stale revision cannot overwrite a newer edit.
    const stale = await rw({
      action: "save",
      at: first,
      expectedRevision: 0,
      patch: { scope: "files", target: aId, note: "stale overwrite" },
    });
    expect(stale.status).toBe(409);
    expect(JSON.stringify(stale.body)).toContain("painter_edit_conflict");

    // Read-only key sees the map but can neither save nor paint; zero state change.
    ok(await ro({ action: "status" }), "ro status");
    ok(await ro({ action: "view", at: first, mode: "files" }), "ro view");
    const denySave = await ro({
      action: "save",
      at: first,
      expectedRevision: 2,
      patch: { scope: "files", target: aId, note: "nope" },
    });
    expect(denySave.status).toBe(403);
    expect((await ro({ action: "paint", mode: "rebuild" })).status).toBe(403);
    expect((await ro({ action: "follow", enabled: true })).status).toBe(403);

    // Another owner has independent state.
    const otherStatus = ok(await other({ action: "status" }), "other status");
    expect(otherStatus.ownerState.edits).toEqual([]);

    // A12: repaint twice (same bytes) keeps publication; adding a service/file keeps edits.
    const again = ok(await rw({ action: "paint", mode: "rebuild" }), "repaint");
    expect(again.changed).toBe(false);
    await writeFile(join(repo, "src/c.ts"), 'import { a } from "./a";\nexport const c = a;\n');
    await commit("add c");
    const added = ok(await rw({ action: "paint", mode: "rebuild" }), "paint with c");
    expect(added.changed).toBe(true);
    const second = added.publication.id as string;
    expect(second).not.toBe(first);
    const view2 = ok(await rw({ action: "view", at: second, mode: "files" }), "files 2");
    const cId = nodeId(view2, "c.ts");
    expect(nodeId(view2, "a.ts")).toBe(aId);
    const st2 = ok(await rw({ action: "status" }), "status 2");
    expect(st2.ownerState.edits).toHaveLength(2);
    expect(st2.ownerState.edits.find((e: Json) => e.target === aId)).toMatchObject({
      note: "owner note",
      x: 120,
      y: 80,
      pinned: true,
    });
    expect(st2.removedTargets).toEqual([]);
    // The old publication has expired, so a client holding it cannot act on stale data.
    expect((await rw({ action: "view", at: first, mode: "files" })).status).toBe(409);

    // Remove and restore a relation: only the affected relationship changes.
    await writeFile(join(repo, "src/a.ts"), "export const a = 1;\n");
    await commit("drop import");
    const dropped = ok(await rw({ action: "paint", mode: "rebuild" }), "paint dropped");
    const usesDropped = ok(
      await rw({ action: "node", at: dropped.publication.id, nodeId: aId, section: "uses" }),
      "uses after drop",
    );
    expect(usesDropped.relations).toEqual([]);
    await writeFile(join(repo, "src/a.ts"), 'import { b } from "./b";\nexport const a = b + 1;\n');
    await commit("restore import");
    const restored = ok(await rw({ action: "paint", mode: "rebuild" }), "paint restored");
    const usesBack = ok(
      await rw({ action: "node", at: restored.publication.id, nodeId: aId, section: "uses" }),
      "uses restored",
    );
    expect(usesBack.relations.some((r: Json) => r.from === aId)).toBe(true);
    expect(restored.publication.id).not.toBe(dropped.publication.id);

    // A12: rename b.ts -> d.ts. The edit becomes an orphan; nothing is inferred.
    await rename(join(repo, "src/b.ts"), join(repo, "src/d.ts"));
    await writeFile(join(repo, "src/a.ts"), 'import { b } from "./d";\nexport const a = b + 1;\n');
    await commit("rename b to d");
    const renamed = ok(await rw({ action: "paint", mode: "rebuild" }), "paint renamed");
    const at3 = renamed.publication.id as string;
    const view3 = ok(await rw({ action: "view", at: at3, mode: "files" }), "files 3");
    const dId = nodeId(view3, "d.ts");
    const st3 = ok(await rw({ action: "status" }), "status 3");
    expect(st3.removedTargets).toEqual([bId]);
    expect(st3.ownerState.edits.find((e: Json) => e.target === dId)).toBeUndefined();

    // Explicit, reversible reattachment.
    const rev = st3.ownerState.revision as number;
    const moved = ok(
      await rw({ action: "reattach", at: at3, expectedRevision: rev, from: bId, to: dId }),
      "reattach",
    );
    expect(moved.state.edits.find((e: Json) => e.target === dId)).toMatchObject({
      x: 10,
      y: 20,
    });
    expect(moved.state.edits.find((e: Json) => e.target === bId)).toBeUndefined();
    const back = ok(
      await rw({
        action: "undoReattach",
        at: at3,
        expectedRevision: moved.state.revision,
        undo: moved.undo,
      }),
      "undo",
    );
    expect(back.state.edits.find((e: Json) => e.target === bId)).toMatchObject({
      x: 10,
      y: 20,
    });
    expect(back.state.edits.find((e: Json) => e.target === dId)).toBeUndefined();
    expect(cId).toMatch(/^n_/);

    // Reset removes the edit entirely.
    const reset = ok(
      await rw({
        action: "save",
        at: at3,
        expectedRevision: back.state.revision,
        patch: { scope: "files", target: aId, reset: true },
      }),
      "reset",
    );
    expect(reset.state.edits.find((e: Json) => e.target === aId)).toBeUndefined();

    // Process restart: a brand new service/app over the same data root keeps the owner state.
    const finalRevision = reset.state.revision;
    const service2 = new TaskService(lab.root, new ToolRegistry([new MockTool()]));
    const same = client(appFor(service2, new AuthStore(lab.root)), rwKey);
    const st4 = ok(await same({ action: "status" }), "status after restart");
    expect(st4.ownerState.revision).toBe(finalRevision);
    expect(st4.publication.id).toBe(at3);
  }, 120_000);

  it("A13: Follow saves publishes a fresh map after a source save and stops when switched off", async () => {
    const rw = client(appFor(service, authStore), await mint(RW));
    const painted = ok(await rw({ action: "paint", mode: "rebuild" }), "paint");
    const firstId = painted.publication.id as string;
    expect(ok(await rw({ action: "follow", enabled: true }), "follow on").following).toBe(true);
    const publicationAfter = async (previous: string, ms: number) => {
      const until = Date.now() + ms;
      for (;;) {
        const st = ok(await rw({ action: "status" }), "poll");
        if (st.publication.id !== previous) return st.publication.id as string;
        if (Date.now() > until) return previous;
        await new Promise((r) => setTimeout(r, 100));
      }
    };
    await writeFile(join(repo, "src/e.ts"), 'import { b } from "./b";\nexport const e = b;\n');
    await git("add", "-A");
    const followed = await publicationAfter(firstId, 15_000);
    expect(followed, "Follow saves published a new map").not.toBe(firstId);
    const view = ok(await rw({ action: "view", at: followed, mode: "files" }), "view");
    expect(view.projection.nodes.some((n: Json) => n.label === "e.ts")).toBe(true);
    // Switching Follow off closes the watcher: a later save publishes nothing.
    expect(ok(await rw({ action: "follow", enabled: false }), "follow off").following).toBe(false);
    await writeFile(join(repo, "src/f.ts"), "export const f = 1;\n");
    await git("add", "-A");
    expect(await publicationAfter(followed, 2_500)).toBe(followed);
  }, 60_000);
});

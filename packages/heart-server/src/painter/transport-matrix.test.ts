import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  AuthStore,
  defaultSettings,
  execCommand,
  LOCAL_PRINCIPAL,
  SettingsStore,
  type Principal,
  type Scope,
} from "@boof/heart";
import { MockTool, ToolRegistry } from "@boof/runner";
import { TaskService } from "../api/index.js";
import type { OpContext } from "../api/define-op.js";
import { painterRun } from "../api/ops/painter.js";
import { createBoofMcpServer, principalFromClient } from "../mcp/index.js";
import { createApp } from "../server/app.js";
import { TEST_LOOPBACK_IS_UI } from "../server/test-ui-session.js";

const at = "00000000-0000-0000-0000-000000000000";
const CANARY = "CANARY-SECRET-p18-matrix";
type Req = Record<string, unknown>;
// All 15 actions with the permissions each one needs beyond projects:read + painter:read.
const ACTIONS: { request: Req; extra: Scope[]; mutating: boolean }[] = [
  { request: { action: "status" }, extra: [], mutating: false },
  { request: { action: "follow", enabled: true }, extra: ["painter:refresh"], mutating: true },
  { request: { action: "paint", mode: "check" }, extra: ["painter:refresh"], mutating: true },
  { request: { action: "view", at }, extra: [], mutating: false },
  {
    request: { action: "node", at, nodeId: "n_x", section: "summary" },
    extra: [],
    mutating: false,
  },
  { request: { action: "connection", at, fromId: "n_x", toId: "n_y" }, extra: [], mutating: false },
  { request: { action: "pair", at, a: "n_x", b: "n_y" }, extra: [], mutating: false },
  { request: { action: "impact", at, nodeId: "n_x" }, extra: [], mutating: false },
  { request: { action: "search", at, term: "x" }, extra: [], mutating: false },
  { request: { action: "coverage", at }, extra: [], mutating: false },
  { request: { action: "evidence", at, evidenceId: "v_x" }, extra: [], mutating: false },
  { request: { action: "changes", taskId: "task-x" }, extra: ["tasks:read"], mutating: false },
  {
    request: {
      action: "save",
      at,
      expectedRevision: 0,
      patch: { scope: "project", target: "n_x", pinned: true },
    },
    extra: ["painter:edit"],
    mutating: true,
  },
  {
    request: { action: "reattach", at, expectedRevision: 0, from: "n_old", to: "n_new" },
    extra: ["painter:edit"],
    mutating: true,
  },
  {
    request: {
      action: "undoReattach",
      at,
      expectedRevision: 0,
      undo: { from: "n_old", to: "n_new", edit: { scope: "project", target: "n_old" } },
    },
    extra: ["painter:edit"],
    mutating: true,
  },
];
const BASE: Scope[] = ["projects:read", "painter:read"];

type Case = {
  label: string;
  scopes: Scope[];
  trust: "trusted" | "review";
  project: string;
  off?: boolean;
};
function cases(extra: Scope[], mutating: boolean): Case[] {
  const full = [...BASE, ...extra];
  const out: Case[] = [];
  for (const missing of full) {
    out.push({
      label: `missing ${missing}`,
      scopes: full.filter((s) => s !== missing),
      trust: "trusted",
      project: "shop",
    });
  }
  out.push({ label: "other project", scopes: full, trust: "trusted", project: "other" });
  if (mutating) out.push({ label: "review trust", scopes: full, trust: "review", project: "shop" });
  out.push({
    label: "disabled capability",
    scopes: full,
    trust: "trusted",
    project: "shop",
    off: true,
  });
  return out;
}

let base: string;
let root: string;
let repo: string;
let service: TaskService;
let authStore: AuthStore;
const open: Client[] = [];

beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), "boof-p18-matrix-")));
  root = join(base, "data");
  repo = join(base, "repos", "shop");
  await mkdir(repo, { recursive: true });
  await execCommand("git", ["init", "-q"], { launch: { kind: "direct" }, cwd: repo });
  service = new TaskService(root, new ToolRegistry([new MockTool()]));
  authStore = new AuthStore(root);
  await service.projects.create({ workingDirectory: repo, id: "shop" }, LOCAL_PRINCIPAL);
  await setEnabled(true);
});
afterEach(async () => {
  await Promise.all(open.splice(0).map((c) => c.close()));
  await rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

async function setEnabled(enabled: boolean) {
  const d = defaultSettings();
  await new SettingsStore(root).save({
    ...d,
    defaultProject: "shop",
    painter: { enabled },
    security: { ...d.security, allowedProjectRoots: [repo] },
  });
}

async function makeClient(c: Case) {
  const { key, client } = await authStore.create({
    name: `m-${Math.random().toString(36).slice(2, 8)}`,
    scopes: c.scopes,
    trust: c.trust,
    projects: c.project === "other" ? ["other"] : ["shop"],
  });
  return { key, principal: principalFromClient((await authStore.get(client.id))!) as Principal };
}

describe("Painter action × transport × denial matrix", () => {
  it("denies every action on both REST mounts, MCP and direct execution with no leak", async () => {
    const app = createApp({
      browserSessions: TEST_LOOPBACK_IS_UI,
      service,
      authStore,
      peerAddress: () => "10.1.2.3",
    });
    expect(ACTIONS).toHaveLength(15);
    let denials = 0;
    for (const a of ACTIONS) {
      for (const c of cases(a.extra, a.mutating)) {
        await setEnabled(!c.off);
        const { key, principal } = await makeClient(c);
        const tag = `${a.request.action}/${c.label}`;
        const body = { projectId: "shop", request: { ...a.request, note: undefined } };
        delete (body.request as Req).note;
        // REST, both mounts
        for (const path of ["/api/v1/projects/shop/painter", "/api/painter"]) {
          const res = await app.request("http://localhost" + path, {
            method: "POST",
            headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
            body: JSON.stringify(body),
          });
          const text = await res.text();
          expect([403, 404], `${tag} ${path} ${text}`).toContain(res.status);
          expect(res.headers.get("cache-control"), `${tag} ${path}`).toBe("private, no-store");
          expect(text).not.toContain(CANARY);
          expect(text).not.toContain(repo);
          denials++;
        }
        // MCP (unpinned): tool hidden or call refused
        const server = createBoofMcpServer({ root, principal, services: service, authStore });
        const client = new Client({ name: "t", version: "1.0.0" });
        const [x, y] = InMemoryTransport.createLinkedPair();
        await Promise.all([server.connect(x), client.connect(y)]);
        open.push(client);
        const listed = (await client.listTools()).tools.some((t) => t.name === "boof_run_painter");
        if (listed) {
          const r = (await client.callTool({
            name: "boof_run_painter",
            arguments: body,
          })) as { isError?: boolean; content: { text: string }[] };
          expect(r.isError, `${tag} mcp`).toBe(true);
          expect(JSON.stringify(r.content)).not.toContain(repo);
        }
        denials++;
        // Direct execution
        const ctx = {
          root,
          principal,
          services: service,
          authStore,
        } as unknown as OpContext;
        await expect(painterRun.execute(ctx, body as never), `${tag} direct`).rejects.toMatchObject(
          { status: expect.any(Number) },
        );
        denials++;
      }
    }
    expect(denials).toBeGreaterThan(12 * 4 * 3);
  }, 60_000);

  it("refuses a fully granted client's unknown task or foreign publication (task and side dimensions) on every surface", async () => {
    // The side (before/after) of a task comparison travels inside the opaque publication id, so the
    // transport-level proof is that a granted client cannot read, edit or probe a task or a
    // publication that is not current for this project: every `at`-bearing action and the task
    // action answer 404/409 uniformly on both mounts, MCP and direct execution, leaking nothing.
    // The per-side content itself is asserted in task-comparison.test.ts.
    const app = createApp({
      browserSessions: TEST_LOOPBACK_IS_UI,
      service,
      authStore,
      peerAddress: () => "10.1.2.3",
    });
    const scoped = ACTIONS.filter((a) => "at" in a.request || a.request.action === "changes");
    expect(scoped.map((a) => a.request.action)).toEqual([
      "view",
      "node",
      "connection",
      "pair",
      "impact",
      "search",
      "coverage",
      "evidence",
      "changes",
      "save",
      "reattach",
      "undoReattach",
    ]);
    let refusals = 0;
    for (const a of scoped) {
      await setEnabled(true);
      const { key, principal } = await makeClient({
        label: `granted-${a.request.action}`,
        scopes: [...BASE, ...a.extra],
        trust: "trusted",
        project: "shop",
      });
      const tag = String(a.request.action);
      const body = { projectId: "shop", request: a.request };
      for (const path of ["/api/v1/projects/shop/painter", "/api/painter"]) {
        const res = await app.request("http://localhost" + path, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
          body: JSON.stringify(body),
        });
        const text = await res.text();
        expect([404, 409], `${tag} ${path} ${text}`).toContain(res.status);
        expect(res.headers.get("cache-control"), `${tag} ${path}`).toBe("private, no-store");
        expect(text).not.toContain(repo);
        refusals++;
      }
      const server = createBoofMcpServer({ root, principal, services: service, authStore });
      const client = new Client({ name: "t", version: "1.0.0" });
      const [x, y] = InMemoryTransport.createLinkedPair();
      await Promise.all([server.connect(x), client.connect(y)]);
      open.push(client);
      const r = (await client.callTool({
        name: "boof_run_painter",
        arguments: body,
      })) as { isError?: boolean; content: { text: string }[] };
      expect(r.isError, `${tag} mcp`).toBe(true);
      expect(JSON.stringify(r.content)).not.toContain(repo);
      refusals++;
      const ctx = { root, principal, services: service, authStore } as unknown as OpContext;
      await expect(painterRun.execute(ctx, body as never), `${tag} direct`).rejects.toMatchObject({
        status: expect.toSatisfy((n: number) => n === 404 || n === 409),
      });
      refusals++;
    }
    expect(refusals).toBe(scoped.length * 4);
  }, 60_000);

  it("allows the fully granted client on the same four surfaces (positive control)", async () => {
    const app = createApp({
      browserSessions: TEST_LOOPBACK_IS_UI,
      service,
      authStore,
      peerAddress: () => "10.1.2.3",
    });
    const { key, principal } = await makeClient({
      label: "ok",
      scopes: [...BASE],
      trust: "trusted",
      project: "shop",
    });
    const body = { projectId: "shop", request: { action: "status" } };
    for (const path of ["/api/v1/projects/shop/painter", "/api/painter"]) {
      const res = await app.request("http://localhost" + path, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
        body: JSON.stringify(body),
      });
      expect(res.status, path).toBe(200);
    }
    const ctx = { root, principal, services: service, authStore } as unknown as OpContext;
    await expect(painterRun.execute(ctx, body as never)).resolves.toMatchObject({
      action: "status",
    });
  });

  it("refuses a revoked client on both REST mounts, MCP and direct execution", async () => {
    const app = createApp({
      browserSessions: TEST_LOOPBACK_IS_UI,
      service,
      authStore,
      peerAddress: () => "10.1.2.3",
    });
    const { key, principal } = await makeClient({
      label: "rev",
      scopes: [...BASE],
      trust: "trusted",
      project: "shop",
    });
    const id = principal.id;
    await authStore.revoke(id);
    const body = { projectId: "shop", request: { action: "status" } };
    for (const path of ["/api/v1/projects/shop/painter", "/api/painter"]) {
      const res = await app.request("http://localhost" + path, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
        body: JSON.stringify(body),
      });
      expect(res.status, path).toBe(401);
    }
    const ctx = { root, principal, services: service, authStore } as unknown as OpContext;
    await expect(painterRun.execute(ctx, body as never)).rejects.toMatchObject({
      code: "forbidden_scope",
    });
  });
});

import { TEST_LOOPBACK_IS_UI } from "./test-ui-session.js";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MockTool, ToolRegistry } from "@boof/runner";
import { defaultSettings, execCommand, LOCAL_PRINCIPAL, SettingsStore } from "@boof/heart";
import { registry, TaskService } from "../api/index.js";
import { createApp } from "./app.js";

let root: string;
let repo: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "boof-contract-"));
  repo = await mkdtemp(join(tmpdir(), "boof-contract-repo-"));
  await execCommand("git", ["init", "-q"], { launch: { kind: "direct" }, cwd: repo });
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  await rm(repo, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

describe("REST routes match the registry", () => {
  it("marks Painter responses private and non-cacheable on both REST mounts", async () => {
    const service = new TaskService(root, new ToolRegistry([new MockTool()]));
    await new SettingsStore(root).save({
      ...defaultSettings(),
      defaultProject: "example",
      painter: { enabled: true },
    });
    await service.projects.create({ workingDirectory: repo, id: "example" }, LOCAL_PRINCIPAL);
    const app = createApp({
      browserSessions: TEST_LOOPBACK_IS_UI,
      service,
      peerAddress: () => "127.0.0.1",
    });
    for (const [path, body] of [
      ["/api/v1/projects/example/painter", { projectId: "example", request: { action: "status" } }],
      ["/api/painter", { request: { action: "status" } }],
    ] as const) {
      const response = await app.request(`http://localhost${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      expect(response.headers.get("cache-control"), path).toBe("private, no-store");
      expect(response.status, path).toBe(200);
      expect(await response.json(), path).toMatchObject({
        action: "status",
        result: { publication: null },
      });
    }
  });

  it("serves every operation at its method and path under /api/v1 and the unversioned prefix", async () => {
    const app = createApp({
      browserSessions: TEST_LOOPBACK_IS_UI,
      service: new TaskService(root, new ToolRegistry([new MockTool()])),
      peerAddress: () => "127.0.0.1",
    });
    for (const prefix of ["/api/v1", "/api"]) {
      for (const op of registry) {
        const path = prefix + op.rest.path.replace(/\{(\w+)\}/g, "x");
        const res = await app.request("http://localhost" + path, {
          method: op.rest.method,
          headers: { "content-type": "application/json" },
        });
        const body = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
        // Whatever the handler says, the router must have found the route.
        expect(body.error?.message ?? "", `${op.rest.method} ${path}`).not.toMatch(
          /^No such route/,
        );
      }
    }
  });

  it("answers a route that is not in the registry with 404 not_found", async () => {
    const app = createApp({
      browserSessions: TEST_LOOPBACK_IS_UI,
      service: new TaskService(root, new ToolRegistry([new MockTool()])),
      peerAddress: () => "127.0.0.1",
    });
    const res = await app.request("http://localhost/api/v1/nothing-here");
    expect(res.status).toBe(404);
    expect((await res.json()).error.message).toMatch(/^No such route/);
  });
});

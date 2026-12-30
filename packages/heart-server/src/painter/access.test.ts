import { mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolve } from "node:path";
import {
  AuthStore,
  LOCAL_PRINCIPAL,
  defaultSettings,
  type Principal,
  type Scope,
  type Settings,
} from "@boof/heart";
import { currentPainterPrincipal, requirePainterAccess } from "./access.js";
import { localPrincipal } from "../api/local-principal.js";

const principal = (scopes: string[], extra: Partial<Principal> = {}): Principal => ({
  kind: "client",
  id: "reader",
  name: "Reader",
  scopes: new Set(scopes as Scope[]),
  projects: new Set(["shop"]),
  trust: "trusted",
  ...extra,
});

const settings = (enabled = true): Settings => ({ painter: { enabled } }) as Settings;
const scratch: string[] = [];
afterEach(async () => {
  await Promise.all(scratch.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

describe("requirePainterAccess", () => {
  const base = { projectId: "shop", projectRoot: "/repos/shop", settings: settings() };

  it("requires both projects:read and painter:read plus project membership", async () => {
    await expect(
      requirePainterAccess({ ...base, principal: principal(["painter:read"]) }),
    ).rejects.toThrow();
    await expect(
      requirePainterAccess({ ...base, principal: principal(["projects:read"]) }),
    ).rejects.toThrow();
    await expect(
      requirePainterAccess({
        ...base,
        principal: principal(["projects:read", "painter:read"], { projects: new Set(["other"]) }),
      }),
    ).rejects.toThrow();
  });

  it("keeps excerpts, refresh, edit and task grants independent", async () => {
    const read = principal(["projects:read", "painter:read"]);
    await expect(
      requirePainterAccess({ ...base, principal: read, action: "source" }),
    ).rejects.toThrow();
    await expect(
      requirePainterAccess({ ...base, principal: read, action: "refresh" }),
    ).rejects.toThrow();
    await expect(
      requirePainterAccess({ ...base, principal: read, action: "edit" }),
    ).rejects.toThrow();
    await expect(
      requirePainterAccess({ ...base, principal: read, taskScoped: true }),
    ).rejects.toThrow();
  });

  it.each([
    ["refresh", "painter:refresh"],
    ["edit", "painter:edit"],
    ["source", "painter:source"],
  ] as const)("requires base read AND the %s grant", async (action, required) => {
    const scopes = ["projects:read", "painter:read", required] as Scope[];
    await expect(
      requirePainterAccess({ ...base, projectRoot: "", principal: principal(scopes), action }),
    ).resolves.toBeUndefined();
    for (const omitted of ["projects:read", "painter:read", required] as Scope[]) {
      await expect(
        requirePainterAccess({
          ...base,
          projectRoot: "",
          principal: principal(scopes.filter((scope) => scope !== omitted)),
          action,
        }),
      ).rejects.toMatchObject({ code: "forbidden_scope" });
    }
  });

  it("requires tasks:read on every task-scoped action even for admin", async () => {
    await expect(
      requirePainterAccess({
        ...base,
        projectRoot: "",
        principal: principal(["admin"], { projects: new Set(["shop"]) }),
        taskScoped: true,
      }),
    ).resolves.toBeUndefined();
    await expect(
      requirePainterAccess({
        ...base,
        projectRoot: "",
        principal: principal(["projects:read", "painter:read"], { projects: new Set(["shop"]) }),
        taskScoped: true,
      }),
    ).rejects.toMatchObject({ code: "forbidden_scope" });
  });

  it("requires trusted status for source, refresh and edit", async () => {
    const review = principal(["projects:read", "painter:read", "painter:source"], {
      trust: "review",
    });
    await expect(
      requirePainterAccess({ ...base, principal: review, action: "source" }),
    ).rejects.toThrow();
  });

  it("denies the feature when disabled and applies registration roots to non-operators", async () => {
    await expect(
      requirePainterAccess({
        ...base,
        settings: settings(false),
        principal: LOCAL_PRINCIPAL,
      }),
    ).rejects.toThrow();
    await expect(
      requirePainterAccess({
        ...base,
        allowedProjectRoots: ["/allowed"],
        principal: principal(["projects:read", "painter:read"]),
      }),
    ).rejects.toThrow();
    await expect(
      requirePainterAccess({
        ...base,
        allowedProjectRoots: ["/allowed"],
        principal: principal(["projects:read", "painter:read"], { operator: true }),
      }),
    ).resolves.toBeUndefined();
    await expect(
      requirePainterAccess({
        ...base,
        projectRoot: process.cwd(),
        allowedProjectRoots: [resolve(process.cwd())],
        principal: principal(["projects:read", "painter:read"]),
      }),
    ).resolves.toBeUndefined();
  });

  it("preserves trusted local administrator access", async () => {
    await expect(
      requirePainterAccess({ ...base, principal: LOCAL_PRINCIPAL }),
    ).resolves.toBeUndefined();
  });

  it("keeps project restrictions for admin and preserves desktop operator root access", async () => {
    await expect(
      requirePainterAccess({
        ...base,
        principal: principal(["admin"], { projects: new Set(["other"]) }),
      }),
    ).rejects.toMatchObject({ code: "forbidden_project" });
    await expect(
      requirePainterAccess({
        ...base,
        allowedProjectRoots: ["/outside"],
        principal: principal(["admin"], { operator: true }),
      }),
    ).resolves.toBeUndefined();
  });

  it("resolves registered roots through symlinks before allowing non-operator clients", async () => {
    const dir = await mkdtemp(join(tmpdir(), "painter-root-"));
    scratch.push(dir);
    const allowed = join(dir, "allowed");
    const project = join(allowed, "shop");
    const alias = join(dir, "alias");
    const outside = join(dir, "outside");
    const { mkdir } = await import("node:fs/promises");
    await Promise.all([mkdir(project, { recursive: true }), mkdir(outside)]);
    await symlink(allowed, alias);
    await expect(
      requirePainterAccess({
        ...base,
        projectRoot: project,
        allowedProjectRoots: [alias],
        principal: principal(["projects:read", "painter:read"]),
      }),
    ).resolves.toBeUndefined();
    await expect(
      requirePainterAccess({
        ...base,
        projectRoot: outside,
        allowedProjectRoots: [alias],
        principal: principal(["projects:read", "painter:read"]),
      }),
    ).rejects.toMatchObject({ code: "project_root_not_allowed" });
  });

  it("applies current client revocation before Painter policy can allow access", async () => {
    const dir = await mkdtemp(join(tmpdir(), "painter-auth-"));
    scratch.push(dir);
    const authStore = new AuthStore(dir);
    const { client } = await authStore.create({
      name: "painter-client",
      scopes: ["projects:read", "painter:read"],
      projects: ["shop"],
      trust: "trusted",
    });
    const getPrincipal = await localPrincipal({
      settings: defaultSettings(),
      authStore,
      client: client.id,
    });
    const resolvedPrincipal = await getPrincipal();
    await expect(
      requirePainterAccess({ ...base, projectRoot: "", principal: resolvedPrincipal }),
    ).resolves.toBeUndefined();
    await expect(currentPainterPrincipal(resolvedPrincipal, authStore)).resolves.toMatchObject({
      id: client.id,
      scopes: expect.any(Set),
    });
    await authStore.revoke(client.id);
    await expect(getPrincipal()).rejects.toThrow(/revoked/);
    await expect(currentPainterPrincipal(resolvedPrincipal, authStore)).resolves.toBeNull();
  });

  it("keeps trusted local admin and server-verified desktop operator semantics", async () => {
    const outside = "/painter-test-unregistered-root";
    await expect(
      requirePainterAccess({ ...base, projectRoot: outside, principal: LOCAL_PRINCIPAL }),
    ).resolves.toBeUndefined();
    await expect(
      requirePainterAccess({
        ...base,
        projectRoot: outside,
        principal: principal(["projects:read", "painter:read"], { operator: true }),
      }),
    ).resolves.toBeUndefined();
  });

  it("allows an explicitly scoped MCP client only inside a registered project root", async () => {
    await expect(
      requirePainterAccess({
        ...base,
        projectRoot: process.cwd(),
        allowedProjectRoots: [process.cwd()],
        principal: principal(["projects:read", "painter:read"], {
          clientKind: "mcp",
          projects: new Set(["shop"]),
        }),
      }),
    ).resolves.toBeUndefined();
  });
});

it("module navigation needs no task or edit grant, but atomic hierarchy changes do", async () => {
  const actor = principal(["projects:read", "painter:read"]);
  const context = { projectId: "shop", projectRoot: "", settings: settings(), principal: actor };
  await expect(requirePainterAccess({ ...context, action: "read" })).resolves.toBeUndefined();
  await expect(requirePainterAccess({ ...context, action: "edit" })).rejects.toMatchObject({
    code: "forbidden_scope",
  });
  await expect(
    requirePainterAccess({
      ...context,
      principal: principal(["projects:read", "painter:read", "painter:edit"], { trust: "review" }),
      action: "edit",
    }),
  ).rejects.toMatchObject({ status: 403 });
});

import { describe, expect, it, vi } from "vitest";
import { defaultSettings, LOCAL_PRINCIPAL, type Principal, type Scope } from "@boof/heart";
import type { OpContext } from "../api/define-op.js";
import { registry } from "../api/registry.js";
import { assertBoundedPainterResult, PainterRunInput, painterRun } from "../api/ops/painter.js";

const principal = (scopes: Scope[], trust: Principal["trust"] = "trusted"): Principal => ({
  kind: "client",
  id: "painter-client",
  name: "Painter client",
  scopes: new Set(scopes),
  projects: new Set(["fixture-project"]),
  trust,
});

function deniedContext(actor: Principal): { ctx: OpContext; getProject: ReturnType<typeof vi.fn> } {
  const settings = { ...defaultSettings(), painter: { enabled: true } };
  const getProject = vi.fn(async () => {
    throw new Error("must not look up project after access denial");
  });
  const services = { loadSettings: vi.fn(async () => settings), getProject };
  return {
    ctx: { root: "/fixture-data", principal: actor, services } as unknown as OpContext,
    getProject,
  };
}

describe("Painter operation registration", () => {
  it("registers one scoped painter.run with the twenty-two actions", () => {
    const painter = registry.filter((op) => op.name.startsWith("painter."));
    expect(painter).toHaveLength(1);
    expect(painter[0]?.name).toBe("painter.run");
    expect(painter[0]?.rest.path).toBe("/projects/{projectId}/painter");
    expect(painter[0]?.mcp).toMatchObject({ expose: true, name: "boof_run_painter" });
    expect(painter[0]?.rest.idempotent).not.toBe(true);
    expect(
      PainterRunInput.shape.request.options.map((variant) => variant.shape.action.value),
    ).toEqual([
      "status",
      "follow",
      "paint",
      "view",
      "section",
      "files",
      "node",
      "connection",
      "pair",
      "impact",
      "search",
      "coverage",
      "evidence",
      "changes",
      "save",
      "prompt",
      "draftGet",
      "draftPreview",
      "draftSave",
      "draftSubmit",
      "reattach",
      "undoReattach",
    ]);
  });

  it("executes a positive direct status request through the shared guarded handler", async () => {
    const settings = { ...defaultSettings(), painter: { enabled: true } };
    const project = { updated: new Date().toISOString(), workingDirectory: undefined };
    const services = {
      loadSettings: vi.fn(async () => settings),
      getProject: vi.fn(async () => project),
    };
    const ctx = {
      root: `/tmp/painter-direct-${process.pid}`,
      principal: LOCAL_PRINCIPAL,
      services,
      authStore: {} as OpContext["authStore"],
    } as unknown as OpContext;
    const result = await painterRun.execute(ctx, {
      projectId: "fixture-project",
      request: { action: "status" },
    });
    expect(result).toMatchObject({
      action: "status",
      result: { publication: null, coverage: null },
    });
    expect(services.getProject).toHaveBeenCalledTimes(2);
  });

  it("withholds a result when the client is revoked while the operation is running", async () => {
    const settings = { ...defaultSettings(), painter: { enabled: true } };
    const project = { updated: new Date().toISOString(), workingDirectory: undefined };
    const client = {
      id: "painter-client",
      name: "Painter client",
      scopes: ["projects:read", "painter:read"],
      projects: ["fixture-project"],
      trust: "trusted",
      kind: "api",
    };
    const services = {
      loadSettings: vi.fn(async () => settings),
      getProject: vi.fn(async () => project),
    };
    const authStore = {
      get: vi.fn(async () => ({ ...client, revokedAt: new Date().toISOString() })),
    };
    const ctx = {
      root: `/tmp/painter-revocation-${process.pid}`,
      principal: principal(["projects:read", "painter:read"]),
      services,
      authStore,
    } as unknown as OpContext;

    await expect(
      painterRun.execute(ctx, { projectId: "fixture-project", request: { action: "status" } }),
    ).rejects.toMatchObject({ code: "forbidden_scope" });
    expect(authStore.get).toHaveBeenCalled();
  });

  it("validates pair, search and exactly one impact target", () => {
    const at = "00000000-0000-0000-0000-000000000000";
    expect(
      PainterRunInput.safeParse({
        projectId: "fixture-project",
        request: { action: "pair", at, a: "n_a", b: "n_b" },
      }).success,
    ).toBe(true);
    expect(
      PainterRunInput.safeParse({
        projectId: "fixture-project",
        request: { action: "search", at, term: "task.diff" },
      }).success,
    ).toBe(true);
    expect(
      PainterRunInput.safeParse({
        projectId: "fixture-project",
        request: { action: "impact", at, nodeId: "n_a" },
      }).success,
    ).toBe(true);
    expect(
      PainterRunInput.safeParse({ projectId: "fixture-project", request: { action: "impact", at } })
        .success,
    ).toBe(false);
    expect(
      PainterRunInput.safeParse({
        projectId: "fixture-project",
        request: { action: "impact", at, nodeId: "n_a", relationId: "r_a" },
      }).success,
    ).toBe(false);
  });

  it("requires a task id for changes and rejects path or commit overrides", () => {
    expect(
      PainterRunInput.safeParse({
        projectId: "fixture-project",
        request: { action: "changes", taskId: "task-1" },
      }).success,
    ).toBe(true);
    expect(
      PainterRunInput.safeParse({
        projectId: "fixture-project",
        request: { action: "changes" },
      }).success,
    ).toBe(false);
    expect(
      PainterRunInput.safeParse({
        projectId: "fixture-project",
        request: { action: "changes", taskId: "task-1", head: "deadbeef" },
      }).success,
    ).toBe(false);
  });

  it("rejects extra fields and source paths at the outer and action levels", () => {
    expect(
      PainterRunInput.safeParse({
        projectId: "fixture-project",
        unexpected: true,
        request: { action: "status" },
      }).success,
    ).toBe(false);
    expect(
      PainterRunInput.safeParse({
        projectId: "fixture-project",
        request: { action: "view", at: "00000000-0000-0000-0000-000000000000", root: "/tmp/repo" },
      }).success,
    ).toBe(false);
    expect(
      PainterRunInput.safeParse({
        projectId: "fixture-project",
        request: { action: "paint", mode: "check" },
      }).success,
    ).toBe(true);
  });

  it("rejects oversized serialized results with a typed bounded-response error", () => {
    expect(() => assertBoundedPainterResult({ excerpt: "x".repeat(4 * 1024 * 1024) })).toThrow(
      expect.objectContaining({ code: "painter_response_too_large", status: 413 }),
    );
    expect(() => assertBoundedPainterResult({ result: "bounded" })).not.toThrow();
  });

  it.each([
    ["paint", { action: "paint", mode: "check" }, "painter:refresh"],
    [
      "save",
      {
        action: "save",
        at: "00000000-0000-0000-0000-000000000000",
        expectedRevision: 0,
        patch: { scope: "project", target: "n_a", pinned: true },
      },
      "painter:edit",
    ],
    [
      "source excerpt",
      {
        action: "evidence",
        at: "00000000-0000-0000-0000-000000000000",
        evidenceId: "v_a",
        excerpt: true,
      },
      "painter:source",
    ],
    ["task changes", { action: "changes", taskId: "task-a" }, "tasks:read"],
    [
      "draft save",
      {
        action: "draftSave",
        at: "00000000-0000-0000-0000-000000000000",
        expectedRevision: 0,
        batch: null,
      },
      "painter:edit",
    ],
    [
      "draft submit",
      {
        action: "draftSubmit",
        at: "00000000-0000-0000-0000-000000000000",
        batchId: "batch_00000001",
        expectedRevision: 0,
        reviewedScopeDigest: "0".repeat(64),
      },
      "painter:edit",
    ],
  ] as const)(
    "denies %s before project or Painter service access without %s",
    async (_label, request, missing) => {
      const scopes = ["projects:read", "painter:read"] as Scope[];
      const { ctx, getProject } = deniedContext(principal(scopes));
      await expect(
        painterRun.execute(ctx, { projectId: "fixture-project", request }),
      ).rejects.toMatchObject({
        code: "forbidden_scope",
      });
      expect(getProject).not.toHaveBeenCalled();
    },
  );

  it("requires the base read grant before lookup for every registered action", async () => {
    const at = "00000000-0000-0000-0000-000000000000";
    const requests = [
      { action: "status" },
      { action: "paint", mode: "check" },
      { action: "view", at },
      { action: "node", at, nodeId: "n_fixture", section: "summary" },
      { action: "connection", at, fromId: "n_fixture", toId: "n_fixture" },
      { action: "pair", at, a: "n_fixture", b: "n_fixture" },
      { action: "impact", at, nodeId: "n_fixture" },
      { action: "search", at, term: "fixture" },
      { action: "coverage", at },
      { action: "evidence", at, evidenceId: "v_fixture" },
      { action: "changes", taskId: "task-fixture" },
      {
        action: "save",
        at,
        expectedRevision: 0,
        patch: { scope: "project", target: "n_fixture", pinned: true },
      },
    ] as const;
    for (const request of requests) {
      const { ctx, getProject } = deniedContext(principal(["projects:read"]));
      await expect(
        painterRun.execute(ctx, { projectId: "fixture-project", request }),
        request.action,
      ).rejects.toMatchObject({ code: "forbidden_scope" });
      expect(getProject, request.action).not.toHaveBeenCalled();
    }
  });

  it("rejects mixed project identity for every action before reaching Painter storage", async () => {
    const at = "00000000-0000-0000-0000-000000000000";
    const requests = [
      { action: "status" },
      { action: "paint", mode: "check" },
      { action: "view", at },
      { action: "node", at, nodeId: "n_fixture", section: "summary" },
      { action: "connection", at, fromId: "n_fixture", toId: "n_fixture" },
      { action: "pair", at, a: "n_fixture", b: "n_fixture" },
      { action: "impact", at, nodeId: "n_fixture" },
      { action: "search", at, term: "fixture" },
      { action: "coverage", at },
      { action: "evidence", at, evidenceId: "v_fixture" },
      { action: "changes", taskId: "task-fixture" },
      {
        action: "save",
        at,
        expectedRevision: 0,
        patch: { scope: "project", target: "n_fixture", pinned: true },
      },
    ] as const;
    for (const request of requests) {
      const { ctx, getProject } = deniedContext(
        principal([
          "projects:read",
          "painter:read",
          "painter:refresh",
          "painter:edit",
          "tasks:read",
        ]),
      );
      await expect(
        painterRun.execute(ctx, { projectId: "other-project", request }),
        request.action,
      ).rejects.toMatchObject({ code: "forbidden_project" });
      expect(getProject, request.action).not.toHaveBeenCalled();
    }
  });

  it("does not let broad admin scope bypass trusted status for paint, save or excerpts", async () => {
    for (const request of [
      { action: "paint", mode: "check" },
      {
        action: "save",
        at: "00000000-0000-0000-0000-000000000000",
        expectedRevision: 0,
        patch: { scope: "project", target: "n_a", pinned: true },
      },
      {
        action: "evidence",
        at: "00000000-0000-0000-0000-000000000000",
        evidenceId: "v_a",
        excerpt: true,
      },
    ]) {
      const { ctx, getProject } = deniedContext(principal(["admin"], "review"));
      await expect(
        painterRun.execute(ctx, { projectId: "fixture-project", request }),
      ).rejects.toMatchObject({ code: "forbidden_trust" });
      expect(getProject).not.toHaveBeenCalled();
    }
  });
});

it("accepts module scopes and atomic metadata, while keeping node identities distinct", () => {
  const at = "00000000-0000-0000-0000-000000000000";
  for (const request of [
    { action: "view", at, scope: "overview" },
    { action: "view", at, scope: "sec_checkout", density: "strongest" },
    { action: "section", at, sectionId: "sec_checkout" },
    { action: "files", at, scope: "sec_checkout", pageSize: 200 },
    { action: "connection", at, fromId: "sec_a", toId: "sec_b" },
    { action: "pair", at, a: "sec_a", b: "sec_b" },
    { action: "impact", at, sectionId: "sec_a" },
    { action: "search", at, scope: "overview", term: "order" },
    {
      action: "save",
      at,
      expectedRevision: 0,
      patch: {
        kind: "sections",
        sections: [
          {
            id: "sec_a",
            label: "A",
            members: [],
            parentId: null,
            purpose: "Code",
            bindings: ["src/a"],
            assignments: [],
            exclusions: [],
          },
        ],
      },
    },
  ])
    expect(PainterRunInput.safeParse({ projectId: "shop", request }).success).toBe(true);
  expect(
    PainterRunInput.safeParse({
      projectId: "shop",
      request: { action: "view", at, inside: "sec_a" },
    }).success,
  ).toBe(false);
  expect(
    PainterRunInput.safeParse({
      projectId: "shop",
      request: { action: "files", at, pageSize: 201 },
    }).success,
  ).toBe(false);
});

describe("draft actions", () => {
  const at = "00000000-0000-0000-0000-000000000000";
  const batch = {
    batchId: "batch_00000001",
    prompt: "Do it",
    writeFileIds: [],
    contextFileIds: [],
    verify: [],
    intents: [
      {
        id: "int_one",
        kind: "addArrow",
        fromId: "n_a",
        toId: "sec_b",
        sourceFileId: "n_a",
        dependencyKind: "import",
        purpose: "",
      },
    ],
  };
  const parse = (request: unknown) =>
    PainterRunInput.safeParse({ projectId: "fixture-project", request });

  it("validates batches strictly: no extra fields, no empty batch, no unknown kinds", () => {
    expect(parse({ action: "draftSave", at, expectedRevision: 0, batch }).success).toBe(true);
    expect(parse({ action: "draftSave", at, expectedRevision: 0, batch: null }).success).toBe(true);
    expect(parse({ action: "draftPreview", at }).success).toBe(true);
    for (const bad of [
      { ...batch, extra: 1 },
      { ...batch, intents: [], prompt: " " },
      { ...batch, intents: [{ ...batch.intents[0], kind: "runShell" }] },
      { ...batch, intents: [{ ...batch.intents[0], dependencyKind: "http" }] },
      { ...batch, writeFileIds: ["../../etc/passwd"] },
      {
        ...batch,
        intents: Array.from({ length: 101 }, (_, i) => ({ ...batch.intents[0], id: `int_${i}` })),
      },
    ])
      expect(parse({ action: "draftSave", at, expectedRevision: 0, batch: bad }).success).toBe(
        false,
      );
    expect(
      parse({
        action: "draftSubmit",
        at,
        batchId: "batch_00000001",
        expectedRevision: 1,
        reviewedScopeDigest: "abc",
      }).success,
    ).toBe(false);
  });

  const allowed = (scopes: Scope[], trust: Principal["trust"] = "trusted") => {
    const settings = { ...defaultSettings(), painter: { enabled: true } };
    const project = { updated: new Date().toISOString(), workingDirectory: undefined };
    const services = {
      loadSettings: vi.fn(async () => settings),
      getProject: vi.fn(async () => project),
    };
    return {
      root: `/tmp/painter-draft-op-${process.pid}`,
      principal: principal(scopes, trust),
      services,
      authStore: {} as OpContext["authStore"],
    } as unknown as OpContext;
  };
  const submit = {
    action: "draftSubmit",
    at,
    batchId: "batch_00000001",
    expectedRevision: 0,
    reviewedScopeDigest: "0".repeat(64),
  } as const;

  it("needs tasks:write to submit, trusted painter:edit to persist, and reads need neither", async () => {
    await expect(
      painterRun.execute(allowed(["projects:read", "painter:read", "painter:edit"]), {
        projectId: "fixture-project",
        request: submit,
      }),
    ).rejects.toMatchObject({ code: "forbidden_scope", status: 403 });
    await expect(
      painterRun.execute(
        allowed(["projects:read", "painter:read", "painter:edit", "tasks:write"], "review"),
        {
          projectId: "fixture-project",
          request: submit,
        },
      ),
    ).rejects.toMatchObject({ code: "forbidden_trust" });
    await expect(
      painterRun.execute(allowed(["projects:read", "painter:read", "tasks:write"]), {
        projectId: "fixture-project",
        request: { action: "draftSave", at, expectedRevision: 0, batch: null },
      }),
    ).rejects.toMatchObject({ code: "forbidden_scope" });
    // A read-only client passes access and reaches the (missing) publication, not a 403.
    await expect(
      painterRun.execute(allowed(["projects:read", "painter:read"]), {
        projectId: "fixture-project",
        request: { action: "draftGet", at },
      }),
    ).rejects.toMatchObject({ code: "painter_publication_missing" });
  });

  it("accepts exactly the two dependency view shapes and the structural flag", () => {
    const at = "00000000-0000-0000-0000-000000000000";
    const ok = (request: object) =>
      PainterRunInput.safeParse({
        projectId: "fixture-project",
        request: { action: "view", at, ...request },
      }).success;
    expect(
      ok({ presentation: "dependencies", scope: "overview", axisIds: ["sec_a", "sec_b"] }),
    ).toBe(true);
    expect(
      ok({ presentation: "dependencies", scope: "sec_a", axisIds: ["n_x"], cursor: "c" }),
    ).toBe(true);
    expect(ok({ presentation: "dependencies", targetId: "sec_a", direction: "uses" })).toBe(true);
    expect(
      ok({ presentation: "dependencies", targetId: "n_a", direction: "usedBy", cursor: "c" }),
    ).toBe(true);
    expect(ok({ scope: "overview", includeRelationships: false })).toBe(true);
    // shapes cannot be mixed or half-specified, and need the discriminator
    expect(ok({ presentation: "dependencies", scope: "overview" })).toBe(false);
    expect(ok({ presentation: "dependencies", targetId: "sec_a" })).toBe(false);
    expect(ok({ presentation: "dependencies", direction: "uses" })).toBe(false);
    expect(
      ok({
        presentation: "dependencies",
        scope: "overview",
        axisIds: ["sec_a"],
        targetId: "sec_a",
        direction: "uses",
      }),
    ).toBe(false);
    expect(
      ok({ presentation: "dependencies", targetId: "sec_a", direction: "uses", scope: "overview" }),
    ).toBe(false);
    expect(
      ok({ presentation: "dependencies", scope: "overview", axisIds: ["sec_a"], density: "all" }),
    ).toBe(false);
    expect(
      ok({
        presentation: "dependencies",
        scope: "overview",
        axisIds: ["sec_a"],
        includeRelationships: false,
      }),
    ).toBe(false);
    expect(ok({ scope: "overview", axisIds: ["sec_a"] })).toBe(false);
    expect(ok({ scope: "overview", targetId: "sec_a", direction: "uses" })).toBe(false);
    expect(ok({ presentation: "dependencies", scope: "overview", axisIds: [] })).toBe(false);
    expect(
      ok({
        presentation: "dependencies",
        scope: "overview",
        axisIds: Array.from({ length: 65 }, (_, i) => `sec_${i}`),
      }),
    ).toBe(false);
    expect(ok({ presentation: "dependencies", scope: "overview", axisIds: ["bad id"] })).toBe(
      false,
    );
    expect(ok({ presentation: "graph", scope: "overview", axisIds: ["sec_a"] })).toBe(false);
  });
});

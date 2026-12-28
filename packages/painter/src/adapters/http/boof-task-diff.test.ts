import { describe, expect, it } from "vitest";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { extractHonoMounts, traceTaskDiff } from "./boof-task-diff.js";

const source = {
  "packages/facedisk/ui/src/api.ts": `
const V1 = "api/v1";
const P = (pid: string) => \`${"$"}{V1}/projects/${"$"}{encodeURIComponent(pid)}\`;
const T = (pid: string, id: string) => \`${"$"}{P(pid)}/tasks/${"$"}{encodeURIComponent(id)}\`;
async function http<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, { credentials: "same-origin", ...init });
  if (res.status === 401 && !retried && auth.sent !== getToken()) return http<T>(path, init, true, invalidate);
  return await res.json() as T;
}
export const api = { getTaskDiff: (pid: string, id: string, opts: { path?: string } = {}) =>
  http<TaskDiff>(\`${"$"}{T(pid, id)}/diff${"$"}{opts.path ? "?path=" + encodeURIComponent(opts.path) : ""}\`) };
`,
  "packages/heart-server/src/server/app.ts": `type Deps = { uiDir?: string }; api.route("/", routes); app.route("/api", api); mountOps(api, registry, deps, { prefix: "/v1" }); const doc = uiDocument(deps.uiDir);`,
  "packages/heart-server/src/server/ui-document.ts": `function relativeBase(path: string) { return "../"; } const tag = "<base href=" + relativeBase(path);`,
  "packages/heart-server/src/api/ops/tasks.ts": `export const tasksDiff = defineOp({
    name: "tasks.diff", scope: "tasks:read", projectScoped: true,
    input: z.strictObject({ projectId: projectIdParam, taskId: taskIdParam, path: z.string().optional() }),
    output: TaskDiffSchema,
    rest: { method: "GET", path: "/projects/{projectId}/tasks/{taskId}/diff" },
    handler: async (ctx, { projectId, taskId, ...opts }) => {
      const svc = await requireProject(ctx, projectId);
      return svc.taskDiff(taskId, opts);
    },
  });`,
  "packages/heart-server/src/api/ops/common.ts": `export const requireProject = (ctx: OpContext, projectId: string): Promise<ProjectService> => ctx.services.requireProject(projectId);`,
  "packages/heart-server/src/api/services/service.ts": `async taskDiff(taskId: string): Promise<TaskDiff> { throw new OpError(404, "branch_not_found"); }`,
  "packages/heart-server/src/api/schemas.ts": `export const TaskDiffSchema = z.object({ base: RefShaSchema, head: RefShaSchema, files: z.array(z.object({ path: z.string(), status: z.string(), additions: z.number(), deletions: z.number() })), stats: z.object({ files: z.number(), additions: z.number(), deletions: z.number() }), patch: z.string().optional(), truncated: z.boolean(), commits: z.array(z.object({ sha: z.string() })), includesUncommitted: z.boolean().optional(), leftovers: RefShaSchema.optional() });`,
  "packages/heart-server/src/server/task-diff.test.ts": `it("is 404 branch_not_found", async () => { expect((await res.json()).error.code).toBe("branch_not_found"); }); it("leaves the patch out above maxBytes", async () => { expect(d.files).toHaveLength(1); });`,
  "packages/heart-server/openapi/openapi.json": JSON.stringify({
    paths: {
      "/projects/{projectId}/tasks/{taskId}/diff": { get: { operationId: "tasks.diff" } },
    },
  }),
  "packages/heart-server/src/api/registry.ts": `import { taskOps } from "./ops/tasks.js"; export const registry = [...taskOps];`,
  "packages/heart-server/src/server/rest.ts": `function mountOps(app, registry, deps, opts) { for (const op of registry) register(app, op, deps, opts, false); }`,
  "packages/facedisk/ui/src/components/ChangesPanel.tsx": `api.getTaskDiff(projectId, taskId); api.getTaskDiff(projectId, taskId, { path: selected });`,
};

describe("bounded Boof HTTP trace", () => {
  it("explains the checked-in Boof task-diff fixture without executing the project", async () => {
    const paths = [
      "packages/facedisk/ui/src/api.ts",
      "packages/heart-server/src/server/app.ts",
      "packages/heart-server/src/api/ops/tasks.ts",
      "packages/heart-server/src/api/ops/common.ts",
      "packages/heart-server/src/api/services/service.ts",
      "packages/heart-server/src/server/ui-document.ts",
      "packages/heart-server/src/api/schemas.ts",
      "packages/heart-server/src/server/task-diff.test.ts",
      "packages/heart-server/openapi/openapi.json",
      "packages/heart-server/src/api/registry.ts",
      "packages/heart-server/src/server/rest.ts",
      "packages/facedisk/ui/src/components/ChangesPanel.tsx",
    ];
    const actual = Object.fromEntries(
      await Promise.all(paths.map(async (path) => [path, await readFile(resolve(path), "utf8")])),
    );
    const trace = traceTaskDiff(actual);
    expect(trace).toMatchObject({
      status: "matched",
      method: "GET",
      route: "/api/v1/projects/{projectId}/tasks/{taskId}/diff",
      scope: "tasks:read",
      clientMember: "api.getTaskDiff",
      receiverMember: "ProjectService.taskDiff",
      origin: "conditional-same-origin",
    });
    expect(trace.callerSites).toEqual([
      { path: "packages/facedisk/ui/src/components/ChangesPanel.tsx", count: expect.any(Number) },
    ]);
    expect(trace.responseFields).toEqual(
      expect.arrayContaining(["base", "head", "files", "patch", "truncated", "commits"]),
    );
    expect(trace.routeTests).toEqual(["branch_not_found", "maxBytes-truncation"]);
    expect(trace.locations.map((location) => location.path)).toContain(
      "packages/heart-server/src/server/task-diff.test.ts",
    );
  });

  it("joins the exported client member to the mounted registry receiver and awaited service member", () => {
    const trace = traceTaskDiff(source);
    expect(trace.status).toBe("matched");
    expect(trace.method).toBe("GET");
    expect(trace.route).toBe("/api/v1/projects/{projectId}/tasks/{taskId}/diff");
    expect(trace.scope).toBe("tasks:read");
    expect(trace.clientMember).toBe("api.getTaskDiff");
    expect(trace.receiverMember).toBe("ProjectService.taskDiff");
    expect(trace.input).toEqual(["projectId", "taskId", "path"]);
    expect(trace.failureCodes).toContain("branch_not_found");
    expect(trace.callerSites).toEqual([
      { path: "packages/facedisk/ui/src/components/ChangesPanel.tsx", count: 2 },
    ]);
    expect(trace.origin).toBe("conditional-same-origin");
    expect(trace.responseFields).toContain("truncated");
    expect(trace.openApi).toBe("match");
    expect(trace.routeTests).toEqual(["branch_not_found", "maxBytes-truncation"]);
    expect(trace.retry).toBe("401-key-rotation-once");
    expect(trace.locations.length).toBeGreaterThanOrEqual(6);
    expect(trace.expansion.steps).toBeLessThanOrEqual(trace.expansion.limit);
  });

  it("keeps method, mount, receiver and return type mismatches unknown or unmatched", () => {
    expect(
      traceTaskDiff({
        ...source,
        "packages/heart-server/src/api/ops/tasks.ts": source[
          "packages/heart-server/src/api/ops/tasks.ts"
        ].replace('method: "GET"', 'method: "POST"'),
      }).status,
    ).toBe("unmatched");
    expect(
      traceTaskDiff({
        ...source,
        "packages/heart-server/src/server/app.ts": 'api.route("/", routes);',
      }).status,
    ).toBe("unmatched");
    expect(
      traceTaskDiff({
        ...source,
        "packages/heart-server/src/server/ui-document.ts": "export const uiDocument = () => null;",
      }).status,
    ).toBe("unmatched");
    expect(
      traceTaskDiff({
        ...source,
        "packages/heart-server/src/api/ops/tasks.ts": source[
          "packages/heart-server/src/api/ops/tasks.ts"
        ].replace("svc.taskDiff", "svc.taskGet"),
      }).receiverMember,
    ).toBeUndefined();
    expect(
      traceTaskDiff({
        ...source,
        "packages/heart-server/src/api/ops/common.ts":
          "export const requireProject = (): Promise<unknown> => unknown;",
      }).serviceType,
    ).toBe("unknown");
  });

  it("leaves unsupported wrappers and source-limit inputs unmatched without exposing source text", () => {
    const wrapped = traceTaskDiff({
      ...source,
      "packages/facedisk/ui/src/api.ts": source["packages/facedisk/ui/src/api.ts"].replace(
        "http<TaskDiff>(",
        "customRequest<TaskDiff>(",
      ),
    });
    expect(wrapped.status).toBe("unmatched");
    const canary = "SYNTHETIC_SECRET_CANARY";
    const limited = traceTaskDiff({
      ...source,
      "packages/facedisk/ui/src/api.ts": canary + "x".repeat(2_000_000),
    });
    expect(limited.status).toBe("unknown");
    expect(JSON.stringify(limited)).not.toContain(canary);
  });

  it("resolves nested literal Hono mounts with bounded expansion", () => {
    expect(
      extractHonoMounts(
        'app.route("/api", api); api.route("/v1", v1); v1.route("/projects", projects);',
      ),
    ).toContainEqual({ parent: "app", child: "projects", path: "/api/v1/projects" });
    expect(extractHonoMounts("app.route(prefix, api);")).toEqual([]);
    expect(extractHonoMounts('app.route("/", api);', 17)).toEqual([]);
  });

  it("keeps independent origin, schema, return type and route-test mutations from becoming matches", () => {
    const mutate = (path: keyof typeof source, before: string, after: string) => ({
      ...source,
      [path]: source[path]!.replace(before, after),
    });
    expect(
      traceTaskDiff(mutate("packages/facedisk/ui/src/api.ts", '"same-origin"', '"include"')).origin,
    ).toBe("unknown");
    expect(
      traceTaskDiff(
        mutate("packages/heart-server/src/api/schemas.ts", "truncated: z.boolean()", ""),
      ).status,
    ).toBe("unmatched");
    expect(
      traceTaskDiff(
        mutate(
          "packages/heart-server/src/api/ops/common.ts",
          "Promise<ProjectService>",
          "Promise<unknown>",
        ),
      ).status,
    ).toBe("unmatched");
    expect(
      traceTaskDiff(
        mutate(
          "packages/heart-server/src/server/task-diff.test.ts",
          'error.code).toBe("branch_not_found")',
          'error.code).toBe("missing")',
        ),
      ).status,
    ).toBe("unmatched");
  });

  it("keeps a client POST override distinct from the server GET declaration", () => {
    const changed = source["packages/facedisk/ui/src/api.ts"]
      .replace("http<TaskDiff>(`", "http<TaskDiff>(`")
      .replace(
        'credentials: "same-origin", ...init',
        'method: "POST", credentials: "same-origin", ...init',
      );
    expect(traceTaskDiff({ ...source, "packages/facedisk/ui/src/api.ts": changed }).status).toBe(
      "unmatched",
    );
  });

  it("does not create phantom edges for F01-like fetch calls without a receiver", () => {
    const noReceiver = traceTaskDiff({
      ...source,
      "packages/facedisk/ui/src/api.ts": 'fetch("https://example.invalid/shop");',
      "packages/heart-server/src/api/ops/tasks.ts":
        'export const tasksList = defineOp({ name: "tasks.list" });',
    });
    expect(noReceiver.status).not.toBe("matched");
    expect(noReceiver.route).toBeUndefined();
  });
});

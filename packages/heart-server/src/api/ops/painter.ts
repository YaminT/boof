import { z } from "zod";
import { defineOp } from "../define-op.js";
import { OpError } from "../errors.js";
import { currentPainterPrincipal, requirePainterAccess } from "../../painter/access.js";
import { ownerKeyFor, painterService, type PainterRunRequest } from "../../painter/service.js";
import { projectIdParam, taskIdParam, requireProject, WRITE } from "./common.js";
import { taskReviewInfo } from "@boof/heart";
import { hasScope } from "@boof/heart";

const MAX_PAINTER_RESPONSE_BYTES = 4 * 1024 * 1024;

export function assertBoundedPainterResult(result: unknown): void {
  let responseBytes: number;
  try {
    responseBytes = Buffer.byteLength(JSON.stringify(result), "utf8");
  } catch {
    throw new OpError(500, "Invalid Painter result", "internal");
  }
  if (responseBytes > MAX_PAINTER_RESPONSE_BYTES)
    throw new OpError(
      413,
      "The Painter result exceeds the response limit; narrow the request.",
      "painter_response_too_large",
    );
}

const nodeId = z.string().regex(/^n_[a-z0-9_-]{1,250}$/);
const relationId = z.string().regex(/^r_[a-z0-9_-]{1,250}$/);
const evidenceId = z.string().regex(/^v_[a-z0-9_-]{1,250}$/);
const at = z.string().regex(/^[0-9a-f-]{36}$/);
function safeLivePath(path: string): boolean {
  return (
    path.length > 0 &&
    path.length <= 1024 &&
    !path.startsWith("/") &&
    !path.includes("\\") &&
    !path.split("/").some((part) => !part || part === "." || part === "..") &&
    !/(?:^|\/)(?:\.env(?:\.[^/]*)?|\.ssh|\.aws|credentials?|secrets?)(?:\/|$)/i.test(path) &&
    !/(?:token|secret|password|credential|private[-_]?key)/i.test(path)
  );
}
const request = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("status") }),
  z.strictObject({ action: z.literal("follow"), enabled: z.boolean() }),
  z.strictObject({ action: z.literal("paint"), mode: z.enum(["check", "rebuild"]) }),
  z.strictObject({
    action: z.literal("view"),
    at,
    inside: nodeId.optional(),
    mode: z.enum(["systems", "packages", "files"]).optional(),
    servicesOnly: z.boolean().optional(),
    cursor: z.string().max(4096).optional(),
  }),
  z.strictObject({
    action: z.literal("node"),
    at,
    nodeId,
    section: z.enum(["summary", "inside", "uses", "usedBy", "tests", "removed"]),
    cursor: z.string().max(4096).optional(),
  }),
  z.strictObject({
    action: z.literal("connection"),
    at,
    fromId: nodeId,
    toId: nodeId,
    relationId: relationId.optional(),
    cursor: z.string().max(4096).optional(),
  }),
  z.strictObject({
    action: z.literal("pair"),
    at,
    a: nodeId,
    b: nodeId,
    depth: z.number().int().min(1).max(5).optional(),
  }),
  z
    .strictObject({
      action: z.literal("impact"),
      at,
      nodeId: nodeId.optional(),
      relationId: relationId.optional(),
      depth: z.number().int().min(1).max(10).optional(),
    })
    .refine((value) => Boolean(value.nodeId) !== Boolean(value.relationId), {
      message: "impact requires exactly one nodeId or relationId",
    }),
  z.strictObject({
    action: z.literal("search"),
    at,
    term: z.string().min(1).max(256),
    cursor: z.string().max(4096).optional(),
  }),
  z.strictObject({ action: z.literal("coverage"), at }),
  z.strictObject({
    action: z.literal("evidence"),
    at,
    evidenceId,
    excerpt: z.boolean().optional(),
  }),
  z.strictObject({ action: z.literal("changes"), taskId: taskIdParam }),
  z.strictObject({
    action: z.literal("save"),
    at,
    expectedRevision: z.number().int().nonnegative().safe(),
    patch: z.union([
      z.strictObject({
        scope: z.string().min(1).max(128),
        target: nodeId,
        note: z.string().max(4096).nullable().optional(),
        x: z.number().int().min(-1_000_000).max(1_000_000).optional(),
        y: z.number().int().min(-1_000_000).max(1_000_000).optional(),
        pinned: z.boolean().optional(),
      }),
      z.strictObject({ scope: z.string().min(1).max(128), target: nodeId, reset: z.literal(true) }),
    ]),
  }),
  z.strictObject({
    action: z.literal("reattach"),
    at,
    expectedRevision: z.number().int().nonnegative().safe(),
    from: nodeId,
    to: nodeId,
  }),
  z.strictObject({
    action: z.literal("undoReattach"),
    at,
    expectedRevision: z.number().int().nonnegative().safe(),
    undo: z.strictObject({
      from: nodeId,
      to: nodeId,
      edit: z.strictObject({
        scope: z.string().min(1).max(128),
        target: nodeId,
        note: z.string().max(4096).nullable().optional(),
        x: z.number().int().min(-1_000_000).max(1_000_000).optional(),
        y: z.number().int().min(-1_000_000).max(1_000_000).optional(),
        pinned: z.boolean().optional(),
      }),
    }),
  }),
]);

export const PainterRunInput = z.strictObject({ projectId: projectIdParam, request });
export const PainterRunOutput = z.strictObject({
  action: z.string(),
  result: z.record(z.string(), z.unknown()),
});

export const painterRun = defineOp({
  name: "painter.run",
  title: "Run Painter",
  description:
    "Reads or refreshes a private, source-bound Painter snapshot, inspects connections and evidence, compares a task's verified committed base and head, or saves your layout and notes. Every request needs projects:read and painter:read plus project access; paint needs trusted painter:refresh, save needs trusted painter:edit, excerpts need trusted painter:source, and task comparisons need tasks:read. Task history is read from local Git objects without checkout or patch text. No model is called.",
  scope: "painter:read",
  projectScoped: true,
  input: PainterRunInput,
  output: PainterRunOutput,
  rest: { method: "POST", path: "/projects/{projectId}/painter" },
  mcp: { expose: true, name: "boof_run_painter", annotations: WRITE },
  audit: ({ request: action }) => ({ action: action.action }),
  summary: (result) => `Painter ${result.action} completed`,
  handler: async (ctx, input) => {
    const settings = await ctx.services.loadSettings();
    const action =
      input.request.action === "paint" || input.request.action === "follow"
        ? "refresh"
        : input.request.action === "save" ||
            input.request.action === "reattach" ||
            input.request.action === "undoReattach"
          ? "edit"
          : input.request.action === "evidence" && input.request.excerpt
            ? "source"
            : "read";
    await requirePainterAccess({
      principal: ctx.principal,
      projectId: input.projectId,
      projectRoot: "",
      settings,
      action,
      taskScoped: input.request.action === "changes",
    });
    const project = await ctx.services.getProject(input.projectId);
    await requirePainterAccess({
      principal: ctx.principal,
      projectId: input.projectId,
      projectRoot: project.workingDirectory ?? "",
      settings,
      action,
      taskScoped: input.request.action === "changes",
    });
    let task: { id: string; baseSha?: string; baseRef?: string } | undefined;
    const taskId = input.request.action === "changes" ? input.request.taskId : undefined;
    if (input.request.action === "changes") {
      const projectService = await requireProject(ctx, input.projectId);
      const loaded = await projectService.get(input.request.taskId);
      if (!loaded) throw new OpError(404, "Task not found", "not_found");
      const review = taskReviewInfo(loaded);
      task = { id: input.request.taskId, baseSha: review.baseSha, baseRef: review.baseRef };
    }
    if (input.request.action === "status" || input.request.action === "paint") {
      // These actions describe only the current checkout; no task IDs or task data are accepted in P10.
    }
    const generation = Number.isSafeInteger(Date.parse(project.updated))
      ? Date.parse(project.updated)
      : 0;
    const stillAuthorized = async () => {
      const [current, currentSettings, currentPrincipal] = await Promise.all([
        ctx.services.getProject(input.projectId).catch(() => null),
        ctx.services.loadSettings(),
        currentPainterPrincipal(ctx.principal, ctx.authStore).catch(() => null),
      ]);
      if (!current || !currentPrincipal || (Date.parse(current.updated) || 0) !== generation)
        return false;
      try {
        await requirePainterAccess({
          principal: currentPrincipal,
          projectId: input.projectId,
          projectRoot: current.workingDirectory ?? "",
          settings: currentSettings,
          action,
          taskScoped: input.request.action === "changes",
        });
        if (input.request.action === "changes") {
          const currentTask = await (
            await ctx.services.requireProject(input.projectId)
          ).get(input.request.taskId);
          if (!currentTask) return false;
        }
        return true;
      } catch {
        return false;
      }
    };
    const result = await painterService(ctx.root, ctx.services, input.projectId).run(
      input.projectId,
      project.workingDirectory,
      generation,
      ownerKeyFor(ctx.principal.id),
      input.request as PainterRunRequest,
      ctx.signal,
      stillAuthorized,
      task,
      input.request.action === "paint" || input.request.action === "follow"
        ? {
            project,
            settings,
            registeredProjectRoots: (
              await ctx.services.listProjects({
                includeArchived: true,
              })
            ).map((registered) => registered.workingDirectory),
          }
        : undefined,
      input.request.action === "changes"
        ? async (expectedBase, expectedHead) => {
            const projectService = await requireProject(ctx, input.projectId);
            const diff = await projectService.taskDiff(taskId!, {
              includePatch: false,
            });
            if (
              diff.base.sha !== expectedBase ||
              diff.head.sha !== expectedHead ||
              diff.files.length > 1000 ||
              diff.files.some(
                (file) => !safeLivePath(file.path) || (file.oldPath && !safeLivePath(file.oldPath)),
              )
            )
              return null;
            return {
              base: diff.base.sha,
              head: diff.head.sha,
              files: diff.files.map(({ path, oldPath, status }) => ({
                path,
                ...(oldPath ? { oldPath } : {}),
                status,
              })),
            };
          }
        : undefined,
    );
    if (!(await stillAuthorized()))
      throw new OpError(403, "Painter access changed during the request", "forbidden_scope");
    if (!result || typeof result !== "object")
      throw new OpError(500, "Invalid Painter result", "internal");
    assertBoundedPainterResult(result);
    const { action: resultAction, ...rawPayload } = result as Record<string, unknown>;
    const payload =
      input.request.action === "status"
        ? {
            ...rawPayload,
            capabilities: {
              edit: hasScope(ctx.principal, "painter:edit") && ctx.principal.trust === "trusted",
              refresh:
                hasScope(ctx.principal, "painter:refresh") && ctx.principal.trust === "trusted",
            },
          }
        : rawPayload;
    return { action: String(resultAction), result: payload };
  },
});

export const painterOps = [painterRun];

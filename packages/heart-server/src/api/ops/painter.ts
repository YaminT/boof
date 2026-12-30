import { z } from "zod";
import { defineOp } from "../define-op.js";
import { OpError } from "../errors.js";
import { currentPainterPrincipal, requirePainterAccess } from "../../painter/access.js";
import { ownerKeyFor, painterService, type PainterRunRequest } from "../../painter/service.js";
import { draftBatch } from "../../painter/draft-store.js";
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
const sectionId = z.string().regex(/^sec_[a-z0-9_-]{1,120}$/);
const scope = z.union([z.literal("overview"), sectionId]);
const endpoint = z.union([nodeId, sectionId]);
const sectionMetadata = z.strictObject({
  id: sectionId,
  label: z.string().trim().min(1).max(120),
  members: z.array(nodeId).max(25000),
  parentId: sectionId.nullable().optional(),
  purpose: z.string().max(500).optional(),
  bindings: z.array(z.string().max(1024)).max(500).optional(),
  assignments: z.array(nodeId).max(25000).optional(),
  exclusions: z.array(nodeId).max(25000).optional(),
  color: z
    .string()
    .regex(/^#[0-9a-f]{6}$/i)
    .optional(),
});
const request = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("status") }),
  z.strictObject({ action: z.literal("follow"), enabled: z.boolean() }),
  z.strictObject({ action: z.literal("paint"), mode: z.enum(["check", "rebuild"]) }),
  z
    .strictObject({
      action: z.literal("view"),
      at,
      inside: nodeId.optional(),
      scope: scope.optional(),
      density: z.enum(["all", "strongest", "selected"]).optional(),
      selectedIds: z.array(z.string().max(160)).max(16).optional(),
      mode: z.enum(["systems", "packages", "files"]).optional(),
      servicesOnly: z.boolean().optional(),
      cursor: z.string().max(4096).optional(),
      includeRelationships: z.boolean().optional(),
      presentation: z.literal("dependencies").optional(),
      axisIds: z
        .array(z.union([sectionId, nodeId]))
        .min(1)
        .max(64)
        .optional(),
      targetId: z.union([sectionId, nodeId]).optional(),
      direction: z.enum(["uses", "usedBy"]).optional(),
    })
    .refine(
      (value) => {
        const matrix = value.axisIds !== undefined || (value.presentation && value.scope);
        const neighbors = value.targetId !== undefined || value.direction !== undefined;
        if (!value.presentation)
          return (
            value.axisIds === undefined &&
            value.targetId === undefined &&
            value.direction === undefined
          );
        if (value.inside || value.mode || value.servicesOnly !== undefined || value.density)
          return false;
        if (value.selectedIds || value.includeRelationships !== undefined) return false;
        if (neighbors)
          return (
            !matrix &&
            value.targetId !== undefined &&
            value.direction !== undefined &&
            value.scope === undefined
          );
        return value.scope !== undefined && value.axisIds !== undefined;
      },
      {
        message:
          "dependency views need presentation dependencies with exactly one of {scope,axisIds} or {targetId,direction}",
      },
    ),
  z.strictObject({ action: z.literal("section"), at, sectionId }),
  z.strictObject({
    action: z.literal("files"),
    at,
    scope: scope.optional(),
    category: z.enum(["all", "application", "project"]).optional(),
    term: z.string().max(256).optional(),
    cursor: z.string().max(4096).optional(),
    pageSize: z.number().int().min(1).max(200).optional(),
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
    fromId: z.union([endpoint, z.string().regex(/^boundary_[a-z0-9_-]{1,160}$/)]),
    toId: z.union([endpoint, z.string().regex(/^boundary_[a-z0-9_-]{1,160}$/)]),
    scope: scope.optional(),
    relationId: relationId.optional(),
    cursor: z.string().max(4096).optional(),
  }),
  z.strictObject({
    action: z.literal("pair"),
    at,
    a: endpoint,
    b: endpoint,
    depth: z.number().int().min(1).max(5).optional(),
  }),
  z
    .strictObject({
      action: z.literal("impact"),
      at,
      nodeId: nodeId.optional(),
      sectionId: sectionId.optional(),
      relationId: relationId.optional(),
      depth: z.number().int().min(1).max(10).optional(),
    })
    .refine(
      (value) => [value.nodeId, value.relationId, value.sectionId].filter(Boolean).length === 1,
      {
        message: "impact requires exactly one nodeId, relationId or sectionId",
      },
    ),
  z.strictObject({
    action: z.literal("search"),
    at,
    term: z.string().min(1).max(256),
    scope: scope.optional(),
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
      z.strictObject({ kind: z.literal("sections"), sections: z.array(sectionMetadata).max(5000) }),
      z.strictObject({
        kind: z.literal("section"),
        op: z.literal("upsert"),
        section: sectionMetadata,
      }),
      z.strictObject({
        kind: z.literal("section"),
        op: z.literal("delete"),
        id: z.string().regex(/^sec_[a-z0-9_-]{1,120}$/),
      }),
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
    action: z.literal("prompt"),
    at,
    targets: z
      .array(z.string().regex(/^(n|r|sec)_[a-z0-9_-]{1,250}$/))
      .min(1)
      .max(100),
    text: z.string().min(1).max(8000),
  }),
  z.strictObject({ action: z.literal("draftGet"), at }),
  z.strictObject({
    action: z.literal("draftPreview"),
    at,
    batch: draftBatch.optional(),
  }),
  z.strictObject({
    action: z.literal("draftSave"),
    at,
    expectedRevision: z.number().int().nonnegative().safe(),
    batch: draftBatch.nullable(),
  }),
  z.strictObject({
    action: z.literal("draftSubmit"),
    at,
    batchId: z.string().regex(/^[a-z0-9][a-z0-9_-]{7,63}$/),
    expectedRevision: z.number().int().nonnegative().safe(),
    reviewedScopeDigest: z.string().regex(/^[0-9a-f]{64}$/),
    expectedOwnerRevision: z.number().int().nonnegative().safe().optional(),
    idempotencyKey: z.string().min(1).max(128).optional(),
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
  description: `Reads or refreshes a private, source-bound Painter snapshot, inspects connections and evidence, compares a task's verified committed base and head, or saves your layout and notes. Every request needs projects:read and painter:read plus project access; paint needs trusted painter:refresh, save needs trusted painter:edit, excerpts need trusted painter:source, and task comparisons need tasks:read. Task history is read from local Git objects without checkout or patch text. Module queries: view {at,scope:"overview"|sectionId,density?:all|strongest|selected,selectedIds?:string[]} returns projection {scope,ancestors,cards,boundaries,bundles,totalBundles,hiddenBundles,density,limits}. Cards have id,kind:module|group|file,label,purpose,fileCount,taskSummary,incoming,outgoing and optional path,role,automatic. Every card also has tree metadata displayParentId (the requested scope, including a sec_auto_ group),ownerParentId (semantic section parent, direct owner for a file, null at project level),childCount (immediate display children after grouping),semanticChildCount and directFileCount (fileCount stays the distinct descendant count); the projection has scopeSummary {id,kind:project|module|group,label,ownerParentId,childCount,semanticChildCount,directFileCount,fileCount}. includeRelationships:false skips bundles and boundaries (projection.relationshipsIncluded:false). Dependency summaries use view with presentation:"dependencies" and exactly one shape. Matrix {at,presentation,scope:"overview"|sectionId,axisIds:string[1..64],cursor?}: axisIds must be a disjoint complete partition of the scope's owned files (sections, groups or file ids; empty modules allowed; unowned root files are outside) and returns {presentation,query:"matrix",scope,digest,axes:[{id,kind,label,fileCount}],totalPairs,totalRelations,pageSize:256,rows:[{fromId,toId,relationCount,operationCount,siteCount,channels}],nextCursor?}; rows are the ordered nonzero cells (row uses column, diagonals omitted) in axis order. Neighbours {at,presentation,targetId:sectionId|groupId|fileId,direction:uses|usedBy,cursor?} return {presentation,query:"neighbors",targetId,direction,digest,totalNeighbors,totalRelations,pageSize:50,rows:[{neighborId,kind:module|file,label,path?,ancestry:[{id,label}],relationCount,operationCount,siteCount,channels}],nextCursor?} over the disjoint partition of everything outside the target along its ancestor path (sibling modules and directly owned files at every level, plus unowned files), sorted modules then files by NFC-lowercase label or path then id. Cursors bind publication, owner revision, query and digest. Boundaries have id,kind:boundary|more,label,sectionIds,incoming,outgoing. Bundles have id,fromId,toId,relationIds,relationCount,operationCount,siteCount,channels. Caps: overview 12 cards/no boundaries; interiors 12+4; Strongest 12 bundles. Section detail uses {action:section,at,sectionId}. Files uses {action:files,at,scope?,category?:all|application|project,term?,pageSize?:1..200,cursor?}; returns items,total,nextCursor. Connection accepts section/file/proxy endpoints and scope for proxies; pair accepts section/node endpoints; impact accepts sectionId; search accepts scope. Pages bind publication, owner revision and filters. Declaration is version 1 {modules:[{id,name,purpose,parentId?,bindings:string[]}]}, 256 KiB maximum. The equivalent nested form is {version:1,sections:[{id,name,purpose,folders?:string[],children?:Section[]}]}. Invalid/changed metadata is reported as moduleDeclaration without replacing owner metadata. Draft changes (owner-private, no model, no source change): draftGet {at}; draftPreview {at,batch?}; draftSave {at,expectedRevision,batch|null}; draftSubmit {at,batchId,expectedRevision,reviewedScopeDigest,expectedOwnerRevision?,idempotencyKey?}. A batch is {batchId,title?,prompt,writeFileIds,contextFileIds,verify[],intents[]}; intents are addModule, renameCode, split, merge, moveFile, moveModule, addArrow, deleteArrow, deleteCode and prompt. Save and preview return scope {willChange,contextOnly,verify:{commands,tests},targetSectionIds,relationIds,proposedEndpoints,summary,issues,digest}; save/get/preview also return stale {source,ownerRevision,declaration} and difference. draftSave needs trusted painter:edit and answers 409 painter_edit_conflict for a stale draft revision. draftSubmit needs painter:edit and tasks:write and creates exactly one draft task per batchId (never queued); a retry returns the same taskId with replayed:true. A rejected submit is HTTP 200 {submitted:false,reason:invalid|scope_changed|owner_stale|scope_too_large|prompt_too_large,scope,issues,difference}. The task association {batchId,taskId,targetSectionIds,files,relationIds,proposedEndpoints,reviewedScope} is stored durably and is not limited by task labels. Cards and bundles carry taskSummary {state:none|draft|queued|running|needs_input|failed|done,total,counts,taskIds,inherited?,legacy?} rolled up from descendants with ids de-duplicated (unavailable without tasks:read). No model is called.`,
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
            input.request.action === "undoReattach" ||
            input.request.action === "draftSave" ||
            input.request.action === "draftSubmit"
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
    if (
      (input.request.action === "prompt" || input.request.action === "draftSubmit") &&
      !hasScope(ctx.principal, "tasks:write")
    )
      throw new OpError(403, "Creating a task requires tasks:write", "forbidden_scope");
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
      if (
        (input.request.action === "prompt" || input.request.action === "draftSubmit") &&
        !hasScope(currentPrincipal, "tasks:write")
      )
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
      false,
      input.request.action === "prompt" || input.request.action === "draftSubmit"
        ? async (taskInput) => {
            const projectService = await requireProject(ctx, input.projectId);
            const { task } = await projectService.createWithWarnings(
              {
                title: taskInput.title || "Painter prompt",
                prompt: taskInput.prompt,
                labels: taskInput.labels,
                status: "draft",
              },
              ctx.principal,
            );
            return { id: task.frontmatter.id };
          }
        : undefined,
      {
        recordLinks: hasScope(ctx.principal, "painter:edit") && ctx.principal.trust === "trusted",
        ...(hasScope(ctx.principal, "tasks:write")
          ? {
              create: async (taskInput) => {
                const projectService = await requireProject(ctx, input.projectId);
                const { task } = await projectService.createWithWarnings(
                  {
                    title: taskInput.title || "Painter change",
                    prompt: taskInput.prompt,
                    labels: taskInput.labels,
                    status: "draft",
                  },
                  ctx.principal,
                );
                return { id: task.frontmatter.id };
              },
              findByLabel: async (label: string) => {
                const projectService = await requireProject(ctx, input.projectId);
                const found = (await projectService.list()).find((candidate) =>
                  candidate.frontmatter.labels.includes(label),
                );
                return found ? { id: found.frontmatter.id } : null;
              },
            }
          : {}),
        ...(hasScope(ctx.principal, "tasks:read") &&
        (input.request.action === "view" || input.request.action === "section")
          ? {
              list: async () =>
                (await (await requireProject(ctx, input.projectId)).list()).map((candidate) => ({
                  id: candidate.frontmatter.id,
                  status: candidate.frontmatter.status,
                  questions: candidate.frontmatter.questions,
                  labels: candidate.frontmatter.labels,
                })),
            }
          : {}),
      },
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
              tasksWrite: hasScope(ctx.principal, "tasks:write"),
            },
          }
        : rawPayload;
    return { action: String(resultAction), result: payload };
  },
});

export const painterOps = [painterRun];

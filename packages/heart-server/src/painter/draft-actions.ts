import { createHash } from "node:crypto";
import {
  moduleAncestors,
  moduleFiles,
  moduleNodeFiles,
  type EvidenceGraphV2,
  type ModuleOwnership,
  type ModuleProjection,
} from "@boof/painter";
import { OpError } from "../api/errors.js";
import {
  DraftBatchSubmitted,
  PainterDraftStore,
  draftBatch,
  type DraftBatch,
  type DraftBasis,
  type DraftState,
  type SavedScope,
} from "./draft-store.js";
import { resolveIntentScope, type ResolvedScope, type ScopeFile } from "./intent-scope.js";
import {
  NO_TASKS,
  PainterTaskLinkStore,
  buildTaskScopes,
  summarizeBundle,
  summarizeCard,
  type TaskLink,
  type TaskLite,
  type TaskScope,
  type TaskSummary,
} from "./task-links.js";
import type { PainterOwnerState } from "./owner-store.js";

/** What the run needs from the task system. Absent members mean the client lacks that right. */
export interface PainterTaskPort {
  /** Creates one `draft` task. Present only with `tasks:write`. */
  create?: (input: { title: string; prompt: string; labels: string[] }) => Promise<{ id: string }>;
  /** Finds a task by label, to recover an interrupted creation. */
  findByLabel?: (label: string) => Promise<{ id: string } | null>;
  /** True for a trusted `painter:edit` client: only it may persist task associations. */
  recordLinks?: boolean;
  /** Statuses and labels for badges. Present only with `tasks:read`; never reads task bodies. */
  list?: () => Promise<TaskLite[]>;
}

export type DraftRequest =
  | { action: "draftGet"; at: string }
  | { action: "draftPreview"; at: string; batch?: DraftBatch }
  | { action: "draftSave"; at: string; expectedRevision: number; batch: DraftBatch | null }
  | {
      action: "draftSubmit";
      at: string;
      batchId: string;
      expectedRevision: number;
      reviewedScopeDigest: string;
      expectedOwnerRevision?: number;
      idempotencyKey?: string;
    };

interface Context {
  projectId: string;
  dataRoot: string;
  ownerKey: string;
  stamp: { id: string; digest: string };
  graph: EvidenceGraphV2;
  ownership: ModuleOwnership;
  state: PainterOwnerState;
  stillAuthorized: () => Promise<boolean>;
  taskPort?: PainterTaskPort;
}

const fail = (status: number, message: string, code: ConstructorParameters<typeof OpError>[2]) =>
  new OpError(status, message, code);
const sha = (value: string) => createHash("sha256").update(value).digest("hex");
const MAX_SCOPE_FILES = 1500;
const MAX_PROMPT_BYTES = 200_000;

export const batchLabel = (ownerKey: string, batchId: string) =>
  `painter-batch-${sha(`${ownerKey}\0${batchId}`).slice(0, 24)}`;

function resolve(ctx: Context, batch: DraftBatch): ResolvedScope {
  return resolveIntentScope(ctx.graph, ctx.ownership, batch, {
    bindings: ctx.state.sections.flatMap((section) => section.bindings ?? []),
  });
}
const scopePaths = (files: ScopeFile[]) =>
  files.map((f) => (f.movedTo ? `${f.path} → ${f.movedTo}` : f.path));
function savedScopeOf(scope: ResolvedScope): SavedScope {
  return {
    digest: scope.digest,
    willChange: scopePaths(scope.willChange),
    contextOnly: scopePaths(scope.contextOnly),
  };
}
function difference(before: SavedScope | undefined, scope: ResolvedScope) {
  if (!before) return null;
  const now = savedScopeOf(scope);
  const diff = (a: string[], b: string[]) => ({
    added: b.filter((x) => !a.includes(x)),
    removed: a.filter((x) => !b.includes(x)),
  });
  return {
    changed: before.digest !== now.digest,
    willChange: diff(before.willChange, now.willChange),
    contextOnly: diff(before.contextOnly, now.contextOnly),
  };
}
function stale(ctx: Context, basis: DraftBasis | undefined) {
  return {
    source: !!basis && basis.graphDigest !== ctx.stamp.digest,
    ownerRevision: !!basis && basis.ownerRevision !== ctx.state.revision,
    declaration: !!basis && basis.declarationRevision !== ctx.state.declarationRevision,
  };
}
const basisOf = (ctx: Context): DraftBasis => ({
  publicationId: ctx.stamp.id,
  graphDigest: ctx.stamp.digest,
  ownerRevision: ctx.state.revision,
  ...(ctx.state.declarationRevision ? { declarationRevision: ctx.state.declarationRevision } : {}),
});
function sectionNames(ctx: Context, batch: DraftBatch, ids: string[]): Record<string, string> {
  const proposed = new Map<string, string>();
  for (const intent of batch.intents) {
    if (intent.kind === "addModule") proposed.set(intent.sectionId, intent.name);
    if (intent.kind === "split") proposed.set(intent.newSectionId, intent.newName);
  }
  const existing = new Map(ctx.ownership.sections.map((s) => [s.id, s.label]));
  return Object.fromEntries(ids.map((id) => [id, existing.get(id) ?? proposed.get(id) ?? id]));
}

function taskPrompt(ctx: Context, batch: DraftBatch, scope: ResolvedScope): string {
  const line = (f: ScopeFile) =>
    `- ${f.path}${f.movedTo ? ` → ${f.movedTo}` : ""}${f.proposed ? " (new)" : ""}${f.reasons.length ? ` (${f.reasons.join("; ")})` : ""}`;
  const byId = new Map(ctx.graph.nodes.map((n) => [n.id as string, n]));
  const relations = ctx.graph.relations
    .filter((r) => scope.relationIds.includes(r.id))
    .map(
      (r) =>
        `- ${byId.get(r.from)?.label ?? r.from} --${r.kind}--> ${byId.get(r.to)?.label ?? r.to} [${r.evidence
          .map((id) => ctx.graph.evidence.find((e) => e.id === id)?.path)
          .filter(Boolean)
          .join(", ")}]`,
    );
  const proposed = scope.proposedEndpoints.map(
    (e) =>
      `- ${e.fromId} --${e.kind}--> ${e.toId} (proposed; no relation exists yet)${e.purpose.trim() ? `: ${e.purpose.trim()}` : ""}`,
  );
  const text = [
    batch.prompt.trim() || scope.summary[0] || "Painter change request",
    "",
    `Painter change request (batch ${batch.batchId}). Painter changed no files; this task is a draft and has not been queued.`,
    "",
    "Requested changes (in order):",
    ...(scope.summary.length ? scope.summary.map((s, i) => `${i + 1}. ${s}`) : ["- none"]),
    "",
    "Will change:",
    ...(scope.willChange.length ? scope.willChange.map(line) : ["- none"]),
    "",
    "Context only (read, do not change):",
    ...(scope.contextOnly.length ? scope.contextOnly.map(line) : ["- none"]),
    ...(relations.length ? ["", "Relations:", ...relations] : []),
    ...(proposed.length ? ["", "Proposed dependencies:", ...proposed] : []),
    "",
    "Verify:",
    ...(scope.verify.commands.length || scope.verify.tests.length
      ? [
          ...scope.verify.commands.map((c) => `- run: ${c}`),
          ...scope.verify.tests.map((t) => `- test: ${t.path}`),
        ]
      : ["- none supplied"]),
    "",
    `Source: Painter snapshot ${ctx.stamp.id} (digest ${ctx.stamp.digest.slice(0, 12)}), owner revision ${ctx.state.revision}${ctx.state.declarationRevision ? `, declaration ${ctx.state.declarationRevision.slice(0, 12)}` : ""}.`,
    "The scope above is an instruction, not a sandbox: changes outside Will change are flagged in review.",
  ].join("\n");
  return text;
}

function taskTitle(batch: DraftBatch, scope: ResolvedScope): string {
  const source = batch.title?.trim() || batch.prompt.trim() || scope.summary[0] || "Painter change";
  return source.split(/\s+/).slice(0, 12).join(" ").slice(0, 100);
}

function linkFor(
  ctx: Context,
  batch: DraftBatch,
  scope: ResolvedScope,
  status: TaskLink["status"],
  taskId?: string,
  idempotencyKey?: string,
): TaskLink {
  return {
    batchId: batch.batchId,
    status,
    kind: "batch",
    ...(taskId ? { taskId } : {}),
    ...(idempotencyKey ? { idempotencyKey } : {}),
    createdAt: new Date().toISOString(),
    targetSectionIds: scope.targetSectionIds,
    ownerSectionIds: scope.ownerSectionIds,
    explicitSectionIds: scope.explicitSectionIds,
    files: [
      ...scope.willChange.map((f) => ({
        path: f.path,
        ...(f.fileId ? { fileId: f.fileId } : {}),
        role: "write" as const,
        ...(f.proposed ? { proposed: true as const } : {}),
        ...(f.movedTo ? { movedTo: f.movedTo } : {}),
      })),
      ...scope.contextOnly.map((f) => ({
        path: f.path,
        ...(f.fileId ? { fileId: f.fileId } : {}),
        role: "context" as const,
      })),
    ],
    relationIds: scope.relationIds,
    proposedEndpoints: scope.proposedEndpoints,
    ...(scope.moduleMoves ? { moduleMoves: scope.moduleMoves } : {}),
    reviewedScope: {
      digest: scope.digest,
      willChange: scope.willChange,
      contextOnly: scope.contextOnly,
      verify: scope.verify,
      summary: scope.summary,
      sectionNames: sectionNames(ctx, batch, scope.targetSectionIds),
      snapshot: { id: ctx.stamp.id, digest: ctx.stamp.digest },
      ownerRevision: ctx.state.revision,
      ...(ctx.state.declarationRevision
        ? { declarationRevision: ctx.state.declarationRevision }
        : {}),
    },
  };
}

function mapStoreError(error: unknown): never {
  if (error instanceof OpError) throw error;
  const name = error instanceof Error ? error.name : "";
  if (name === "PainterOwnerUnauthorized")
    throw fail(403, "Painter access was withdrawn", "forbidden_scope");
  if (name === "PainterEditConflict")
    throw fail(409, "Painter draft changed; reload before saving", "painter_edit_conflict");
  if (error instanceof DraftBatchSubmitted) throw fail(409, error.message, "painter_edit_conflict");
  if (error instanceof Error && error.name === "ZodError")
    throw fail(400, "Invalid draft batch", "invalid_input");
  throw error;
}

export async function runDraftAction(ctx: Context, request: DraftRequest): Promise<unknown> {
  const drafts = new PainterDraftStore(ctx.dataRoot, ctx.projectId, ctx.ownerKey, {
    stillAuthorized: ctx.stillAuthorized,
  });
  const links = new PainterTaskLinkStore(ctx.dataRoot, ctx.projectId, ctx.ownerKey, {
    stillAuthorized: ctx.stillAuthorized,
  });
  const common = { publication: ctx.stamp, ownerRevision: ctx.state.revision };
  const recent = async () =>
    (await links.read().catch(() => ({ links: [] as TaskLink[] }))).links.slice(-20).map((l) => ({
      batchId: l.batchId,
      status: l.status,
      taskId: l.taskId ?? null,
      createdAt: l.createdAt,
    }));
  try {
    if (request.action === "draftGet") {
      const draft = await drafts.read();
      const scope = draft.batch ? resolve(ctx, draft.batch) : null;
      return {
        action: "draftGet",
        ...common,
        draft,
        scope,
        stale: stale(ctx, draft.basis),
        difference: scope ? difference(draft.savedScope, scope) : null,
        submissions: await recent(),
      };
    }
    if (request.action === "draftPreview") {
      const draft = await drafts.read();
      const batch = request.batch ? draftBatch.parse(request.batch) : draft.batch;
      if (!batch) throw fail(404, "There is no draft batch to preview", "not_found");
      const scope = resolve(ctx, batch);
      return {
        action: "draftPreview",
        ...common,
        draftRevision: draft.revision,
        scope,
        stale: stale(ctx, draft.basis),
        difference: difference(draft.savedScope, scope),
      };
    }
    if (request.action === "draftSave") {
      const batch = request.batch ? draftBatch.parse(request.batch) : null;
      const scope = batch ? resolve(ctx, batch) : null;
      const draft = await drafts.save(
        request.expectedRevision,
        batch,
        scope ? { basis: basisOf(ctx), savedScope: savedScopeOf(scope) } : {},
        async (id) => !!(await links.find(id)),
      );
      return {
        action: "draftSave",
        ...common,
        draft,
        scope,
        stale: stale(ctx, draft.basis),
        difference: null,
      };
    }
    return await submit(ctx, request, drafts, links, common);
  } catch (error) {
    mapStoreError(error);
  }
}

async function submit(
  ctx: Context,
  request: Extract<DraftRequest, { action: "draftSubmit" }>,
  drafts: PainterDraftStore,
  links: PainterTaskLinkStore,
  common: { publication: { id: string; digest: string }; ownerRevision: number },
): Promise<unknown> {
  const port = ctx.taskPort;
  if (!port?.create) throw fail(403, "Task creation is unavailable", "forbidden_scope");
  const create = port.create;
  return drafts.locked(async () => {
    const done = (link: TaskLink, replayed: boolean) => ({
      action: "draftSubmit",
      ...common,
      submitted: true,
      replayed,
      batchId: link.batchId,
      taskId: link.taskId,
      taskStatus: "draft",
      queued: false,
      association: link,
    });
    const prior = await links.find(request.batchId);
    if (prior?.status === "created") return done(prior, true);
    const draft: DraftState = await drafts.read();
    if (!prior && draft.revision !== request.expectedRevision)
      throw fail(409, "Painter draft changed; reload before submitting", "painter_edit_conflict");
    if (!draft.batch || draft.batch.batchId !== request.batchId)
      throw fail(404, "There is no draft batch with that id", "not_found");
    const batch = draft.batch;
    const scope = resolve(ctx, batch);
    const rejected = (reason: string) => ({
      action: "draftSubmit",
      ...common,
      submitted: false,
      reason,
      scope,
      issues: scope.issues,
      stale: stale(ctx, draft.basis),
      difference: difference(draft.savedScope, scope),
    });
    if (!prior) {
      if (scope.issues.some((i) => i.level === "error")) return rejected("invalid");
      if (scope.digest !== request.reviewedScopeDigest) return rejected("scope_changed");
      if (
        request.expectedOwnerRevision !== undefined &&
        request.expectedOwnerRevision !== ctx.state.revision
      )
        return rejected("owner_stale");
      if (scope.willChange.length + scope.contextOnly.length > MAX_SCOPE_FILES)
        return rejected("scope_too_large");
    }
    const prompt = taskPrompt(ctx, batch, scope);
    if (!prior && Buffer.byteLength(prompt) > MAX_PROMPT_BYTES) return rejected("prompt_too_large");
    // The durable `creating` record exists before the task does, so a crash in between is recoverable.
    const creating =
      prior ??
      (await links.put(linkFor(ctx, batch, scope, "creating", undefined, request.idempotencyKey)));
    const label = batchLabel(ctx.ownerKey, batch.batchId);
    let taskId = (await port.findByLabel?.(label))?.id;
    if (!taskId) {
      const targets = [
        ...creating.targetSectionIds,
        ...creating.files.flatMap((f) => (f.fileId ? [f.fileId] : [])),
      ]
        .map((id) => `painter-${id}`)
        .filter((l) => l.length <= 100);
      taskId = (
        await create({
          title: taskTitle(batch, scope),
          prompt,
          labels: ["painter", label, ...[...new Set(targets)].slice(0, 47)],
        })
      ).id;
    }
    const created = await links.put({ ...creating, status: "created", taskId });
    await drafts.clearLocked(draft, batch.batchId);
    return done(created, false);
  });
}

/** Records the association of a legacy single-prompt task so it is not limited by the label cap. */
export async function recordPromptLink(
  ctx: Context,
  taskId: string,
  targets: string[],
  text: string,
): Promise<TaskLink | null> {
  try {
    const valid = targets.filter(
      (t) =>
        /^(n|r|sec)_[a-z0-9_-]{1,250}$/.test(t) &&
        (t.startsWith("sec_")
          ? ctx.ownership.sections.some((s) => s.id === t)
          : t.startsWith("r_")
            ? ctx.graph.relations.some((r) => r.id === t)
            : ctx.graph.nodes.some((n) => n.id === t)),
    );
    if (!valid.length) return null;
    const batch: DraftBatch = {
      batchId: `prompt-${taskId}`.slice(0, 64),
      prompt: text,
      writeFileIds: [],
      contextFileIds: [],
      verify: [],
      intents: [{ id: "int_prompt", kind: "prompt", targets: valid.slice(0, 500), text }],
    };
    const scope = resolve(ctx, batch);
    const links = new PainterTaskLinkStore(ctx.dataRoot, ctx.projectId, ctx.ownerKey, {
      stillAuthorized: ctx.stillAuthorized,
    });
    const link = { ...linkFor(ctx, batch, scope, "created", taskId), kind: "prompt" as const };
    return await links.put(link);
  } catch {
    return null;
  }
}

/** Task scopes for badges: durable associations plus legacy label-only tasks. */
export async function loadTaskScopes(
  ctx: Pick<
    Context,
    "projectId" | "dataRoot" | "ownerKey" | "stillAuthorized" | "taskPort" | "graph" | "ownership"
  >,
): Promise<TaskScope[] | null> {
  if (!ctx.taskPort?.list) return null;
  const tasks = await ctx.taskPort.list();
  const links = await new PainterTaskLinkStore(ctx.dataRoot, ctx.projectId, ctx.ownerKey, {
    stillAuthorized: ctx.stillAuthorized,
  })
    .read()
    .then((s) => s.links)
    .catch(() => [] as TaskLink[]);
  const nodeFile = moduleNodeFiles(ctx.graph);
  const nodes = new Map(ctx.graph.nodes.map((n) => [n.id as string, n]));
  const sections = new Set(ctx.ownership.sections.map((s) => s.id));
  const under = (id: string, ancestor: string) => {
    const seen = new Set<string>();
    for (
      let at = nodes.get(id)?.parent as string | undefined;
      at && !seen.has(at);
      at = nodes.get(at)?.parent as string | undefined
    ) {
      if (at === ancestor) return true;
      seen.add(at);
    }
    return false;
  };
  return buildTaskScopes(links, tasks, (target) => {
    if (target.startsWith("sec_")) return sections.has(target) ? { sectionId: target } : undefined;
    if (target.startsWith("r_")) return { relationId: target };
    if (!nodes.has(target)) return undefined;
    return {
      fileIds: [
        ...new Set(
          [...nodeFile]
            .filter(([n]) => n === target || under(n, target))
            .map(([, f]) => f as string),
        ),
      ],
    };
  });
}

/** Replaces the placeholder task summaries of a module projection with real roll-ups. */
export function decorateProjection<P extends ModuleProjection>(
  projection: P,
  graph: EvidenceGraphV2,
  ownership: ModuleOwnership,
  scopes: TaskScope[] | null,
): P {
  const unavailable: TaskSummary | { state: "unavailable" } = { state: "unavailable" };
  const children = new Map<string, string[]>();
  for (const s of ownership.sections)
    if (s.parentId) children.set(s.parentId, [...(children.get(s.parentId) ?? []), s.id]);
  const subtreeOf = (id: string): Set<string> => {
    const out = new Set<string>();
    const walk = (at: string) => {
      if (out.has(at)) return;
      out.add(at);
      for (const c of children.get(at) ?? []) walk(c);
    };
    walk(id);
    return out;
  };
  const groups = ownership.groups ?? [];
  const filesOf = (id: string): Set<string> => {
    try {
      if (id.startsWith("boundary_")) {
        const boundary = projection.boundaries.find((b) => b.id === id);
        return new Set(
          (boundary?.sectionIds ?? []).flatMap((s) => moduleFiles(graph, ownership, s)),
        );
      }
      return new Set(moduleFiles(graph, ownership, id));
    } catch {
      return new Set();
    }
  };
  const cardSummary = (card: ModuleProjection["cards"][number]): TaskSummary => {
    if (!scopes) return unavailable as never;
    if (card.kind === "file") {
      const owner = ownership.fileOwners[card.id];
      return summarizeCard(scopes, {
        subtree: new Set(),
        ancestors: new Set(owner ? moduleAncestors(ownership, owner).map((s) => s.id) : []),
        files: new Set([card.id]),
      });
    }
    const group = groups.find((g) => g.id === card.id);
    const members = group ? group.memberIds : [card.id];
    const subtree = new Set(members.flatMap((m) => [...subtreeOf(m)]));
    const ancestors = new Set<string>();
    const startParent = group
      ? group.parentId
      : ownership.sections.find((s) => s.id === card.id)?.parentId;
    for (let at: string | null | undefined = startParent, n = 0; at && n < 64; n++) {
      const g = groups.find((x) => x.id === at);
      if (g) {
        at = g.parentId;
        continue;
      }
      ancestors.add(at);
      at = ownership.sections.find((s) => s.id === at)?.parentId;
    }
    return summarizeCard(scopes, { subtree, ancestors, files: filesOf(card.id) });
  };
  return {
    ...projection,
    cards: projection.cards.map((card) => ({ ...card, taskSummary: cardSummary(card) })),
    bundles: projection.bundles.map((bundle) => ({
      ...bundle,
      taskSummary: scopes
        ? summarizeBundle(scopes, {
            relationIds: bundle.relationIds,
            fromFiles: filesOf(bundle.fromId),
            toFiles: filesOf(bundle.toId),
          })
        : unavailable,
    })),
  } as P;
}

export { NO_TASKS };

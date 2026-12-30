import { mkdir, readFile, lstat } from "node:fs/promises";
import { join } from "node:path";
import {
  atomicWrite,
  dataRootPaths,
  painterEditsProjectDir,
  withProcessLock,
  type ProcessLockOptions,
} from "@boof/heart";
import { PainterOwnerUnauthorized } from "./owner-store.js";
import type { ModuleMove, ProposedEndpoint, ScopeFile } from "./intent-scope.js";

export const TASK_STATES = ["needs_input", "failed", "running", "queued", "draft", "done"] as const;
export type TaskState = (typeof TASK_STATES)[number];

export interface TaskLinkFile {
  path: string;
  fileId?: string;
  role: "write" | "context";
  proposed?: true;
  movedTo?: string;
}
/** The durable record of one reviewed batch and the single task it produced. */
export interface TaskLink {
  batchId: string;
  /** `creating` is written before the task exists, so an interrupted submit can be completed. */
  status: "creating" | "created";
  kind: "batch" | "prompt";
  taskId?: string;
  idempotencyKey?: string;
  createdAt: string;
  targetSectionIds: string[];
  ownerSectionIds: string[];
  explicitSectionIds: string[];
  files: TaskLinkFile[];
  relationIds: string[];
  proposedEndpoints: ProposedEndpoint[];
  /** Reviewed parent/binding changes; reconciled only after a verified result and revision-checked owner update. */
  moduleMoves?: ModuleMove[];
  reviewedScope: {
    digest: string;
    willChange: ScopeFile[];
    contextOnly: ScopeFile[];
    verify: { commands: string[]; tests: ScopeFile[] };
    summary: string[];
    sectionNames: Record<string, string>;
    snapshot: { id: string; digest: string };
    ownerRevision: number;
    declarationRevision?: string;
  };
}
export interface TaskLinksState {
  schema: 1;
  links: TaskLink[];
}

export interface TaskLinkStoreOptions {
  maxBytes?: number;
  lock?: ProcessLockOptions;
  stillAuthorized: () => Promise<boolean>;
}

/** Per-owner association database. Task labels remain a discovery aid, not the source of truth. */
export class PainterTaskLinkStore {
  private readonly dir: string;
  private readonly file: string;
  private readonly lockPath: string;
  private readonly maxBytes: number;
  constructor(
    private readonly dataRoot: string,
    projectId: string,
    ownerKey: string,
    private readonly options: TaskLinkStoreOptions,
  ) {
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(projectId) || !/^owner_[a-z0-9]{2,64}$/.test(ownerKey))
      throw new Error("invalid Painter owner identity");
    this.dir = join(painterEditsProjectDir(dataRoot, projectId), "owners", ownerKey);
    this.file = join(this.dir, "task-links.json");
    this.lockPath = join(
      dataRootPaths(dataRoot).painter,
      ".locks",
      `${projectId}.${ownerKey}.links.lock`,
    );
    this.maxBytes = options.maxBytes ?? 16 * 1024 * 1024;
  }

  async read(): Promise<TaskLinksState> {
    try {
      const file = await lstat(this.file);
      if (!file.isFile() || file.isSymbolicLink() || file.nlink !== 1 || file.size > this.maxBytes)
        throw new Error("unsafe link file");
      const value = JSON.parse(await readFile(this.file, "utf8")) as TaskLinksState;
      if (value.schema !== 1 || !Array.isArray(value.links)) throw new Error("invalid links");
      return value;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { schema: 1, links: [] };
      throw new Error("Painter task links are malformed");
    }
  }

  async find(batchId: string): Promise<TaskLink | undefined> {
    return (await this.read()).links.find((link) => link.batchId === batchId);
  }

  /** Inserts or replaces the link for `link.batchId`. A completed link is never downgraded. */
  async put(link: TaskLink): Promise<TaskLink> {
    if (!(await this.options.stillAuthorized())) throw new PainterOwnerUnauthorized();
    await mkdir(join(this.dataRoot, "painter", ".locks"), { recursive: true, mode: 0o700 });
    return withProcessLock(
      this.lockPath,
      this.options.lock ?? {},
      async () => {
        const current = await this.read();
        const previous = current.links.find((item) => item.batchId === link.batchId);
        if (previous?.status === "created") return previous;
        const links = [...current.links.filter((item) => item.batchId !== link.batchId), link].sort(
          (a, b) => a.createdAt.localeCompare(b.createdAt) || a.batchId.localeCompare(b.batchId),
        );
        const bytes = `${JSON.stringify({ schema: 1, links }, null, 2)}\n`;
        if (Buffer.byteLength(bytes) > this.maxBytes)
          throw new Error("Painter task link quota exceeded");
        if (!(await this.options.stillAuthorized())) throw new PainterOwnerUnauthorized();
        await mkdir(this.dir, { recursive: true, mode: 0o700 });
        await atomicWrite(this.file, bytes, { mode: 0o600 });
        return link;
      },
      (holder) => new Error(`Painter task link store is busy (${holder})`),
    );
  }
}

export interface TaskLite {
  id: string;
  status: string;
  questions?: string;
  labels: readonly string[];
}
export function taskState(task: TaskLite): TaskState | null {
  switch (task.status) {
    case "draft":
      return task.questions === "pending" ? "needs_input" : "draft";
    case "pending":
      return task.questions === "pending" ? "needs_input" : "queued";
    case "running":
      return task.questions === "pending" ? "needs_input" : "running";
    case "action":
      return "needs_input";
    case "failed":
    case "stopped":
      return "failed";
    case "done":
      return "done";
    default:
      return null;
  }
}

export interface TaskSummary {
  state: "none" | TaskState;
  total: number;
  counts: Record<TaskState, number>;
  taskIds: string[];
  /** True when every counted task targets an ancestor module, not this item. */
  inherited?: true;
  /** True when a task was found only through a label (no durable association). */
  legacy?: true;
}
export interface TaskScope {
  taskId: string;
  state: TaskState;
  ownerSectionIds: ReadonlySet<string>;
  explicitSectionIds: ReadonlySet<string>;
  fileIds: ReadonlySet<string>;
  relationIds: ReadonlySet<string>;
  endpoints: ReadonlyArray<{ fromFileId: string | null; toFileId: string | null }>;
  legacy: boolean;
}
export interface LegacyTarget {
  sectionId?: string;
  fileIds?: readonly string[];
  relationId?: string;
}

const MAX_LISTED_IDS = 50;
const zero = (): Record<TaskState, number> => ({
  needs_input: 0,
  failed: 0,
  running: 0,
  queued: 0,
  draft: 0,
  done: 0,
});
export const NO_TASKS: TaskSummary = Object.freeze({
  state: "none",
  total: 0,
  counts: zero(),
  taskIds: [],
}) as TaskSummary;

/** Label-only discovery for tasks created before durable associations (and by non-editors). */
export function legacyTargets(labels: readonly string[]): string[] {
  return labels
    .filter((label) => /^painter-(?:n|r|sec)_[a-z0-9_-]{1,250}$/.test(label))
    .map((label) => label.slice("painter-".length));
}

export function buildTaskScopes(
  links: readonly TaskLink[],
  tasks: readonly TaskLite[],
  resolveLegacy: (target: string) => LegacyTarget | undefined,
): TaskScope[] {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const scopes = new Map<string, TaskScope>();
  for (const link of links) {
    const task = link.taskId ? byId.get(link.taskId) : undefined;
    const state = task ? taskState(task) : null;
    if (!task || !state) continue;
    scopes.set(task.id, {
      taskId: task.id,
      state,
      ownerSectionIds: new Set(link.ownerSectionIds),
      explicitSectionIds: new Set(link.explicitSectionIds),
      fileIds: new Set(
        link.files.filter((f) => f.role === "write" && f.fileId).map((f) => f.fileId as string),
      ),
      relationIds: new Set(link.relationIds),
      endpoints: link.proposedEndpoints.map((e) => ({
        fromFileId: e.fromFileId,
        toFileId: e.toFileId,
      })),
      legacy: false,
    });
  }
  for (const task of tasks) {
    if (scopes.has(task.id)) continue;
    const state = taskState(task);
    const targets = legacyTargets(task.labels);
    if (!state || !targets.length) continue;
    const sections = new Set<string>(),
      files = new Set<string>(),
      relations = new Set<string>();
    for (const target of targets) {
      const resolved = resolveLegacy(target);
      if (resolved?.sectionId) sections.add(resolved.sectionId);
      for (const id of resolved?.fileIds ?? []) files.add(id);
      if (resolved?.relationId) relations.add(resolved.relationId);
    }
    if (!sections.size && !files.size && !relations.size) continue;
    scopes.set(task.id, {
      taskId: task.id,
      state,
      ownerSectionIds: sections,
      explicitSectionIds: sections,
      fileIds: files,
      relationIds: relations,
      endpoints: [],
      legacy: true,
    });
  }
  return [...scopes.values()].sort((a, b) => a.taskId.localeCompare(b.taskId));
}

function summarizeMatches(matches: Array<{ scope: TaskScope; inherited: boolean }>): TaskSummary {
  if (!matches.length) return NO_TASKS;
  const counts = zero();
  for (const { scope } of matches) counts[scope.state]++;
  const state = TASK_STATES.find((s) => counts[s] > 0)!;
  const ids = matches.map((m) => m.scope.taskId).sort();
  return {
    state,
    total: matches.length,
    counts,
    taskIds: ids.slice(0, MAX_LISTED_IDS),
    ...(matches.every((m) => m.inherited) ? { inherited: true as const } : {}),
    ...(matches.every((m) => m.scope.legacy) ? { legacy: true as const } : {}),
  };
}

/**
 * Rolls tasks up onto one card. `subtree` is the module plus its descendants (empty for a file),
 * `ancestors` the strictly-enclosing modules, `files` its distinct files. Task ids are unique.
 */
export function summarizeCard(
  scopes: readonly TaskScope[],
  card: {
    subtree: ReadonlySet<string>;
    ancestors: ReadonlySet<string>;
    files: ReadonlySet<string>;
  },
): TaskSummary {
  const matches: Array<{ scope: TaskScope; inherited: boolean }> = [];
  for (const scope of scopes) {
    const direct =
      [...scope.ownerSectionIds].some((id) => card.subtree.has(id)) ||
      [...scope.fileIds].some((id) => card.files.has(id)) ||
      scope.endpoints.some(
        (e) =>
          (e.fromFileId && card.files.has(e.fromFileId)) ||
          (e.toFileId && card.files.has(e.toFileId)),
      );
    if (direct) matches.push({ scope, inherited: false });
    else if ([...scope.explicitSectionIds].some((id) => card.ancestors.has(id)))
      matches.push({ scope, inherited: true });
  }
  return summarizeMatches(matches);
}

/** A bundle carries tasks that reference its relations or propose an arrow between its endpoints. */
export function summarizeBundle(
  scopes: readonly TaskScope[],
  bundle: {
    relationIds: readonly string[];
    fromFiles: ReadonlySet<string>;
    toFiles: ReadonlySet<string>;
  },
): TaskSummary {
  const relations = new Set(bundle.relationIds);
  return summarizeMatches(
    scopes
      .filter(
        (scope) =>
          [...scope.relationIds].some((id) => relations.has(id)) ||
          scope.endpoints.some(
            (e) =>
              e.fromFileId &&
              e.toFileId &&
              bundle.fromFiles.has(e.fromFileId) &&
              bundle.toFiles.has(e.toFileId),
          ),
      )
      .map((scope) => ({ scope, inherited: false })),
  );
}

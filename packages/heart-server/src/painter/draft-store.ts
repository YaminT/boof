import { mkdir, readFile, chmod, lstat } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import {
  atomicWrite,
  dataRootPaths,
  painterEditsProjectDir,
  withProcessLock,
  type ProcessLockOptions,
} from "@boof/heart";
import { PainterEditConflict, PainterOwnerUnauthorized } from "./owner-store.js";

const nodeId = z.string().regex(/^n_[a-z0-9_-]{1,250}$/);
const relationId = z.string().regex(/^r_[a-z0-9_-]{1,250}$/);
const sectionId = z.string().regex(/^sec_[a-z0-9_-]{1,120}$/);
const endpoint = z.union([nodeId, sectionId]);
const intentId = z.string().regex(/^int_[a-z0-9_-]{1,64}$/);
const text = (max: number) =>
  z
    .string()
    .max(max)
    .refine(
      (value) => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value),
      "control characters",
    );
const path = z.string().min(1).max(1024);
const label = text(120);

/** Every intent is a request to change code; none of them touches files or analyzer facts. */
export const draftIntent = z.discriminatedUnion("kind", [
  z.strictObject({
    id: intentId,
    kind: z.literal("addModule"),
    sectionId,
    name: label.min(1),
    purpose: text(500),
    parentId: sectionId.nullable(),
    folder: path,
    responsibility: text(2000),
  }),
  z.strictObject({
    id: intentId,
    kind: z.literal("renameCode"),
    sectionId,
    newName: label.min(1),
    newPath: path.optional(),
    publicNames: z.boolean(),
  }),
  z.strictObject({
    id: intentId,
    kind: z.literal("split"),
    sectionId,
    fileIds: z.array(nodeId).min(1).max(500),
    newSectionId: sectionId,
    newName: label.min(1),
    destinationFolder: path,
    publicInterface: text(2000),
  }),
  z.strictObject({
    id: intentId,
    kind: z.literal("merge"),
    sectionIds: z.array(sectionId).length(2),
    survivorId: sectionId,
    name: label,
    folder: z.string().max(1024),
    goal: text(2000),
  }),
  z.strictObject({
    id: intentId,
    kind: z.literal("moveFile"),
    fileIds: z.array(nodeId).min(1).max(500),
    destinationSectionId: sectionId,
    targetPaths: z.record(nodeId, path),
  }),
  z.strictObject({
    id: intentId,
    kind: z.literal("moveModule"),
    sectionId,
    /** null is the project root. Automatic groups are never destinations. */
    destinationParentId: sectionId.nullable(),
    /** The proposed folder/binding, reviewed even when the module is empty. */
    destinationFolder: path,
    targetPaths: z
      .record(nodeId, path)
      .refine((value) => Object.keys(value).length <= 500, "at most 500 moved files"),
    /** Subtree files that deliberately stay in place; disjoint from targetPaths. */
    retainedFileIds: z.array(nodeId).max(500),
    purpose: text(2000),
  }),
  z.strictObject({
    id: intentId,
    kind: z.literal("addArrow"),
    fromId: endpoint,
    toId: endpoint,
    sourceFileId: nodeId,
    targetFileId: nodeId.optional(),
    dependencyKind: z.literal("import"),
    purpose: text(2000),
  }),
  z.strictObject({
    id: intentId,
    kind: z.literal("deleteArrow"),
    fromId: endpoint,
    toId: endpoint,
    relationIds: z.array(relationId).min(1).max(500),
    replacement: text(2000),
  }),
  z.strictObject({
    id: intentId,
    kind: z.literal("deleteCode"),
    fileIds: z.array(nodeId).max(500).optional(),
    sectionId: sectionId.optional(),
    replacement: text(2000),
  }),
  z.strictObject({
    id: intentId,
    kind: z.literal("prompt"),
    targets: z
      .array(z.string().regex(/^(n|r|sec)_[a-z0-9_-]{1,250}$/))
      .min(1)
      .max(500),
    text: text(8000).min(1),
  }),
]);
export type DraftIntent = z.infer<typeof draftIntent>;

export const batchId = z.string().regex(/^[a-z0-9][a-z0-9_-]{7,63}$/);
export const draftBatch = z
  .strictObject({
    batchId,
    title: text(100).optional(),
    /** The owner's instruction, copied verbatim into the task prompt. */
    prompt: text(8000),
    /** Existing files the owner explicitly makes writable (tests, extra callers). */
    writeFileIds: z.array(nodeId).max(500),
    /** Extra files the runner should read but not change. */
    contextFileIds: z.array(nodeId).max(1000),
    /** Verification commands the owner supplies; Painter never runs them. */
    verify: z.array(text(300)).max(20),
    intents: z.array(draftIntent).max(100),
  })
  .refine((batch) => batch.intents.length > 0 || batch.prompt.trim().length > 0, {
    message: "a draft needs at least one change or an owner prompt",
  });
export type DraftBatch = z.infer<typeof draftBatch>;

export interface DraftBasis {
  publicationId: string;
  graphDigest: string;
  ownerRevision: number;
  declarationRevision?: string;
}
export interface SavedScope {
  digest: string;
  willChange: string[];
  contextOnly: string[];
}
export interface DraftState {
  schema: 1;
  revision: number;
  batch: DraftBatch | null;
  basis?: DraftBasis;
  savedScope?: SavedScope;
}

export class DraftBatchSubmitted extends Error {
  readonly code = "painter_batch_submitted";
  constructor() {
    super("This batch was already submitted; start a new batch");
    this.name = "DraftBatchSubmitted";
  }
}

export interface DraftStoreOptions {
  maxBytes?: number;
  lock?: ProcessLockOptions;
  stillAuthorized: () => Promise<boolean>;
}

/** Durable, per-owner draft batch with cross-process revision checking. Never touches source. */
export class PainterDraftStore {
  readonly dir: string;
  private readonly file: string;
  readonly lockPath: string;
  private readonly maxBytes: number;
  constructor(
    private readonly dataRoot: string,
    projectId: string,
    ownerKey: string,
    private readonly options: DraftStoreOptions,
  ) {
    if (typeof options?.stillAuthorized !== "function")
      throw new Error("PainterDraftStore requires a stillAuthorized callback");
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(projectId) || !/^owner_[a-z0-9]{2,64}$/.test(ownerKey))
      throw new Error("invalid Painter owner identity");
    this.dir = join(painterEditsProjectDir(dataRoot, projectId), "owners", ownerKey);
    this.file = join(this.dir, "drafts.json");
    this.lockPath = join(
      dataRootPaths(dataRoot).painter,
      ".locks",
      `${projectId}.${ownerKey}.draft.lock`,
    );
    this.maxBytes = options.maxBytes ?? 2 * 1024 * 1024;
  }

  async authorize(): Promise<void> {
    if (!(await this.options.stillAuthorized())) throw new PainterOwnerUnauthorized();
  }

  async read(): Promise<DraftState> {
    try {
      const file = await lstat(this.file);
      if (!file.isFile() || file.isSymbolicLink() || file.nlink !== 1 || file.size > this.maxBytes)
        throw new Error("unsafe draft file");
      return validateDraftState(JSON.parse(await readFile(this.file, "utf8")));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT")
        return { schema: 1, revision: 0, batch: null };
      throw new Error("Painter draft state is malformed");
    }
  }

  /** Runs `fn` while holding this owner's draft lock (also used by task submission). */
  async locked<T>(fn: () => Promise<T>): Promise<T> {
    await this.authorize();
    await mkdir(join(this.dataRoot, "painter", ".locks"), { recursive: true, mode: 0o700 });
    return withProcessLock(
      this.lockPath,
      this.options.lock ?? {},
      fn,
      (holder) => new Error(`Painter draft store is busy (${holder})`),
    );
  }

  /**
   * Replaces (or, with `null`, discards) the owner's batch. The whole batch is validated before
   * anything is written, so a rejected save leaves the previous draft untouched.
   * `isSubmitted` lets the caller refuse a batch id that already produced a task.
   */
  async save(
    expectedRevision: number,
    batch: DraftBatch | null,
    meta: { basis?: DraftBasis; savedScope?: SavedScope },
    isSubmitted: (id: string) => Promise<boolean>,
  ): Promise<DraftState> {
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0)
      throw new Error("invalid Painter draft revision");
    const checked = batch === null ? null : draftBatch.parse(batch);
    return this.locked(async () => {
      const current = await this.read();
      if (current.revision !== expectedRevision) throw new PainterEditConflict();
      if (checked && (await isSubmitted(checked.batchId))) throw new DraftBatchSubmitted();
      const next: DraftState = {
        schema: 1,
        revision: current.revision + 1,
        batch: checked,
        ...(checked && meta.basis ? { basis: meta.basis } : {}),
        ...(checked && meta.savedScope ? { savedScope: meta.savedScope } : {}),
      };
      await this.write(next);
      return next;
    });
  }

  /** Clears a submitted batch (caller holds the lock). The revision advances so stale tabs conflict. */
  async clearLocked(current: DraftState, batchIdToClear: string): Promise<DraftState> {
    if (current.batch?.batchId !== batchIdToClear) return current;
    const next: DraftState = { schema: 1, revision: current.revision + 1, batch: null };
    await this.write(next);
    return next;
  }

  private async write(state: DraftState): Promise<void> {
    const bytes = `${JSON.stringify(state, null, 2)}\n`;
    if (Buffer.byteLength(bytes) > this.maxBytes)
      throw new Error("Painter draft quota exceeded; narrow the batch");
    await this.authorize();
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    const directory = await lstat(this.dir);
    if (!directory.isDirectory() || directory.isSymbolicLink())
      throw new Error("unsafe owner directory");
    await chmod(this.dir, 0o700).catch(() => undefined);
    await this.authorize();
    await atomicWrite(this.file, bytes, { mode: 0o600 });
  }
}

function validateDraftState(value: unknown): DraftState {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("invalid draft state");
  const state = value as Record<string, unknown>;
  if (state.schema !== 1 || !Number.isSafeInteger(state.revision) || (state.revision as number) < 0)
    throw new Error("invalid draft state");
  return {
    ...(state as unknown as DraftState),
    batch: state.batch === null || state.batch === undefined ? null : draftBatch.parse(state.batch),
  };
}

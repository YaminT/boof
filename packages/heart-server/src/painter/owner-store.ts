import { mkdir, readFile, chmod, lstat } from "node:fs/promises";
import { join } from "node:path";
import {
  atomicWrite,
  dataRootPaths,
  painterEditsProjectDir,
  withProcessLock,
  type ProcessLockOptions,
} from "@boof/heart";

export interface PainterOwnerEdit {
  scope: string;
  target: `n_${string}`;
  note?: string | null;
  x?: number;
  y?: number;
  pinned?: boolean;
}
export interface PainterOwnerState {
  schema: 1;
  revision: number;
  edits: PainterOwnerEdit[];
}
export class PainterEditConflict extends Error {
  readonly code = "edit_revision_conflict";
  constructor() {
    super("Painter edits changed; reload before saving");
    this.name = "PainterEditConflict";
  }
}
export class PainterOwnerUnauthorized extends Error {
  readonly code = "owner_write_unauthorized";
  constructor() {
    super("Painter access was withdrawn");
    this.name = "PainterOwnerUnauthorized";
  }
}
export interface OwnerStoreOptions {
  maxBytes?: number;
  lock?: ProcessLockOptions;
  /** Re-checked before every persistent write, including after the lock wait. */
  stillAuthorized: () => Promise<boolean>;
}
export interface PainterReattachUndo {
  from: `n_${string}`;
  to: `n_${string}`;
  edit: PainterOwnerEdit;
}

/** Durable, per-owner private overlay with cross-process revision checking. */
export class PainterOwnerStore {
  private readonly dir: string;
  private readonly file: string;
  private readonly lockPath: string;
  private readonly maxBytes: number;
  constructor(
    private readonly dataRoot: string,
    projectId: string,
    ownerKey: string,
    private readonly options: OwnerStoreOptions,
  ) {
    if (typeof options?.stillAuthorized !== "function")
      throw new Error("PainterOwnerStore requires a stillAuthorized callback");
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(projectId) || !/^owner_[a-z0-9]{2,64}$/.test(ownerKey))
      throw new Error("invalid Painter owner identity");
    this.dir = join(painterEditsProjectDir(dataRoot, projectId), "owners", ownerKey);
    this.file = join(this.dir, "state.json");
    this.lockPath = join(
      dataRootPaths(dataRoot).painter,
      ".locks",
      `${projectId}.${ownerKey}.edit.lock`,
    );
    this.maxBytes = options.maxBytes ?? 1024 * 1024;
    if (!Number.isInteger(this.maxBytes) || this.maxBytes < 128 || this.maxBytes > 16 * 1024 * 1024)
      throw new Error("invalid Painter owner quota");
  }

  private async authorize(): Promise<void> {
    if (!(await this.options.stillAuthorized())) throw new PainterOwnerUnauthorized();
  }

  async read(): Promise<PainterOwnerState> {
    try {
      const directory = await lstat(this.dir);
      if (!directory.isDirectory() || directory.isSymbolicLink())
        throw new Error("unsafe owner directory");
      const file = await lstat(this.file);
      if (!file.isFile() || file.isSymbolicLink() || file.nlink !== 1 || file.size > this.maxBytes)
        throw new Error("unsafe owner state file");
      return validateState(JSON.parse(await readFile(this.file, "utf8")));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT")
        return { schema: 1, revision: 0, edits: [] };
      throw new Error("Painter owner state is malformed");
    }
  }

  async save(
    expectedRevision: number,
    patch: PainterOwnerEdit | { scope: string; target: `n_${string}`; reset: true },
  ): Promise<PainterOwnerState> {
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0)
      throw new Error("invalid Painter edit revision");
    validatePatch(patch);
    await this.authorize();
    await mkdir(join(this.dataRoot, "painter", ".locks"), { recursive: true, mode: 0o700 });
    return withProcessLock(
      this.lockPath,
      this.options.lock ?? {},
      async () => {
        const current = await this.read();
        if (current.revision !== expectedRevision) throw new PainterEditConflict();
        const edits = new Map(current.edits.map((edit) => [editKey(edit), edit]));
        const key = `${patch.scope}\0${patch.target}`;
        if ("reset" in patch && patch.reset) edits.delete(key);
        else {
          const update = patch as PainterOwnerEdit;
          const old = edits.get(key);
          const next: PainterOwnerEdit = { ...old, scope: update.scope, target: update.target };
          if (update.note === null) delete next.note;
          else if (update.note !== undefined) next.note = update.note;
          for (const field of ["x", "y", "pinned"] as const)
            if (update[field] !== undefined) next[field] = update[field] as never;
          if (
            next.note === undefined &&
            next.x === undefined &&
            next.y === undefined &&
            next.pinned === undefined
          )
            edits.delete(key);
          else edits.set(key, next);
        }
        const nextState: PainterOwnerState = {
          schema: 1,
          revision: current.revision + 1,
          edits: [...edits.values()].sort((a, b) => editKey(a).localeCompare(editKey(b))),
        };
        const bytes = `${JSON.stringify(nextState, null, 2)}\n`;
        if (Buffer.byteLength(bytes) > this.maxBytes)
          throw new Error("Painter owner state quota exceeded");
        await this.authorize();
        await mkdir(this.dir, { recursive: true, mode: 0o700 });
        const directory = await lstat(this.dir);
        if (!directory.isDirectory() || directory.isSymbolicLink())
          throw new Error("unsafe owner directory");
        await chmod(this.dir, 0o700).catch(() => undefined);
        await this.authorize();
        await atomicWrite(this.file, bytes, { mode: 0o600 });
        return nextState;
      },
      (holder) => new Error(`Painter owner edit store is busy (${holder})`),
    );
  }

  /** Explicitly transfers one orphaned edit to a caller-verified current node. */
  async reattach(
    expectedRevision: number,
    from: `n_${string}`,
    to: `n_${string}`,
    isCurrentNode: (id: `n_${string}`) => boolean,
  ): Promise<{ state: PainterOwnerState; undo: PainterReattachUndo }> {
    if (from === to || !isCurrentNode(to) || isCurrentNode(from))
      throw new Error("Painter reattachment requires an orphan and a current target");
    const result = await this.mutate(expectedRevision, (current) => {
      const source = current.edits.find((edit) => edit.target === from);
      if (!source) throw new Error("orphaned Painter edit is unavailable");
      if (current.edits.some((edit) => edit.target === to && edit.scope === source.scope))
        throw new Error("destination already has edits; resolve the conflict first");
      const moved = { ...source, target: to } as PainterOwnerEdit;
      return {
        edits: current.edits.filter((edit) => edit !== source).concat(moved),
        undo: { from, to, edit: { ...source } },
      };
    });
    const { undo, ...state } = result;
    if (!undo) throw new Error("Painter reattachment could not be recorded");
    return { state, undo };
  }

  /** Undo succeeds only while the transferred edit is unchanged and the expected revision is current. */
  async undoReattach(
    expectedRevision: number,
    undo: PainterReattachUndo,
  ): Promise<PainterOwnerState> {
    return this.mutate(expectedRevision, (current) => {
      const moved = current.edits.find(
        (edit) => edit.target === undo.to && edit.scope === undo.edit.scope,
      );
      if (!moved || JSON.stringify(moved) !== JSON.stringify({ ...undo.edit, target: undo.to }))
        throw new Error("Painter reattachment changed; undo is no longer safe");
      if (current.edits.some((edit) => edit.target === undo.from && edit.scope === undo.edit.scope))
        throw new Error("orphaned Painter edit already exists");
      return { edits: current.edits.filter((edit) => edit !== moved).concat({ ...undo.edit }) };
    });
  }

  private async mutate<U = undefined>(
    expectedRevision: number,
    change: (current: PainterOwnerState) => { edits: PainterOwnerEdit[]; undo?: U },
  ): Promise<PainterOwnerState & { undo?: U }> {
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0)
      throw new Error("invalid Painter edit revision");
    await this.authorize();
    await mkdir(join(this.dataRoot, "painter", ".locks"), { recursive: true, mode: 0o700 });
    return withProcessLock(
      this.lockPath,
      this.options.lock ?? {},
      async () => {
        const current = await this.read();
        if (current.revision !== expectedRevision) throw new PainterEditConflict();
        const changed = change(current);
        const state: PainterOwnerState = {
          schema: 1,
          revision: current.revision + 1,
          edits: changed.edits.sort((a, b) => editKey(a).localeCompare(editKey(b))),
        };
        const bytes = `${JSON.stringify(state, null, 2)}\n`;
        if (Buffer.byteLength(bytes) > this.maxBytes)
          throw new Error("Painter owner state quota exceeded");
        await this.authorize();
        await mkdir(this.dir, { recursive: true, mode: 0o700 });
        const directory = await lstat(this.dir);
        if (!directory.isDirectory() || directory.isSymbolicLink())
          throw new Error("unsafe owner directory");
        await chmod(this.dir, 0o700).catch(() => undefined);
        await this.authorize();
        await atomicWrite(this.file, bytes, { mode: 0o600 });
        return { ...state, ...(changed.undo === undefined ? {} : { undo: changed.undo }) };
      },
      (holder) => new Error(`Painter owner edit store is busy (${holder})`),
    );
  }
}

function editKey(edit: Pick<PainterOwnerEdit, "scope" | "target">): string {
  return `${edit.scope}\0${edit.target}`;
}
function validatePatch(
  value: unknown,
): asserts value is PainterOwnerEdit | { scope: string; target: `n_${string}`; reset: true } {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("invalid Painter owner patch");
  const patch = value as Record<string, unknown>;
  if (
    typeof patch.scope !== "string" ||
    !/^[a-z0-9][a-z0-9:_-]{0,127}$/.test(patch.scope) ||
    typeof patch.target !== "string" ||
    !/^n_[a-z0-9_-]{1,250}$/.test(patch.target)
  )
    throw new Error("invalid Painter owner target");
  if (patch.reset === true) return;
  if (
    Object.keys(patch).some((key) => !["scope", "target", "note", "x", "y", "pinned"].includes(key))
  )
    throw new Error("unknown Painter owner patch field");
  if (
    patch.note !== undefined &&
    patch.note !== null &&
    (typeof patch.note !== "string" ||
      Buffer.byteLength(patch.note) > 4096 ||
      /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(patch.note))
  )
    throw new Error("invalid Painter note");
  for (const field of ["x", "y"])
    if (
      patch[field] !== undefined &&
      (!Number.isSafeInteger(patch[field]) || Math.abs(patch[field] as number) > 1_000_000)
    )
      throw new Error("invalid Painter coordinates");
  if (patch.pinned !== undefined && typeof patch.pinned !== "boolean")
    throw new Error("invalid Painter pin");
}
function validateState(value: unknown): PainterOwnerState {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("invalid owner state");
  const state = value as Record<string, unknown>;
  if (
    state.schema !== 1 ||
    !Number.isSafeInteger(state.revision) ||
    (state.revision as number) < 0 ||
    !Array.isArray(state.edits)
  )
    throw new Error("invalid owner state");
  const seen = new Set<string>();
  for (const edit of state.edits) {
    validatePatch(edit);
    const key = editKey(edit as PainterOwnerEdit);
    if (seen.has(key)) throw new Error("duplicate owner edit");
    seen.add(key);
  }
  return state as unknown as PainterOwnerState;
}

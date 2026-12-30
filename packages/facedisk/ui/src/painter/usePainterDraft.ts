import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, api } from "../api.js";
import type {
  PainterDraftBatch,
  PainterDraftGetResult,
  PainterDraftIntent,
  PainterDraftPreviewResult,
  PainterDraftSaveResult,
  PainterDraftScope,
  PainterDraftStale,
  PainterDraftSubmitResult,
  PainterIntentIssue,
  PainterScopeDifference,
} from "../api-types.js";
import { coalesce, emptyBatch, hasDraft } from "./draft-overlay.js";
import type { Stamp } from "./types.js";

export type SaveState = "idle" | "saving" | "error" | "conflict";
export type BatchPatch = Partial<
  Pick<PainterDraftBatch, "title" | "prompt" | "writeFileIds" | "contextFileIds" | "verify">
>;
export type SubmitState = {
  busy: boolean;
  error: string;
  /** The one draft task this batch produced; the same id on every retry. */
  created?: { taskId: string; replayed: boolean; title: string };
  rejected?: { reason: string; issues: PainterIntentIssue[] };
};

const NO_STALE: PainterDraftStale = { source: false, ownerRevision: false, declaration: false };

export type PainterDraft = ReturnType<typeof usePainterDraft>;

/**
 * The owner's private draft batch. Local edits are applied at once and saved with the revision the
 * last save returned; they are never replaced by a refetch while unsaved, a failed save keeps them
 * and can be retried, and a stale revision (another tab) is surfaced instead of overwritten.
 */
export function usePainterDraft(
  pid: string,
  publication: Stamp | null,
  canEdit: boolean,
  onSubmitted: () => void,
) {
  const [batch, setBatchState] = useState<PainterDraftBatch | null>(null);
  const [scope, setScope] = useState<PainterDraftScope | null>(null);
  const [stale, setStale] = useState<PainterDraftStale>(NO_STALE);
  const [difference, setDifference] = useState<PainterScopeDifference | null>(null);
  const [ownerRevision, setOwnerRevision] = useState(0);
  const [save, setSave] = useState<{ state: SaveState; error: string }>({
    state: "idle",
    error: "",
  });
  const [submit, setSubmit] = useState<SubmitState>({ busy: false, error: "" });
  const [loaded, setLoaded] = useState(false);
  const [undoDepth, setUndoDepth] = useState(0);
  const [announce, setAnnounce] = useState("");
  const local = useRef<PainterDraftBatch | null>(null);
  const revision = useRef(0);
  const version = useRef(0);
  const savedVersion = useRef(0);
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  const undoStack = useRef<Array<PainterDraftBatch | null>>([]);
  const epoch = useRef(0);
  const at = publication?.id ?? "";

  const apply = (next: PainterDraftBatch | null) => {
    local.current = next;
    setBatchState(next);
  };

  const applyServer = useCallback((result: PainterDraftGetResult | PainterDraftSaveResult) => {
    revision.current = result.draft.revision;
    setScope(result.scope);
    setStale(result.stale);
    setDifference(result.difference);
    setOwnerRevision(result.ownerRevision);
  }, []);

  // Clear everything private on project change or sign-out/revocation (a new `pid`, publication loss).
  useEffect(() => {
    epoch.current += 1;
    local.current = null;
    setBatchState(null);
    setScope(null);
    setStale(NO_STALE);
    setDifference(null);
    setSave({ state: "idle", error: "" });
    setSubmit({ busy: false, error: "" });
    setLoaded(false);
    undoStack.current = [];
    setUndoDepth(0);
    version.current = savedVersion.current = 0;
    revision.current = 0;
  }, [pid]);

  const load = useCallback(async () => {
    if (!at) return;
    const mine = epoch.current;
    try {
      const response = await api.runPainter<PainterDraftGetResult>(pid, { action: "draftGet", at });
      if (epoch.current !== mine) return;
      const result = response.result;
      // Unsaved local edits win over a refetch until the save lands.
      if (version.current === savedVersion.current) {
        apply(hasDraft(result.draft.batch) ? result.draft.batch : result.draft.batch);
      }
      revision.current = result.draft.revision;
      setScope(result.scope);
      setStale(result.stale);
      setDifference(result.difference);
      setOwnerRevision(result.ownerRevision);
      setLoaded(true);
    } catch (error) {
      if (epoch.current === mine)
        setSave({
          state: "error",
          error: error instanceof Error ? error.message : "The draft could not be loaded",
        });
    }
  }, [at, pid]);
  useEffect(() => {
    void load();
  }, [load]);

  const flush = useCallback(() => {
    const run = async () => {
      if (!at || !canEdit) return;
      const mine = epoch.current;
      while (savedVersion.current !== version.current) {
        const current = version.current;
        const body = local.current;
        setSave({ state: "saving", error: "" });
        try {
          const response = await api.runPainter<PainterDraftSaveResult>(pid, {
            action: "draftSave",
            at,
            expectedRevision: revision.current,
            batch: body,
          });
          if (epoch.current !== mine) return;
          applyServer(response.result);
          savedVersion.current = current;
          setSave({ state: "idle", error: "" });
        } catch (error) {
          if (epoch.current !== mine) return;
          const conflict = error instanceof ApiError && error.status === 409;
          setSave({
            state: conflict ? "conflict" : "error",
            error: conflict
              ? "This draft was changed elsewhere (another tab). Your edits are kept here."
              : error instanceof Error
                ? error.message
                : "The draft could not be saved",
          });
          return;
        }
      }
    };
    chain.current = chain.current.then(run, run);
    return chain.current;
  }, [applyServer, at, canEdit, pid]);

  const mutate = (next: PainterDraftBatch | null, remember = true) => {
    if (remember) {
      undoStack.current = [...undoStack.current.slice(-19), local.current];
      setUndoDepth(undoStack.current.length);
    }
    apply(next);
    version.current += 1;
    void flush();
  };

  const addIntent = (
    intent: PainterDraftIntent,
    extra?: { prompt?: string; writeFileIds?: string[]; contextFileIds?: string[] },
  ) => {
    const base = local.current ?? emptyBatch();
    const prompt = base.prompt.trim() ? base.prompt : (extra?.prompt ?? "");
    mutate({
      ...base,
      prompt,
      writeFileIds: [...new Set([...base.writeFileIds, ...(extra?.writeFileIds ?? [])])],
      contextFileIds: [...new Set([...base.contextFileIds, ...(extra?.contextFileIds ?? [])])],
      intents: coalesce(base.intents, intent),
    });
    setAnnounce("Added to draft changes · Not sent");
  };
  const removeIntent = (id: string) => {
    const base = local.current;
    if (!base) return;
    const next = { ...base, intents: base.intents.filter((item) => item.id !== id) };
    mutate(hasDraft(next) ? next : null);
    setAnnounce("Removed from draft changes");
  };
  const patchBatch = (patch: BatchPatch) => {
    const base = local.current;
    if (!base) return;
    mutate({ ...base, ...patch }, false);
  };
  const undo = () => {
    if (!undoStack.current.length) return;
    const previous = undoStack.current.at(-1) ?? null;
    undoStack.current = undoStack.current.slice(0, -1);
    setUndoDepth(undoStack.current.length);
    mutate(previous, false);
    setAnnounce("Undid the last change");
  };
  const discard = () => {
    mutate(null);
    setScope(null);
    setSubmit({ busy: false, error: "" });
  };
  const retry = () => {
    if (version.current === savedVersion.current) version.current += 1;
    void flush();
  };
  /** After a conflict: take the server's current revision and save these edits over it. */
  const overwrite = async () => {
    try {
      const response = await api.runPainter<PainterDraftGetResult>(pid, { action: "draftGet", at });
      revision.current = response.result.draft.revision;
    } catch {
      /* the save below reports the failure */
    }
    retry();
  };
  const reload = async () => {
    undoStack.current = [];
    setUndoDepth(0);
    version.current = savedVersion.current;
    setSave({ state: "idle", error: "" });
    await load();
  };

  const refreshPreview = useCallback(async () => {
    if (!at || !local.current) return;
    try {
      await chain.current;
      if (savedVersion.current !== version.current) return;
      const response = await api.runPainter<PainterDraftPreviewResult>(pid, {
        action: "draftPreview",
        at,
      });
      setScope(response.result.scope);
      setStale(response.result.stale);
      setDifference(response.result.difference);
    } catch {
      /* the saved scope stays on screen */
    }
  }, [at, pid]);

  const submitDraft = async () => {
    const current = local.current;
    if (!at || !current || !scope || submit.busy) return;
    setSubmit((previous) => ({ ...previous, busy: true, error: "", rejected: undefined }));
    try {
      await flush();
      if (savedVersion.current !== version.current) throw new Error("Save the draft first");
      const response = await api.runPainter<PainterDraftSubmitResult>(pid, {
        action: "draftSubmit",
        at,
        batchId: current.batchId,
        expectedRevision: revision.current,
        reviewedScopeDigest: scope.digest,
        expectedOwnerRevision: ownerRevision,
        idempotencyKey: `painter-submit-${current.batchId}`,
      });
      const result = response.result;
      if (result.submitted) {
        setSubmit({
          busy: false,
          error: "",
          created: {
            taskId: result.taskId,
            replayed: result.replayed,
            title: current.title || "Painter change",
          },
        });
        apply(null);
        undoStack.current = [];
        setUndoDepth(0);
        savedVersion.current = version.current;
        await load();
        onSubmitted();
      } else {
        setScope(result.scope);
        setStale(result.stale);
        setDifference(result.difference);
        setSubmit({
          busy: false,
          error: "",
          rejected: { reason: result.reason, issues: result.issues },
        });
      }
    } catch (error) {
      setSubmit({
        busy: false,
        error: error instanceof Error ? error.message : "The draft task could not be created",
      });
    }
  };
  const clearCreated = () => setSubmit({ busy: false, error: "" });

  return {
    batch,
    count: batch?.intents.length ?? 0,
    visible: hasDraft(batch),
    loaded,
    scope,
    stale,
    difference,
    ownerRevision,
    save,
    submit,
    canUndo: undoDepth > 0,
    announce,
    addIntent,
    removeIntent,
    patchBatch,
    undo,
    discard,
    retry,
    overwrite,
    reload,
    refreshPreview,
    submitDraft,
    clearCreated,
    /** Unsaved edits that a leave or sign-out would lose. */
    get unsaved() {
      return savedVersion.current !== version.current;
    },
  };
}

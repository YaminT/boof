import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { painterEnabled } from "../lib/painter-capability.js";
import { api, type TaskView } from "../api.js";
import type { Route } from "../lib/route.js";
import { useLive } from "../useLive.js";
import { onTokenChange } from "../token.js";
import { ProjectPageSwitcher } from "../shell/ProjectPageSwitcher.js";
import { PainterHeader, PainterFooter } from "./PainterChrome.js";
import { PainterPanel } from "./PainterPanel.js";
import { PainterWorkspace, type Crumb } from "./PainterWorkspace.js";
import { DraftTray } from "./PainterDraftReview.js";
import {
  PainterContext,
  type EditorForm,
  type PainterCtx,
  type PainterSection,
} from "./panel-context.js";
import { computeOverlay } from "./draft-overlay.js";
import { summaryStatus } from "./status.js";
import { usePainterDraft } from "./usePainterDraft.js";
import type {
  FileItem,
  ModuleBoundary,
  ModuleViewResult,
  OwnerEdit,
  Page,
  ReattachUndo,
  Stamp,
  StatusResult,
} from "./types.js";
import { usePainterNavigation } from "./usePainterNavigation.js";
import { usePainterQuery } from "./usePainterQuery.js";

type PainterRoute = Extract<Route, { name: "painter" }>;

const titleCase = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);

/** Every file of the publication (bounded to 2,000), for labels, Browse and pickers. */
function useFileIndex(pid: string, publication: Stamp | null) {
  const [state, setState] = useState<{ key: string; items: FileItem[]; loading: boolean }>({
    key: "",
    items: [],
    loading: false,
  });
  const key = publication ? `${pid}:${publication.id}` : "";
  useEffect(() => {
    if (!publication) return;
    let active = true;
    setState((current) => ({ ...current, key, loading: true }));
    void (async () => {
      const items: FileItem[] = [];
      let cursor: string | undefined;
      try {
        for (let pages = 0; pages < 10; pages++) {
          const response = await api.runPainter<Page<FileItem>>(pid, {
            action: "files",
            at: publication.id,
            pageSize: 200,
            ...(cursor ? { cursor } : {}),
          });
          items.push(...response.result.items);
          cursor = response.result.nextCursor;
          if (!cursor) break;
        }
      } catch {
        /* labels fall back to ids */
      }
      if (active) setState({ key, items, loading: false });
    })();
    return () => {
      active = false;
    };
  }, [pid, publication, key]);
  return useMemo(() => {
    const items = state.key === key ? state.items : [];
    return { items, byId: new Map(items.map((item) => [item.id, item])), loading: state.loading };
  }, [key, state]);
}

export function PainterPage({
  pid,
  route,
  navigate,
}: {
  pid: string;
  route: PainterRoute;
  navigate: (to: Route) => void;
}) {
  const nav = usePainterNavigation(pid, route, navigate);
  const [projectName, setProjectName] = useState(titleCase(pid));
  const [publication, setPublication] = useState<Stamp | null>(null);
  const [ready, setReady] = useState(false);
  const [status, setStatus] = useState("Checking project access…");
  const [busy, setBusy] = useState(false);
  const [following, setFollowing] = useState(false);
  const [followBusy, setFollowBusy] = useState(false);
  const [caps, setCaps] = useState({ edit: false, refresh: false, prompt: false });
  const [sections, setSections] = useState<PainterSection[]>([]);
  const [edits, setEdits] = useState<OwnerEdit[]>([]);
  const [removed, setRemoved] = useState<Set<string>>(new Set());
  const [editError, setEditError] = useState("");
  const [reattachUndo, setReattachUndo] = useState<ReattachUndo | null>(null);
  const [tasks, setTasks] = useState<TaskView[]>([]);
  const [promptTargets, setPromptTargets] = useState<string[]>([]);
  const [promptText, setPromptText] = useState("");
  const [promptBusy, setPromptBusy] = useState(false);
  const [promptMessage, setPromptMessage] = useState("");
  const [densityChoice, setDensityChoice] = useState<
    Record<string, "all" | "strongest" | "selected">
  >({});
  const [panelWidth, setPanelWidth] = useState(360);
  const [coverageWarn, setCoverageWarn] = useState(false);
  const [known, setKnown] = useState<Map<string, string>>(new Map());
  const revision = useRef(0);
  const epoch = useRef(0);
  const controllers = useRef(new Set<AbortController>());
  const paintController = useRef<AbortController | null>(null);
  const saveChain = useRef<Promise<unknown>>(Promise.resolve());
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  const lastScope = useRef("overview");

  const makeController = () => {
    const controller = new AbortController();
    controllers.current.add(controller);
    return controller;
  };

  const applyStatus = useCallback((result: StatusResult) => {
    const owner = result.ownerState;
    setCaps({
      edit: result.capabilities?.edit ?? false,
      refresh: result.capabilities?.refresh ?? false,
      prompt: result.capabilities?.tasksWrite ?? false,
    });
    if (owner) {
      revision.current = owner.revision;
      setEdits(owner.edits);
      setSections(owner.sections as PainterSection[]);
    }
    setRemoved(new Set(result.removedTargets ?? []));
    setPublication(result.publication);
  }, []);

  // Project entry: forget everything private, then read status.
  useEffect(() => {
    for (const controller of controllers.current) controller.abort();
    controllers.current.clear();
    const mine = ++epoch.current;
    setPublication(null);
    setReady(false);
    setSections([]);
    setEdits([]);
    setRemoved(new Set());
    setCaps({ edit: false, refresh: false, prompt: false });
    setPromptTargets([]);
    setPromptText("");
    setKnown(new Map());
    setStatus("Checking project access…");
    const controller = makeController();
    void api
      .runPainter<StatusResult>(pid, { action: "status" }, controller.signal)
      .then((response) => {
        if (controller.signal.aborted || epoch.current !== mine) return;
        applyStatus(response.result);
        setReady(true);
        setStatus(
          response.result.publication
            ? "Map is ready"
            : "No map yet · Paint now to build the first snapshot",
        );
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted && epoch.current === mine)
          setStatus(error instanceof Error ? error.message : "Map is unavailable");
      });
    api
      .getProject(pid)
      .then((project) => {
        if (epoch.current === mine && project.name) setProjectName(titleCase(project.name));
      })
      .catch(() => undefined);
    return () => {
      controller.abort();
      epoch.current += 1;
    };
  }, [applyStatus, pid]);

  useEffect(
    () => () => {
      paintController.current?.abort();
      for (const controller of controllers.current) controller.abort();
      void api.runPainter(pid, { action: "follow", enabled: false }).catch(() => undefined);
    },
    [pid],
  );

  // A token change (sign-out, revocation) clears protected state.
  useEffect(
    () =>
      onTokenChange(() => {
        epoch.current += 1;
        setPublication(null);
        setSections([]);
        setEdits([]);
        setTasks([]);
        setPromptTargets([]);
        setPromptText("");
      }),
    [],
  );

  const reloadStatus = useCallback(async () => {
    try {
      const response = await api.runPainter<StatusResult>(pid, { action: "status" });
      if (response.result.ownerState && response.result.ownerState.revision < revision.current)
        return;
      applyStatus(response.result);
    } catch (error) {
      setEditError(error instanceof Error ? error.message : "Saved edits are unavailable");
    }
  }, [applyStatus, pid]);

  // Tasks: initial load, events and a slow poll.
  const refreshTasks = useCallback(() => {
    void api
      .listTasks(pid)
      .then(setTasks)
      .catch(() => undefined);
  }, [pid]);
  useEffect(() => {
    setTasks([]);
    refreshTasks();
    const timer = window.setInterval(refreshTasks, 4000);
    return () => window.clearInterval(timer);
  }, [refreshTasks, route.context?.task]);
  const followTimer = useRef<number | null>(null);
  useLive({
    onEvent: (event) => {
      if (event.project === pid && event.task) refreshTasks();
    },
    onChanged: (project) => {
      if (project === pid) refreshTasks();
      if (!following || project !== pid) return;
      if (followTimer.current !== null) window.clearTimeout(followTimer.current);
      followTimer.current = window.setTimeout(() => {
        followTimer.current = null;
        void paint();
      }, 500);
    },
    onReconnect: refreshTasks,
  });
  useEffect(
    () => () => {
      if (followTimer.current !== null) window.clearTimeout(followTimer.current);
    },
    [],
  );

  // Poll for a newer publication while Follow saves is on.
  useEffect(() => {
    if (!following) return;
    const timer = window.setInterval(() => {
      void api
        .runPainter<StatusResult>(pid, { action: "status" })
        .then((response) => {
          if (response.result.publication && response.result.publication.id !== publication?.id)
            setPublication(response.result.publication);
        })
        .catch(() => undefined);
    }, 2500);
    return () => window.clearInterval(timer);
  }, [following, pid, publication?.id]);

  const paint = async () => {
    const mine = ++epoch.current;
    const controller = makeController();
    paintController.current = controller;
    setBusy(true);
    setStatus("Painting the map…");
    try {
      const response = await api.runPainter<StatusResult>(
        pid,
        { action: "paint", mode: "rebuild" },
        controller.signal,
      );
      if (epoch.current !== mine) return;
      if (response.result.publication) {
        setPublication(response.result.publication);
        setStatus("Map is ready");
        await reloadStatus();
      }
    } catch (error) {
      if (controller.signal.aborted) setStatus("Paint cancelled · last map remains available");
      else
        setStatus(
          error instanceof Error
            ? error.message
            : "Paint failed; the last complete map is still shown",
        );
    } finally {
      controllers.current.delete(controller);
      if (paintController.current === controller) {
        paintController.current = null;
        setBusy(false);
      }
    }
  };
  // An unpainted project paints itself once when the page opens, if this caller may paint.
  // `Paint now` stays available for re-runs; a failed first paint is not retried automatically.
  const autoPainted = useRef(new Set<string>());
  useEffect(() => {
    if (!ready || publication !== null || busy || !caps.refresh || !painterEnabled(pid)) return;
    if (autoPainted.current.has(pid)) return;
    autoPainted.current.add(pid);
    void paint();
    // `paint` closes over current state only to read it once; the guard above makes this run once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, publication, busy, caps.refresh, pid]);
  const cancelPaint = () => {
    if (!paintController.current) return;
    paintController.current.abort();
    paintController.current = null;
    setBusy(false);
    setStatus("Paint cancelled · last map remains available");
  };
  const toggleFollow = async () => {
    if (followBusy) return;
    setFollowBusy(true);
    try {
      const response = await api.runPainter<{ following: boolean }>(pid, {
        action: "follow",
        enabled: !following,
      });
      setFollowing(response.result.following);
      setStatus(response.result.following ? "Following checkout saves" : "Follow saves stopped");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Follow saves is unavailable");
      setFollowing(false);
    } finally {
      setFollowBusy(false);
    }
  };

  // The current canvas.
  const scope = nav.scope;
  const selection = nav.selection;
  const selectedIds = useMemo(() => {
    const ids: string[] = [...promptTargets];
    if (selection.kind === "section" || selection.kind === "node" || selection.kind === "impact")
      ids.push(selection.id);
    if (selection.kind === "edge") ids.push(selection.from, selection.to);
    if (selection.kind === "pair") ids.push(selection.a, selection.b);
    return ids;
  }, [promptTargets, selection]);
  const requestedDensity = densityChoice[scope];
  const [viewVersion, setViewVersion] = useState(0);
  const view = usePainterQuery<ModuleViewResult>(
    pid,
    publication
      ? {
          action: "view",
          at: publication.id,
          scope,
          ...(requestedDensity ? { density: requestedDensity } : {}),
          ...(requestedDensity === "selected" && selectedIds.length ? { selectedIds } : {}),
        }
      : null,
    viewVersion,
  );
  const [shown, setShown] = useState<ModuleViewResult["projection"] | undefined>();
  useEffect(() => {
    if (view.data?.projection) setShown(view.data.projection);
  }, [view.data]);
  useEffect(() => {
    if (!publication) setShown(undefined);
  }, [publication]);
  const projection = shown && shown.scope === scope ? shown : undefined;
  // The server may seed or change modules while answering a view (for example General after a
  // removal); take its newer owner revision so Details and the pickers see the same modules.
  const viewOwnerRevision = view.data?.ownerRevision;
  useEffect(() => {
    if (viewOwnerRevision !== undefined && viewOwnerRevision > revision.current)
      void reloadStatus();
  }, [reloadStatus, viewOwnerRevision]);
  const moduleDeclaration = view.data?.moduleDeclaration;
  useEffect(() => {
    if (moduleDeclaration?.status === "invalid") setCoverageWarn(true);
  }, [moduleDeclaration]);

  useEffect(() => {
    if (!projection) return;
    setKnown((previous) => {
      const next = new Map(previous);
      for (const card of projection.cards) next.set(card.id, card.label);
      for (const boundary of projection.boundaries) next.set(boundary.id, boundary.label);
      for (const crumb of projection.ancestors) next.set(crumb.id, crumb.label);
      return next;
    });
  }, [projection]);

  const files = useFileIndex(pid, publication);
  const draft = usePainterDraft(pid, publication, caps.edit, () => {
    refreshTasks();
    setViewVersion((value) => value + 1);
  });
  const [form, setForm] = useState<EditorForm | null>(null);
  const formDirty = useRef(false);
  const escapeArmed = useRef(false);
  const overlay = useMemo(
    () => computeOverlay(draft.batch, projection, sections, files.items),
    [draft.batch, files.items, projection, sections],
  );
  const labelOf = useCallback(
    (id: string) => {
      if (id === "overview") return projectName;
      const section = sections.find((item) => item.id === id);
      if (section) return section.label;
      const file = files.byId.get(id);
      if (file) return file.kind === "file" ? file.label : file.label;
      const label = known.get(id);
      if (label) return label;
      if (id.startsWith("r_")) return "Arrow";
      return id;
    },
    [files.byId, known, projectName, sections],
  );
  const pathOf = useCallback((id: string) => files.byId.get(id)?.path ?? "", [files.byId]);

  const painterTasks = useMemo(
    () => tasks.filter((task) => task.frontmatter.labels?.includes("painter")),
    [tasks],
  );
  // Badges come from the server's per-card summary (durable associations, de-duplicated ids).
  const statusFor = useCallback(
    (id: string) => summaryStatus(projection?.cards.find((card) => card.id === id)?.taskSummary),
    [projection],
  );
  const taskIdsFor = useCallback(
    (ids: readonly string[]) => {
      const out = new Set<string>();
      for (const id of ids) {
        const summary =
          projection?.cards.find((card) => card.id === id)?.taskSummary ??
          projection?.bundles.find((bundle) => bundle.id === id)?.taskSummary;
        if (summary && summary.state !== "unavailable")
          for (const taskId of summary.taskIds) out.add(taskId);
      }
      return out;
    },
    [projection],
  );
  // Live status: when a task changes state, ask for the view again. The cards update in place;
  // positions and the camera are untouched.
  const taskDigest = painterTasks
    .map((task) => `${task.frontmatter.id}:${task.frontmatter.status}`)
    .join("|");
  const lastDigest = useRef<string | null>(null);
  useEffect(() => {
    if (lastDigest.current !== null && lastDigest.current !== taskDigest)
      setViewVersion((value) => value + 1);
    lastDigest.current = taskDigest;
  }, [taskDigest]);

  // Owner saves are serialised so each uses the revision the last one returned.
  const serial = <T,>(task: () => Promise<T>): Promise<T> => {
    const next = saveChain.current.then(task, task);
    saveChain.current = next.catch(() => undefined);
    return next;
  };
  const saveNodeEdit = (target: string, patch: Record<string, unknown>) =>
    serial(async () => {
      if (!publication || !target.startsWith("n_")) return;
      setEditError("");
      try {
        const response = await api.runPainter<{ state: StatusResult["ownerState"] }>(pid, {
          action: "save",
          at: publication.id,
          expectedRevision: revision.current,
          patch: { scope: scope === "overview" ? "project" : scope, target, ...patch },
        });
        const state = response.result.state!;
        revision.current = state.revision;
        setEdits(state.edits);
        setSections(state.sections as PainterSection[]);
      } catch (error) {
        setEditError(error instanceof Error ? error.message : "Could not save this edit");
        await reloadStatus();
      }
    });
  const renameSection = (id: string, label: string) =>
    serial(async () => {
      const current = sections.find((item) => item.id === id);
      if (!publication || !current) return;
      setEditError("");
      try {
        const response = await api.runPainter<{ state: StatusResult["ownerState"] }>(pid, {
          action: "save",
          at: publication.id,
          expectedRevision: revision.current,
          patch: {
            kind: "section",
            op: "upsert",
            // Only the fields the save schema accepts; derived fields such as seedOrigin stay server-side.
            section: Object.fromEntries(
              Object.entries({ ...current, label }).filter(
                ([key, value]) =>
                  value !== null &&
                  value !== undefined &&
                  [
                    "id",
                    "label",
                    "members",
                    "parentId",
                    "purpose",
                    "bindings",
                    "assignments",
                    "exclusions",
                    "color",
                  ].includes(key),
              ),
            ),
          },
        } as never);
        const state = response.result.state!;
        revision.current = state.revision;
        setSections(state.sections as PainterSection[]);
        setKnown((previous) => new Map(previous).set(id, label));
        setViewVersion((value) => value + 1);
      } catch (error) {
        setEditError(error instanceof Error ? error.message : "Could not rename this module");
        await reloadStatus();
      }
    });
  const removeSection = (id: string) =>
    serial(async () => {
      if (!publication) return;
      setEditError("");
      try {
        const response = await api.runPainter<{ state: StatusResult["ownerState"] }>(pid, {
          action: "save",
          at: publication.id,
          expectedRevision: revision.current,
          patch: { kind: "section", op: "delete", id },
        } as never);
        const state = response.result.state!;
        revision.current = state.revision;
        setSections(state.sections as PainterSection[]);
        setViewVersion((value) => value + 1);
        if (nav.scope === id) nav.openScope("overview");
      } catch (error) {
        setEditError(error instanceof Error ? error.message : "Could not remove this module");
        await reloadStatus();
      }
    });
  const reattach = async (from: string, to: string) => {
    if (!publication) return;
    setEditError("");
    try {
      const response = await api.runPainter<{
        state: NonNullable<StatusResult["ownerState"]>;
        undo: ReattachUndo;
      }>(pid, {
        action: "reattach",
        at: publication.id,
        expectedRevision: revision.current,
        from,
        to,
      });
      revision.current = response.result.state.revision;
      setEdits(response.result.state.edits);
      setReattachUndo(response.result.undo);
      setRemoved((current) => new Set([...current].filter((id) => id !== from)));
    } catch (error) {
      setEditError(error instanceof Error ? error.message : "Could not reattach this edit");
    }
  };
  const undoReattach = async () => {
    if (!publication || !reattachUndo) return;
    try {
      const response = await api.runPainter<{ state: NonNullable<StatusResult["ownerState"]> }>(
        pid,
        {
          action: "undoReattach",
          at: publication.id,
          expectedRevision: revision.current,
          undo: reattachUndo,
        },
      );
      revision.current = response.result.state.revision;
      setEdits(response.result.state.edits);
      setRemoved((current) => new Set([...current, reattachUndo.from]));
      setReattachUndo(null);
    } catch (error) {
      setEditError(error instanceof Error ? error.message : "Could not undo reattachment");
    }
  };

  const submitPrompt = async () => {
    if (!publication || !promptText.trim() || !promptTargets.length || !caps.prompt || promptBusy)
      return;
    if (promptTargets.length > 100) {
      setPromptMessage("Narrow the selection to 100 targets or fewer.");
      return;
    }
    setPromptBusy(true);
    setPromptMessage("");
    try {
      await api.runPainter<{ taskId: string }>(pid, {
        action: "prompt",
        at: publication.id,
        targets: promptTargets,
        text: promptText.trim(),
      });
      setTasks(await api.listTasks(pid));
      setPromptText("");
      setPromptTargets([]);
      setPromptMessage("Draft task created · Not queued");
      nav.openPanel("tasks");
    } catch (error) {
      setPromptMessage(error instanceof Error ? error.message : "Could not add the prompt");
    } finally {
      setPromptBusy(false);
    }
  };

  const ctx: PainterCtx = {
    pid,
    nav,
    publication,
    projection,
    sections,
    labelOf,
    pathOf,
    files,
    caps,
    tasks,
    painterTasks,
    owner: { revision: revision.current, edits, removed },
    editError,
    saveNodeEdit,
    renameSection,
    removeSection,
    reattach,
    undoReattach,
    canUndoReattach: reattachUndo !== null,
    prompt: {
      targets: promptTargets,
      text: promptText,
      busy: promptBusy,
      message: promptMessage,
      setText: setPromptText,
      toggleTarget: (id) =>
        setPromptTargets((current) =>
          current.includes(id) ? current.filter((item) => item !== id) : [...current, id],
        ),
      addTarget: (id) =>
        setPromptTargets((current) => (current.includes(id) ? current : [...current, id])),
      clear: () => {
        setPromptTargets([]);
        setPromptText("");
        setPromptMessage("");
      },
      submit: submitPrompt,
    },
    paint: {
      busy,
      status,
      run: () => void paint(),
      cancel: cancelPaint,
      following,
      followBusy,
      toggleFollow: () => void toggleFollow(),
    },
    draft,
    taskIdsFor,
    editor: {
      form,
      open: (next) => {
        formDirty.current = false;
        escapeArmed.current = false;
        setForm(next);
        nav.openPanel("tools");
      },
      close: () => {
        formDirty.current = false;
        escapeArmed.current = false;
        setForm(null);
      },
      setDirty: (dirty) => {
        formDirty.current = dirty;
      },
    },
    openFile: (id) =>
      nav.select({ kind: "node", id }, "details", files.byId.get(id)?.sectionId ?? undefined),
    openTask: (taskId) => nav.patchContext({ task: taskId, panel: "tasks", side: "after" }),
    navigateRoute: navigate,
    route,
  };

  const ancestors: Crumb[] = (projection?.ancestors ?? []).filter(
    (crumb) => crumb.id !== "overview",
  );

  const actions = useMemo(
    () => ({
      open: (id: string, event: MouseEvent) => {
        const card = projection?.cards.find((item) => item.id === id);
        if (!card) return;
        if (event.ctrlKey || event.metaKey || event.shiftKey) {
          setPromptTargets((current) =>
            current.includes(id) ? current.filter((item) => item !== id) : [...current, id],
          );
          nav.openPanel("prompt");
          return;
        }
        if (card.kind === "file") nav.select({ kind: "node", id });
        else nav.openScope(id);
      },
      details: (id: string) => nav.select({ kind: "section", id }),
      tasks: (id: string) =>
        nav.select(
          projection?.cards.find((card) => card.id === id)?.kind === "file"
            ? { kind: "node", id }
            : { kind: "section", id },
          "tasks",
        ),
    }),
    [nav, projection],
  );
  const openBoundary = useCallback(
    (boundary: ModuleBoundary) => {
      if (boundary.kind === "more" || boundary.sectionIds.length !== 1)
        nav.openPanel("browse", "connections");
      else nav.openScope(boundary.sectionIds[0]!);
    },
    [nav],
  );
  const openBundle = useCallback(
    (_id: string, from: string, to: string) => nav.select({ kind: "edge", from, to }),
    [nav],
  );

  // Focus: the new canvas heading on drill-down, the originating card on return.
  useEffect(() => {
    if (!projection) return;
    const previous = lastScope.current;
    lastScope.current = scope;
    if (previous === scope) return;
    const frame = requestAnimationFrame(() => {
      const origin = document.querySelector<HTMLElement>(
        `[data-card-id="${CSS.escape(previous)}"] [data-testid="painter-card-open"]`,
      );
      (origin ?? headingRef.current)?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [projection, scope]);

  const onEscape = () => {
    if (form) {
      // Never discard typed text silently: the first Escape asks, the second closes.
      if (formDirty.current && !escapeArmed.current) {
        escapeArmed.current = true;
        setStatus("Press Escape again to discard this form");
        return true;
      }
      formDirty.current = false;
      escapeArmed.current = false;
      setForm(null);
      return true;
    }
    if (nav.tab) {
      nav.closePanel();
      return true;
    }
    if (selection.kind !== "overview") {
      nav.clearSelection();
      return true;
    }
    return false;
  };

  const density =
    projection?.density === "strongest" || projection?.density === "selected"
      ? projection.density
      : "all";
  const stale = Boolean(view.error);
  return (
    <PainterContext.Provider value={ctx}>
      <div
        data-testid="painter-page"
        className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-line"
      >
        <PainterWorkspace
          pid={pid}
          scope={scope}
          projectName={projectName}
          ancestors={ancestors}
          projection={projection}
          loading={view.loading || !ready}
          phase={
            !ready
              ? "reading"
              : busy && publication === null
                ? "painting"
                : publication !== null && view.loading && !projection
                  ? "reading"
                  : null
          }
          error={view.error && !projection ? view.error : undefined}
          hasPublication={publication !== null}
          selectedIds={selectedIds}
          statusFor={statusFor}
          overlay={overlay}
          openDraft={() => {
            setForm({ kind: "review" });
            nav.openPanel("tools");
          }}
          tray={<DraftTray />}
          actions={actions}
          openBoundary={openBoundary}
          openBundle={openBundle}
          density={density}
          onDensity={(next) => setDensityChoice((current) => ({ ...current, [scope]: next }))}
          header={
            <>
              <ProjectPageSwitcher pid={pid} current="painter" />
              <PainterHeader
                projectName={projectName}
                ancestors={ancestors}
                nav={nav}
                query={nav.context?.q ?? ""}
                panelOpen={Boolean(nav.tab)}
                onTools={() => {
                  setForm(null);
                  nav.openPanel("tools");
                }}
              />
            </>
          }
          footer={
            <PainterFooter
              publication={publication}
              projection={projection}
              density={density}
              onDensity={(next) => setDensityChoice((current) => ({ ...current, [scope]: next }))}
              nav={nav}
              status={busy ? "Painting the map…" : status}
              coverageWarn={coverageWarn}
              stale={stale}
            />
          }
          panel={<PainterPanel width={panelWidth} onWidth={setPanelWidth} />}
          panelOpen={Boolean(nav.tab)}
          panelTab={nav.tab ?? undefined}
          panelWidth={panelWidth}
          onPanelWidth={setPanelWidth}
          onEscape={onEscape}
          onPaint={caps.refresh ? () => void paint() : undefined}
          paintBusy={busy}
          headingRef={headingRef}
        />
      </div>
    </PainterContext.Provider>
  );
}

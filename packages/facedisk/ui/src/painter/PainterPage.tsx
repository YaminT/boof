import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
} from "react";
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
import { computeTreeOverlay, sectionChain } from "./draft-overlay.js";
import type { Related } from "./ModuleCard.js";
import { PainterDependencies } from "./PainterDependencies.js";
import { TreeList } from "./PainterList.js";
import { useSelectionRelations } from "./PainterDetails.js";
import { summaryStatus } from "./status.js";
import { usePainterTree } from "./usePainterTree.js";
import { usePainterDraft } from "./usePainterDraft.js";
import type { FileItem, OwnerEdit, Page, ReattachUndo, Stamp, StatusResult } from "./types.js";
import { usePainterNavigation } from "./usePainterNavigation.js";

type PainterRoute = Extract<Route, { name: "painter" }>;

const titleCase = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);

/** Complete paged file inventory for labels and reviewed authoring paths. */
function useFileIndex(pid: string, publication: Stamp | null, revision: number) {
  const [state, setState] = useState<{
    key: string;
    items: FileItem[];
    loading: boolean;
    error?: string;
  }>({
    key: "",
    items: [],
    loading: false,
  });
  const key = publication ? `${pid}:${publication.id}:${revision}` : "";
  useEffect(() => {
    if (!publication) return;
    const controller = new AbortController();
    setState({ key, items: [], loading: true });
    void (async () => {
      const items: FileItem[] = [];
      let cursor: string | undefined;
      try {
        do {
          const response = await api.runPainter<Page<FileItem>>(
            pid,
            {
              action: "files",
              at: publication.id,
              pageSize: 200,
              ...(cursor ? { cursor } : {}),
            },
            controller.signal,
          );
          items.push(...response.result.items);
          cursor = response.result.nextCursor;
        } while (cursor);
        if (!controller.signal.aborted) setState({ key, items, loading: false });
      } catch (error) {
        if (!controller.signal.aborted)
          setState({
            key,
            items: [],
            loading: false,
            error: error instanceof Error ? error.message : "File inventory unavailable",
          });
      }
    })();
    return () => {
      controller.abort();
    };
  }, [pid, publication, key]);
  return useMemo(() => {
    const items = state.key === key ? state.items : [];
    return {
      items,
      byId: new Map(items.map((item) => [item.id, item])),
      loading: Boolean(key && (state.key !== key || state.loading)),
      error: state.key === key ? state.error : undefined,
    };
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
  // The explicitly selected node: a section/group or file, or the displayed root while its
  // project/module Details is open. Nothing is selected on a plain visit.
  const selectedNodeId =
    selection.kind === "section" || selection.kind === "node"
      ? selection.id
      : selection.kind === "overview" && nav.tab === "details"
        ? scope
        : undefined;
  const editIds = useMemo(() => new Set(promptTargets), [promptTargets]);
  const [viewVersion, setViewVersion] = useState(0);
  const rootLabel =
    scope === "overview"
      ? projectName
      : (sections.find((section) => section.id === scope)?.label ?? known.get(scope) ?? scope);
  const tree = usePainterTree({ pid, publication, rootId: scope, rootLabel, version: viewVersion });
  const projection = tree.result?.projection;
  // The server may seed or change modules while answering a view (for example General after a
  // removal); take its newer owner revision so Details and the pickers see the same modules.
  const viewOwnerRevision = tree.result?.ownerRevision;
  useEffect(() => {
    if (viewOwnerRevision !== undefined && viewOwnerRevision > revision.current)
      void reloadStatus();
  }, [reloadStatus, viewOwnerRevision]);
  const moduleDeclaration = tree.result?.moduleDeclaration;
  useEffect(() => {
    if (moduleDeclaration?.status === "invalid") setCoverageWarn(true);
  }, [moduleDeclaration]);

  useEffect(() => {
    setKnown((previous) => {
      const next = new Map(previous);
      for (const card of tree.allCards()) next.set(card.id, card.label);
      for (const crumb of projection?.ancestors ?? []) next.set(crumb.id, crumb.label);
      return next;
    });
    // `tree.version` changes whenever another scope has been read.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projection, tree.version]);

  const files = useFileIndex(pid, publication, revision.current);
  const draft = usePainterDraft(pid, publication, caps.edit, () => {
    refreshTasks();
    setViewVersion((value) => value + 1);
  });
  const [form, setForm] = useState<EditorForm | null>(null);
  const formDirty = useRef(false);
  const escapeArmed = useRef(false);
  const openScopes = useMemo(
    () => [scope, ...tree.nodes.filter((n) => n.expanded).map((n) => n.id)],
    [scope, tree.nodes],
  );
  const overlay = useMemo(
    () => computeTreeOverlay(draft.batch, openScopes, sections, files.items),
    [draft.batch, files.items, openScopes, sections],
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
  // Status comes from the server's per-card summary (durable associations, de-duplicated ids).
  const statusFor = useCallback(
    (id: string) => summaryStatus(tree.entryOf(id)?.card.taskSummary),
    // `tree.nodes` changes whenever a card refresh brings new task summaries.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [tree.nodes, tree.version],
  );
  const taskIdsFor = useCallback(
    (ids: readonly string[]) => {
      const out = new Set<string>();
      for (const id of ids) {
        const summary =
          tree.entryOf(id)?.card.taskSummary ??
          projection?.bundles.find((bundle) => bundle.id === id)?.taskSummary;
        if (summary && summary.state !== "unavailable")
          for (const taskId of summary.taskIds) out.add(taskId);
      }
      return out;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [projection, tree.nodes, tree.version],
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

  // Uses / Used by of the selected node, requested only after it was activated.
  const selectedParent = selectedNodeId
    ? tree.nodes.find((node) => node.id === selectedNodeId)?.parentId
    : undefined;
  const relations = useSelectionRelations(
    pid,
    publication,
    selection,
    selectedParent ?? undefined,
    nav.tab === "details",
  );
  const visibleIds = useMemo(() => new Set(tree.nodes.map((node) => node.id)), [tree.nodes]);
  /** Soft outlines for neighbours while Details is open; hidden descendants roll up to the nearest visible ancestor. */
  const related = useMemo(() => {
    const out = new Map<string, Related>();
    if (!relations || nav.tab !== "details" || !selectedNodeId) return out;
    const add = (id: string, direction: "uses" | "usedBy", soft: boolean) => {
      const previous = out.get(id);
      out.set(id, {
        direction: previous && previous.direction !== direction ? "both" : direction,
        soft: previous ? previous.soft && soft : soft,
      });
    };
    const place = (endpoint: string, direction: "uses" | "usedBy") => {
      if (visibleIds.has(endpoint)) {
        if (endpoint !== selectedNodeId) add(endpoint, direction, false);
        return;
      }
      for (const candidate of sectionChain(endpoint, sections, files.byId))
        if (visibleIds.has(candidate)) {
          if (candidate !== selectedNodeId) add(candidate, direction, true);
          return;
        }
    };
    for (const direction of ["uses", "usedBy"] as const) {
      for (const row of relations.modules?.[direction] ?? [])
        for (const id of row.sectionIds) place(id, direction);
      const result = relations.files?.[direction];
      for (const relation of result?.relations ?? []) {
        const other = direction === "uses" ? relation.to : relation.from;
        place(result?.endpoints?.[other]?.fileId ?? other, direction);
      }
    }
    return out;
  }, [files.byId, nav.tab, relations, sections, selectedNodeId, visibleIds]);

  const ctx: PainterCtx = {
    pid,
    nav,
    publication,
    projection,
    tree,
    relations,
    statusFor,
    revealNode,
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

  const kindOf = useCallback(
    (id: string) => (id === scope ? "root" : (tree.entryOf(id)?.kind ?? "module")),
    [scope, tree],
  );
  /** The one click rule: the body selects a node and opens Details; Ctrl/Cmd toggles edit targets. */
  const onSelect = useCallback(
    (id: string, event: MouseEvent | KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.shiftKey) {
        if (id !== scope)
          setPromptTargets((current) =>
            current.includes(id) ? current.filter((item) => item !== id) : [...current, id],
          );
        nav.openPanel("prompt");
        return;
      }
      if (id === "overview") nav.select({ kind: "overview" });
      else if (kindOf(id) === "file") nav.select({ kind: "node", id });
      else nav.select({ kind: "section", id });
    },
    [kindOf, nav, scope],
  );
  const onToggleEdit = useCallback(
    (id: string) =>
      setPromptTargets((current) =>
        current.includes(id) ? current.filter((item) => item !== id) : [...current, id],
      ),
    [],
  );
  const onSelectionHidden = useCallback(
    (parentId: string) =>
      nav.selectQuietly(
        parentId === scope ? { kind: "overview" } : { kind: "section", id: parentId },
      ),
    [nav, scope],
  );

  /** Reveal in tree: open the ancestry from the displayed root; focus the smallest branch if the limits forbid it. */
  async function revealNode(id: string) {
    const chain = sectionChain(id, sections, files.byId).reverse();
    const isFile = files.byId.has(id);
    const path = isFile ? [...chain, id] : chain;
    const below = path.indexOf(scope);
    const relative = below >= 0 ? path.slice(below + 1) : path;
    const select = () => nav.select(isFile ? { kind: "node", id } : { kind: "section", id });
    if (below < 0 && scope !== "overview") {
      // Outside the displayed root: widen to the project, then reveal there.
      nav.openScope("overview", {
        selection: isFile ? { kind: "node", id } : { kind: "section", id },
      });
      return;
    }
    const result = await tree.reveal(relative.slice(0, -1).length ? relative : relative);
    if (result.ok) {
      select();
      requestAnimationFrame(() =>
        document
          .querySelector<HTMLElement>(`[data-tree-id="${CSS.escape(id)}"]`)
          ?.scrollIntoView({ block: "nearest", inline: "nearest" }),
      );
      return;
    }
    // Smallest sufficient containing branch: the target's own parent.
    const parent = (isFile ? chain.at(-1) : chain.at(-2)) ?? "overview";
    nav.openScope(parent, { selection: isFile ? { kind: "node", id } : { kind: "section", id } });
  }

  const dropVerdict = useCallback(
    (dragId: string, targetId: string): "valid" | "invalid" => {
      const dragged = kindOf(dragId);
      const target = kindOf(targetId);
      if (dragId === targetId) return "invalid";
      // A drop target is a real module (or the displayed root when it is a module): never a file,
      // an automatic group or the item's current parent.
      if (
        target !== "module" &&
        !(
          target === "root" &&
          (scope === "overview" || sections.some((section) => section.id === scope))
        )
      )
        return "invalid";
      if (dragged === "file" && targetId === "overview") return "invalid";
      const node = tree.nodes.find((n) => n.id === dragId);
      if (node?.parentId === targetId) return "invalid";
      if (dragged === "file") return "valid";
      if (dragged === "module") {
        // Self and descendants are never destinations.
        for (let walk = tree.nodes.find((n) => n.id === targetId)?.parentId; walk;) {
          if (walk === dragId) return "invalid";
          walk = tree.nodes.find((n) => n.id === walk)?.parentId;
        }
        return "valid";
      }
      return "invalid";
    },
    [kindOf, scope, sections, tree.nodes],
  );
  const onMoveProposal = useCallback(
    (dragId: string, targetId: string) => {
      const dragged = kindOf(dragId);
      if (dragged === "file") {
        formDirty.current = false;
        setForm({ kind: "moveFile", fileId: dragId, destinationId: targetId });
        nav.openPanel("tools");
      } else {
        formDirty.current = false;
        setForm({
          kind: "moveModule",
          sectionId: dragId,
          destinationId: targetId === "overview" ? null : targetId,
        });
        nav.openPanel("tools");
      }
    },
    [kindOf, nav],
  );

  // Closing the panel returns focus to the node that opened it.
  const hadPanel = useRef(false);
  useEffect(() => {
    const open = Boolean(nav.tab);
    if (hadPanel.current && !open && selectedNodeId)
      requestAnimationFrame(() =>
        document
          .querySelector<HTMLElement>(`[data-tree-id="${CSS.escape(selectedNodeId)}"]`)
          ?.focus({ preventScroll: true }),
      );
    hadPanel.current = open;
  }, [nav.tab, selectedNodeId]);

  // Focus: the new canvas heading when the displayed root changes.
  useEffect(() => {
    if (!tree.ready) return;
    const previous = lastScope.current;
    lastScope.current = scope;
    if (previous === scope) return;
    const frame = requestAnimationFrame(() => {
      const origin = document.querySelector<HTMLElement>(
        `[data-tree-id="${CSS.escape(previous)}"]`,
      );
      (origin ?? headingRef.current)?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [scope, tree.ready]);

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

  const stale = Boolean(tree.error);
  return (
    <PainterContext.Provider value={ctx}>
      <div
        data-testid="painter-page"
        className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-line"
      >
        <PainterWorkspace
          pid={pid}
          rootId={scope}
          projectName={projectName}
          ancestors={ancestors}
          tree={tree}
          loading={tree.loading || !ready}
          phase={
            !ready
              ? "reading"
              : busy && publication === null
                ? "painting"
                : publication !== null && tree.loading && !tree.ready
                  ? "reading"
                  : null
          }
          error={tree.error && !tree.ready ? tree.error : undefined}
          hasPublication={publication !== null}
          selectedId={selectedNodeId}
          editIds={editIds}
          related={related}
          statusFor={statusFor}
          ghosts={overlay.ghosts}
          marks={overlay.marks}
          openDraft={() => {
            setForm({ kind: "review" });
            nav.openPanel("tools");
          }}
          tray={<DraftTray />}
          onSelect={onSelect}
          onClear={() => nav.clear()}
          onSelectionHidden={onSelectionHidden}
          onFocusTree={(id) => nav.openScope(id)}
          onOpenContents={(id) => nav.openContents(id)}
          canDrag={caps.edit}
          dropVerdict={dropVerdict}
          onMoveProposal={onMoveProposal}
          alternate={
            nav.view === "list" ? (
              <TreeList
                selectedId={selectedNodeId}
                editIds={editIds}
                related={related}
                onSelect={onSelect}
                onToggleEdit={onToggleEdit}
                onToggle={(id) => void tree.toggle(id)}
              />
            ) : nav.view === "dependencies" ? (
              <PainterDependencies />
            ) : undefined
          }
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
              nav={nav}
              status={busy ? "Painting the map…" : status}
              coverageWarn={coverageWarn}
              stale={stale}
            />
          }
          panel={<PainterPanel width={panelWidth} onWidth={setPanelWidth} />}
          panelOpen={Boolean(nav.tab)}
          panelTab={nav.tab ?? undefined}
          onEscape={onEscape}
          onPaint={caps.refresh ? () => void paint() : undefined}
          paintBusy={busy}
          headingRef={headingRef}
        />
      </div>
    </PainterContext.Provider>
  );
}

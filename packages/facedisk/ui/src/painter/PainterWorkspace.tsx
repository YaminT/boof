import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import {
  Background,
  ControlButton,
  Controls,
  MiniMap,
  ReactFlow,
  type Edge,
  type Node,
  type ReactFlowInstance,
  type Viewport,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { ContainmentLayer, TreeCard, type Related, type TreeActions } from "./ModuleCard.js";
import type { OverlayGhost } from "./draft-overlay.js";
import {
  FIT_PADDING,
  MAX_ZOOM,
  MIN_ZOOM,
  NODE_H,
  NODE_W,
  compensate,
  fitViewport,
  layoutTree,
  type TreeLayout,
} from "./module-layout.js";
import { MAX_NODES, type PainterTree, type TreeNode } from "./usePainterTree.js";

const nodeTypes = { tree: TreeCard };
/** The tree draws its own containment connectors; React Flow gets no edges. */
const noEdges: Edge[] = [];

/** Progress with elapsed seconds and node-shaped placeholders, so a slow answer never looks empty. */
function ProgressPlaceholder({ phase }: { phase: "reading" | "painting" }) {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const started = Date.now();
    const timer = window.setInterval(
      () => setSeconds(Math.floor((Date.now() - started) / 1000)),
      500,
    );
    return () => window.clearInterval(timer);
  }, []);
  return (
    <div data-testid="painter-progress" className="absolute inset-0 z-10 p-6">
      <p role="status" className="m-0 text-[length:var(--text-body)] text-ink">
        {phase === "painting" ? "Painting the map…" : "Reading project map…"}{" "}
        <span className="text-ink-muted">
          {seconds}s{seconds >= 8 ? " · large projects take a little longer" : ""}
        </span>
      </p>
      <div aria-hidden="true" className="mt-6 grid gap-3 opacity-60">
        {Array.from({ length: 6 }, (_, index) => (
          <div
            key={index}
            className="animate-pulse rounded-lg border border-line bg-surface"
            style={{ width: NODE_W, height: NODE_H }}
          />
        ))}
      </div>
    </div>
  );
}

export type Crumb = { id: string; label: string };

export type DropVerdict = "valid" | "invalid";

export type WorkspaceProps = {
  pid: string;
  rootId: string;
  projectName: string;
  /** Root → displayed root, excluding the project root. */
  ancestors: Crumb[];
  tree: PainterTree;
  loading: boolean;
  error?: string;
  hasPublication: boolean;
  /** What the canvas is waiting for, shown as progress instead of a blank map. */
  phase?: "reading" | "painting" | null;
  /** The explicitly selected node (outline); undefined when nothing is selected. */
  selectedId?: string;
  /** Ctrl/Cmd-click edit target set. */
  editIds?: ReadonlySet<string>;
  /** Soft outlines for neighbours of the selection (only while Details is open). */
  related?: ReadonlyMap<string, Related>;
  statusFor(id: string): { label: string; state: string };
  /** Draft placeholders by the parent they are proposed under. */
  ghosts?: ReadonlyMap<string, OverlayGhost[]>;
  marks?: ReadonlyMap<string, { text: string; struck: boolean }>;
  openDraft?(): void;
  /** Draft tray, shown between the canvas and the source footer only while a draft exists. */
  tray?: ReactNode;
  onSelect(id: string, event: MouseEvent | KeyboardEvent): void;
  /** Empty canvas: clear the selection and close the panel. */
  onClear(): void;
  /** A collapse hid the selected node: select the collapsing parent with the panel closed. */
  onSelectionHidden(parentId: string): void;
  onFocusTree(id: string): void;
  onOpenContents(id: string): void;
  canDrag: boolean;
  /** Verdict for dropping `dragId` on `targetId`. */
  dropVerdict(dragId: string, targetId: string): DropVerdict;
  onMoveProposal(dragId: string, targetId: string): void;
  /** Alternative body (List or Dependencies view); the tree canvas is not mounted while it shows. */
  alternate?: ReactNode;
  header: ReactNode;
  footer: ReactNode;
  panel: ReactNode;
  panelOpen: boolean;
  panelTab?: string;
  onEscape(): boolean;
  onPaint?: () => void;
  paintBusy?: boolean;
  headingRef: React.RefObject<HTMLHeadingElement | null>;
};

type Camera = Viewport;
const cameraKey = (pid: string, root: string) => `boof:painter:camera:${pid}:${root}`;
const readCamera = (pid: string, root: string): Camera | null => {
  try {
    const raw = window.sessionStorage.getItem(cameraKey(pid, root));
    const value = raw ? (JSON.parse(raw) as Camera) : null;
    return value && [value.x, value.y, value.zoom].every((n) => Number.isFinite(n)) ? value : null;
  } catch {
    return null;
  }
};
const writeCamera = (pid: string, root: string, camera: Camera) => {
  try {
    window.sessionStorage.setItem(cameraKey(pid, root), JSON.stringify(camera));
  } catch {
    /* the camera stays in memory only */
  }
};

type Message = { id: string; kind: "limit" | "error"; text: string };

export function PainterWorkspace(props: WorkspaceProps) {
  const { pid, rootId, tree, selectedId, statusFor } = props;
  const flow = useRef<ReactFlowInstance<Node, Edge> | null>(null);
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const [flowReady, setFlowReady] = useState(false);
  const [message, setMessage] = useState<Message | null>(null);
  const [focusId, setFocusId] = useState<string>(rootId);
  const [showMinimap, setShowMinimap] = useState(false);
  const anchor = useRef<string | null>(null);

  // Visible nodes (real ones from the tree, then draft placeholders within the 64-node budget).
  const { nodes, childrenOf } = useMemo(() => {
    const real = new Map(tree.nodes.map((node) => [node.id, node]));
    const kids = new Map<string, string[]>();
    for (const [parent, ids] of tree.childrenOf) kids.set(parent, [...ids]);
    const extra = new Map<string, TreeNode>();
    let budget = MAX_NODES - tree.nodes.length;
    for (const [parent, list] of props.ghosts ?? []) {
      const parentNode = real.get(parent);
      if (!parentNode || !(parent === rootId || parentNode.expanded)) continue;
      for (const ghost of list) {
        if (budget <= 0 || real.has(ghost.id) || extra.has(ghost.id)) continue;
        budget -= 1;
        kids.set(parent, [...(kids.get(parent) ?? []), ghost.id]);
        extra.set(ghost.id, {
          id: ghost.id,
          parentId: parent,
          depth: parentNode.depth + 1,
          kind: "ghost",
          label: ghost.label,
          fileCount: ghost.fileCount,
          expandable: false,
          expanded: false,
          posInSet: 0,
          setSize: 0,
        });
      }
    }
    return { nodes: new Map([...real, ...extra]), childrenOf: kids };
  }, [props.ghosts, rootId, tree.childrenOf, tree.nodes]);

  const layout = useMemo<TreeLayout | null>(() => {
    if (!tree.ready) return null;
    try {
      return layoutTree(rootId, (id) => childrenOf.get(id));
    } catch {
      return null;
    }
  }, [childrenOf, rootId, tree.ready]);
  const signature = layout ? layout.order.join("\0") : "";

  // Accessibility positions among the visible siblings.
  const positions = useMemo(() => {
    const out = new Map<string, { pos: number; size: number }>();
    for (const ids of childrenOf.values())
      ids.forEach((id, index) => out.set(id, { pos: index + 1, size: ids.length }));
    return out;
  }, [childrenOf]);

  // --- camera ---------------------------------------------------------------------------------
  const fitted = useRef("");
  const previous = useRef<TreeLayout | null>(null);
  const fit = useCallback(() => {
    const instance = flow.current;
    const box = canvasRef.current?.getBoundingClientRect();
    if (!instance || !layout || !box) return;
    const view = fitViewport(layout.bounds, { width: box.width, height: box.height });
    void instance.setViewport(view, { duration: 0 });
    writeCamera(pid, rootId, view);
  }, [layout, pid, rootId]);

  useLayoutEffect(() => {
    const instance = flow.current;
    if (!instance || !layout || !flowReady) return;
    const key = `${pid}\0${rootId}`;
    if (fitted.current !== key) {
      fitted.current = key;
      previous.current = layout;
      const saved = readCamera(pid, rootId);
      if (saved) void instance.setViewport(saved, { duration: 0 });
      else fit();
      return;
    }
    // A relayout (expansion, collapse, data change): keep the trigger where it was on screen.
    const before = previous.current;
    previous.current = layout;
    const id = anchor.current;
    if (!before || !id) return;
    const was = before.nodes.get(id);
    const now = layout.nodes.get(id);
    if (!was || !now || (was.x === now.x && was.y === now.y)) return;
    anchor.current = null;
    const view = compensate(instance.getViewport(), was, now);
    void instance.setViewport(view, { duration: 0 });
    writeCamera(pid, rootId, view);
  }, [fit, flowReady, layout, pid, rootId]);

  // The minimap only appears when the tree is larger than the canvas.
  useEffect(() => {
    const instance = flow.current;
    const box = canvasRef.current?.getBoundingClientRect();
    if (!instance || !layout || !box) return;
    const zoom = instance.getViewport().zoom;
    setShowMinimap(
      layout.bounds.width * zoom > box.width || layout.bounds.height * zoom > box.height,
    );
  }, [flowReady, layout]);

  const panToReveal = useCallback(
    (id: string) => {
      const instance = flow.current;
      const placed = layout?.nodes.get(id);
      const box = canvasRef.current?.getBoundingClientRect();
      if (!instance || !placed || !box) return;
      const view = instance.getViewport();
      const left = view.x + placed.x * view.zoom;
      const right = left + NODE_W * view.zoom;
      const top = view.y + placed.y * view.zoom;
      const bottom = top + NODE_H * view.zoom;
      let dx = 0;
      let dy = 0;
      if (left < FIT_PADDING) dx = FIT_PADDING - left;
      else if (right > box.width - FIT_PADDING) dx = box.width - FIT_PADDING - right;
      if (top < FIT_PADDING) dy = FIT_PADDING - top;
      else if (bottom > box.height - FIT_PADDING) dy = box.height - FIT_PADDING - bottom;
      if (dx || dy) {
        const next = { ...view, x: view.x + dx, y: view.y + dy };
        void instance.setViewport(next, { duration: 0 });
        writeCamera(pid, rootId, next);
      }
    },
    [layout, pid, rootId],
  );

  // --- focus (roving) -------------------------------------------------------------------------
  const focusNode = useCallback(
    (id: string) => {
      setFocusId(id);
      panToReveal(id);
      const focus = () => {
        const element = canvasRef.current?.querySelector<HTMLElement>(
          `[data-tree-id="${CSS.escape(id)}"]`,
        );
        element?.focus({ preventScroll: true });
        return Boolean(element);
      };
      // A visible node takes focus at once (fast key repeat must not outrun it).
      if (!focus()) requestAnimationFrame(focus);
    },
    [panToReveal],
  );
  useEffect(() => {
    if (layout && !layout.nodes.has(focusId))
      setFocusId(selectedId && layout.nodes.has(selectedId) ? selectedId : rootId);
  }, [focusId, layout, rootId, selectedId]);

  // --- expansion ------------------------------------------------------------------------------
  const toggle = useCallback(
    async (id: string) => {
      setMessage(null);
      const node = nodes.get(id);
      if (!node) return;
      anchor.current = id;
      if (node.expanded && selectedId && selectedId !== id) {
        // Collapsing must not leave a hidden selection behind.
        let walk = nodes.get(selectedId)?.parentId;
        while (walk) {
          if (walk === id) {
            props.onSelectionHidden(id);
            setFocusId(id);
            break;
          }
          walk = nodes.get(walk)?.parentId;
        }
      }
      const result = await tree.toggle(id);
      if (!result.ok)
        setMessage({
          id,
          kind: result.reason === "error" ? "error" : "limit",
          text:
            result.reason === "error" ? result.message : "Focus this branch to see its children",
        });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [nodes, props.onSelectionHidden, selectedId, tree.toggle],
  );
  // A newer tree (reload, other source) forgets a stale message.
  useEffect(() => {
    if (message && !nodes.has(message.id)) setMessage(null);
  }, [message, nodes]);

  // --- drag proposal --------------------------------------------------------------------------
  const [drag, setDrag] = useState<{
    id: string;
    x: number;
    y: number;
    target?: string;
    verdict?: DropVerdict;
  } | null>(null);
  const dragRef = useRef(drag);
  dragRef.current = drag;
  const hit = (event: PointerEvent, id: string) => {
    for (const element of document.elementsFromPoint(event.clientX, event.clientY)) {
      const target = element.closest<HTMLElement>("[data-tree-id]")?.dataset.treeId;
      if (target && target !== id) return target;
    }
    return undefined;
  };
  const dragActions: Pick<TreeActions, "dragStart" | "dragMove" | "dragEnd"> = {
    dragStart: (id, event) => setDrag({ id, x: event.clientX, y: event.clientY }),
    dragMove: (event) => {
      const current = dragRef.current;
      if (!current) return;
      const target = hit(event, current.id);
      setDrag({
        ...current,
        x: event.clientX,
        y: event.clientY,
        target,
        verdict: target ? props.dropVerdict(current.id, target) : undefined,
      });
    },
    dragEnd: (event) => {
      const current = dragRef.current;
      setDrag(null);
      if (!current) return;
      const target = hit(event, current.id);
      // Cancelled (Escape) or invalid drops change nothing: the observed tree never moved.
      if (target && props.dropVerdict(current.id, target) === "valid")
        props.onMoveProposal(current.id, target);
    },
  };

  const actions = useMemo<TreeActions>(
    () => ({
      toggle: (id) => void toggle(id),
      select: (id, event) => {
        setFocusId(id);
        props.onSelect(id, event);
      },
      openDraft: () => props.openDraft?.(),
      ...dragActions,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [toggle, props.onSelect, props.openDraft, props.dropVerdict, props.onMoveProposal],
  );

  // --- React Flow nodes -----------------------------------------------------------------------
  const flowNodes = useMemo<Node[]>(() => {
    if (!layout) return [];
    return layout.order.map((id) => {
      const placed = layout.nodes.get(id)!;
      const node = nodes.get(id)!;
      const status = node.kind === "ghost" ? { label: "", state: "none" } : statusFor(id);
      const pos = positions.get(id);
      const shown = pos ? { ...node, posInSet: pos.pos, setSize: pos.size } : node;
      const failed = message?.id === id;
      return {
        id,
        type: "tree",
        position: { x: placed.x, y: placed.y },
        width: NODE_W,
        height: NODE_H,
        draggable: false,
        selectable: false,
        focusable: false,
        connectable: false,
        style: { pointerEvents: "all" as const },
        zIndex: failed ? 1000 : undefined,
        data: {
          node: shown,
          statusState: status.state,
          statusLabel: status.label,
          selected: selectedId === id || Boolean(props.editIds?.has(id)),
          tabbable: focusId === id,
          related: props.related?.get(id),
          mark: props.marks?.get(id),
          dropState:
            drag?.target === id ? (drag.verdict === "valid" ? "valid" : "invalid") : undefined,
          draggable: props.canDrag && (node.kind === "module" || node.kind === "file"),
          message: failed
            ? {
                text: message!.text,
                focus: () => {
                  setMessage(null);
                  props.onFocusTree(id);
                },
                contents: () => {
                  setMessage(null);
                  props.onOpenContents(id);
                },
                dismiss: () => setMessage(null),
                retry:
                  message!.kind === "error"
                    ? () => {
                        setMessage(null);
                        void tree.retry(id);
                      }
                    : undefined,
              }
            : undefined,
          actions,
        },
      } satisfies Node;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    actions,
    drag,
    focusId,
    layout,
    message,
    nodes,
    positions,
    props.canDrag,
    props.editIds,
    props.marks,
    props.related,
    selectedId,
    statusFor,
  ]);

  // --- keyboard (single roving tree focus, visible preorder) ----------------------------------
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      if (dragRef.current) {
        setDrag(null);
        event.stopPropagation();
        return;
      }
      if (message) {
        setMessage(null);
        event.stopPropagation();
        return;
      }
      if (props.onEscape()) event.stopPropagation();
      return;
    }
    const target = event.target as HTMLElement;
    const item = target.closest<HTMLElement>('[role="treeitem"]');
    if (!layout || !item || target !== item) return;
    const id = item.dataset.treeId!;
    const order = layout.order;
    const index = order.indexOf(id);
    const node = nodes.get(id)!;
    const go = (next: string | undefined) => {
      if (next) focusNode(next);
      event.preventDefault();
    };
    switch (event.key) {
      case "ArrowDown":
        return go(order[index + 1]);
      case "ArrowUp":
        return go(order[index - 1]);
      case "Home":
        return go(order[0]);
      case "End":
        return go(order[order.length - 1]);
      case "ArrowRight":
        event.preventDefault();
        if (node.expandable && !node.expanded) void toggle(id);
        else if (node.expanded) go(childrenOf.get(id)?.[0]);
        return;
      case "ArrowLeft":
        event.preventDefault();
        if (node.expandable && node.expanded) void toggle(id);
        else if (node.parentId) go(node.parentId);
        return;
      case "Enter":
      case " ":
        event.preventDefault();
        props.onSelect(id, event);
        return;
      default:
    }
  };

  // Focus can fall to the page when the control that held it disappears; Escape still closes.
  const onEscapeRef = useRef(props.onEscape);
  onEscapeRef.current = props.onEscape;
  useEffect(() => {
    const listener = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (event.target !== document.body && event.target !== document.documentElement) return;
      onEscapeRef.current();
    };
    document.addEventListener("keydown", listener);
    return () => document.removeEventListener("keydown", listener);
  }, []);

  const empty = tree.ready && tree.nodes.length <= 1 && !(props.ghosts?.size ?? 0);
  const showTree = !props.alternate;
  return (
    <div
      data-testid="painter-workspace"
      className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-page"
      onKeyDown={onKeyDown}
    >
      <h1 ref={props.headingRef} tabIndex={-1} className="sr-only">
        Painter ·{" "}
        {props.ancestors.length ? props.ancestors.at(-1)!.label : `${props.projectName} overview`}
      </h1>
      {props.header}
      <div className="relative flex min-h-0 flex-1">
        <div
          ref={canvasRef}
          data-testid="painter-canvas"
          data-tree-nodes={layout?.order.length ?? 0}
          data-tree-root={rootId}
          className="relative min-h-0 min-w-0 flex-1"
          aria-busy={props.loading}
        >
          {props.phase && <ProgressPlaceholder phase={props.phase} />}
          {!props.hasPublication && !props.phase && (
            <div
              role="status"
              className="absolute inset-0 z-10 grid place-content-center gap-3 text-center"
            >
              <p className="m-0 text-[length:var(--text-body)]">
                No map yet. Paint the project to build the first snapshot.
              </p>
              {props.onPaint ? (
                <button
                  type="button"
                  className="focus-ring mx-auto rounded-lg border border-line bg-surface px-4 py-2"
                  disabled={props.paintBusy}
                  onClick={props.onPaint}
                >
                  {props.paintBusy ? "Painting…" : "Paint now"}
                </button>
              ) : (
                <p className="m-0 max-w-sm text-ink-muted">
                  This key can read the map but not paint it. Ask someone with Painter refresh
                  access to paint this project.
                </p>
              )}
            </div>
          )}
          {props.error && (
            <p
              role="alert"
              className="absolute left-4 top-3 z-10 m-0 rounded-lg border border-line bg-surface px-3 py-2"
            >
              {props.error}
            </p>
          )}
          {showTree && empty && props.hasPublication && (
            <p role="status" className="absolute bottom-3 left-14 z-10 m-0 text-ink-muted">
              Nothing to show here yet.
            </p>
          )}
          {props.alternate}
          {showTree && (
            <div role="tree" aria-label="Project containment tree" className="h-full w-full">
              <ReactFlow
                nodes={flowNodes}
                edges={noEdges}
                nodeTypes={nodeTypes}
                onInit={(instance) => {
                  flow.current = instance;
                  setFlowReady(true);
                }}
                onMoveEnd={(event, viewport) => {
                  if (event) writeCamera(pid, rootId, viewport);
                }}
                onPaneClick={() => {
                  setMessage(null);
                  props.onClear();
                }}
                nodesDraggable={false}
                nodesConnectable={false}
                elementsSelectable={false}
                nodesFocusable={false}
                edgesFocusable={false}
                disableKeyboardA11y
                selectionKeyCode={null}
                deleteKeyCode={null}
                zoomOnDoubleClick={false}
                minZoom={MIN_ZOOM}
                maxZoom={MAX_ZOOM}
                proOptions={{ hideAttribution: true }}
                aria-label="Containment tree canvas"
              >
                <Background gap={24} />
                {layout && <ContainmentLayer branches={layout.branches} />}
                <Controls
                  showInteractive={false}
                  showFitView={false}
                  position="bottom-left"
                  className="[&_button]:!border-line [&_button]:!bg-surface [&_button]:!text-ink [&_svg]:!fill-current"
                >
                  <ControlButton data-testid="painter-fit" aria-label="Reset view" onClick={fit}>
                    <span aria-hidden="true">⤢</span>
                  </ControlButton>
                </Controls>
                {showMinimap && (
                  <MiniMap
                    pannable
                    zoomable
                    position="bottom-right"
                    style={{ width: 132, height: 84 }}
                    nodeStrokeWidth={3}
                    ariaLabel="Map overview"
                  />
                )}
              </ReactFlow>
            </div>
          )}
          {drag && (
            <div
              data-testid="painter-drag-ghost"
              aria-hidden="true"
              className="pointer-events-none fixed z-50 rounded-lg border border-accent-brand bg-surface px-3 py-2 text-[14px] opacity-90 shadow-lg"
              style={{ left: drag.x + 12, top: drag.y + 12, width: NODE_W }}
            >
              {nodes.get(drag.id)?.label}
            </div>
          )}
        </div>
        {props.panelOpen && props.panel}
      </div>
      {props.tray}
      {props.footer}
    </div>
  );
}

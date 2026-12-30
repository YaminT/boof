import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";
import {
  Background,
  Controls,
  MarkerType,
  MiniMap,
  ReactFlow,
  applyNodeChanges,
  type Edge,
  type Node,
  type NodeChange,
  type ReactFlowInstance,
  type Viewport,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import {
  BoundaryCard,
  BundleEdge,
  FileCard,
  GhostCard,
  ModuleCard,
  ProposedEdge,
  type BoundaryNodeData,
  type BundleEdgeData,
  type CardActions,
  type GhostNodeData,
  type ModuleNodeData,
  type ProposedEdgeData,
} from "./ModuleCard.js";
import { EMPTY_OVERLAY, type Overlay } from "./draft-overlay.js";
import { summaryStatus } from "./status.js";
import {
  BOUNDARY_H,
  BOUNDARY_W,
  COMPACT_RANK_SEP,
  MIN_FIT_ZOOM,
  RANK_SEP,
  layoutBounds,
  layoutModules,
  nodeKey,
  sizeOf,
  type LayoutNode,
  type Point,
} from "./module-layout.js";
import type { ModuleBoundary, ModuleProjection } from "./types.js";

const nodeTypes = {
  module: ModuleCard,
  file: FileCard,
  boundary: BoundaryCard,
  ghost: GhostCard,
};
const edgeTypes = { bundle: BundleEdge, proposed: ProposedEdge };

/** Progress with elapsed seconds and card-shaped placeholders, so a slow answer never looks empty. */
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
      <div aria-hidden="true" className="mt-6 flex flex-wrap gap-6 opacity-60">
        {Array.from({ length: 6 }, (_, index) => (
          <div
            key={index}
            className="animate-pulse rounded-xl border border-line bg-surface"
            style={{ width: 232, height: 120 }}
          />
        ))}
      </div>
    </div>
  );
}

export type Crumb = { id: string; label: string };

export type WorkspaceProps = {
  pid: string;
  scope: string;
  projectName: string;
  /** Root → current scope, excluding the project root. */
  ancestors: Crumb[];
  projection?: ModuleProjection;
  loading: boolean;
  error?: string;
  hasPublication: boolean;
  /** What the canvas is waiting for, shown as progress instead of a blank map. */
  phase?: "reading" | "painting" | null;
  /** Ids of the selected cards (modules, files, boundaries). */
  selectedIds: readonly string[];
  statusFor(id: string): { label: string; state: string };
  /** Draft overlay: ghost cards, proposed arrows and card notes. */
  overlay?: Overlay;
  /** Opens the draft review (a ghost or proposed arrow was chosen). */
  openDraft?(): void;
  /** Draft tray, shown between the canvas and the source footer only while a draft exists. */
  tray?: ReactNode;
  actions: CardActions;
  openBoundary(boundary: ModuleBoundary): void;
  openBundle(bundleId: string, fromId: string, toId: string): void;
  density: "all" | "strongest" | "selected";
  onDensity(next: "all" | "strongest" | "selected"): void;
  panelTab?: string;
  header: ReactNode;
  footer: ReactNode;
  panel: ReactNode;
  panelOpen: boolean;
  panelWidth: number;
  onPanelWidth(width: number): void;
  onEscape(): boolean;
  onPaint?: () => void;
  paintBusy?: boolean;
  headingRef: React.RefObject<HTMLHeadingElement | null>;
};

type Layout = {
  nodes: Node[];
  edges: Edge[];
  signature: string;
  /** Files and proxies: a denser canvas that may fit below 0.85 so nothing hides beside the panel. */
  interior: boolean;
};

/** Roughly the canvas shape beside the panel; wide chains fold into bands to match it. */
const CANVAS_ASPECT = 1.7;

function readSaved(pid: string, scope: string, ids: readonly string[]) {
  const saved = new Map<string, Point>();
  try {
    for (const id of ids) {
      const raw = window.sessionStorage.getItem(nodeKey(pid, scope, id));
      if (raw) saved.set(id, JSON.parse(raw) as Point);
    }
  } catch {
    /* no storage: positions simply are not remembered */
  }
  return saved;
}

/** y on a polyline at a given x (the first crossing), for placing a label inside a rank gap. */
function yAt(points: readonly Point[], x: number): number {
  for (let i = 0; i + 1 < points.length; i++) {
    const a = points[i]!;
    const b = points[i + 1]!;
    if ((a.x <= x && x <= b.x) || (b.x <= x && x <= a.x)) {
      if (a.x === b.x) return (a.y + b.y) / 2;
      return a.y + ((b.y - a.y) * (x - a.x)) / (b.x - a.x);
    }
  }
  return points[Math.floor(points.length / 2)]?.y ?? 0;
}

/** `3 imports` when every relation is an import, otherwise `3 relations` (calls, types, resources). */
export function bundleLabel(bundle: { relationCount: number; channels?: Record<string, number> }) {
  const kinds = Object.keys(bundle.channels ?? {});
  const onlyImports = kinds.length === 1 && kinds[0] === "import";
  const n = bundle.relationCount;
  return `${n} ${onlyImports ? (n === 1 ? "import" : "imports") : n === 1 ? "relation" : "relations"}`;
}

export function buildLayout(
  pid: string,
  scope: string,
  projection: ModuleProjection,
  density: string,
  overlay: Overlay = EMPTY_OVERLAY,
): Layout {
  const items: LayoutNode[] = [
    ...projection.cards.map((card) => ({ id: card.id, kind: card.kind })),
    ...projection.boundaries.map((boundary) => ({ id: boundary.id, kind: boundary.kind })),
  ];
  const saved = readSaved(
    pid,
    scope,
    items.map((item) => item.id),
  );
  const interior = projection.cards.some((card) => card.kind === "file");
  const rankSep = interior ? COMPACT_RANK_SEP : RANK_SEP;
  const { positions, routes } = layoutModules(
    items,
    projection.bundles.map((bundle) => ({
      id: bundle.id,
      fromId: bundle.fromId,
      toId: bundle.toId,
    })),
    saved,
    rankSep,
    CANVAS_ASPECT,
  );
  const kindOf = new Map(items.map((item) => [item.id, item.kind]));
  // Label anchors: the middle of the first rank gap after the source, spread so none collide.
  const anchors = projection.bundles.map((bundle) => {
    const from = positions.get(bundle.fromId);
    const to = positions.get(bundle.toId);
    const fromSize = sizeOf(kindOf.get(bundle.fromId) ?? "module");
    const toSize = sizeOf(kindOf.get(bundle.toId) ?? "module");
    if (!from || !to) return { bundle, x: 0, y: 0 };
    const startX = from.x + fromSize.width;
    const startY = from.y + fromSize.height / 2;
    const endX = to.x;
    const endY = to.y + toSize.height / 2;
    const route = routes.get(`${bundle.fromId}\0${bundle.toId}`);
    const moved = saved.has(bundle.fromId) || saved.has(bundle.toId);
    if (!route && !moved && endX > 0) {
      // A long arrow that wraps to another band: keep its label in the free gap beside the source.
      return { bundle, x: startX + rankSep / 2, y: startY };
    }
    if (!route || moved || endX <= startX) {
      return { bundle, x: (startX + endX) / 2, y: (startY + endY) / 2 };
    }
    const x = startX + Math.min(rankSep / 2, (endX - startX) / 2);
    return { bundle, x, y: yAt([{ x: startX, y: startY }, ...route.slice(1)], x) };
  });
  const bounds = layoutBounds(items, positions);
  // Ghost modules sit below the observed cards; an outside draft endpoint sits beside them (right
  // for a destination, left for a source), so adding a draft never moves an observed card.
  const ghostPositions = new Map<string, Point>();
  let below = 0;
  const beside = { left: 0, right: 0 };
  for (const ghost of overlay.ghosts) {
    if (ghost.outside) {
      const side = ghost.side ?? "right";
      const index = beside[side]++;
      ghostPositions.set(ghost.id, {
        x: side === "right" ? bounds.x + bounds.width + rankSep : bounds.x - BOUNDARY_W - rankSep,
        y: bounds.y + index * (BOUNDARY_H + 40),
      });
    } else
      ghostPositions.set(ghost.id, {
        x: bounds.x + below++ * (232 + 32),
        y: bounds.y + bounds.height + 56,
      });
  }
  for (const anchor of anchors) {
    anchor.y = Math.min(bounds.y + bounds.height - 14, Math.max(bounds.y + 14, anchor.y));
  }
  const byColumn = new Map<number, typeof anchors>();
  for (const anchor of anchors) {
    const column = Math.round(anchor.x / 8);
    byColumn.set(column, [...(byColumn.get(column) ?? []), anchor]);
  }
  for (const column of byColumn.values()) {
    column.sort((a, b) => a.y - b.y || a.bundle.id.localeCompare(b.bundle.id));
    for (let i = 1; i < column.length; i++)
      if (column[i]!.y - column[i - 1]!.y < 30) column[i]!.y = column[i - 1]!.y + 30;
  }
  const label = (id: string) =>
    overlay.ghosts.find((ghost) => ghost.id === id)?.label ??
    projection.cards.find((card) => card.id === id)?.label ??
    projection.boundaries.find((boundary) => boundary.id === id)?.label ??
    id;
  const nodes: Node[] = [
    ...projection.cards.map((card): Node => {
      const point = positions.get(card.id)!;
      return {
        id: card.id,
        type: card.kind === "file" ? "file" : "module",
        position: point,
        data: {} as Record<string, unknown>,
        width: sizeOf(card.kind).width,
        height: sizeOf(card.kind).height,
        draggable: true,
      };
    }),
    ...projection.boundaries.map((boundary): Node => ({
      id: boundary.id,
      type: "boundary",
      position: positions.get(boundary.id)!,
      data: {} as Record<string, unknown>,
      width: BOUNDARY_W,
      height: BOUNDARY_H,
      draggable: true,
    })),
    ...overlay.ghosts.map((ghost): Node => ({
      id: ghost.id,
      type: "ghost",
      position: readSaved(pid, scope, [ghost.id]).get(ghost.id) ?? ghostPositions.get(ghost.id)!,
      data: {} as Record<string, unknown>,
      width: ghost.outside ? BOUNDARY_W : 232,
      height: ghost.outside ? BOUNDARY_H : 120,
      draggable: true,
    })),
  ];
  const edges: Edge[] = anchors.map(({ bundle, x, y }) => {
    const route = routes.get(`${bundle.fromId}\0${bundle.toId}`);
    const moved = saved.has(bundle.fromId) || saved.has(bundle.toId);
    return {
      id: bundle.id,
      source: bundle.fromId,
      target: bundle.toId,
      type: "bundle",
      markerEnd: { type: MarkerType.ArrowClosed, width: 18, height: 18 },
      data: {
        bundleId: bundle.id,
        fromLabel: label(bundle.fromId),
        toLabel: label(bundle.toId),
        label: bundleLabel(bundle),
        compact: interior,
        route: !moved && route && route.length > 3 ? route.slice(1, -1) : undefined,
        labelAt: { x, y },
        highlighted: false,
        dimmed: false,
        openDetails: () => undefined,
      } satisfies BundleEdgeData,
    };
  });
  const proposed: Edge[] = overlay.arrows.map((arrow) => ({
    id: arrow.id,
    source: arrow.fromNode,
    target: arrow.toNode,
    type: "proposed",
    markerEnd: { type: MarkerType.ArrowClosed, width: 18, height: 18 },
    data: {
      kind: arrow.kind,
      count: arrow.count,
      fromLabel: label(arrow.fromNode),
      toLabel: label(arrow.toNode),
      open: () => undefined,
    } satisfies ProposedEdgeData,
  }));
  return {
    nodes,
    edges: [...edges, ...proposed],
    interior,
    signature: `${scope}|${density}|${items.map((i) => i.id).join(",")}|${projection.bundles
      .map((b) => b.id)
      .join(",")}|g:${overlay.ghosts.map((g) => g.id).join(",")}`,
  };
}

export function PainterWorkspace(props: WorkspaceProps) {
  const {
    pid,
    scope,
    projection,
    selectedIds,
    statusFor,
    actions,
    openBoundary,
    openBundle,
    density,
    overlay = EMPTY_OVERLAY,
    openDraft,
  } = props;
  const flow = useRef<ReactFlowInstance | null>(null);
  const cameras = useRef(new Map<string, Viewport>());
  const fitted = useRef("");
  const [arrangeRev, setArrangeRev] = useState(0);
  useEffect(() => {
    const listener = () => {
      fitted.current = "";
      setArrangeRev((value) => value + 1);
    };
    window.addEventListener("painter-arrange", listener);
    return () => window.removeEventListener("painter-arrange", listener);
  }, []);
  const layout = useMemo(
    () => (projection ? buildLayout(pid, scope, projection, density, overlay) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [density, overlay, pid, projection, scope, arrangeRev],
  );
  const [nodes, setNodes] = useState<Node[]>([]);
  const canvasRef = useRef<HTMLDivElement | null>(null);

  const selection = useMemo(() => new Set(selectedIds), [selectedIds]);
  const highlightedBundles = useMemo(() => {
    const ids = new Set<string>();
    if (!projection || !selection.size) return ids;
    for (const bundle of projection.bundles)
      if (selection.has(bundle.fromId) || selection.has(bundle.toId)) ids.add(bundle.id);
    return ids;
  }, [projection, selection]);

  // Nodes keep dragged positions across data refreshes in this scope; data (status, selection) is
  // rebuilt without any relayout or camera change.
  useEffect(() => {
    if (!layout || !projection) return;
    setNodes((previous) => {
      const moved = new Map(previous.map((node) => [node.id, node.position]));
      const sameLayout = fitted.current === layout.signature;
      return layout.nodes.map((node) => {
        const card = projection.cards.find((item) => item.id === node.id);
        const boundary = projection.boundaries.find((item) => item.id === node.id);
        const ghost = overlay.ghosts.find((item) => item.id === node.id);
        const status = card ? statusFor(card.id) : { label: "", state: "none" };
        const data = ghost
          ? ({ ghost, open: () => openDraft?.() } satisfies GhostNodeData)
          : card
            ? ({
                card,
                statusLabel: status.label,
                statusState: status.state,
                selected: selection.has(card.id),
                dimmed:
                  selection.size > 0 &&
                  !selection.has(card.id) &&
                  !highlightedBundlesTouch(card.id),
                actions,
                mark: overlay.marks.get(card.id),
              } satisfies ModuleNodeData)
            : ({
                boundary: boundary!,
                selected: selection.has(node.id),
                dimmed: false,
                open: openBoundary,
              } satisfies BoundaryNodeData);
        return {
          ...node,
          position: sameLayout ? (moved.get(node.id) ?? node.position) : node.position,
          data,
        };
      });
    });
    function highlightedBundlesTouch(id: string) {
      return projection!.bundles.some(
        (bundle) =>
          highlightedBundles.has(bundle.id) && (bundle.fromId === id || bundle.toId === id),
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    layout,
    projection,
    selection,
    highlightedBundles,
    actions,
    openBoundary,
    statusFor,
    overlay,
  ]);

  const edges = useMemo<Edge[]>(
    () =>
      (layout?.edges ?? []).map((edge) => {
        if (edge.type === "proposed")
          return {
            ...edge,
            data: { ...(edge.data as ProposedEdgeData), open: () => openDraft?.() },
          };
        const bundle = projection?.bundles.find((item) => item.id === edge.id);
        const data = edge.data as BundleEdgeData;
        const state = bundle ? summaryStatus(bundle.taskSummary) : undefined;
        return {
          ...edge,
          data: {
            ...data,
            status: state && state.state !== "none" ? state.label : undefined,
            highlighted: highlightedBundles.has(edge.id),
            dimmed: selection.size > 0 && !highlightedBundles.has(edge.id),
            openDetails: () => bundle && openBundle(bundle.id, bundle.fromId, bundle.toId),
          } satisfies BundleEdgeData,
        };
      }),
    [highlightedBundles, layout, openBundle, openDraft, projection, selection.size],
  );

  const onNodesChange = useCallback((changes: NodeChange[]) => {
    setNodes((current) => applyNodeChanges(changes, current));
  }, []);

  // Fit once per canvas (restoring a camera the owner moved by hand); status badges never refit.
  // Resizing the canvas (opening the panel, a new window size) refits unless the owner panned.
  const [flowReady, setFlowReady] = useState(false);
  const [showMinimap, setShowMinimap] = useState(false);
  const [textBoost, setTextBoost] = useState(1);
  const userMoved = useRef(false);
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  const applyFit = useCallback(() => {
    const instance = flow.current;
    const current = layoutRef.current;
    if (!instance || !current) return Promise.resolve();
    return Promise.resolve(
      instance.fitView({ padding: 0.05, minZoom: MIN_FIT_ZOOM, maxZoom: 1, duration: 0 }),
    ).then(() => {
      const zoom = instance.getViewport().zoom;
      // Text in interior cards grows as the canvas shrinks, so it stays about 12 px on screen.
      setTextBoost(Math.min(1.75, Math.max(1, 1 / zoom)));
      const box = canvasRef.current?.getBoundingClientRect();
      const content = layoutBounds(
        current.nodes.map((node) => ({
          id: node.id,
          kind: node.type === "file" ? "file" : node.type === "boundary" ? "boundary" : "module",
        })),
        new Map(current.nodes.map((node) => [node.id, node.position])),
      );
      setShowMinimap(
        Boolean(box) && (content.width * zoom > box!.width || content.height * zoom > box!.height),
      );
    });
  }, []);
  useEffect(() => {
    if (!layout || !flowReady || !flow.current || fitted.current === layout.signature) return;
    const present = new Set(nodes.map((node) => node.id));
    if (nodes.length !== layout.nodes.length || !layout.nodes.every((node) => present.has(node.id)))
      return;
    fitted.current = layout.signature;
    userMoved.current = false;
    const saved = cameras.current.get(layout.signature);
    const instance = flow.current;
    const frame = requestAnimationFrame(() => {
      if (saved) {
        userMoved.current = true;
        void instance.setViewport(saved);
      } else void applyFit();
    });
    return () => cancelAnimationFrame(frame);
  }, [applyFit, flowReady, layout, nodes]);

  useEffect(() => {
    const element = canvasRef.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let width = element.clientWidth;
    let height = element.clientHeight;
    const observer = new ResizeObserver(() => {
      if (element.clientWidth === width && element.clientHeight === height) return;
      width = element.clientWidth;
      height = element.clientHeight;
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (
          userMoved.current ||
          !layoutRef.current ||
          fitted.current !== layoutRef.current.signature
        )
          return;
        void applyFit();
      }, 120);
    });
    observer.observe(element);
    return () => {
      clearTimeout(timer);
      observer.disconnect();
    };
  }, [applyFit]);

  const rememberPosition = useCallback(
    (_: unknown, node: Node) => {
      try {
        window.sessionStorage.setItem(nodeKey(pid, scope, node.id), JSON.stringify(node.position));
      } catch {
        /* position stays in memory only */
      }
    },
    [pid, scope],
  );

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape" && props.onEscape()) event.stopPropagation();
  };

  const empty = !projection || projection.cards.length === 0;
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
          className="group/canvas relative min-h-0 min-w-0 flex-1"
          data-dense={textBoost > 1.15 ? "true" : "false"}
          style={{
            ["--painter-text" as string]: textBoost,
            ["--painter-card-text" as string]: Math.min(1.2, textBoost),
          }}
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
          {projection && empty && (
            <p role="status" className="absolute left-4 top-3 z-10 m-0 text-ink-muted">
              Nothing to show here yet.
            </p>
          )}
          {projection && props.panelTab === "browse" && (
            <p
              data-testid="painter-node-count"
              className="pointer-events-none absolute left-3 top-3 z-10 m-0 rounded-md border border-line bg-surface px-2 py-1 text-[13px] text-ink-muted"
            >
              {projection.cards.length + projection.boundaries.length} nodes on this map
              {projection.boundaries.length > 0
                ? ` (${projection.cards.length} here, ${projection.boundaries.length} outside)`
                : ""}
              . The Files list shows every file.
            </p>
          )}
          <ReactFlow
            nodes={nodes}
            edges={edges}
            nodeTypes={nodeTypes}
            edgeTypes={edgeTypes}
            onNodesChange={onNodesChange}
            onNodeDragStop={rememberPosition}
            onInit={(instance) => {
              flow.current = instance;
              setFlowReady(true);
            }}
            onMoveEnd={(event, viewport) => {
              if (!event || !layout) return;
              userMoved.current = true;
              cameras.current.set(layout.signature, viewport);
            }}
            nodesConnectable={false}
            elementsSelectable={false}
            minZoom={0.25}
            maxZoom={1.6}
            proOptions={{ hideAttribution: true }}
            aria-label="Project relationship map"
          >
            <Background gap={24} />
            <Controls showInteractive={false} position="bottom-left" />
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
        {props.panelOpen && props.panel}
      </div>
      {props.tray}
      {props.footer}
    </div>
  );
}

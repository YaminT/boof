import dagre from "@dagrejs/dagre";

/** Fixed, measured sizes (CSS px). Layout never depends on rendered content, so it is deterministic. */
export const MODULE_W = 232;
export const MODULE_H = 120;
export const FILE_W = 216;
export const FILE_H = 132;
export const BOUNDARY_W = 208;
export const BOUNDARY_H = 96;
/** Wider than the 96 px starting point in the design: each gap carries a 'N imports · Details' label button. */
export const RANK_SEP = 144;
/** Interior canvases (files and proxies) carry a short label per gap, so their ranks sit closer. */
export const COMPACT_RANK_SEP = 140;
export const NODE_SEP = 32;
/** Overview and module canvases always fit every card; card text scales up so it stays readable. */
export const MIN_FIT_ZOOM = 0.4;

export type LayoutNode = { id: string; kind: "module" | "group" | "file" | "boundary" | "more" };
export type LayoutEdge = { id: string; fromId: string; toId: string };
export type Point = { x: number; y: number };

export function sizeOf(kind: LayoutNode["kind"]): { width: number; height: number } {
  if (kind === "file") return { width: FILE_W, height: FILE_H };
  if (kind === "boundary" || kind === "more") return { width: BOUNDARY_W, height: BOUNDARY_H };
  return { width: MODULE_W, height: MODULE_H };
}

/** Disconnected components pack into rows no wider than this (about four cards). */
const MAX_ROW_WIDTH = 1100;
/** Folded components leave room for disconnected cards beside them. */
const WRAPPED_ROW_WIDTH = 1500;
/** More bands make long back-edges cross the whole map; three keeps arrows readable. */
const MAX_BANDS = 2;
const COMPONENT_GAP = 40;

/**
 * Left-to-right layered layout (Dagre). Each connected component is laid out on its own, so
 * dependency ranks are never disturbed; disconnected components then occupy separate compact rows,
 * sorted by ID. Nodes and edges are inserted in sorted-ID order so the same graph always yields the
 * same coordinates. Owner-placed cards keep their saved position.
 */
export function layoutModules(
  nodes: readonly LayoutNode[],
  edges: readonly LayoutEdge[],
  saved: ReadonlyMap<string, Point> = new Map(),
  rankSep: number = RANK_SEP,
  targetAspect?: number,
): { positions: Map<string, Point>; routes: Map<string, Point[]> } {
  const sorted = [...nodes].sort((a, b) => a.id.localeCompare(b.id));
  const known = new Set(sorted.map((node) => node.id));
  const pairs = new Map<string, LayoutEdge>();
  for (const edge of [...edges].sort(
    (a, b) => a.fromId.localeCompare(b.fromId) || a.toId.localeCompare(b.toId),
  )) {
    if (!known.has(edge.fromId) || !known.has(edge.toId) || edge.fromId === edge.toId) continue;
    const key = `${edge.fromId}\0${edge.toId}`;
    if (!pairs.has(key)) pairs.set(key, edge);
  }
  // Connected components (undirected), keyed by their smallest node ID.
  const parent = new Map(sorted.map((node) => [node.id, node.id]));
  const find = (id: string): string => {
    let root = id;
    while (parent.get(root) !== root) root = parent.get(root)!;
    parent.set(id, root);
    return root;
  };
  for (const edge of pairs.values()) {
    const a = find(edge.fromId);
    const b = find(edge.toId);
    if (a !== b) parent.set(a < b ? b : a, a < b ? a : b);
  }
  const components = new Map<string, LayoutNode[]>();
  for (const node of sorted)
    components.set(find(node.id), [...(components.get(find(node.id)) ?? []), node]);

  type Placed = {
    nodes: LayoutNode[];
    local: Map<string, Point>;
    routes: Map<string, Point[]>;
    used: string[];
    width: number;
    height: number;
  };
  const placed: Placed[] = [];
  for (const members of [...components.values()].sort((a, b) => a[0]!.id.localeCompare(b[0]!.id))) {
    const graph = new dagre.graphlib.Graph({ multigraph: false });
    graph.setGraph({
      rankdir: "LR",
      ranksep: rankSep,
      nodesep: NODE_SEP,
      edgesep: 24,
      marginx: 0,
      marginy: 0,
      acyclicer: "greedy",
      ranker: "network-simplex",
    });
    graph.setDefaultEdgeLabel(() => ({}));
    const ids = new Set(members.map((node) => node.id));
    for (const node of members) graph.setNode(node.id, sizeOf(node.kind));
    const used: string[] = [];
    for (const [key, edge] of pairs) {
      if (!ids.has(edge.fromId)) continue;
      graph.setEdge(edge.fromId, edge.toId, { minlen: 1 });
      used.push(key);
    }
    dagre.layout(graph);
    const local = new Map<string, Point>();
    for (const node of members) {
      const at = graph.node(node.id);
      const { width, height } = sizeOf(node.kind);
      local.set(node.id, { x: at.x - width / 2, y: at.y - height / 2 });
    }
    const routes = new Map<string, Point[]>();
    for (const key of used) {
      const [from, to] = key.split("\0") as [string, string];
      const points = (graph.edge(from, to) as { points?: Point[] }).points;
      if (points?.length)
        routes.set(
          key,
          points.map((point) => ({ x: point.x, y: point.y })),
        );
    }
    const box = layoutBounds(members, local);
    for (const point of local.values()) {
      point.x -= box.x;
      point.y -= box.y;
    }
    for (const points of routes.values())
      for (const point of points) {
        point.x -= box.x;
        point.y -= box.y;
      }
    placed.push({ nodes: members, local, routes, used, width: box.width, height: box.height });
  }

  /** Packs the components (each optionally folded into `bands` stacked bands) into rows. */
  const assemble = (bands: number) => {
    const positions = new Map<string, Point>();
    const routes = new Map<string, Point[]>();
    const rowWidth = bands > 1 ? WRAPPED_ROW_WIDTH : MAX_ROW_WIDTH;
    let x = 0;
    let y = 0;
    let rowHeight = 0;
    let width = 0;
    for (const item of placed) {
      let local = item.local;
      let itemRoutes = item.routes;
      let itemWidth = item.width;
      let itemHeight = item.height;
      if (bands > 1) {
        local = new Map([...item.local].map(([id, point]) => [id, { ...point }]));
        itemRoutes = new Map(
          [...item.routes].map(([key, points]) => [key, points.map((point) => ({ ...point }))]),
        );
        wrapRanks(item.nodes, local, itemRoutes, item.used, bands);
        const box = layoutBounds(item.nodes, local);
        for (const point of local.values()) {
          point.x -= box.x;
          point.y -= box.y;
        }
        for (const points of itemRoutes.values())
          for (const point of points) {
            point.x -= box.x;
            point.y -= box.y;
          }
        itemWidth = box.width;
        itemHeight = box.height;
      }
      if (x > 0 && x + itemWidth > rowWidth) {
        x = 0;
        y += rowHeight + COMPONENT_GAP;
        rowHeight = 0;
      }
      for (const [id, point] of local) positions.set(id, { x: point.x + x, y: point.y + y });
      for (const [key, points] of itemRoutes)
        routes.set(
          key,
          points.map((point) => ({ x: point.x + x, y: point.y + y })),
        );
      x += itemWidth + COMPONENT_GAP;
      width = Math.max(width, x - COMPONENT_GAP);
      rowHeight = Math.max(rowHeight, itemHeight);
    }
    return { positions, routes, width, height: y + rowHeight };
  };
  let result = assemble(1);
  if (targetAspect) {
    // Fold wide chains only when it lets the whole map fit the canvas at a clearly larger zoom.
    const canvasW = targetAspect * 600;
    const zoomOf = (box: { width: number; height: number }) =>
      Math.min(1, canvasW / Math.max(1, box.width), 600 / Math.max(1, box.height));
    let bestZoom = zoomOf(result);
    for (let bands = 2; bands <= MAX_BANDS; bands++) {
      const candidate = assemble(bands);
      const zoom = zoomOf(candidate);
      if (zoom > bestZoom * 1.08) {
        result = candidate;
        bestZoom = zoom;
      }
    }
  }
  const { positions, routes } = result;
  for (const node of sorted) {
    const own = saved.get(node.id);
    if (own) positions.set(node.id, own);
  }
  return { positions, routes };
}

/**
 * Folds a wide left-to-right chain into `bandCount` stacked bands of consecutive ranks so it is
 * canvas-shaped (and therefore fits at a readable zoom). Positions are edited in place.
 * A route that crosses bands is dropped; its label is then anchored beside the source card.
 */
function wrapRanks(
  members: readonly LayoutNode[],
  local: Map<string, Point>,
  routes: Map<string, Point[]>,
  usedKeys: readonly string[],
  bandCount: number,
): void {
  const centreOf = (node: LayoutNode) => {
    const point = local.get(node.id)!;
    return Math.round(point.x + sizeOf(node.kind).width / 2);
  };
  const columns = [...new Set(members.map(centreOf))].sort((a, b) => a - b);
  const bands = Math.min(bandCount, columns.length);
  if (bands < 2) return;
  const perBand = Math.ceil(columns.length / bands);
  const bandOf = new Map<string, number>();
  const groups: LayoutNode[][] = Array.from({ length: bands }, () => []);
  for (const node of members) {
    const band = Math.floor(columns.indexOf(centreOf(node)) / perBand);
    bandOf.set(node.id, band);
    groups[band]!.push(node);
  }
  let top = 0;
  for (const group of groups) {
    if (!group.length) continue;
    const groupBox = layoutBounds(group, local);
    const dx = -groupBox.x;
    const dy = top - groupBox.y;
    for (const node of group) {
      const point = local.get(node.id)!;
      point.x += dx;
      point.y += dy;
    }
    for (const key of usedKeys) {
      const [from, to] = key.split("\0") as [string, string];
      if (bandOf.get(from) !== bandOf.get(to) || bandOf.get(from) !== groups.indexOf(group))
        continue;
      for (const point of routes.get(key) ?? []) {
        point.x += dx;
        point.y += dy;
      }
    }
    top += groupBox.height + COMPONENT_GAP;
  }
  for (const key of usedKeys) {
    const [from, to] = key.split("\0") as [string, string];
    if (bandOf.get(from) !== bandOf.get(to)) routes.delete(key);
  }
}

/** Bounding box of laid-out nodes, used to size the fit and the empty-space checks. */
export function layoutBounds(nodes: readonly LayoutNode[], positions: ReadonlyMap<string, Point>) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const node of nodes) {
    const point = positions.get(node.id);
    if (!point) continue;
    const { width, height } = sizeOf(node.kind);
    minX = Math.min(minX, point.x);
    minY = Math.min(minY, point.y);
    maxX = Math.max(maxX, point.x + width);
    maxY = Math.max(maxY, point.y + height);
  }
  if (minX === Infinity) return { x: 0, y: 0, width: 0, height: 0 };
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

/** sessionStorage key for an owner-dragged card position, per project, scope and entity. */
export function nodeKey(project: string, scope: string, id: string) {
  return `boof:painter:pos:${encodeURIComponent(project)}:${scope}:${id}`;
}

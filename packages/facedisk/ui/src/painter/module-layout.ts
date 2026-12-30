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
/** Overview and module canvases fit at 0.85 or more; a long chain pans instead of shrinking. */
export const MIN_FIT_ZOOM = 0.85;
/** Interior canvases (files) may shrink further so every card stays visible beside the panel. */
export const MIN_INTERIOR_ZOOM = 0.6;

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
    placed.push({ nodes: members, local, routes, width: box.width, height: box.height });
  }

  const positions = new Map<string, Point>();
  const routes = new Map<string, Point[]>();
  let x = 0;
  let y = 0;
  let rowHeight = 0;
  for (const item of placed) {
    if (x > 0 && x + item.width > MAX_ROW_WIDTH) {
      x = 0;
      y += rowHeight + COMPONENT_GAP;
      rowHeight = 0;
    }
    for (const [id, point] of item.local) positions.set(id, { x: point.x + x, y: point.y + y });
    for (const [key, points] of item.routes)
      routes.set(
        key,
        points.map((point) => ({ x: point.x + x, y: point.y + y })),
      );
    x += item.width + COMPONENT_GAP;
    rowHeight = Math.max(rowHeight, item.height);
  }
  for (const node of sorted) {
    const own = saved.get(node.id);
    if (own) positions.set(node.id, own);
  }
  return { positions, routes };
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

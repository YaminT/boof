/**
 * Ordered containment-tree layout (tree-design section 4). Every card has the same fixed size, so
 * the layout never depends on rendered content. Each subtree owns a vertical interval disjoint from
 * its siblings'; a parent sits at the middle of its interval and its children are stacked inside
 * it. Connectors are straight horizontal/vertical segments in the gap after the parent column, so
 * connectors of different parents can never touch, and none can pass through a card.
 */
export const NODE_W = 224;
export const NODE_H = 48;
/** Vertical gap between sibling subtree intervals. */
export const SIBLING_GAP = 16;
/** Horizontal gap between a parent column and its children's column. */
export const COLUMN_GAP = 80;
/** Left edge of column `depth` is `depth * COLUMN_STEP`. */
export const COLUMN_STEP = NODE_W + COLUMN_GAP;
/** The shared bus sits halfway through the gap after the parent. */
export const BUS_OFFSET = COLUMN_GAP / 2;
/** First fit and explicit Fit are clamped to this range and never shrink the whole project. */
export const FIT_MIN_ZOOM = 0.85;
export const FIT_MAX_ZOOM = 1;
export const FIT_PADDING = 24;
/** Deliberate manual zoom range. */
export const MIN_ZOOM = 0.5;
export const MAX_ZOOM = 1.6;

export type Point = { x: number; y: number };
export type Segment = { x1: number; y1: number; x2: number; y2: number };
export type Rect = { x: number; y: number; width: number; height: number };

export type PlacedNode = Rect & { id: string; parentId: string | null; depth: number };

export type Branch = {
  parentId: string;
  /** The shared stem and bus, drawn once for the whole family. */
  trunk: Segment[];
  /** One logical parent-child record per child: the stub from the bus into the child's left port. */
  children: Array<{ childId: string; stub: Segment }>;
};

export type TreeLayout = {
  nodes: Map<string, PlacedNode>;
  /** Node ids in preorder (the keyboard and accessibility order). */
  order: string[];
  branches: Branch[];
  bounds: Rect;
};

const rank: Record<string, number> = { module: 0, group: 1, file: 2 };

/** Code-point comparison (not browser locale). */
export function codePointCompare(a: string, b: string): number {
  const left = Array.from(a);
  const right = Array.from(b);
  const length = Math.min(left.length, right.length);
  for (let i = 0; i < length; i++) {
    const x = left[i]!.codePointAt(0)!;
    const y = right[i]!.codePointAt(0)!;
    if (x !== y) return x < y ? -1 : 1;
  }
  return left.length === right.length ? 0 : left.length < right.length ? -1 : 1;
}

export type Orderable = { id: string; kind: string; label: string; path?: string };

/** Modules, then automatic groups, then files; then NFC-lowercase label (path for files), then id. */
export function compareSiblings(a: Orderable, b: Orderable): number {
  const byKind = (rank[a.kind] ?? 3) - (rank[b.kind] ?? 3);
  if (byKind) return byKind;
  const key = (item: Orderable) =>
    (item.kind === "file" ? (item.path ?? item.label) : item.label).normalize("NFC").toLowerCase();
  return codePointCompare(key(a), key(b)) || codePointCompare(a.id, b.id);
}

/**
 * Two-pass subtree-span layout, O(V). `childrenOf` returns the already ordered display children of
 * a node; a node without an entry is a leaf. Throws on a cycle or a duplicate node.
 */
export function layoutTree(
  rootId: string,
  childrenOf: (id: string) => readonly string[] | undefined,
): TreeLayout {
  const spans = new Map<string, number>();
  const seen = new Set<string>();
  const order: string[] = [];
  const parentOf = new Map<string, string | null>();
  const depthOf = new Map<string, number>();
  const kids = new Map<string, readonly string[]>();
  // Pass 1 (iterative preorder): validate and collect.
  const stack: Array<{ id: string; parent: string | null; depth: number }> = [
    { id: rootId, parent: null, depth: 0 },
  ];
  while (stack.length) {
    const { id, parent, depth } = stack.pop()!;
    if (seen.has(id)) throw new Error(`Tree node ${id} appears twice`);
    seen.add(id);
    order.push(id);
    parentOf.set(id, parent);
    depthOf.set(id, depth);
    const children = childrenOf(id) ?? [];
    kids.set(id, children);
    for (let i = children.length - 1; i >= 0; i--)
      stack.push({ id: children[i]!, parent: id, depth: depth + 1 });
  }
  // Spans bottom-up (reverse preorder visits children before parents).
  for (let i = order.length - 1; i >= 0; i--) {
    const id = order[i]!;
    const children = kids.get(id)!;
    if (!children.length) {
      spans.set(id, NODE_H);
      continue;
    }
    const total =
      children.reduce((sum, child) => sum + spans.get(child)!, 0) +
      SIBLING_GAP * (children.length - 1);
    spans.set(id, Math.max(NODE_H, total));
  }
  // Pass 2: intervals top-down.
  const top = new Map<string, number>([[rootId, 0]]);
  const nodes = new Map<string, PlacedNode>();
  const branches: Branch[] = [];
  for (const id of order) {
    const start = top.get(id)!;
    const span = spans.get(id)!;
    const depth = depthOf.get(id)!;
    const centerY = start + span / 2;
    nodes.set(id, {
      id,
      parentId: parentOf.get(id)!,
      depth,
      x: depth * COLUMN_STEP,
      y: centerY - NODE_H / 2,
      width: NODE_W,
      height: NODE_H,
    });
    const children = kids.get(id)!;
    if (!children.length) continue;
    const total =
      children.reduce((sum, child) => sum + spans.get(child)!, 0) +
      SIBLING_GAP * (children.length - 1);
    let cursor = start + (span - total) / 2;
    for (const child of children) {
      top.set(child, cursor);
      cursor += spans.get(child)! + SIBLING_GAP;
    }
  }
  for (const id of order) {
    const children = kids.get(id)!;
    if (!children.length) continue;
    const parent = nodes.get(id)!;
    const py = parent.y + NODE_H / 2;
    const px = parent.x + NODE_W;
    const bus = px + BUS_OFFSET;
    const ys = children.map((child) => nodes.get(child)!.y + NODE_H / 2);
    const low = Math.min(py, ...ys);
    const high = Math.max(py, ...ys);
    const trunk: Segment[] = [{ x1: px, y1: py, x2: bus, y2: py }];
    if (high > low) trunk.push({ x1: bus, y1: low, x2: bus, y2: high });
    branches.push({
      parentId: id,
      trunk,
      children: children.map((childId, index) => ({
        childId,
        stub: { x1: bus, y1: ys[index]!, x2: nodes.get(childId)!.x, y2: ys[index]! },
      })),
    });
  }
  return { nodes, order, branches, bounds: layoutBounds(nodes) };
}

export function layoutBounds(nodes: ReadonlyMap<string, Rect>): Rect {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const rect of nodes.values()) {
    minX = Math.min(minX, rect.x);
    minY = Math.min(minY, rect.y);
    maxX = Math.max(maxX, rect.x + rect.width);
    maxY = Math.max(maxY, rect.y + rect.height);
  }
  if (!Number.isFinite(minX)) return { x: 0, y: 0, width: 0, height: 0 };
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

/** Every segment of every branch, trunk first. */
export function branchSegments(branch: Branch): Segment[] {
  return [...branch.trunk, ...branch.children.map((child) => child.stub)];
}

/** SVG path made of straight `M/L` commands only. */
export function segmentsPath(segments: readonly Segment[]): string {
  return segments.map((s) => `M ${s.x1} ${s.y1} L ${s.x2} ${s.y2}`).join(" ");
}

/**
 * First fit / explicit Fit: zoom clamped to 0.85-1.0 with 24 px padding. The tree may extend past
 * the viewport; the whole repository is never shrunk to fit. The top-left of the content is
 * anchored at the padding, vertically centred when the tree is shorter than the viewport.
 */
export function fitViewport(
  bounds: Rect,
  viewport: { width: number; height: number },
): { x: number; y: number; zoom: number } {
  const wanted = Math.min(
    (viewport.width - 2 * FIT_PADDING) / Math.max(1, bounds.width),
    (viewport.height - 2 * FIT_PADDING) / Math.max(1, bounds.height),
  );
  const zoom = Math.min(FIT_MAX_ZOOM, Math.max(FIT_MIN_ZOOM, wanted));
  const x = FIT_PADDING - bounds.x * zoom;
  const free = viewport.height - bounds.height * zoom;
  const y = free > 2 * FIT_PADDING ? free / 2 - bounds.y * zoom : FIT_PADDING - bounds.y * zoom;
  return { x, y, zoom };
}

/** Viewport translation that keeps a node at the same screen position after relayout. */
export function compensate(
  viewport: { x: number; y: number; zoom: number },
  before: Point,
  after: Point,
): { x: number; y: number; zoom: number } {
  return {
    zoom: viewport.zoom,
    x: viewport.x + (before.x - after.x) * viewport.zoom,
    y: viewport.y + (before.y - after.y) * viewport.zoom,
  };
}

/** Session-storage key for a saved tree expansion (old `boof:painter:pos:*` keys are ignored). */
export function treeKey(project: string, root: string) {
  return `boof:painter:tree:${project}:${root}`;
}

// --- geometry oracle helpers (also used by the tests) ---

const EPS = 0.5;
export const isAxisAligned = (s: Segment) =>
  Math.abs(s.x1 - s.x2) <= EPS || Math.abs(s.y1 - s.y2) <= EPS;

const norm = (s: Segment): Segment => ({
  x1: Math.min(s.x1, s.x2),
  y1: Math.min(s.y1, s.y2),
  x2: Math.max(s.x1, s.x2),
  y2: Math.max(s.y1, s.y2),
});

/** Segments (axis-aligned) share at least one point, including endpoint touches and overlaps. */
export function segmentsTouch(a: Segment, b: Segment): boolean {
  const p = norm(a);
  const q = norm(b);
  return p.x1 <= q.x2 + EPS && q.x1 <= p.x2 + EPS && p.y1 <= q.y2 + EPS && q.y1 <= p.y2 + EPS;
}

/** The segment enters the rectangle's interior (a border port touch from outside is allowed). */
export function segmentEntersRect(s: Segment, r: Rect): boolean {
  const q = norm(s);
  return (
    q.x2 > r.x + EPS &&
    q.x1 < r.x + r.width - EPS &&
    q.y2 > r.y + EPS &&
    q.y1 < r.y + r.height - EPS
  );
}

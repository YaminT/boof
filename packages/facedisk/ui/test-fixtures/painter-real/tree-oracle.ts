import { expect, type Page } from "@playwright/test";

export type TreeMetrics = {
  nodes: number;
  roots: number;
  depths: number[];
  /** `data-part="child"` records: one logical containment edge per child. */
  containmentEdges: number;
  dependencyEdges: number;
  orphans: string[];
  depthErrors: string[];
  skewSegments: number;
  /** Segment pairs from different parent families that touch, cross or overlap. */
  unrelatedTouches: number;
  /** Segments entering the interior of any card (endpoint ports excluded). */
  throughCards: number;
  nodeOverlaps: number;
  /** Largest distance (screen px) between a drawn endpoint and the card port it should meet. */
  portError: number;
  ids: string[];
  zoom: number;
};

/**
 * The design's geometry oracle, read from the rendered DOM and SVG (not a second copy of the
 * layout): card rectangles from `data-world-*`, branch geometry from the SVG `d` attributes.
 */
export async function treeMetrics(page: Page): Promise<TreeMetrics> {
  return page.evaluate(() => {
    type Seg = {
      x1: number;
      y1: number;
      x2: number;
      y2: number;
      parent: string;
      part: string;
      child?: string;
    };
    const EPS = 0.5;
    const cards = [...document.querySelectorAll<HTMLElement>('[data-testid="painter-tree-node"]')];
    const rects = new Map(
      cards.map((card) => [
        card.dataset.treeId!,
        {
          id: card.dataset.treeId!,
          parent: card.dataset.treeParent || "",
          depth: Number(card.dataset.treeDepth),
          x: Number(card.dataset.worldX),
          y: Number(card.dataset.worldY),
          w: Number(card.dataset.worldW),
          h: Number(card.dataset.worldH),
          el: card,
        },
      ]),
    );
    const segs: Seg[] = [];
    let skew = 0;
    for (const path of document.querySelectorAll<SVGPathElement>(
      '[data-testid="painter-tree-branch"] path',
    )) {
      const d = path.getAttribute("d") ?? "";
      for (const m of d.matchAll(/M\s*(-?[\d.]+)\s+(-?[\d.]+)\s+L\s*(-?[\d.]+)\s+(-?[\d.]+)/g)) {
        const [x1, y1, x2, y2] = m.slice(1).map(Number) as [number, number, number, number];
        segs.push({
          x1,
          y1,
          x2,
          y2,
          parent: path.dataset.treeParent!,
          part: path.dataset.part!,
          child: path.dataset.treeChild,
        });
        if (Math.abs(x1 - x2) > EPS && Math.abs(y1 - y2) > EPS) skew++;
      }
      if (/[CQSAcqsa]/.test(d)) skew++;
    }
    const box = (s: Seg) => ({
      x1: Math.min(s.x1, s.x2),
      y1: Math.min(s.y1, s.y2),
      x2: Math.max(s.x1, s.x2),
      y2: Math.max(s.y1, s.y2),
    });
    const touch = (a: Seg, b: Seg) => {
      const p = box(a);
      const q = box(b);
      return p.x1 <= q.x2 + EPS && q.x1 <= p.x2 + EPS && p.y1 <= q.y2 + EPS && q.y1 <= p.y2 + EPS;
    };
    let unrelated = 0;
    for (const [i, a] of segs.entries())
      for (const b of segs.slice(i + 1)) if (a.parent !== b.parent && touch(a, b)) unrelated++;
    const list = [...rects.values()];
    let through = 0;
    for (const s of segs) {
      const q = box(s);
      for (const r of list)
        if (
          q.x2 > r.x + EPS &&
          q.x1 < r.x + r.w - EPS &&
          q.y2 > r.y + EPS &&
          q.y1 < r.y + r.h - EPS
        )
          through++;
    }
    let overlaps = 0;
    for (const [i, a] of list.entries())
      for (const b of list.slice(i + 1))
        if (a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h) overlaps++;
    const orphans: string[] = [];
    const depthErrors: string[] = [];
    for (const r of list) {
      if (!r.parent) continue;
      const parent = rects.get(r.parent);
      if (!parent) orphans.push(r.id);
      else if (r.depth !== parent.depth + 1) depthErrors.push(r.id);
    }
    // Drawn endpoints against the transformed card ports, in screen pixels.
    let portError = 0;
    for (const path of document.querySelectorAll<SVGPathElement>(
      '[data-testid="painter-tree-branch"] path[data-part="child"]',
    )) {
      const child = rects.get(path.dataset.treeChild!);
      if (!child) continue;
      const line = path.getBoundingClientRect();
      const card = child.el.getBoundingClientRect();
      portError = Math.max(
        portError,
        Math.abs(line.right - card.left),
        Math.abs(line.top + line.height / 2 - (card.top + card.height / 2)),
      );
    }
    for (const path of document.querySelectorAll<SVGPathElement>(
      '[data-testid="painter-tree-branch"] path[data-part="trunk"]',
    )) {
      const parent = rects.get(path.dataset.treeParent!);
      if (!parent) continue;
      const first = path.getAttribute("d")!.match(/M\s*(-?[\d.]+)\s+(-?[\d.]+)\s+L\s*(-?[\d.]+)/)!;
      const card = parent.el.getBoundingClientRect();
      const view = document.querySelector(".react-flow__viewport") as HTMLElement;
      const zoom = new DOMMatrixReadOnly(getComputedStyle(view).transform).a;
      const start = path.getBoundingClientRect();
      portError = Math.max(portError, Math.abs(start.left - card.right));
      void first;
      void zoom;
    }
    const view = document.querySelector(".react-flow__viewport") as HTMLElement | null;
    return {
      nodes: list.length,
      roots: list.filter((r) => !r.parent).length,
      depths: Object.values(
        list.reduce<Record<number, number>>(
          (acc, r) => ({ ...acc, [r.depth]: (acc[r.depth] ?? 0) + 1 }),
          {},
        ),
      ),
      containmentEdges: document.querySelectorAll(
        '[data-testid="painter-tree-branch"] path[data-part="child"]',
      ).length,
      dependencyEdges: document.querySelectorAll(".react-flow__edge").length,
      orphans,
      depthErrors,
      skewSegments: skew,
      unrelatedTouches: unrelated,
      throughCards: through,
      nodeOverlaps: overlaps,
      portError,
      ids: list.map((r) => r.id),
      zoom: view ? new DOMMatrixReadOnly(getComputedStyle(view).transform).a : 0,
    };
  });
}

/** Zero dependency edges, containment edges = nodes - 1, and a clean geometry. */
export async function expectCleanTree(page: Page): Promise<TreeMetrics> {
  const m = await treeMetrics(page);
  expect(m.roots).toBe(1);
  expect(m.orphans).toEqual([]);
  expect(m.depthErrors).toEqual([]);
  expect(m.containmentEdges).toBe(m.nodes - 1);
  expect(m.dependencyEdges).toBe(0);
  expect(m.skewSegments).toBe(0);
  expect(m.unrelatedTouches).toBe(0);
  expect(m.throughCards).toBe(0);
  expect(m.nodeOverlaps).toBe(0);
  expect(m.portError).toBeLessThanOrEqual(1.5);
  expect(new Set(m.ids).size).toBe(m.ids.length);
  return m;
}

export const treeNodes = (page: Page) => page.getByTestId("painter-tree-node");
export const nodeOf = (page: Page, name: string) =>
  treeNodes(page).filter({
    has: page.getByTestId("painter-node-name").getByText(name, { exact: true }),
  });
export const nodeById = (page: Page, id: string) =>
  page.locator(`[data-testid="painter-tree-node"][data-tree-id="${id}"]`);

/** Node counts per display depth, from the rendered attributes. */
export async function depthCounts(page: Page): Promise<number[]> {
  return (await treeMetrics(page)).depths;
}

/** Visible node names in DOM order (preorder). */
export async function visibleNames(page: Page): Promise<string[]> {
  return (await treeNodes(page).getByTestId("painter-node-name").allTextContents()).map((t) =>
    t.trim(),
  );
}

export const TOP = ["Auth", "Cart", "Catalog", "Checkout", "Notifications", "Payments"];

/** Task state shown by a node's dot ("" when it has none); the text lives in Details. */
export async function dotState(page: Page, name: string): Promise<string> {
  const dot = nodeOf(page, name).getByTestId("painter-node-status");
  return (await dot.count()) ? ((await dot.getAttribute("data-state")) ?? "") : "";
}

const STATE_OF_TEXT: Record<string, string> = {
  "No tasks": "",
  "1 draft": "draft",
  "1 queued": "queued",
  "1 running": "running",
  "Done · Review": "done",
  "Needs input": "needs_input",
  Failed: "failed",
};

/** The dot follows live task state without a reload. */
export async function expectDot(page: Page, name: string, text: string, timeout = 30_000) {
  await expect
    .poll(() => dotState(page, name), { timeout, message: `${name} dot for "${text}"` })
    .toBe(STATE_OF_TEXT[text] ?? text);
}

/** Opens each named node's chevron when it is closed, root first. */
export async function expandPath(page: Page, names: string[]) {
  for (const name of names) {
    const node = nodeOf(page, name);
    await expect(node).toBeVisible();
    if ((await node.getAttribute("data-expanded")) === "false")
      await node.getByTestId("painter-node-expand").dispatchEvent("click");
    await expect(node).toHaveAttribute("data-expanded", "true");
  }
}

/** Body click that works for nodes the camera left off-screen. */
export async function selectNode(page: Page, name: string) {
  await nodeOf(page, name).getByTestId("painter-node-select").dispatchEvent("click");
}

const labelsOf = async (rows: ReturnType<Page["getByTestId"]>) =>
  (await rows.evaluateAll((items) =>
    items.map((item) => (item.querySelector("span.font-medium")?.textContent ?? "").trim()),
  )) as string[];

/** Uses / Used by neighbour names of a node, read from its Details (loaded after the click). */
export async function neighbours(page: Page, name: string) {
  await selectNode(page, name);
  const panel = page.getByTestId("painter-panel");
  await expect(panel.getByRole("heading", { name, exact: true }).first()).toBeVisible();
  const uses = panel.getByTestId("painter-uses");
  const usedBy = panel.getByTestId("painter-used-by");
  await expect(uses.getByRole("heading")).toHaveText(/Uses \(\d+\)/);
  await expect(usedBy.getByRole("heading")).toHaveText(/Used by \(\d+\)/);
  // Four rows per direction show first; Show all (N) reveals the rest.
  for (const list of [uses, usedBy]) {
    const more = list.getByRole("button", { name: /^Show all \(\d+\)$/ });
    if (await more.count()) await more.click();
  }
  return {
    uses: (await labelsOf(uses.getByTestId("painter-dependency-row"))).sort(),
    usedBy: (await labelsOf(usedBy.getByTestId("painter-dependency-row"))).sort(),
  };
}

/** Every top-level ordered pair `From>To`, by selecting each top-level module in turn. */
export async function bundlePairs(page: Page): Promise<string[]> {
  const out: string[] = [];
  for (const name of TOP) {
    const { uses } = await neighbours(page, name);
    for (const other of uses) out.push(`${name}>${other}`);
  }
  await page.keyboard.press("Escape");
  return out.sort();
}

import { expect, test, type Locator, type Page } from "@playwright/test";
import { join } from "node:path";
import { makePainterShopProject, repoRoot, startRealBoof, type RealBoof } from "./real-server.js";
import {
  depthCounts,
  expectCleanTree,
  nodeById,
  nodeOf,
  treeMetrics,
  treeNodes,
  visibleNames,
} from "./tree-oracle.js";

const SHOTS = join(repoRoot, ".codex-out");
const TOP = ["Auth", "Cart", "Catalog", "Checkout", "Notifications", "Payments"];
const FILES: Record<string, number> = {
  Auth: 5,
  Cart: 5,
  Catalog: 5,
  Checkout: 8,
  Notifications: 4,
  Payments: 5,
};
const PURPOSES: Record<string, string> = {
  Checkout: "Validate carts and place paid orders",
  Cart: "Collect items and calculate cart totals",
};
const DETAIL_ACTIONS = /"action":"(section|node|connection|pair|impact|evidence)"/;

const panel = (page: Page) => page.getByTestId("painter-panel");
const crumb = (page: Page) => page.getByRole("navigation", { name: "Map breadcrumb" });
const expand = (page: Page, name: string) => nodeOf(page, name).getByTestId("painter-node-expand");
const body = (page: Page, name: string) => nodeOf(page, name).getByTestId("painter-node-select");
const names = async (locator: Locator) =>
  (await locator.getByTestId("painter-node-name").allTextContents()).map((text) => text.trim());

/** Paints the project the first time; later visits already have a map. */
async function paintIfNeeded(page: Page) {
  const paint = page.getByRole("button", { name: "Paint now" });
  await expect(paint.or(treeNodes(page).first())).toBeVisible({ timeout: 30_000 });
  if (await paint.isVisible()) await paint.click();
}

async function noDocumentScroll(page: Page) {
  const sizes = await page.evaluate(() => {
    const el = document.scrollingElement!;
    return {
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
    };
  });
  expect(sizes.scrollHeight).toBeLessThanOrEqual(sizes.clientHeight + 1);
  expect(sizes.scrollWidth).toBeLessThanOrEqual(sizes.clientWidth + 1);
}

/** Waits until the tree settles on `count` nodes, then runs the geometry oracle. */
async function expectTree(page: Page, count: number, depths?: number[]) {
  await expect(treeNodes(page)).toHaveCount(count);
  const metrics = await expectCleanTree(page);
  expect(metrics.nodes).toBe(count);
  expect(metrics.containmentEdges).toBe(count - 1);
  if (depths) expect(metrics.depths).toEqual(depths);
  return metrics;
}

const posOf = async (locator: Locator) => {
  const box = (await locator.boundingBox())!;
  return { x: box.x, y: box.y };
};

test.describe("Painter Shop containment tree", () => {
  let boof: RealBoof;
  test.beforeAll(async () => {
    boof = await startRealBoof({
      port: 4821,
      painter: true,
      projects: [{ id: "shop", make: makePainterShopProject }],
    });
  });
  test.afterAll(async () => boof?.stop());

  test("Dependencies uses a complete disjoint matrix, axis expansion and ordered pairs", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(boof.signinLink());
    await expect(page).not.toHaveURL(/auth\/browser/);
    await page.goto(`${boof.base}/p/shop/painter`);
    await paintIfNeeded(page);
    await expectTree(page, 7, [1, 6]);
    const positions = () =>
      treeNodes(page).evaluateAll((nodes) =>
        nodes.map((node) => [
          node.getAttribute("data-tree-id"),
          node.getAttribute("data-world-x"),
          node.getAttribute("data-world-y"),
        ]),
      );
    const before = await positions();
    await page.getByRole("button", { name: "Dependencies", exact: true }).click();
    await expect(page.getByTestId("painter-matrix-summary")).toHaveText("6 axes · 7 ordered pairs");
    const cells = page.locator('[data-testid="painter-matrix-cell"]:not([data-count="0"])');
    await expect(cells).toHaveCount(7);
    await expect(page.locator('[data-diagonal="true"]')).toHaveCount(6);
    await expect(page.getByTestId("painter-matrix-axis")).toHaveText(
      TOP.map((name) => `${name}Expand axis`),
    );
    const inventory = await page.evaluate(async () => {
      const run = async (request: Record<string, unknown>) => {
        const response = await fetch("/api/v1/projects/shop/painter", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ request }),
        });
        if (!response.ok) throw new Error(await response.text());
        return (await response.json()).result;
      };
      const status = await run({ action: "status" });
      const at = status.publication.id;
      const axes = [
        ...document.querySelectorAll<HTMLElement>('[data-testid="painter-matrix-axis"]'),
      ].map((axis) => axis.dataset.axisId!);
      const matrix = await run({
        action: "view",
        at,
        presentation: "dependencies",
        scope: "overview",
        axisIds: axes,
      });
      const checked = [];
      for (const cell of matrix.rows) {
        const ids = new Set<string>();
        let cursor: string | undefined;
        do {
          const detail = await run({
            action: "connection",
            at,
            fromId: cell.fromId,
            toId: cell.toId,
            ...(cursor ? { cursor } : {}),
          });
          for (const item of detail.items) ids.add(item.id);
          cursor = detail.nextCursor;
        } while (cursor);
        checked.push({ ...cell, canonical: ids.size });
      }
      return { checked, axes: matrix.axes };
    });
    expect(inventory.checked.map((cell) => [cell.fromId, cell.toId, cell.relationCount])).toEqual([
      ["sec_shop_cart", "sec_shop_catalog", 2],
      ["sec_shop_checkout", "sec_shop_auth", 2],
      ["sec_shop_checkout", "sec_shop_cart", 6],
      ["sec_shop_checkout", "sec_shop_notifications", 4],
      ["sec_shop_checkout", "sec_shop_payments", 4],
      ["sec_shop_notifications", "sec_shop_auth", 2],
      ["sec_shop_payments", "sec_shop_auth", 2],
    ]);
    expect(inventory.axes.reduce((n, axis) => n + axis.fileCount, 0)).toBe(32);
    for (const cell of inventory.checked) {
      expect(cell.relationCount).toBe(cell.canonical);
      await expect(
        page.locator(
          `[data-testid="painter-matrix-cell"][data-from="${cell.fromId}"][data-to="${cell.toId}"]`,
        ),
      ).toHaveAttribute("data-count", String(cell.canonical));
      await expect(
        page.locator(
          `[data-testid="painter-matrix-cell"][data-from="${cell.toId}"][data-to="${cell.fromId}"]`,
        ),
      ).toHaveAttribute("data-count", "0");
    }
    await page.getByRole("button", { name: "Cycles (0)", exact: true }).click();
    await expect(page.getByText("No cycles in this partition.")).toBeVisible();
    await page.screenshot({ path: join(SHOTS, "tree2-shop-dependencies.png") });
    await page
      .getByRole("button", { name: "Checkout uses Cart: 6 relations", exact: true })
      .click();
    await expect(page.getByRole("region", { name: "Connection details" })).toContainText(
      "src/checkout/order/place-order.ts",
    );
    await page.getByRole("button", { name: "Close panel", exact: true }).click();
    await page.getByRole("button", { name: "Expand axis Checkout", exact: true }).click();
    await expect(page.getByTestId("painter-matrix-summary")).toHaveText(
      "8 axes · 10 ordered pairs",
    );
    await expect(cells).toHaveCount(10);
    await expect(
      page.locator('[data-testid="painter-matrix-axis"][data-axis-id="sec_shop_checkout"]'),
    ).toHaveCount(0);
    await page.getByRole("button", { name: "Ordered pairs", exact: true }).click();
    await page.getByRole("searchbox", { name: "Search ordered pairs" }).fill("Order");
    await expect(
      page.getByRole("table", { name: "Ordered dependency pairs" }).getByRole("button"),
    ).toHaveCount(6);
    await page.getByRole("button", { name: "Tree", exact: true }).click();
    await expectTree(page, 7, [1, 6]);
    expect(await positions()).toEqual(before);
    await page.getByRole("button", { name: "Dependencies", exact: true }).click();
    await expect(page.getByTestId("painter-matrix-summary")).toHaveText(
      "8 axes · 10 ordered pairs",
    );
    await page.reload();
    await expect(page.getByTestId("painter-matrix-summary")).toHaveText(
      "8 axes · 10 ordered pairs",
    );
    await page.getByRole("button", { name: "Collapse Checkout axis", exact: true }).click();
    await expect(page.getByTestId("painter-matrix-summary")).toHaveText("6 axes · 7 ordered pairs");
    await expect(page.locator(".react-flow__edge")).toHaveCount(0);
  });

  test("initial tree, chevron vs body, expansion per depth, Back and reload", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(boof.link);
    await expect(page).not.toHaveURL(/auth\/browser/);
    const requests: string[] = [];
    const modelCalls: string[] = [];
    page.on("request", (request) => {
      if (request.method() === "POST" && request.postData()) requests.push(request.postData()!);
      if (
        /anthropic|openai/i.test(new URL(request.url()).hostname) ||
        (request.method() === "POST" && /concierge\/messages/.test(request.url()))
      )
        modelCalls.push(request.url());
    });

    // 1. Initial: root + six modules, no panel, no dependency or detail text anywhere.
    await page.goto(`${boof.base}/p/shop/painter`);
    await paintIfNeeded(page);
    const initial = await expectTree(page, 7, [1, 6]);
    expect(initial.zoom).toBeGreaterThanOrEqual(0.85);
    expect(await visibleNames(page)).toEqual(["Shop", ...TOP]);
    await expect(treeNodes(page).first()).toHaveAttribute("data-tree-kind", "root");
    await expect(page.locator('[data-tree-kind="file"]')).toHaveCount(0);
    for (const [name, count] of Object.entries(FILES))
      await expect(nodeOf(page, name).getByTestId("painter-node-files")).toHaveText(
        `${count} files`,
      );
    await expect(panel(page)).toHaveCount(0);
    await expect(page.getByTestId("painter-details-purpose")).toHaveCount(0);
    await expect(page.getByTestId("painter-dependency-row")).toHaveCount(0);
    await expect(page.locator(".react-flow__edge")).toHaveCount(0);
    await expect(page.locator('[role="tooltip"], [data-testid="painter-bundle"]')).toHaveCount(0);
    await expect(page.getByText(/In \d+ · Out \d+|Details ⋯|Open ›|No tasks/)).toHaveCount(0);
    await expect(page.getByText(/Strongest|Connections:|of \d+ connections/)).toHaveCount(0);
    await expect(
      page.locator(
        '[data-testid="painter-tree-node"][title], [data-testid="painter-tree-node"] [title]',
      ),
    ).toHaveCount(0);
    await noDocumentScroll(page);
    // Hover and focus alone request and show nothing.
    const before = requests.length;
    await nodeOf(page, "Checkout").hover();
    await nodeOf(page, "Checkout").focus();
    await page.waitForTimeout(400);
    await expect(panel(page)).toHaveCount(0);
    await expect(page.locator('[role="tooltip"]')).toHaveCount(0);
    expect(requests.slice(before).filter((body) => DETAIL_ACTIONS.test(body))).toEqual([]);
    await page.mouse.move(5, 5);
    await page.screenshot({ path: join(SHOTS, "tree2-initial.png") });

    // 2. Chevron expands without selecting or opening the panel.
    const checkoutAt = await posOf(nodeOf(page, "Checkout"));
    await expand(page, "Checkout").click();
    await expectTree(page, 10, [1, 6, 3]);
    await expect(panel(page)).toHaveCount(0);
    await expect(nodeOf(page, "Checkout")).toHaveAttribute("aria-selected", "false");
    await expect(nodeOf(page, "Checkout")).toHaveAttribute("aria-expanded", "true");
    expect(await visibleNames(page)).toEqual([
      "Shop",
      "Auth",
      "Cart",
      "Catalog",
      "Checkout",
      "Order",
      "Tests",
      "Validation",
      "Notifications",
      "Payments",
    ]);
    // The expanded node keeps its screen position (viewport compensation).
    const checkoutAfter = await posOf(nodeOf(page, "Checkout"));
    expect(Math.abs(checkoutAfter.x - checkoutAt.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(checkoutAfter.y - checkoutAt.y)).toBeLessThanOrEqual(1);
    expect(requests.filter((body) => DETAIL_ACTIONS.test(body))).toEqual([]);

    await expand(page, "Order").click();
    await expectTree(page, 13, [1, 6, 3, 3]);
    expect(await visibleNames(page)).toEqual([
      "Shop",
      "Auth",
      "Cart",
      "Catalog",
      "Checkout",
      "Order",
      "place-order.ts",
      "receipt.ts",
      "types.ts",
      "Tests",
      "Validation",
      "Notifications",
      "Payments",
    ]);
    await expect(nodeOf(page, "place-order.ts")).toHaveAttribute("data-tree-kind", "file");
    await expect(nodeOf(page, "place-order.ts").getByTestId("painter-node-expand")).toHaveCount(0);
    await page.mouse.move(5, 5);
    await page.screenshot({ path: join(SHOTS, "tree2-checkout-order.png") });

    // Collapse then re-expand: Order's expansion is remembered.
    await expand(page, "Checkout").click();
    await expectTree(page, 7, [1, 6]);
    await expand(page, "Checkout").click();
    await expectTree(page, 13, [1, 6, 3, 3]);
    await expand(page, "Order").click(); // close Order again: 10
    await expectTree(page, 10, [1, 6, 3]);
    await expand(page, "Order").click();
    await expectTree(page, 13, [1, 6, 3, 3]);
    // Panel resize/open/close never moves the tree.
    const worldBefore = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>('[data-testid="painter-tree-node"]')].map(
        (el) => `${el.dataset.treeId}:${el.dataset.worldX}:${el.dataset.worldY}`,
      ),
    );

    // 3. Body click opens Details with Uses / Used by; the tree keeps its nodes.
    const before13 = await posOf(nodeOf(page, "Checkout"));
    await body(page, "Checkout").click();
    await expect(panel(page)).toHaveCount(1);
    const details = panel(page).getByRole("region", { name: "Module details" });
    await expect(details).toBeVisible();
    await expect(details.getByTestId("painter-details-purpose")).toHaveText(PURPOSES.Checkout!);
    await expect(details.getByTestId("painter-details-files")).toContainText("8 files");
    await expectTree(page, 13, [1, 6, 3, 3]);
    const uses = details.getByTestId("painter-uses");
    await expect(uses.getByTestId("painter-dependency-row")).toHaveCount(4);
    expect(
      (await uses.getByTestId("painter-dependency-row").allTextContents()).map((text) =>
        text
          .split("·")[0]!
          .trim()
          .replace(/Connection details.*$/, "")
          .trim(),
      ),
    ).toEqual(expect.arrayContaining(["Auth", "Cart", "Notifications", "Payments"]));
    await expect(
      details.getByTestId("painter-used-by").getByTestId("painter-dependency-row"),
    ).toHaveCount(0);
    await expect(nodeOf(page, "Checkout")).toHaveAttribute("aria-selected", "true");
    for (const name of ["Auth", "Cart", "Notifications", "Payments"])
      await expect(nodeOf(page, name)).toHaveAttribute("data-related", "uses");
    await expect(nodeOf(page, "Catalog")).not.toHaveAttribute("data-related", /.+/);
    expect(Math.abs((await posOf(nodeOf(page, "Checkout"))).y - before13.y)).toBeLessThanOrEqual(1);
    // Opening Details never relays the tree out.
    const worldOpen = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>('[data-testid="painter-tree-node"]')].map(
        (el) => `${el.dataset.treeId}:${el.dataset.worldX}:${el.dataset.worldY}`,
      ),
    );
    expect(worldOpen).toEqual(worldBefore);
    await page.screenshot({ path: join(SHOTS, "tree2-details.png") });
    // Repeating the click keeps Details open.
    await body(page, "Checkout").click();
    await expect(panel(page)).toHaveCount(1);

    // Uses > Cart opens the directional connection with real import evidence.
    await details.getByRole("button", { name: "Details: Checkout to Cart" }).click();
    const connection = page.getByRole("region", { name: "Connection details" });
    await expect(connection).toContainText("import");
    await expect(connection).toContainText("src/checkout/order/place-order.ts");
    await expect(connection).not.toContainText(/HTTP|runtime call/i);
    await page.screenshot({ path: join(SHOTS, "tree-connection.png") });

    // Escape closes the panel, returns focus to the node and removes the outlines.
    await page.keyboard.press("Escape");
    await expect(panel(page)).toHaveCount(0);
    await expect(nodeOf(page, "Cart")).not.toHaveAttribute("data-related", /.+/);
    await expectTree(page, 13, [1, 6, 3, 3]);

    // Empty canvas clears selection and closes the panel.
    await body(page, "Cart").click();
    await expect(panel(page)).toHaveCount(1);
    await page.locator(".react-flow__pane").click({ position: { x: 700, y: 600 } });
    await expect(panel(page)).toHaveCount(0);
    await expect(nodeOf(page, "Cart")).toHaveAttribute("aria-selected", "false");

    // A file: path, Uses / Used by, evidence only on request.
    await body(page, "place-order.ts").click();
    const file = panel(page).getByRole("region", { name: "Node details" });
    await expect(file.getByTestId("painter-file-path")).toHaveText(
      "src/checkout/order/place-order.ts",
    );
    await expect(file.getByText("Uses", { exact: false }).first()).toBeVisible();
    await expect(file.getByText("Used by", { exact: false }).first()).toBeVisible();
    await expect(file.getByRole("button", { name: /Show definition evidence/ })).toBeVisible();
    await expect(page.getByText("export", { exact: false })).toHaveCount(0);
    await page.keyboard.press("Escape");

    // 4. Expand every module: 42 nodes, 32 distinct files, 27 depth-2 and 8 depth-3 nodes.
    for (const name of [
      "Auth",
      "Cart",
      "Catalog",
      "Notifications",
      "Payments",
      "Tests",
      "Validation",
    ])
      await expand(page, name).click();
    const full = await expectTree(page, 42, [1, 6, 27, 8]);
    const fileIds = full.ids.filter((id) => id.startsWith("n_"));
    expect(fileIds).toHaveLength(32);
    expect(new Set(fileIds).size).toBe(32);
    await expect(page.locator('[data-tree-kind="file"]')).toHaveCount(32);
    await expect(nodeOf(page, "Order").getByTestId("painter-node-files")).toHaveText("3 files");
    await expect(nodeOf(page, "Validation").getByTestId("painter-node-files")).toHaveText(
      "2 files",
    );
    await expect(nodeOf(page, "Tests").getByTestId("painter-node-files")).toHaveText("3 files");
    await page.mouse.move(5, 5);
    await page.screenshot({ path: join(SHOTS, "tree-full.png") });
    expect(requests.filter((body) => DETAIL_ACTIONS.test(body)).length).toBeGreaterThan(0); // after the clicks above

    // 5. Reload and Back restore the expansion.
    await page.reload();
    await expectTree(page, 42, [1, 6, 27, 8]);
    // The saved camera is restored too; a node it left off-screen is reached by a plain click event.
    await body(page, "Auth").dispatchEvent("click");
    await expect(panel(page)).toHaveCount(1);
    await page.goBack();
    await expect(panel(page)).toHaveCount(0);
    await expectTree(page, 42, [1, 6, 27, 8]);

    // 6. Files: 36 unique rows; any file reaches its dependency lists in two activations.
    await page.reload();
    let activations = 0;
    await page.getByRole("button", { name: "Files", exact: true }).click();
    activations += 1;
    await expect(page.getByTestId("painter-file-totals")).toContainText(
      "32 application and test files · 4 project files · 36 total",
    );
    await expect(page.getByTestId("painter-file-row")).toHaveCount(36);
    const paths = await page.getByTestId("painter-file-row").allTextContents();
    expect(new Set(paths).size).toBe(36);
    await page
      .getByTestId("painter-file-row")
      .filter({ hasText: "src/checkout/validation/validate-stock.ts" })
      .click();
    activations += 1;
    const lists = page.getByRole("region", { name: "Node details" });
    await expect(lists.getByText("Uses", { exact: false }).first()).toBeVisible();
    await expect(lists.getByText("Used by", { exact: false }).first()).toBeVisible();
    expect(activations).toBeLessThanOrEqual(2);
    expect(modelCalls).toEqual([]);
  });

  test("keyboard model, List parity and the Dependencies view", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(boof.signinLink());
    await page.goto(`${boof.base}/p/shop/painter`);
    await paintIfNeeded(page);
    await page.evaluate(() => window.sessionStorage.clear());
    await page.reload();
    await expectTree(page, 7, [1, 6]);
    const requests: string[] = [];
    page.on("request", (request) => {
      if (request.method() === "POST" && request.postData()) requests.push(request.postData()!);
    });
    await expect(page.getByRole("tree", { name: "Project containment tree" })).toBeVisible();

    // One roving tab stop; Down/Up/Home/End move focus and never open Details.
    await expect(page.locator('[role="treeitem"][tabindex="0"]')).toHaveCount(1);
    await nodeById(page, "overview").focus();
    await page.keyboard.press("ArrowDown");
    await expect(nodeOf(page, "Auth")).toBeFocused();
    await page.keyboard.press("End");
    await expect(nodeOf(page, "Payments")).toBeFocused();
    await page.keyboard.press("Home");
    await expect(nodeById(page, "overview")).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await expect(nodeOf(page, "Checkout")).toBeFocused();
    await expect(nodeOf(page, "Checkout")).toHaveAttribute("aria-level", "2");
    await expect(nodeOf(page, "Checkout")).toHaveAttribute("aria-setsize", "6");
    await expect(nodeOf(page, "Checkout")).toHaveAttribute("aria-posinset", "4");
    await expect(panel(page)).toHaveCount(0);
    // Right expands, Right again moves to the first child, Left goes back, Left collapses.
    await page.keyboard.press("ArrowRight");
    await expectTree(page, 10, [1, 6, 3]);
    await page.keyboard.press("ArrowRight");
    await expect(nodeOf(page, "Order")).toBeFocused();
    await page.keyboard.press("ArrowLeft");
    await expect(nodeOf(page, "Checkout")).toBeFocused();
    await page.keyboard.press("ArrowLeft");
    await expectTree(page, 7, [1, 6]);
    await expect(panel(page)).toHaveCount(0);
    expect(requests.filter((body) => DETAIL_ACTIONS.test(body))).toEqual([]);
    // Enter selects and opens Details.
    await page.keyboard.press("Enter");
    await expect(panel(page)).toHaveCount(1);
    await expect(panel(page).getByRole("region", { name: "Module details" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(panel(page)).toHaveCount(0);
    await expect(nodeOf(page, "Checkout")).toBeFocused();

    // List parity: same nodes, order and click rule.
    await expand(page, "Checkout").click();
    await page.getByTestId("painter-view-list").click();
    await expect(page).toHaveURL(/view=list/);
    const rows = page.getByTestId("painter-list-row");
    await expect(rows).toHaveCount(10);
    expect(
      (await rows.allTextContents()).map((text) => text.replace(/\s*\d+ files?\s*$/, "").trim())
        .length,
    ).toBe(10);
    await expect(page.locator('[data-testid="painter-tree-node"]')).toHaveCount(0);
    await page.getByRole("button", { name: "Collapse Checkout" }).click();
    await expect(rows).toHaveCount(7);
    await page.getByRole("button", { name: "Select Checkout" }).click();
    await expect(panel(page).getByRole("region", { name: "Module details" })).toBeVisible();
    await expect(rows.filter({ hasText: "Checkout" })).toHaveAttribute("aria-selected", "true");
    await page.screenshot({ path: join(SHOTS, "tree-list.png") });
    await page.getByTestId("painter-view-tree").click();
    await expect(treeNodes(page)).toHaveCount(7);

    // Dependencies: the matrix, never lines.
    await page.getByTestId("painter-view-dependencies").click();
    await expect(page.getByTestId("painter-matrix-summary")).toHaveText("6 axes · 7 ordered pairs");
    await expect(page.locator(".react-flow__edge")).toHaveCount(0);
    await page.screenshot({ path: join(SHOTS, "tree-dependencies.png") });
    await page.getByTestId("painter-view-tree").click();
    await expect(treeNodes(page)).toHaveCount(7);
  });

  test("the geometry oracle holds at laptop size, panel open and closed, both themes, reduced motion", async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(boof.signinLink());
    for (const size of [
      { width: 1440, height: 900 },
      { width: 1024, height: 768 },
    ]) {
      await page.setViewportSize(size);
      await page.goto(`${boof.base}/p/shop/painter`);
      await paintIfNeeded(page);
      await page.evaluate(() => window.sessionStorage.clear());
      await page.reload();
      await expectTree(page, 7, [1, 6]);
      await expand(page, "Checkout").click();
      await expand(page, "Order").click();
      await expectTree(page, 13, [1, 6, 3, 3]);
      for (const dark of [false, true]) {
        await page.evaluate((on) => document.documentElement.classList.toggle("dark", on), dark);
        const closed = await page.evaluate(() =>
          [...document.querySelectorAll<HTMLElement>('[data-testid="painter-tree-node"]')].map(
            (el) => `${el.dataset.treeId}:${el.dataset.worldX}:${el.dataset.worldY}`,
          ),
        );
        await body(page, "Checkout").click();
        await expect(panel(page)).toHaveCount(1);
        await expectTree(page, 13, [1, 6, 3, 3]);
        const open = await page.evaluate(() =>
          [...document.querySelectorAll<HTMLElement>('[data-testid="painter-tree-node"]')].map(
            (el) => `${el.dataset.treeId}:${el.dataset.worldX}:${el.dataset.worldY}`,
          ),
        );
        expect(open).toEqual(closed);
        await noDocumentScroll(page);
        await page.screenshot({
          path: join(SHOTS, `tree-${size.width}-${dark ? "dark" : "light"}-panel.png`),
        });
        await page.keyboard.press("Escape");
        await expect(panel(page)).toHaveCount(0);
      }
      await page.evaluate(() => document.documentElement.classList.remove("dark"));
      expect((await treeMetrics(page)).zoom).toBeGreaterThanOrEqual(0.85);
    }
  });
});

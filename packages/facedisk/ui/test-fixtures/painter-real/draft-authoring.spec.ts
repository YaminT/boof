import {
  dotState,
  depthCounts,
  expandPath,
  expectCleanTree,
  expectDot,
  bundlePairs,
  neighbours,
  nodeOf,
  selectNode,
  treeNodes,
} from "./tree-oracle.js";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { readdir } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { TaskStore } from "../../../../heart/src/store.js";
import {
  applyToCheckout,
  makePainterShopProject,
  makeTaskBranch,
  projectDirOf,
  repoRoot,
  stalePriceResult,
  startRealBoof,
  type RealBoof,
} from "./real-server.js";

const SHOTS = join(repoRoot, ".codex-out");
const STALE =
  "Recheck current product prices immediately before payment. Reject a cart whose quoted price is stale; leave the payment gateway untouched.";
const ORDER_PATH = "src/checkout/order/place-order.ts";
const TEST_PATH = "src/checkout/tests/place-order.test.ts";
const FULL = [
  "projects:read",
  "painter:read",
  "painter:refresh",
  "painter:edit",
  "tasks:read",
  "tasks:write",
];

const cards = treeNodes;
const cardOf = nodeOf;
const panel = (page: Page) => page.getByTestId("painter-panel");
const tray = (page: Page) => page.getByTestId("painter-draft-count");

async function paintIfNeeded(page: Page) {
  const paint = page.getByRole("button", { name: "Paint now" });
  await expect(paint.or(treeNodes(page).first())).toBeVisible({ timeout: 30_000 });
  if (await paint.isVisible()) await paint.click();
  await expect(treeNodes(page).first()).toBeVisible({ timeout: 60_000 });
}

/** Never contact a model: any request to a provider or the console assistant fails the test. */
function watchModelCalls(page: Page, sink: string[]) {
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (
      /anthropic|openai|googleapis/i.test(url.hostname) ||
      (request.method() === "POST" && /concierge\/messages/.test(url.pathname))
    )
      sink.push(request.url());
  });
}

async function fresh(browser: Browser, boof: RealBoof, sink: string[]) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  watchModelCalls(page, sink);
  await page.goto(boof.signinLink());
  await expect(page).not.toHaveURL(/auth\/browser/);
  await page.goto(`${boof.base}/p/shop/painter`);
  await paintIfNeeded(page);
  return page;
}

const apiOf = (page: Page) => (path: string, init?: { method?: string; body?: string }) =>
  page.evaluate(
    async ([route, request]) => {
      const response = await fetch(`/api/v1/projects/shop${route}`, {
        ...request,
        headers: { "content-type": "application/json" },
      });
      return { status: response.status, body: (await response.json().catch(() => null)) as any };
    },
    [path, init ?? {}] as const,
  );

/** Moves a task through the store's own legal steps, as the runner would, without starting an agent. */
async function storeTransition(
  root: string,
  id: string,
  to: "pending" | "running" | "done",
  baseSha?: string,
) {
  const entries = await readdir(root, { recursive: true });
  const file = entries.find(
    (entry) =>
      entry.includes("tasks/") && (entry.endsWith(`/${id}.md`) || entry.endsWith(`/${id}/task.md`)),
  );
  if (!file) throw new Error(`task file for ${id} not found`);
  const store = new TaskStore(join(root, file.slice(0, file.indexOf("tasks/"))));
  await store.transition(
    id,
    to,
    to === "running" && baseSha
      ? (task) => {
          task.body.log += `\nbase main → ${baseSha}\n`;
        }
      : undefined,
  );
}

const gitStatus = (dir: string) =>
  execFileSync("git", ["status", "--porcelain"], { cwd: dir, encoding: "utf8" }).trim();

/** Checkout > Order > its three files, by the chevrons (the panel and selection are untouched). */
async function openOrder(page: Page) {
  await expandPath(page, ["Checkout", "Order"]);
  await expect(page.locator('[data-tree-kind="file"]')).toHaveCount(3);
}

/** The project tree again: the displayed root is the project and its six modules are visible. */
async function goOverview(page: Page) {
  const shop = page
    .getByRole("navigation", { name: "Map breadcrumb" })
    .getByRole("button", { name: "Shop", exact: true });
  if (await shop.count()) await shop.click();
  await expect(page.locator('[data-tree-depth="1"]')).toHaveCount(6);
}

test.describe("Painter Shop: edit, review, run, verify (design 7B)", () => {
  let boof: RealBoof;
  const modelCalls: string[] = [];
  test.beforeAll(async () => {
    boof = await startRealBoof({
      port: 4841,
      painter: true,
      projects: [{ id: "shop", make: makePainterShopProject }],
    });
  });
  test.afterAll(async () => boof?.stop());

  test("connect Checkout/Order to Catalog, review, one draft task, badges, Map changes, repaint", async ({
    page,
  }) => {
    test.setTimeout(150_000);
    watchModelCalls(page, modelCalls);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(boof.link);
    await expect(page).not.toHaveURL(/auth\/browser/);
    const api = apiOf(page);
    const dir = projectDirOf(boof, "shop");
    const submits: string[] = [];
    page.on("request", (request) => {
      if (request.method() === "POST" && /draftSubmit/.test(request.postData() ?? ""))
        submits.push(request.postData()!);
    });

    // 1. Order, place-order.ts, Connect → Catalog's catalog.ts. The picker lists files with no proxy.
    await page.goto(`${boof.base}/p/shop/painter`);
    await paintIfNeeded(page);
    const observed = await bundlePairs(page);
    expect(observed).toHaveLength(7);
    await page.screenshot({ path: join(SHOTS, "tree-draft-overview.png") });
    await openOrder(page);
    await page.getByRole("button", { name: "Select place-order.ts" }).dispatchEvent("click");
    await panel(page).getByRole("button", { name: "Connect from selection", exact: true }).click();
    const form = panel(page).getByRole("region", { name: "Connect" });
    await expect(form).toBeVisible();
    await expect(form.getByLabel("Source", { exact: true })).toHaveValue(/^n_/);
    await form
      .getByLabel("Destination", { exact: true })
      .selectOption({ label: "src/catalog/catalog.ts" });
    await form.getByLabel("Purpose and instruction").fill(STALE);
    await form.getByLabel("Writable file", { exact: true }).selectOption({ label: TEST_PATH });
    await form.getByRole("button", { name: "Add writable file" }).click();
    await page.screenshot({ path: join(SHOTS, "tree-draft-form.png") });
    await form.getByRole("button", { name: "Add to draft changes" }).click();

    // 2. A dotted Proposed arrow and the tray; no task; the observed graph is unchanged.
    await expect(tray(page)).toHaveText("Draft changes (1) · Not sent");
    await expect(page.getByTestId("painter-draft-tray").getByRole("status")).toHaveText("Saved");
    // The tree never draws a proposed dependency: the same 13 nodes, zero dependency paths.
    await expect(page.locator(".react-flow__edge")).toHaveCount(0);
    await expect(page.getByTestId("painter-proposed-bundle")).toHaveCount(0);
    expect((await expectCleanTree(page)).nodes).toBe(13);
    await page.waitForTimeout(800);
    await page.screenshot({ path: join(SHOTS, "tree-draft-proposed.png") });
    expect((await api("/tasks")).body.items ?? []).toHaveLength(0);
    await goOverview(page);
    // Observed pairs are unchanged; the proposal is a separate, labelled row in Checkout's Uses.
    expect(await bundlePairs(page)).toEqual(observed);
    await expect(cardOf(page, "Checkout").getByTestId("painter-node-files")).toHaveText("8 files");
    await selectNode(page, "Checkout");
    const proposedRow = panel(page).getByTestId("painter-proposed-row");
    await expect(proposedRow).toHaveCount(1);
    await expect(proposedRow).toContainText("Proposed · Not sent");
    await expect(proposedRow).toContainText("catalog.ts");
    await page.reload();
    await expect(tray(page)).toHaveText("Draft changes (1) · Not sent");
    await expect(page.locator(".react-flow__edge")).toHaveCount(0);

    // 3. Review: exactly two writable files; catalog.ts is context only; Remove then Undo restores.
    await page.getByTestId("painter-draft-tray").getByRole("button", { name: "Review" }).click();
    const review = panel(page).getByRole("region", { name: "Draft changes review" });
    await expect(review.getByTestId("draft-intent")).toHaveCount(1);
    const will = review.getByRole("region", { name: "Will change" });
    await expect(will.getByTestId("scope-path")).toHaveText([ORDER_PATH, TEST_PATH].sort());
    await expect(review.getByRole("region", { name: "Context only" })).toContainText(
      "src/catalog/catalog.ts",
    );
    await expect(will).not.toContainText("catalog.ts");
    await expect(review.getByLabel("Owner prompt")).toHaveValue(STALE);
    await review.getByRole("button", { name: /^Remove: / }).click();
    await expect(review.getByTestId("draft-intent")).toHaveCount(0);
    await review.getByRole("button", { name: "Undo", exact: true }).click();
    await expect(review.getByTestId("draft-intent")).toHaveCount(1);
    await expect(review.getByLabel("Owner prompt")).toHaveValue(STALE);
    await expect(page.getByTestId("painter-draft-tray").getByRole("status")).toHaveText("Saved");
    await review.getByLabel("Task title").fill("Recheck prices before payment");
    await expect(review.getByTestId("draft-snapshot")).toContainText("owner revision");
    await page.waitForTimeout(1000);
    await page.screenshot({ path: join(SHOTS, "tree-draft-review.png") });

    // 4. One draft task; the replayed submit returns the same task.
    await review.getByRole("button", { name: "Create draft task" }).click();
    await expect(review.getByTestId("draft-created")).toContainText("Draft · Not queued", {
      timeout: 30_000,
    });
    expect(submits).toHaveLength(1);
    const replay = await api("/painter", { method: "POST", body: submits[0]! });
    expect(replay.body.result).toMatchObject({
      submitted: true,
      replayed: true,
      taskStatus: "draft",
    });
    const list = (await api("/tasks")).body.items as Array<{
      frontmatter: { id: string; status: string; labels: string[] };
    }>;
    expect(list).toHaveLength(1);
    const taskId = list[0]!.frontmatter.id;
    expect(replay.body.result.taskId).toBe(taskId);
    expect(list[0]!.frontmatter.status).toBe("draft");
    expect(replay.body.result.association.targetSectionIds).toEqual(
      expect.arrayContaining(["sec_shop_checkout_order", "sec_shop_catalog"]),
    );
    const stored = (await api(`/tasks/${taskId}?include=log`)).body;
    expect(stored.body.prompt).toContain(STALE);
    for (const heading of ["Will change:", "Context only", "Verify:", "Painter snapshot"])
      expect(stored.body.prompt).toContain(heading);
    await goOverview(page);
    const origin = await page.evaluate(() => performance.timeOrigin);
    await expectDot(page, "Checkout", "1 draft");
    await expectDot(page, "Catalog", "1 draft");
    await expectDot(page, "Cart", "No tasks");
    // Task text appears only in Details; the dot never moves a node.
    await selectNode(page, "Cart");
    await expect(page.getByTestId("painter-details-tasks")).toHaveText("No tasks");
    await selectNode(page, "Checkout");
    await expect(page.getByTestId("painter-details-tasks")).toHaveText("1 draft");
    await page.getByRole("button", { name: "Close panel" }).click();
    await page.waitForTimeout(800);
    await page.screenshot({ path: join(SHOTS, "tree-draft-dot.png") });
    await expect(page.getByTestId("painter-draft-tray")).toHaveCount(0);

    // 5. Queue it (runner off), then the store moves it to running and done: badges follow, no reload.
    const queued = await api(`/tasks/${taskId}/queue`, { method: "POST" });
    expect(queued.status, JSON.stringify(queued.body)).toBeLessThan(300);
    expect((await api(`/tasks/${taskId}`)).body.frontmatter.status).toBe("pending");
    await expectDot(page, "Checkout", "1 queued");
    const baseSha = makeTaskBranch(dir, taskId, await stalePriceResult(dir));
    await storeTransition(boof.root, taskId, "running", baseSha);
    await expectDot(page, "Checkout", "1 running");
    await storeTransition(boof.root, taskId, "done");
    await expectDot(page, "Checkout", "Done · Review");
    await expectDot(page, "Catalog", "Done · Review");
    expect(await page.evaluate(() => performance.timeOrigin)).toBe(origin);
    expect((await api("/tasks")).body.items).toHaveLength(1);
    expect(await bundlePairs(page)).toEqual(observed);

    // 6. Map changes: the verified comparison lists the two files and the new Checkout → Catalog import.
    await selectNode(page, "Checkout");
    await panel(page).getByRole("tab", { name: "Tasks" }).click();
    await expect(panel(page)).toContainText("Task branch · Not applied to checkout");
    await panel(page)
      .getByRole("button", { name: /^Map changes for / })
      .click();
    const changes = panel(page).getByRole("region", { name: "Task changes" });
    await expect(changes).toBeVisible({ timeout: 60_000 });
    const live = changes.getByRole("region", { name: "Live task files" });
    await changes.getByRole("button", { name: "Map changes", exact: true }).click();
    await expect(live).toBeVisible({ timeout: 60_000 });
    await expect(live.getByRole("listitem")).toHaveCount(2);
    await expect(live).toContainText(ORDER_PATH);
    await expect(live).toContainText(TEST_PATH);
    // The added interactions are the new call and the new literal import of catalog.ts.
    const added = changes.getByRole("region", { name: "added interactions" });
    await expect(added.getByRole("button")).toHaveCount(2);
    for (const button of await added.getByRole("button").all()) await button.click();
    await expect(changes).toContainText("import · ../../catalog/catalog.js:quotePrice");
    await page.screenshot({ path: join(SHOTS, "tree-draft-result.png") });
    await page.getByRole("button", { name: "Close panel" }).click();
    // The checkout still has 7 observed bundles.
    await expect.poll(async () => (await bundlePairs(page)).length, { timeout: 60_000 }).toBe(7);

    // 7. Applying the fixed result to the checkout and repainting yields the eighth bundle.
    applyToCheckout(dir, await stalePriceResult(dir));
    await page.getByRole("button", { name: /^Coverage/ }).click();
    await panel(page).getByRole("button", { name: "Paint now" }).click();
    await page.getByRole("button", { name: "Close panel" }).click();
    await expect.poll(async () => (await bundlePairs(page)).length, { timeout: 60_000 }).toBe(8);
    expect(await bundlePairs(page)).toContain("Checkout>Catalog");
    await expect(page.locator('[data-tree-depth="1"]')).toHaveCount(6);
    await expect(cardOf(page, "Checkout").getByTestId("painter-node-files")).toHaveText("8 files");
    expect((await neighbours(page, "Checkout")).uses).toHaveLength(5);
    expect((await neighbours(page, "Catalog")).usedBy).toHaveLength(2);
    // The proposal is reconciled with the observed import, not counted twice.
    await expect(panel(page).getByTestId("painter-proposed-row")).toHaveCount(0);

    const runner = await page.evaluate(async () => (await fetch("/api/v1/runner/status")).json());
    // Zero agent starts: the runner never turned on and nothing is running.
    expect(runner.enabled).toBe(false);
    expect(
      runner.projects.every((project: { running: unknown[] }) => project.running.length === 0),
    ).toBe(true);
    expect(modelCalls).toEqual([]);
    expect(boof.log()).not.toMatch(/concierge/i);
  });
});

test.describe("Painter Shop: editing semantics and recovery (design 7C)", () => {
  let boof: RealBoof;
  const modelCalls: string[] = [];
  // A fresh shop copy and owner per scenario: owner state is per account, not per browser tab.
  test.beforeEach(async () => {
    boof = await startRealBoof({
      port: 4842,
      painter: true,
      projects: [{ id: "shop", make: makePainterShopProject }],
    });
  });
  test.afterEach(async () => {
    expect(modelCalls).toEqual([]);
    await boof?.stop();
  });

  test("map-only rename Cart → Basket, and Rename code is only a draft intent", async ({
    browser,
  }) => {
    const page = await fresh(browser, boof, modelCalls);
    const dir = projectDirOf(boof, "shop");
    await selectNode(page, "Cart");
    const label = panel(page).getByRole("textbox", { name: /Rename display label/ });
    await label.fill("Basket");
    await panel(page).getByRole("button", { name: "Rename label" }).click();
    await expect(cardOf(page, "Basket")).toBeVisible();
    await page.reload();
    await expect(page.locator('[data-tree-depth="1"]')).toHaveCount(6);
    const basket = cardOf(page, "Basket");
    await expect(basket).toHaveAttribute("data-tree-id", "sec_shop_cart");
    await expect(basket.getByTestId("painter-node-files")).toHaveText("5 files");
    expect(await dotState(page, "Basket")).toBe("");
    await expect(page.getByTestId("painter-draft-tray")).toHaveCount(0);

    await page.getByRole("button", { name: "Tools", exact: true }).click();
    await panel(page)
      .getByRole("button", { name: /^Rename code/ })
      .click();
    const form = panel(page).getByRole("region", { name: "Rename code" });
    await form.getByLabel("Module").selectOption({ label: "Basket" });
    await form.getByLabel("New name").fill("Shopping cart");
    await form.getByRole("button", { name: "Add to draft changes" }).click();
    await expect(tray(page)).toHaveText("Draft changes (1) · Not sent");
    await expect(cardOf(page, "Basket")).toHaveAttribute(
      "data-draft-mark",
      "Rename → Shopping cart",
    );
    await expect(cardOf(page, "Basket").getByTestId("painter-node-files")).toHaveText("5 files");
    expect(gitStatus(dir)).toBe("");
    expect(((await apiOf(page)("/tasks")).body.items ?? []).length).toBe(0);
    await page.context().close();
  });

  test("Add module ghost, preview with a new folder, discard, then a scoped draft task", async ({
    browser,
  }) => {
    const page = await fresh(browser, boof, modelCalls);
    const api = apiOf(page);
    await page.getByRole("button", { name: "Tools", exact: true }).click();
    await panel(page)
      .getByRole("button", { name: /^Add module/ })
      .click();
    const form = panel(page).getByRole("region", { name: "Add module" });
    await form.getByLabel("Module name").fill("Returns");
    await form.getByLabel("Purpose").fill("Accept returned orders");
    await expect(form.getByLabel("Proposed folder")).toHaveValue("src/returns");
    await form.getByRole("button", { name: "Add to draft changes" }).click();
    // A minimal dashed placeholder under the project root; the six observed modules are unchanged.
    await expect(page.locator('[data-tree-kind="module"]')).toHaveCount(6);
    const ghost = page.locator('[data-tree-kind="ghost"]');
    await expect(ghost).toHaveCount(1);
    await expect(ghost).toContainText("Returns");
    await expect(ghost).toContainText("Proposed");
    await expect((await expectCleanTree(page)).nodes).toBe(8);
    await page.getByTestId("painter-draft-tray").getByRole("button", { name: "Review" }).click();
    const review = panel(page).getByRole("region", { name: "Draft changes review" });
    await expect(review.getByRole("region", { name: "Will change" })).toContainText("src/returns");
    // Cancel restores exactly the six observed cards.
    await review.getByRole("button", { name: "Discard draft" }).click();
    await expect(page.locator('[data-tree-kind="ghost"]')).toHaveCount(0);
    await expect(page.locator('[data-tree-kind="module"]')).toHaveCount(6);
    await expect(page.getByTestId("painter-draft-tray")).toHaveCount(0);

    // The same draft can become a scoped task although there is no analyzer node for Returns.
    await page.getByRole("button", { name: "Tools", exact: true }).click();
    await panel(page)
      .getByRole("button", { name: /^Add module/ })
      .click();
    await panel(page).getByLabel("Module name").fill("Returns");
    await panel(page).getByLabel("Initial responsibility").fill("Accept returned orders");
    await panel(page).getByRole("button", { name: "Add to draft changes" }).click();
    await page.getByTestId("painter-draft-tray").getByRole("button", { name: "Review" }).click();
    await panel(page).getByLabel("Owner prompt").fill("Create the Returns module");
    await expect(page.getByTestId("painter-draft-tray").getByRole("status")).toHaveText("Saved");
    await panel(page).getByRole("button", { name: "Create draft task" }).click();
    await expect(panel(page).getByTestId("draft-created")).toBeVisible({ timeout: 30_000 });
    const tasks = (await api("/tasks")).body.items as Array<{ frontmatter: { status: string } }>;
    expect(tasks).toHaveLength(1);
    expect(tasks[0]!.frontmatter.status).toBe("draft");
    await page.context().close();
  });

  test("split and merge previews, move file, delete arrow, dragging is not an edit", async ({
    browser,
  }) => {
    const page = await fresh(browser, boof, modelCalls);
    const dir = projectDirOf(boof, "shop");
    const observed = await bundlePairs(page);
    expect(observed).toHaveLength(7);

    // Split Payments: gateway.ts + gateway.test.ts out → 3 + 2; the observed card stays at 5.
    await selectNode(page, "Payments");
    await panel(page).getByRole("button", { name: "Split", exact: true }).click();
    const split = panel(page).getByRole("region", { name: "Split module" });
    await split.getByLabel("src/payments/gateway.ts", { exact: true }).check();
    await split.getByLabel("src/payments/gateway.test.ts", { exact: true }).check();
    await expect(split.getByTestId("split-preview")).toContainText("3 + 2");
    await split.getByLabel("New module name").fill("Gateway");
    await split.getByLabel("Destination folder").fill("src/gateway");
    await split.getByRole("button", { name: "Add to draft changes" }).click();
    await expect(cardOf(page, "Payments").getByTestId("painter-node-files")).toHaveText("5 files");
    await expect(page.locator('[data-tree-kind="ghost"]')).toContainText("Gateway");
    await expect(cardOf(page, "Payments")).toHaveAttribute("data-draft-mark", "Split · 3 remain");

    // Merge preview: the union has no duplicates.
    await page.getByRole("button", { name: "Tools", exact: true }).click();
    await panel(page)
      .getByRole("button", { name: /^Merge/ })
      .click();
    const merge = panel(page).getByRole("region", { name: "Merge modules" });
    await merge.getByLabel("First module").selectOption({ label: "Payments" });
    await merge.getByLabel("Second module").selectOption({ label: "Auth" });
    await expect(merge.getByTestId("merge-preview")).toContainText("Union: 10 files");
    await merge.getByRole("button", { name: "Cancel" }).click();

    // Move gateway.ts: the review lists the old and new paths.
    await page.getByRole("button", { name: "Tools", exact: true }).click();
    await panel(page)
      .getByRole("button", { name: /^Move file/ })
      .click();
    const move = panel(page).getByRole("region", { name: "Move file" });
    await move
      .getByLabel("File", { exact: true })
      .selectOption({ label: "src/payments/gateway.ts" });
    await move.getByLabel("Destination module").selectOption({ label: "Auth" });
    await move.getByLabel("New path").fill("src/auth/gateway.ts");
    await move.getByRole("button", { name: "Add to draft changes" }).click();
    await page.getByTestId("painter-draft-tray").getByRole("button", { name: "Review" }).click();
    const review = panel(page).getByRole("region", { name: "Draft changes review" });
    await expect(review.getByRole("region", { name: "Will change" })).toContainText(
      "src/payments/gateway.ts → src/auth/gateway.ts",
    );
    await expect(tray(page)).toHaveText("Draft changes (2) · Not sent");

    // Delete an arrow: the exact relations must be chosen.
    await selectNode(page, "Checkout");
    await panel(page).getByRole("button", { name: "Details: Checkout to Cart" }).click();
    await panel(page).getByRole("button", { name: "Delete arrow" }).click();
    const del = panel(page).getByRole("region", { name: "Delete arrow" });
    await expect(del.getByRole("button", { name: "Add to draft changes" })).toBeDisabled();
    await del.getByRole("checkbox").first().check();
    await del.getByRole("button", { name: "Add to draft changes" }).click();
    await expect(tray(page)).toHaveText("Draft changes (3) · Not sent");

    // Delete code previews its exact removal set.
    await page.getByRole("button", { name: "Tools", exact: true }).click();
    await panel(page)
      .getByRole("button", { name: /^Delete code/ })
      .click();
    const delCode = panel(page).getByRole("region", { name: "Delete code" });
    await delCode.getByLabel("Module to delete").selectOption({ label: "Notifications" });
    await expect(delCode.getByText("Removal list (4)")).toBeVisible();
    await delCode.getByRole("button", { name: "Add to draft changes" }).click();
    await expect(cardOf(page, "Notifications")).toHaveAttribute("data-draft-mark", "Delete");
    await expect(cardOf(page, "Notifications").getByTestId("painter-node-name")).toHaveClass(
      /line-through/,
    );

    // Nothing was written, no task exists, and discarding restores the seven observed pairs.
    expect(gitStatus(dir)).toBe("");
    expect(((await apiOf(page)("/tasks")).body.items ?? []).length).toBe(0);
    await page.getByTestId("painter-draft-tray").getByRole("button", { name: "Review" }).click();
    await panel(page).getByRole("button", { name: "Discard draft" }).click();
    await expect(page.getByTestId("painter-draft-tray")).toHaveCount(0);
    await expect(page.locator('[data-tree-kind="ghost"]')).toHaveCount(0);
    expect(await bundlePairs(page)).toEqual(observed);

    // A drag is a move proposal, not free positioning: nothing is saved, the tree is unchanged.
    const closePanel = page.getByRole("button", { name: "Close panel" });
    if (await closePanel.count()) await closePanel.click();
    const before = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>('[data-testid="painter-tree-node"]')].map(
        (el) => `${el.dataset.treeId}:${el.dataset.worldX}:${el.dataset.worldY}`,
      ),
    );
    const catalog = (await cardOf(page, "Catalog").boundingBox())!;
    const cart = (await cardOf(page, "Cart").boundingBox())!;
    await page.mouse.move(catalog.x + 120, catalog.y + 24);
    await page.mouse.down();
    await page.mouse.move(catalog.x + 140, catalog.y + 10, { steps: 4 });
    await expect(page.getByTestId("painter-drag-ghost")).toBeVisible();
    await page.mouse.move(cart.x + 120, cart.y + 24, { steps: 6 });
    await page.mouse.up(); // a valid drop opens a proposal form; saving is a separate action
    await expect(
      panel(page).getByRole("region", { name: "Move module", exact: true }),
    ).toBeVisible();
    await panel(page).getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(page.getByTestId("painter-drag-ghost")).toHaveCount(0);
    await expect(page.getByTestId("painter-draft-tray")).toHaveCount(0);
    expect(
      await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>('[data-testid="painter-tree-node"]')].map(
          (el) => `${el.dataset.treeId}:${el.dataset.worldX}:${el.dataset.worldY}`,
        ),
      ),
    ).toEqual(before);
    await page.context().close();
  });

  test("Move to previews one module move with complete paths and retained context", async ({
    browser,
  }) => {
    const page = await fresh(browser, boof, modelCalls);
    const dir = projectDirOf(boof, "shop");
    const api = apiOf(page);
    const before = await treeNodes(page).evaluateAll((nodes) =>
      nodes.map((node) => [
        node.getAttribute("data-tree-id"),
        node.getAttribute("data-tree-parent"),
        node.getAttribute("data-world-x"),
        node.getAttribute("data-world-y"),
      ]),
    );
    await selectNode(page, "Checkout");
    await panel(page).getByRole("button", { name: "Move to…", exact: true }).click();
    const form = panel(page).getByRole("region", { name: "Move module", exact: true });
    const destinations = await form
      .getByLabel("Destination parent")
      .locator("option")
      .evaluateAll((options) => options.map((option) => (option as HTMLOptionElement).value));
    for (const id of [
      "sec_shop_checkout",
      "sec_shop_checkout_order",
      "sec_shop_checkout_tests",
      "sec_shop_checkout_validation",
    ])
      expect(destinations).not.toContain(id);
    await form.getByLabel("Destination parent").selectOption({ label: "Cart" });
    await form.getByLabel("Destination folder", { exact: true }).fill("src/cart/checkout-flow");
    await form
      .getByLabel("Purpose of move")
      .fill("Move checkout under Cart while preserving the order types in place.");
    await form.getByLabel("Retain src/checkout/order/types.ts in place", { exact: true }).check();
    await expect(
      form.getByLabel("Target path for src/checkout/order/place-order.ts", { exact: true }),
    ).toHaveValue("src/cart/checkout-flow/order/place-order.ts");
    const saves: any[] = [];
    page.on("request", (request) => {
      if (request.method() !== "POST" || !request.url().endsWith("/painter")) return;
      const body = request.postDataJSON()?.request;
      if (body?.action === "draftSave") saves.push(body);
    });
    await form.getByRole("button", { name: "Add to draft changes", exact: true }).click();
    await expect(tray(page)).toHaveText("Draft changes (1) · Not sent");
    await expect(page.getByTestId("painter-draft-tray").getByRole("status")).toHaveText("Saved");
    await expect(cardOf(page, "Checkout")).toHaveAttribute("data-draft-mark", "Move → Cart");
    await expect(cardOf(page, "Cart")).toHaveAttribute("data-draft-mark", "Move destination");
    expect(
      await treeNodes(page).evaluateAll((nodes) =>
        nodes.map((node) => [
          node.getAttribute("data-tree-id"),
          node.getAttribute("data-tree-parent"),
          node.getAttribute("data-world-x"),
          node.getAttribute("data-world-y"),
        ]),
      ),
    ).toEqual(before);
    await page.getByTestId("painter-draft-tray").getByRole("button", { name: "Review" }).click();
    const review = panel(page).getByRole("region", { name: "Draft changes review" });
    await expect(review.getByTestId("draft-intent")).toHaveCount(1);
    await expect(review.getByRole("region", { name: "Will change", exact: true })).toContainText(
      "src/checkout/order/place-order.ts → src/cart/checkout-flow/order/place-order.ts",
    );
    await expect(review.getByRole("region", { name: "Will change", exact: true })).toContainText(
      "src/cart/checkout-flow",
    );
    await expect(review.getByRole("region", { name: "Context only", exact: true })).toContainText(
      "stays in place",
    );
    expect(saves.length).toBeGreaterThan(0);
    const intent = saves.at(-1).batch.intents[0];
    expect(intent).toMatchObject({
      kind: "moveModule",
      sectionId: "sec_shop_checkout",
      destinationParentId: "sec_shop_cart",
      destinationFolder: "src/cart/checkout-flow",
    });
    expect(Object.keys(intent.targetPaths)).toHaveLength(7);
    expect(intent.retainedFileIds).toHaveLength(1);
    expect(gitStatus(dir)).toBe("");
    expect((await api("/tasks")).body.items).toHaveLength(0);
    await page.screenshot({ path: join(SHOTS, "tree2-module-move-review.png") });
    await review.getByRole("button", { name: /^Remove: / }).click();
    await expect(cardOf(page, "Checkout")).not.toHaveAttribute("data-draft-mark");
    // Removing the only intent empties the draft: the tray and every ring go with it, nothing is sent.
    await expect(page.getByTestId("painter-draft-tray")).toHaveCount(0);
    await expect(cardOf(page, "Cart")).not.toHaveAttribute("data-draft-mark");
    expect(gitStatus(dir)).toBe("");
    await page.context().close();
  });

  test("removing every module does not reseed them, and Files still lists the inventory", async ({
    browser,
  }) => {
    const page = await fresh(browser, boof, modelCalls);
    // Files of a removed module fall into General while any module remains; removing it too empties the map.
    const modules = page.locator('[data-testid="painter-tree-node"][data-tree-kind="module"]');
    for (let guard = 0; guard < 20 && (await modules.count()) > 0; guard++) {
      const others = modules.filter({
        hasNot: page.getByTestId("painter-node-name").getByText("General", { exact: true }),
      });
      const next = (await others.count()) > 0 ? others.first() : modules.first();
      await next.getByTestId("painter-node-select").click();
      await panel(page)
        .getByRole("button", { name: /^Remove from map/ })
        .click();
      await page.getByRole("button", { name: "Close panel" }).click();
      await page.waitForTimeout(800);
    }
    await expect(modules).toHaveCount(0);
    await page.reload();
    await expect(
      page.getByRole("status").filter({ hasText: "Nothing to show here yet." }),
    ).toBeVisible();
    await expect(modules).toHaveCount(0);
    await expect(treeNodes(page)).toHaveCount(1); // the root stays
    await page.getByRole("button", { name: "Files", exact: true }).click();
    await expect(page.getByTestId("painter-file-totals")).toContainText("36");
    await page.context().close();
  });

  test("permissions: no tasks:write, no painter:edit, no tasks:read", async ({ browser }) => {
    const page = await fresh(browser, boof, modelCalls);
    // The owner makes a draft the variants cannot reuse; each variant is its own principal.
    const variant = async (scopes: string[]) => {
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const key = boof.addClient(`variant-${scopes.length}-${Math.random()}`, scopes);
      const other = await context.newPage();
      watchModelCalls(other, modelCalls);
      await other.goto(`${boof.base}/p/shop/painter`);
      await expect(async () => {
        const input = other.getByLabel("API key");
        if (await input.count()) {
          await input.fill(key);
          await other.getByRole("button", { name: "Continue" }).click();
        }
        await expect(treeNodes(other).first()).toBeVisible({ timeout: 5_000 });
      }).toPass({ timeout: 60_000 });
      return { other, key };
    };
    const post = (key: string, request: unknown) =>
      fetch(`${boof.base}/api/v1/projects/shop/painter`, {
        method: "POST",
        headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
        body: JSON.stringify({ request }),
      });

    const noWrite = await variant(FULL.filter((scope) => scope !== "tasks:write"));
    await noWrite.other.getByRole("button", { name: "Tools", exact: true }).click();
    await panel(noWrite.other)
      .getByRole("button", { name: /^Add module/ })
      .click();
    await panel(noWrite.other).getByLabel("Module name").fill("Returns");
    await panel(noWrite.other).getByRole("button", { name: "Add to draft changes" }).click();
    await noWrite.other
      .getByTestId("painter-draft-tray")
      .getByRole("button", { name: "Review" })
      .click();
    await panel(noWrite.other).getByLabel("Owner prompt").fill("x");
    await expect(
      panel(noWrite.other).getByRole("button", { name: "Create draft task" }),
    ).toBeDisabled();
    await expect(panel(noWrite.other)).toContainText("needs the tasks:write permission");
    expect(
      (
        await post(noWrite.key, {
          action: "draftSubmit",
          at: "00000000-0000-0000-0000-000000000000",
          batchId: "batch_00000000",
          expectedRevision: 0,
          reviewedScopeDigest: "0".repeat(64),
        })
      ).status,
    ).toBe(403);

    const noEdit = await variant(FULL.filter((scope) => scope !== "painter:edit"));
    await noEdit.other.getByRole("button", { name: "Tools", exact: true }).click();
    await expect(panel(noEdit.other).getByRole("button", { name: /^Add module/ })).toBeDisabled();
    await expect(panel(noEdit.other).getByRole("button", { name: /^Connect/ })).toBeDisabled();
    expect(
      (
        await post(noEdit.key, {
          action: "draftSave",
          at: "00000000-0000-0000-0000-000000000000",
          expectedRevision: 0,
          batch: null,
        })
      ).status,
    ).toBeGreaterThanOrEqual(400);
    // Reading still works: expanding and Details need no edit permission.
    await expandPath(noEdit.other, ["Checkout"]);
    await expect(nodeOf(noEdit.other, "Order")).toBeVisible();
    await selectNode(noEdit.other, "Checkout");
    await expect(
      noEdit.other.getByTestId("painter-uses").getByTestId("painter-dependency-row"),
    ).toHaveCount(4);

    const noRead = await variant(FULL.filter((scope) => scope !== "tasks:read"));
    // Without tasks:read there is no dot and no count; unavailable is not "No tasks".
    expect(await dotState(noRead.other, "Checkout")).toBe("");
    await selectNode(noRead.other, "Checkout");
    await expect(noRead.other.getByTestId("painter-details-tasks")).toHaveText("Tasks unavailable");
    await page.context().close();
  });
});

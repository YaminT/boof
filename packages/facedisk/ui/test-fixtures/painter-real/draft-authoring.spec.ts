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

const cards = (page: Page) => page.getByTestId("painter-module-card");
const cardOf = (page: Page, name: string) =>
  cards(page).filter({
    has: page.getByTestId("painter-card-name").getByText(name, { exact: true }),
  });
const panel = (page: Page) => page.getByTestId("painter-panel");
const tray = (page: Page) => page.getByTestId("painter-draft-count");

async function bundlePairs(page: Page) {
  return (
    await page
      .getByTestId("painter-bundle")
      .evaluateAll((items) =>
        items.map((item) => `${item.getAttribute("data-from")}>${item.getAttribute("data-to")}`),
      )
  ).sort();
}

async function paintIfNeeded(page: Page) {
  const paint = page.getByRole("button", { name: "Paint now" });
  await expect(paint.or(cards(page).first())).toBeVisible({ timeout: 30_000 });
  if (await paint.isVisible()) await paint.click();
  await expect(cards(page).first()).toBeVisible({ timeout: 60_000 });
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

async function openOrder(page: Page) {
  await cardOf(page, "Checkout").getByTestId("painter-card-open").click();
  await expect(cardOf(page, "Order")).toBeVisible();
  await cardOf(page, "Order").getByTestId("painter-card-open").click();
  await expect(page.getByTestId("painter-file-card")).toHaveCount(3);
}

async function goOverview(page: Page) {
  const shop = page
    .getByRole("navigation", { name: "Map breadcrumb" })
    .getByRole("button", { name: "Shop", exact: true });
  if (await shop.count()) await shop.click();
  await expect(cards(page)).toHaveCount(6);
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
    await page.screenshot({ path: join(SHOTS, "ui3-overview.png") });
    await openOrder(page);
    await page.getByRole("button", { name: "Select place-order.ts" }).click();
    await panel(page).getByRole("button", { name: "Connect", exact: true }).click();
    const form = panel(page).getByRole("region", { name: "Connect" });
    await expect(form).toBeVisible();
    await expect(form.getByLabel("Source", { exact: true })).toHaveValue(/^n_/);
    await form
      .getByLabel("Destination", { exact: true })
      .selectOption({ label: "src/catalog/catalog.ts" });
    await form.getByLabel("Purpose and instruction").fill(STALE);
    await form.getByLabel("Writable file", { exact: true }).selectOption({ label: TEST_PATH });
    await form.getByRole("button", { name: "Add writable file" }).click();
    await page.screenshot({ path: join(SHOTS, "ui3-order-prompt.png") });
    await form.getByRole("button", { name: "Add to draft changes" }).click();

    // 2. A dotted Proposed arrow and the tray; no task; the observed graph is unchanged.
    await expect(tray(page)).toHaveText("Draft changes (1) · Not sent");
    await expect(page.getByTestId("painter-draft-tray").getByRole("status")).toHaveText("Saved");
    await expect(page.getByTestId("painter-proposed-bundle")).toHaveCount(1);
    await expect(page.getByTestId("painter-proposed-bundle")).toHaveText("Proposed");
    await expect(page.getByTestId("painter-draft-endpoint")).toContainText("Catalog");
    await page.waitForTimeout(800);
    await page.screenshot({ path: join(SHOTS, "ui3-order-draft.png") });
    expect((await api("/tasks")).body.items ?? []).toHaveLength(0);
    await goOverview(page);
    expect(await bundlePairs(page)).toEqual(observed);
    await expect(cardOf(page, "Checkout").getByTestId("painter-card-files")).toHaveText("8 files");
    const proposed = page.getByTestId("painter-proposed-bundle");
    await expect(proposed).toHaveCount(1);
    await expect(proposed).toHaveAttribute("data-from", "sec_shop_checkout");
    await expect(proposed).toHaveAttribute("data-to", "sec_shop_catalog");
    await page.reload();
    await expect(tray(page)).toHaveText("Draft changes (1) · Not sent");
    await expect(page.getByTestId("painter-proposed-bundle")).toHaveCount(1);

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
    await page.screenshot({ path: join(SHOTS, "ui3-draft-review.png") });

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
    await expect(cardOf(page, "Checkout").getByTestId("painter-card-status")).toHaveText(
      "1 draft",
      {
        timeout: 30_000,
      },
    );
    await expect(cardOf(page, "Catalog").getByTestId("painter-card-status")).toHaveText("1 draft");
    await expect(cardOf(page, "Cart").getByTestId("painter-card-status")).toHaveText("No tasks");
    await page.getByRole("button", { name: "Close panel" }).click();
    await page.waitForTimeout(800);
    await page.screenshot({ path: join(SHOTS, "ui3-overview-badge.png") });
    await expect(page.getByTestId("painter-draft-tray")).toHaveCount(0);

    // 5. Queue it (runner off), then the store moves it to running and done: badges follow, no reload.
    const queued = await api(`/tasks/${taskId}/queue`, { method: "POST" });
    expect(queued.status, JSON.stringify(queued.body)).toBeLessThan(300);
    expect((await api(`/tasks/${taskId}`)).body.frontmatter.status).toBe("pending");
    await expect(cardOf(page, "Checkout").getByTestId("painter-card-status")).toHaveText(
      "1 queued",
      {
        timeout: 30_000,
      },
    );
    const baseSha = makeTaskBranch(dir, taskId, await stalePriceResult(dir));
    await storeTransition(boof.root, taskId, "running", baseSha);
    await expect(cardOf(page, "Checkout").getByTestId("painter-card-status")).toHaveText(
      "1 running",
      {
        timeout: 30_000,
      },
    );
    await storeTransition(boof.root, taskId, "done");
    await expect(cardOf(page, "Checkout").getByTestId("painter-card-status")).toHaveText(
      "Done · Review",
      { timeout: 30_000 },
    );
    await expect(cardOf(page, "Catalog").getByTestId("painter-card-status")).toHaveText(
      "Done · Review",
    );
    expect(await page.evaluate(() => performance.timeOrigin)).toBe(origin);
    expect((await api("/tasks")).body.items).toHaveLength(1);
    expect(await bundlePairs(page)).toEqual(observed);

    // 6. Map changes: the verified comparison lists the two files and the new Checkout → Catalog import.
    await cardOf(page, "Checkout").getByTestId("painter-card-status").click();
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
    await page.screenshot({ path: join(SHOTS, "ui3-result.png") });
    await page.getByRole("button", { name: "Close panel" }).click();
    // The checkout still has 7 observed bundles.
    await expect.poll(async () => (await bundlePairs(page)).length).toBe(7);

    // 7. Applying the fixed result to the checkout and repainting yields the eighth bundle.
    applyToCheckout(dir, await stalePriceResult(dir));
    await page.getByRole("button", { name: /^Coverage/ }).click();
    await panel(page).getByRole("button", { name: "Paint now" }).click();
    await page.getByRole("button", { name: "Close panel" }).click();
    await expect.poll(async () => (await bundlePairs(page)).length, { timeout: 60_000 }).toBe(8);
    expect(await bundlePairs(page)).toContain("sec_shop_checkout>sec_shop_catalog");
    await expect(cards(page)).toHaveCount(6);
    await expect(cardOf(page, "Checkout").getByTestId("painter-card-files")).toHaveText("8 files");
    await expect(cardOf(page, "Checkout").getByTestId("painter-card-links")).toContainText("Out 5");
    await expect(cardOf(page, "Catalog").getByTestId("painter-card-links")).toContainText("In 2");
    await expect(page.getByTestId("painter-proposed-bundle")).toHaveCount(0);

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
    await cardOf(page, "Cart").getByTestId("painter-card-details").click();
    const label = panel(page).getByRole("textbox", { name: /Rename display label/ });
    await label.fill("Basket");
    await panel(page).getByRole("button", { name: "Rename label" }).click();
    await expect(cardOf(page, "Basket")).toBeVisible();
    await page.reload();
    await expect(cards(page)).toHaveCount(6);
    const basket = cardOf(page, "Basket");
    await expect(basket).toHaveAttribute("data-card-id", "sec_shop_cart");
    await expect(basket.getByTestId("painter-card-files")).toHaveText("5 files");
    await expect(basket.getByTestId("painter-card-status")).toHaveText("No tasks");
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
    await expect(cardOf(page, "Basket").getByTestId("painter-card-files")).toHaveText("5 files");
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
    await expect(cards(page)).toHaveCount(6);
    const ghost = page.getByTestId("painter-ghost-card");
    await expect(ghost).toHaveCount(1);
    await expect(ghost.getByTestId("painter-ghost-files")).toHaveText("0 files · Draft");
    await page.getByTestId("painter-draft-tray").getByRole("button", { name: "Review" }).click();
    const review = panel(page).getByRole("region", { name: "Draft changes review" });
    await expect(review.getByRole("region", { name: "Will change" })).toContainText("src/returns");
    // Cancel restores exactly the six observed cards.
    await review.getByRole("button", { name: "Discard draft" }).click();
    await expect(page.getByTestId("painter-ghost-card")).toHaveCount(0);
    await expect(cards(page)).toHaveCount(6);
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
    await cardOf(page, "Payments").getByTestId("painter-card-details").click();
    await panel(page).getByRole("button", { name: "Split", exact: true }).click();
    const split = panel(page).getByRole("region", { name: "Split module" });
    await split.getByLabel("src/payments/gateway.ts", { exact: true }).check();
    await split.getByLabel("src/payments/gateway.test.ts", { exact: true }).check();
    await expect(split.getByTestId("split-preview")).toContainText("3 + 2");
    await split.getByLabel("New module name").fill("Gateway");
    await split.getByLabel("Destination folder").fill("src/gateway");
    await split.getByRole("button", { name: "Add to draft changes" }).click();
    await expect(cardOf(page, "Payments").getByTestId("painter-card-files")).toHaveText("5 files");
    await expect(
      page.getByTestId("painter-ghost-card").getByTestId("painter-ghost-files"),
    ).toHaveText("2 files · Draft");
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
    await page.getByRole("button", { name: "Close panel" }).click();
    await page.getByRole("button", { name: "Details: Checkout to Cart" }).click();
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

    // Nothing was written, no task exists, and discarding restores the seven observed pairs.
    expect(gitStatus(dir)).toBe("");
    expect(((await apiOf(page)("/tasks")).body.items ?? []).length).toBe(0);
    await page.getByTestId("painter-draft-tray").getByRole("button", { name: "Review" }).click();
    await panel(page).getByRole("button", { name: "Discard draft" }).click();
    await expect(page.getByTestId("painter-draft-tray")).toHaveCount(0);
    await expect(page.getByTestId("painter-ghost-card")).toHaveCount(0);
    expect(await bundlePairs(page)).toEqual(observed);

    // Dragging a card only moves it: zero code intents.
    await page.getByRole("button", { name: "Close panel" }).click();
    const catalog = cardOf(page, "Catalog");
    const box = (await catalog.boundingBox())!;
    await page.mouse.move(box.x + 100, box.y + 60);
    await page.mouse.down();
    await page.mouse.move(box.x + 140, box.y + 90, { steps: 6 });
    await page.mouse.up();
    await expect(page.getByTestId("painter-draft-tray")).toHaveCount(0);
    await page.context().close();
  });

  test("removing every module does not reseed them, and Files still lists the inventory", async ({
    browser,
  }) => {
    const page = await fresh(browser, boof, modelCalls);
    // Files of a removed module fall into General while any module remains; removing it too empties the map.
    for (let guard = 0; guard < 20 && (await cards(page).count()) > 0; guard++) {
      const others = cards(page).filter({
        hasNot: page.getByTestId("painter-card-name").getByText("General", { exact: true }),
      });
      const next = (await others.count()) > 0 ? others.first() : cards(page).first();
      await next.getByTestId("painter-card-details").click();
      await panel(page)
        .getByRole("button", { name: /^Remove from map/ })
        .click();
      await page.getByRole("button", { name: "Close panel" }).click();
      await page.waitForTimeout(800);
    }
    await expect(cards(page)).toHaveCount(0);
    await page.reload();
    await expect(
      page.getByRole("status").filter({ hasText: "Nothing to show here yet." }),
    ).toBeVisible();
    await expect(cards(page)).toHaveCount(0);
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
        await expect(cards(other).first()).toBeVisible({ timeout: 5_000 });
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
    await cardOf(noEdit.other, "Checkout").getByTestId("painter-card-open").click(); // reading still works
    await expect(noEdit.other.getByTestId("painter-boundary-card").first()).toBeVisible();

    const noRead = await variant(FULL.filter((scope) => scope !== "tasks:read"));
    await expect(cardOf(noRead.other, "Checkout").getByTestId("painter-card-status")).toHaveText(
      "Tasks unavailable",
    );
    await page.context().close();
  });
});

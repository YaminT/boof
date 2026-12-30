import { expect, test, type Locator, type Page } from "@playwright/test";
import { join } from "node:path";
import { makePainterShopProject, repoRoot, startRealBoof, type RealBoof } from "./real-server.js";

const SHOTS = join(repoRoot, ".codex-out");
const NAMES = ["Catalog", "Cart", "Checkout", "Payments", "Auth", "Notifications"];
const FILES: Record<string, number> = {
  sec_shop_catalog: 5,
  sec_shop_cart: 5,
  sec_shop_checkout: 8,
  sec_shop_payments: 5,
  sec_shop_auth: 5,
  sec_shop_notifications: 4,
};
const PURPOSES: Record<string, string> = {
  sec_shop_catalog: "Browse products and calculate prices",
  sec_shop_cart: "Collect items and calculate cart totals",
  sec_shop_checkout: "Validate carts and place paid orders",
  sec_shop_payments: "Authorize payments through a fake gateway",
  sec_shop_auth: "Resolve customer identity and sessions",
  sec_shop_notifications: "Build and record order notifications",
};
const PAIRS = [
  "sec_shop_checkout>sec_shop_cart",
  "sec_shop_checkout>sec_shop_payments",
  "sec_shop_checkout>sec_shop_auth",
  "sec_shop_checkout>sec_shop_notifications",
  "sec_shop_cart>sec_shop_catalog",
  "sec_shop_payments>sec_shop_auth",
  "sec_shop_notifications>sec_shop_auth",
];

const cards = (page: Page) => page.getByTestId("painter-module-card");
const files = (page: Page) => page.getByTestId("painter-file-card");
const boundaries = (page: Page) => page.getByTestId("painter-boundary-card");
const cardOf = (page: Page, name: string) =>
  cards(page).filter({
    has: page.getByTestId("painter-card-name").getByText(name, { exact: true }),
  });
const names = async (locator: Locator) =>
  (await locator.getByTestId("painter-card-name").allTextContents()).map((text) => text.trim());
const crumb = (page: Page) => page.getByRole("navigation", { name: "Map breadcrumb" });

async function bundlePairs(page: Page) {
  return (
    await page
      .getByTestId("painter-bundle")
      .evaluateAll((items) =>
        items.map((item) => `${item.getAttribute("data-from")}>${item.getAttribute("data-to")}`),
      )
  ).sort();
}

/** Paints the project the first time; later visits already have a map. */
async function paintIfNeeded(page: Page) {
  const paint = page.getByRole("button", { name: "Paint now" });
  await expect(paint.or(cards(page).first())).toBeVisible({ timeout: 30_000 });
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

/** Every card (module, file, boundary) lies inside the canvas rectangle; labels collide with nothing. */
async function allCardsVisible(page: Page, shot?: string) {
  await page.waitForTimeout(600); // the canvas refits after the panel or window changes
  const canvas = (await page.getByTestId("painter-canvas").boundingBox())!;
  const rects = await page
    .locator(
      '[data-testid="painter-module-card"], [data-testid="painter-file-card"], [data-testid="painter-boundary-card"]',
    )
    .evaluateAll((items) =>
      items.map((item) => {
        const r = item.getBoundingClientRect();
        return { x: r.x, y: r.y, w: r.width, h: r.height };
      }),
    );
  expect(rects.length).toBeGreaterThan(0);
  for (const r of rects) {
    expect(r.x).toBeGreaterThanOrEqual(canvas.x - 1);
    expect(r.y).toBeGreaterThanOrEqual(canvas.y - 1);
    expect(r.x + r.w).toBeLessThanOrEqual(canvas.x + canvas.width + 1);
    expect(r.y + r.h).toBeLessThanOrEqual(canvas.y + canvas.height + 1);
  }
  const labels = await page.getByTestId("painter-bundle").evaluateAll((items) =>
    items.map((item) => {
      const r = item.getBoundingClientRect();
      return { x: r.x, y: r.y, w: r.width, h: r.height };
    }),
  );
  const hit = (a: (typeof rects)[number], b: (typeof rects)[number]) =>
    !(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y);
  for (const [i, a] of labels.entries()) {
    for (const card of rects) expect(hit(a, card)).toBe(false);
    for (const b of labels.slice(i + 1)) expect(hit(a, b)).toBe(false);
    expect(a.x).toBeGreaterThanOrEqual(canvas.x - 1);
    expect(a.x + a.w).toBeLessThanOrEqual(canvas.x + canvas.width + 1);
  }
  if (shot) await page.screenshot({ path: join(SHOTS, shot) });
}

test.describe("Painter Shop overview (design 7A)", () => {
  let boof: RealBoof;
  test.beforeAll(async () => {
    boof = await startRealBoof({
      port: 4821,
      painter: true,
      projects: [{ id: "shop", make: makePainterShopProject }],
    });
  });
  test.afterAll(async () => boof?.stop());

  test("overview, Checkout, Order, history, reload and Files in two activations", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(boof.link);
    await expect(page).not.toHaveURL(/auth\/browser/);
    const modelCalls: string[] = [];
    page.on("request", (request) => {
      if (
        /anthropic|openai/i.test(new URL(request.url()).hostname) ||
        (request.method() === "POST" && /concierge\/messages/.test(request.url()))
      )
        modelCalls.push(request.url());
    });

    // 1. Six module cards, no files, no boundaries, no frames.
    await page.goto(`${boof.base}/p/shop/painter`);
    await paintIfNeeded(page);
    await expect(cards(page)).toHaveCount(6, { timeout: 60_000 });
    expect(await names(cards(page))).toEqual(expect.arrayContaining(NAMES));
    expect((await names(cards(page))).sort()).toEqual([...NAMES].sort());
    await expect(files(page)).toHaveCount(0);
    await expect(boundaries(page)).toHaveCount(0);
    await expect(page.getByTestId("painter-section-frame")).toHaveCount(0);

    // 2. File counts, purposes, task text.
    let total = 0;
    for (const [id, count] of Object.entries(FILES)) {
      const card = page.locator(`[data-testid="painter-module-card"][data-card-id="${id}"]`);
      await expect(card.getByTestId("painter-card-files")).toHaveText(`${count} files`);
      await expect(card.getByTestId("painter-card-purpose")).toHaveText(PURPOSES[id]!);
      await expect(card.getByTestId("painter-card-status")).toHaveText("No tasks");
      total += count;
    }
    expect(total).toBe(32);

    // 3. Exactly the seven bundles, imports only.
    await expect(page.getByTestId("painter-bundle")).toHaveCount(7);
    expect(await bundlePairs(page)).toEqual([...PAIRS].sort());
    const inOut: Record<string, string> = {
      sec_shop_checkout: "In 0 · Out 4",
      sec_shop_cart: "In 1 · Out 1",
      sec_shop_catalog: "In 1 · Out 0",
      sec_shop_payments: "In 1 · Out 1",
      sec_shop_notifications: "In 1 · Out 1",
      sec_shop_auth: "In 3 · Out 0",
    };
    for (const [id, text] of Object.entries(inOut))
      await expect(
        page
          .locator(`[data-testid="painter-module-card"][data-card-id="${id}"]`)
          .getByTestId("painter-card-links"),
      ).toHaveText(text);

    // 4. Bounded workspace, nothing overlaps, readable fonts, panel closed.
    await expect(page.getByTestId("painter-panel")).toHaveCount(0);
    await noDocumentScroll(page);
    const canvas = (await page.getByTestId("painter-canvas").boundingBox())!;
    const boxes = await cards(page).evaluateAll((items) =>
      items.map((item) => {
        const r = item.getBoundingClientRect();
        return { x: r.x, y: r.y, w: r.width, h: r.height };
      }),
    );
    for (const [i, a] of boxes.entries()) {
      expect(a.x).toBeGreaterThanOrEqual(canvas.x - 1);
      expect(a.y).toBeGreaterThanOrEqual(canvas.y - 1);
      expect(a.x + a.w).toBeLessThanOrEqual(canvas.x + canvas.width + 1);
      expect(a.y + a.h).toBeLessThanOrEqual(canvas.y + canvas.height + 1);
      for (const b of boxes.slice(i + 1))
        expect(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y).toBe(
          true,
        );
    }
    const labels = await page.getByTestId("painter-bundle").evaluateAll((items) =>
      items.map((item) => {
        const r = item.getBoundingClientRect();
        return { x: r.x, y: r.y, w: r.width, h: r.height };
      }),
    );
    const overlaps = (a: (typeof boxes)[number], b: (typeof boxes)[number]) =>
      !(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y);
    for (const [i, a] of labels.entries()) {
      for (const card of boxes) expect(overlaps(a, card)).toBe(false);
      for (const b of labels.slice(i + 1)) expect(overlaps(a, b)).toBe(false);
    }
    const fonts = await page.evaluate(() => {
      const size = (selector: string) =>
        [...document.querySelectorAll(selector)].map((el) =>
          parseFloat(getComputedStyle(el).fontSize),
        );
      const scale = new DOMMatrixReadOnly(
        getComputedStyle(document.querySelector(".react-flow__viewport")!).transform,
      ).a;
      return {
        scale,
        name: size('[data-testid="painter-module-card"] [data-testid="painter-card-name"]'),
        purpose: size('[data-testid="painter-card-purpose"]'),
        files: size('[data-testid="painter-card-files"]'),
      };
    });
    expect(fonts.scale).toBeGreaterThanOrEqual(0.85);
    for (const px of fonts.name) expect(px * fonts.scale).toBeGreaterThanOrEqual(13);
    for (const px of [...fonts.purpose, ...fonts.files])
      expect(px * fonts.scale).toBeGreaterThanOrEqual(11);
    await page.screenshot({ path: join(SHOTS, "ui-overview.png") });
    await allCardsVisible(page, "ui2-overview.png");

    // 5. Checkout: three child modules and four boundaries.
    await cardOf(page, "Checkout").getByTestId("painter-card-open").click();
    await expect(crumb(page)).toContainText("Shop");
    await expect(crumb(page).getByText("Checkout")).toBeVisible();
    await expect(cards(page)).toHaveCount(3);
    expect((await names(cards(page))).sort()).toEqual(["Order", "Tests", "Validation"]);
    const counts = Object.fromEntries(
      await Promise.all(
        (await cards(page).all()).map(async (card) => [
          (await card.getByTestId("painter-card-name").textContent())!.trim(),
          (await card.getByTestId("painter-card-files").textContent())!.trim(),
        ]),
      ),
    );
    expect(counts).toEqual({ Order: "3 files", Validation: "2 files", Tests: "3 files" });
    await expect(files(page)).toHaveCount(0);
    await expect(boundaries(page)).toHaveCount(4);
    expect((await names(boundaries(page))).sort()).toEqual([
      "Auth",
      "Cart",
      "Notifications",
      "Payments",
    ]);
    await expect(page.locator(".react-flow__node")).toHaveCount(7);
    await expect(page.getByTestId("painter-bundle")).toHaveCount(7);
    await noDocumentScroll(page);
    await page.screenshot({ path: join(SHOTS, "ui-checkout.png") });
    await allCardsVisible(page, "ui2-checkout.png");

    // 6. Order: three file cards, four proxies including More modules · 3.
    await cardOf(page, "Order").getByTestId("painter-card-open").click();
    await expect(crumb(page).getByText("Order")).toBeVisible();
    await expect(page).toHaveURL(/sec=/);
    await expect(files(page)).toHaveCount(3);
    expect((await names(files(page))).sort()).toEqual(["place-order.ts", "receipt.ts", "types.ts"]);
    await expect(cards(page)).toHaveCount(0);
    await expect(boundaries(page)).toHaveCount(4);
    await expect(boundaries(page).filter({ hasText: /More modules · 3/ })).toHaveCount(1);
    await allCardsVisible(page, "ui2-order-closed.png");
    await files(page)
      .filter({ hasText: "place-order.ts" })
      .getByTestId("painter-card-open")
      .click();
    const panel = page.getByTestId("painter-panel");
    await expect(panel.getByRole("region", { name: "Node details" })).toBeVisible();
    await expect(panel.getByText("Uses", { exact: false }).first()).toBeVisible();
    await expect(panel.getByText("Used by", { exact: false }).first()).toBeVisible();
    await expect(panel.getByTestId("painter-file-path")).toHaveText(
      "src/checkout/order/place-order.ts",
    );
    await expect(panel.getByRole("button", { name: /Show definition evidence/ })).toBeVisible();
    await noDocumentScroll(page);
    await page.waitForTimeout(500); // the canvas refits after the panel opens
    await allCardsVisible(page, "ui2-order-open.png");
    const orderText = await page.evaluate(() => {
      const scale = new DOMMatrixReadOnly(
        getComputedStyle(document.querySelector(".react-flow__viewport")!).transform,
      ).a;
      const sizes = [
        ...document.querySelectorAll(
          '[data-testid="painter-file-card"] span, [data-testid="painter-boundary-card"] span',
        ),
      ].map((el) => parseFloat(getComputedStyle(el).fontSize) * scale);
      return Math.min(...sizes);
    });
    expect(orderText).toBeGreaterThanOrEqual(10.5);
    // Files panel hint, and Selected density keeps only the selected file's bundles.
    const allBundles = await page.getByTestId("painter-bundle").count();
    await page.getByRole("button", { name: "Files", exact: true }).click();
    await expect(page.getByTestId("painter-node-count")).toContainText("7 nodes on this map");
    await page.getByRole("radio", { name: "Selected" }).click();
    await expect(page.getByRole("radio", { name: "Selected" })).toBeChecked();
    await expect
      .poll(async () => page.getByTestId("painter-bundle").count())
      .toBeLessThan(allBundles);
    expect(await page.getByTestId("painter-bundle").count()).toBeGreaterThan(0);
    await allCardsVisible(page, "ui2-order-selected.png");
    await page.getByRole("radio", { name: "All" }).click();
    await expect(page.getByTestId("painter-bundle")).toHaveCount(allBundles);
    await files(page)
      .filter({ hasText: "place-order.ts" })
      .getByTestId("painter-card-open")
      .click();
    await allCardsVisible(page);
    await page.screenshot({ path: join(SHOTS, "ui-order.png") });
    await page.screenshot({ path: join(SHOTS, "ui-panel-open.png") });

    // 7. Back, breadcrumb, reload, Files.
    // Back walks panel and selection entries first, then leaves Order for Checkout.
    for (let i = 0; i < 6 && (await cards(page).count()) !== 3; i++) {
      await page.goBack();
      await page.waitForTimeout(250);
    }
    await expect(crumb(page).getByText("Checkout")).toBeVisible();
    await expect(cards(page)).toHaveCount(3);
    await crumb(page).getByRole("button", { name: "Shop", exact: true }).click();
    await expect(cards(page)).toHaveCount(6);
    await cardOf(page, "Checkout").getByTestId("painter-card-open").click();
    await cardOf(page, "Order").getByTestId("painter-card-open").click();
    await page.reload();
    await expect(crumb(page).getByText("Order")).toBeVisible();
    await expect(files(page)).toHaveCount(3);
    await expect(boundaries(page)).toHaveCount(4);

    await crumb(page).getByRole("button", { name: "Shop", exact: true }).click();
    await expect(cards(page)).toHaveCount(6);
    // Browse -> Files: 32 application/test files, 4 project files, 36 total.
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
    const details = page.getByRole("region", { name: "Node details" });
    await expect(details.getByText("Uses", { exact: false }).first()).toBeVisible();
    await expect(details.getByText("Used by", { exact: false }).first()).toBeVisible();
    expect(activations).toBeLessThanOrEqual(2);
    expect(modelCalls).toEqual([]);
  });

  test("an arrow's Details says import and names the source path", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(boof.signinLink());
    await page.goto(`${boof.base}/p/shop/painter`);
    await paintIfNeeded(page);
    await expect(cards(page))
      .toHaveCount(6, { timeout: 30_000 })
      .catch(async (error) => {
        await page.screenshot({ path: join(SHOTS, "ui-debug.png") });
        throw error;
      });
    await page.getByRole("button", { name: "Details: Checkout to Cart" }).click();
    const details = page.getByRole("region", { name: "Connection details" });
    await expect(details).toContainText("import");
    await expect(details).toContainText("src/checkout/order/place-order.ts");
    await expect(details).not.toContainText(/HTTP|runtime call/i);
    await page.screenshot({ path: join(SHOTS, "ui-arrow-details.png") });
  });
});

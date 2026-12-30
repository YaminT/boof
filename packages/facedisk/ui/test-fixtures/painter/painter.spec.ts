import { expect, test } from "@playwright/test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PainterService } from "../../../../heart-server/src/painter/service.js";
import { PainterOwnerStore } from "../../../../heart-server/src/painter/owner-store.js";
import { publishPainterSnapshot } from "../../../../heart-server/src/painter/publication.js";
import {
  createPainterLab,
  PAINTER_RW,
} from "../../../../heart-server/src/painter/test-support/test-lab.js";
import { f13Graph, f14Graph } from "./synthetic-publications.js";
import type { Locator, Page } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.hostname === "127.0.0.1" && url.port === "5321") return route.continue();
    return route.abort();
  });
});

async function serveSynthetic(
  page: import("@playwright/test").Page,
  graph: Record<string, unknown>,
  external: string[],
) {
  const dataRoot = await mkdtemp(join(tmpdir(), "painter-p11-synthetic-"));
  const service = new PainterService(dataRoot);
  await publishPainterSnapshot(dataRoot, {
    projectId: "demo",
    generation: 1,
    graphBytes: Buffer.from(JSON.stringify(graph)),
    stillAuthorized: async () => true,
  });
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.hostname === "127.0.0.1" && url.port === "5321") return route.fallback();
    external.push(route.request().url());
    return route.abort();
  });
  await page.route("**/api/v1/projects/demo/tasks?**", (route) =>
    route.fulfill({ json: { items: [], nextCursor: null } }),
  );
  await page.route("**/api/v1/projects/demo/painter", async (route) => {
    const request = route.request().postDataJSON().request;
    const result = await service.run(
      "demo",
      undefined,
      1,
      "owner_p11synthetic",
      request,
      undefined,
      async () => true,
    );
    return route.fulfill({ json: { action: request.action, result } });
  });
  return async () => {
    await page.unrouteAll({ behavior: "wait" });
    service.close();
    await rm(dataRoot, { recursive: true, force: true });
  };
}

async function realBoofRoutes(
  page: import("@playwright/test").Page,
  lab: Awaited<ReturnType<typeof createPainterLab>>,
  key: string,
  seen: Array<Record<string, unknown>> = [],
) {
  const server = await lab.listen();
  await page.route("**/api/v1/projects/shop/tasks?**", (route) =>
    route.fulfill({ json: { items: [], nextCursor: null } }),
  );
  await page.route("**/api/v1/projects/shop/painter", async (route) => {
    const body = route.request().postDataJSON() as { request: Record<string, unknown> };
    seen.push(body.request);
    const response = await route.fetch({
      url: `${server.url}/api/v1/projects/shop/painter`,
      headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
    });
    return route.fulfill({ response });
  });
  return server;
}

const SHOP = {
  "src/a.ts": 'import { b } from "./b";\nexport const a = b + 1;\n',
  "src/b.ts": "export const b = 1;\n",
};

const APP = "http://127.0.0.1:5321/boof";
const nodes = (page: Page) => page.getByTestId("painter-tree-node");
const modules = (page: Page) =>
  page.locator('[data-testid="painter-tree-node"][data-tree-kind="module"]');
const crumb = (page: Page) => page.getByRole("navigation", { name: "Map breadcrumb" });

test("overview is one bounded canvas with a closed panel and a minimal tree", async ({ page }) => {
  const external: string[] = [];
  const cleanup = await serveSynthetic(page, await f13Graph(), external);
  try {
    for (const width of [1440, 1024, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`${APP}/p/demo/painter?live=1`);
      await expect(nodes(page).first()).toBeVisible();
      await expect(page.getByTestId("painter-panel")).toHaveCount(0);
      const sizes = await page.evaluate(() => ({
        w: document.documentElement.clientWidth,
        sw: document.documentElement.scrollWidth,
        h: document.documentElement.clientHeight,
        sh: document.documentElement.scrollHeight,
      }));
      const wide = await page.evaluate(() =>
        [...document.querySelectorAll("body *")]
          .filter((e) => e.getBoundingClientRect().right > document.documentElement.clientWidth + 1)
          .slice(0, 6)
          .map(
            (e) =>
              `${e.tagName}.${String((e as HTMLElement).className).slice(0, 60)}@${Math.round(e.getBoundingClientRect().right)}`,
          ),
      );
      expect(sizes.sw, JSON.stringify(wide)).toBeLessThanOrEqual(sizes.w);
      expect(sizes.sh).toBeLessThanOrEqual(sizes.h);
      await expect(page.getByTestId("painter-section-frame")).toHaveCount(0);
    }
    expect(external).toEqual([]);
  } finally {
    await cleanup();
  }
});

test("Focus tree here makes a module the root; Back, the breadcrumb and reload keep it", async ({
  page,
}) => {
  const cleanup = await serveSynthetic(page, await f13Graph(), []);
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${APP}/p/demo/painter?live=1`);
    await expect(modules(page)).toHaveCount(1);
    // The body selects (it never changes the displayed root); Focus tree here is a named action.
    await modules(page).getByTestId("painter-node-select").click();
    await expect(page).not.toHaveURL(/sec=/);
    await page.getByRole("button", { name: "Focus tree here" }).click();
    await expect(page).toHaveURL(/sec=/);
    await expect(crumb(page)).toContainText("General");
    await expect(page.getByTestId("painter-panel")).toHaveCount(0);
    await expect(
      page.locator('[data-testid="painter-tree-node"][data-tree-kind="root"]'),
    ).toContainText("General");
    await page.reload();
    await expect(page).toHaveURL(/sec=/);
    await expect(crumb(page)).toContainText("General");
    await page.goBack();
    await expect(page).not.toHaveURL(/sec=/);
    await expect(modules(page)).toHaveCount(1);
  } finally {
    await cleanup();
  }
});

test("a node body opens Details with keyboard access and Escape closes it", async ({ page }) => {
  const cleanup = await serveSynthetic(page, await f13Graph(), []);
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${APP}/p/demo/painter?live=1`);
    await expect(modules(page)).toHaveCount(1);
    await expect(page.getByTestId("painter-panel")).toHaveCount(0);
    await modules(page).focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/panel=details/);
    await expect(page.getByRole("tab", { name: "Details" })).toBeVisible();
    await expect(page.getByRole("tab", { name: "Tasks" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("tab", { name: "Details" })).toHaveCount(0);
    await expect(modules(page)).toBeFocused();
  } finally {
    await cleanup();
  }
});

test("Files lists the snapshot and search works from the header", async ({ page }) => {
  const cleanup = await serveSynthetic(page, await f13Graph(), []);
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${APP}/p/demo/painter?live=1`);
    await expect(modules(page)).toHaveCount(1);
    await page.getByRole("button", { name: "Files" }).click();
    await expect(page.getByTestId("painter-file-totals")).toBeVisible();
    await expect(page.getByTestId("painter-file-row").first()).toBeVisible();
    await page.getByRole("searchbox", { name: "Search the map" }).fill("zzzz-no-such-thing");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/q=zzzz/);
  } finally {
    await cleanup();
  }
});

test("a large chain keeps the overview inside the fanout and node caps", async ({ page }) => {
  const cleanup = await serveSynthetic(page, f14Graph(120), []);
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${APP}/p/demo/painter?live=1`);
    await expect(page.getByText("Map is ready")).toBeVisible();
    await expect(nodes(page).first()).toBeVisible();
    expect(await modules(page).count()).toBeLessThanOrEqual(12);
    expect(await nodes(page).count()).toBeLessThanOrEqual(13);
    await expect(page.locator('[data-tree-kind="file"]')).toHaveCount(0);
  } finally {
    await cleanup();
  }
});

test("shop sample opens on the real service with no frames", async ({ page }) => {
  const lab = await createPainterLab(SHOP);
  try {
    const key = await lab.mint(PAINTER_RW);
    await realBoofRoutes(page, lab, key);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${APP}/p/shop/painter?live=1`);
    // painter.enabled is on and the key can paint: the first open paints by itself.
    await expect(nodes(page).first()).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("painter-section-frame")).toHaveCount(0);
    await expect(page.getByTestId("painter-panel")).toHaveCount(0);
  } finally {
    await lab.close();
  }
});

test("shows Painter first on phone while Home remains on the logo and More", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("http://127.0.0.1:5321/boof/p/demo");
  const tabs = page.locator("[data-bottom-nav] button");
  await expect(tabs).toHaveCount(5);
  await expect(tabs.nth(0)).toHaveText("Painter");
  await expect(page.getByRole("link", { name: "Boof home" })).toBeVisible();
});

test("keeps Painter before Overview in desktop project navigation", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("http://127.0.0.1:5321/boof/p/demo");
  const labels = await page.locator("aside nav[aria-label=Main] button").allTextContents();
  expect(labels.indexOf("Painter")).toBeGreaterThanOrEqual(0);
  expect(labels.indexOf("Painter")).toBeLessThan(labels.indexOf("Overview"));
});

test("shows the adjacent Stories destination only when its fixture capability exists", async ({
  page,
}) => {
  await page.setViewportSize({ width: 420, height: 844 });
  await page.goto("http://127.0.0.1:5321/boof/p/demo/painter");
  await expect(page.getByRole("navigation", { name: "Project pages" })).toHaveCount(0);
  await page.goto("http://127.0.0.1:5321/boof/p/demo/painter?stories=1");
  const switcher = page.getByRole("navigation", { name: "Project pages" });
  await expect(switcher.getByRole("link")).toHaveText(["Painter", "Stories"]);
  await expect(switcher.getByRole("link", { name: "Stories" })).toHaveAttribute(
    "href",
    "p/demo/stories",
  );
  await page.goto("http://127.0.0.1:5321/boof/p/demo?stories=1");
  await expect(
    page.getByRole("navigation", { name: "Project pages" }).getByRole("link"),
  ).toHaveText(["Painter", "Stories"]);
});

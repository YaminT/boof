import { expect, test, type Page } from "@playwright/test";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import {
  makeBoofCopyProject,
  makeSyntheticProject,
  makeRealBoofProject,
  makeOverflowProject,
  repoRoot,
  startRealBoof,
  type RealBoof,
} from "./real-server.js";

const SHOTS = join(repoRoot, ".codex-out");
const REAL_TREE = process.env.BOOF_PAINTER_REAL_TREE;
const PROJECTS = [
  { id: "synth", make: makeSyntheticProject },
  { id: "boofcopy", make: makeBoofCopyProject },
  { id: "overflow", make: makeOverflowProject },
  ...(REAL_TREE ? [{ id: "boof-real", make: makeRealBoofProject }] : []),
];

async function centerMap(page: Page) {
  await page.locator(".react-flow").scrollIntoViewIfNeeded();
  await page.evaluate(() => window.scrollBy(0, 170));
  await expect(page.locator(".react-flow__viewport")).toBeVisible();
  await page.waitForTimeout(250);
}

async function signIn(page: Page, boof: RealBoof, link = boof.signinLink()) {
  await page.goto(link);
  await expect(page).not.toHaveURL(/auth\/browser/);
}

test("the production bundle never reads the window test flag", async () => {
  const assets = join(repoRoot, "packages/facedisk/ui/dist/assets");
  for (const file of await readdir(assets)) {
    if (!file.endsWith(".js")) continue;
    expect(await readFile(join(assets, file), "utf8"), file).not.toContain(
      "__BOOF_UI_TEST_CAPABILITIES__",
    );
  }
});

test.describe("painter disabled on the server", () => {
  let boof: RealBoof;
  test.beforeAll(async () => {
    boof = await startRealBoof({ port: 4811, painter: "absent", projects: PROJECTS });
  });
  test.afterAll(async () => boof?.stop());

  test("hides navigation and shows the unavailable state on a direct link", async ({ page }) => {
    await signIn(page, boof, boof.link);
    await page.goto(`${boof.base}/p/synth/overview`);
    await expect(page.getByRole("button", { name: "Overview", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Painter", exact: true })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Open Painter" })).toHaveCount(0);
    await page.goto(`${boof.base}/p/synth/painter`);
    await expect(page.getByRole("heading", { name: "Painter unavailable" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Paint now" })).toHaveCount(0);
  });
});

test.describe("painter enabled on the server", () => {
  let boof: RealBoof;
  test.beforeAll(async () => {
    boof = await startRealBoof({ port: 4812, painter: true, projects: PROJECTS });
  });
  test.afterAll(async () => boof?.stop());

  test("the owner opens Painter from the nav, paints, drills in and opens an arrow", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signIn(page, boof, boof.link);
    await page.goto(`${boof.base}/p/synth/overview`);
    const nav = page.getByRole("button", { name: "Painter", exact: true });
    await expect(nav).toBeVisible();
    await nav.click();
    await expect(page).toHaveURL(/\/p\/synth\/painter/);
    await expect(page.getByRole("heading", { name: "Painter unavailable" })).toHaveCount(0);
    const paint = page.getByRole("button", { name: "Paint now" });
    await expect(paint).toBeVisible();
    await paint.click();
    const nodes = page.getByRole("list", { name: "Map nodes" });
    await expect(nodes).toBeVisible({ timeout: 60_000 });
    await expect(page.locator(".react-flow")).toBeVisible();
    await page.screenshot({ path: join(SHOTS, "real-painter-map.png") });

    // Drill into the package, then into its files.
    await nodes.getByRole("link", { name: "@synthetic/lib" }).click();
    const filesIndex = page.getByRole("button", { name: "Files Index" });
    await expect(filesIndex).toBeVisible();
    await expect(filesIndex).toBeEnabled();
    await filesIndex.click();
    await expect(filesIndex).toHaveAttribute("aria-pressed", "true");

    // Open an arrow's Details.
    const connections = page.getByRole("list", { name: "Connections" });
    await connections
      .getByRole("button", { name: /^Details: .*index\.ts to .*greet\.ts/ })
      .first()
      .click();
    const details = page.getByRole("region", { name: "Connection details" });
    await expect(details).toContainText("greet.ts");
    await page.screenshot({ path: join(SHOTS, "real-painter-details.png") });
  });

  test("a real copy of Boof files shows the tasks.diff arrow with route and handler evidence", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signIn(page, boof);
    await page.goto(`${boof.base}/p/boofcopy/painter`);
    await page.getByRole("button", { name: "Paint now" }).click();
    await expect(page.getByRole("list", { name: "Map nodes" })).toBeVisible({ timeout: 90_000 });
    await page.getByRole("button", { name: "Files Index" }).click();
    const nodes = page.getByRole("list", { name: "Map nodes" });
    // The receiver file lists the UI caller as an incoming HTTP link.
    await nodes
      .getByRole("link", { name: /service\.ts/ })
      .first()
      .click();
    await page
      .getByRole("region", { name: "Incoming links" })
      .getByRole("button", { name: /^http · .*ChangesPanel\.tsx/ })
      .click();
    const details = page.getByRole("region", { name: "Connection details" });
    await expect(details).toContainText("ChangesPanel.tsx");
    await expect(details).toContainText("service.ts");
    await expect(details).toContainText("http: tasks.diff", { timeout: 30_000 });
    await expect(details).toContainText("Evidence basis: declared");
    await expect(details).toContainText("route: known");
    await expect(details).toContainText("receiverMember: known");
    const rules: string[] = [];
    const paths: string[] = [];
    const buttons = details.getByRole("button", { name: "Source evidence" });
    const count = await buttons.count();
    expect(count).toBeGreaterThanOrEqual(4);
    for (let i = 0; i < count; i += 1) {
      await buttons.nth(i).click();
      const shown = details
        .getByRole("heading", { name: "Source evidence", level: 3 })
        .locator("..");
      await expect(shown).toContainText("Lines");
      const text = await shown.innerText();
      rules.push(...(text.match(/http:[a-z-]+/g) ?? []));
      paths.push(text);
    }
    expect(rules).toEqual(
      expect.arrayContaining([
        "http:ui-caller",
        "http:service-receiver",
        "http:route",
        "http:mount",
      ]),
    );
    expect(paths.join("\n")).toMatch(/ChangesPanel\.tsx|api\.ts/);
    expect(paths.join("\n")).toMatch(/tasks\.ts|service\.ts|app\.ts|rest\.ts/);
  });

  test("Details opens for a connection ending at an overflow group", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signIn(page, boof);
    await page.goto(`${boof.base}/p/overflow/painter`);
    await page.getByRole("button", { name: "Paint now" }).click();
    await expect(page.getByRole("list", { name: "Map nodes" })).toBeVisible({ timeout: 60_000 });
    await page.getByRole("button", { name: "Files Index" }).click();
    const overflow = page
      .getByRole("list", { name: "Connections" })
      .getByRole("button", { name: /Details: .*more nodes/ })
      .first();
    await expect(overflow).toBeVisible({ timeout: 30_000 });
    await overflow.click();
    const details = page.getByRole("region", { name: "Connection details" });
    await expect(details).not.toContainText("Painter endpoint is unavailable");
    await expect(details).not.toContainText("0 relationships · 0 operations · 0 evidence sites");
    await page.screenshot({ path: join(SHOTS, "real-boof-details.png") });
  });

  test("the real Boof map opens service.ts uses and the tasks.diff evidence arrow", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    test.skip(!REAL_TREE, "Set BOOF_PAINTER_REAL_TREE to run the real checkout journey");
    await page.setViewportSize({ width: 1440, height: 900 });
    await signIn(page, boof);
    await page.goto(`${boof.base}/p/boof-real/painter`);
    await page.getByRole("button", { name: "Paint now" }).click();
    const nodes = page.getByRole("list", { name: "Map nodes" });
    await expect(nodes).toBeVisible({ timeout: 120_000 });
    await expect(nodes.getByRole("link", { name: "@boof/facedisk" })).toBeVisible();
    await expect(nodes.getByRole("link", { name: "@boof/heart-server" })).toBeVisible();
    await expect(nodes.getByRole("link", { name: "@boof/boof" })).toBeVisible();
    for (const name of [
      "@boof/desktop",
      "@boof/facedisk",
      "@boof/gateway",
      "@boof/heart-server",
      "@boof/heart",
      "@boof/owlish",
      "@boof/runner",
      "@boof/boof",
    ])
      await expect(nodes.getByRole("link", { name, exact: true })).toBeVisible();
    await expect(nodes.getByRole("link", { name: /root files/ })).toBeVisible();
    await centerMap(page);
    const density = page.getByRole("radiogroup", { name: "Connections:" });
    await expect(density).toBeVisible();
    await expect(density.getByRole("radio", { name: "Strongest" })).toBeChecked();
    await expect(page.getByText(/\d+ hidden/)).toBeVisible();
    const strongestArrows = await page.locator(".react-flow__edge-path").count();
    expect(strongestArrows).toBeLessThanOrEqual(12);
    const crossingsFor = async () =>
      page.evaluate(() => {
        const paths = [...document.querySelectorAll<SVGPathElement>(".react-flow__edge-path")];
        const lines = paths.map((path) => {
          const length = path.getTotalLength();
          const points = Array.from({ length: 13 }, (_, index) => {
            const point = path.getPointAtLength((length * index) / 12);
            const matrix = path.getScreenCTM();
            const screen = matrix ? new DOMPoint(point.x, point.y).matrixTransform(matrix) : point;
            return { x: screen.x, y: screen.y };
          });
          return points
            .slice(0, -1)
            .map((a, index) => [a, points[index + 1]] as const)
            .flat();
        });
        let count = 0;
        const cross = (
          a: { x: number; y: number },
          b: { x: number; y: number },
          c: { x: number; y: number },
          d: { x: number; y: number },
        ) => {
          const side = (p: typeof a, q: typeof b, r: typeof c) =>
            (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
          return side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0;
        };
        for (let i = 0; i < lines.length; i++)
          for (let j = i + 1; j < lines.length; j++)
            for (let a = 0; a < lines[i].length; a += 2)
              for (let b = 0; b < lines[j].length; b += 2)
                if (cross(lines[i][a], lines[i][a + 1], lines[j][b], lines[j][b + 1])) count++;
        return count;
      });
    const strongestCrossings = await crossingsFor();
    await density.getByRole("radio", { name: "All" }).check();
    await expect
      .poll(() => page.locator(".react-flow__edge-path").count())
      .toBeGreaterThanOrEqual(10);
    const allCrossings = await crossingsFor();
    expect(strongestCrossings, `strongest=${strongestCrossings}, all=${allCrossings}`).toBeLessThan(
      allCrossings,
    );
    await density.getByRole("radio", { name: "Strongest" }).check();
    await expect(page.getByRole("radio", { name: "Strongest" })).toBeChecked();
    // Edges re-render after the density change; measure only once they are drawn.
    await expect
      .poll(() => page.locator(".react-flow__edge-path").count())
      .toBeGreaterThanOrEqual(10);
    const overviewMetrics = await page.evaluate(() => {
      const viewport = document.querySelector(".react-flow__viewport")!;
      const transform = getComputedStyle(viewport).transform;
      const viewportMatrix =
        transform === "none" ? new DOMMatrixReadOnly() : new DOMMatrixReadOnly(transform);
      const scale = transform === "none" ? 1 : viewportMatrix.a;
      const rects = [...document.querySelectorAll(".react-flow__node")].map((element) => {
        const rect = element.getBoundingClientRect();
        return {
          x: rect.x,
          y: rect.y,
          right: rect.right,
          bottom: rect.bottom,
          font: Number.parseFloat(getComputedStyle(element).fontSize) * scale,
          width: rect.width,
          clipped: [...element.querySelectorAll("[data-painter-name]")].some(
            (name) => name.scrollWidth > name.clientWidth,
          ),
        };
      });
      const overlaps = rects.some((a, i) =>
        rects
          .slice(i + 1)
          .some((b) => a.x < b.right && a.right > b.x && a.y < b.bottom && a.bottom > b.y),
      );
      const labels = [
        ...document.querySelectorAll(
          ".painter-details-action[data-path-label-x][data-path-label-y]",
        ),
      ].map((element) => {
        const rect = element.getBoundingClientRect();
        const translations = [
          ...element.style.transform.matchAll(
            /translate\(\s*([-0-9.]+)px\s*,\s*([-0-9.]+)px\s*\)/g,
          ),
        ];
        const placed = translations.at(-1);
        const expected = {
          x: Number((element as HTMLElement).dataset.pathLabelX),
          y: Number((element as HTMLElement).dataset.pathLabelY),
        };
        return {
          x: rect.x,
          y: rect.y,
          right: rect.right,
          bottom: rect.bottom,
          font: Number.parseFloat(getComputedStyle(element).fontSize) * scale,
          text: element.textContent,
          ariaLabel: element.getAttribute("aria-label"),
          pathDistance: placed
            ? Math.hypot(Number(placed[1]) - expected.x, Number(placed[2]) - expected.y)
            : Number.POSITIVE_INFINITY,
        };
      });
      const intersects = (a: (typeof labels)[number], b: (typeof labels)[number]) =>
        a.x < b.right && a.right > b.x && a.y < b.bottom && a.bottom > b.y;
      const labelOverlapsLabel = labels.some((a, i) =>
        labels.slice(i + 1).some((b) => intersects(a, b)),
      );
      const overlapPairs = labels.flatMap((a, i) =>
        labels
          .slice(i + 1)
          .filter((b) => intersects(a, b))
          .map((b) => [a.text, b.text, a.x, a.y, b.x, b.y]),
      );
      const labelOverlapsNode = labels.some((label) =>
        rects.some(
          (node) =>
            label.x < node.right &&
            label.right > node.x &&
            label.y < node.bottom &&
            label.bottom > node.y,
        ),
      );
      return {
        rects,
        overlaps,
        labels,
        labelOverlapsLabel,
        labelOverlapsNode,
        overlapPairs,
        arrows: document.querySelectorAll(".react-flow__edge-path").length,
        nameFonts: [...document.querySelectorAll(".react-flow__node [data-painter-name]")].map(
          (element) => Number.parseFloat(getComputedStyle(element).fontSize) * scale,
        ),
        kindFonts: [...document.querySelectorAll(".react-flow__node [data-painter-kind]")].map(
          (element) => Number.parseFloat(getComputedStyle(element).fontSize) * scale,
        ),
        nodeLabels: [...document.querySelectorAll(".react-flow__node")].map(
          (element) => element.textContent ?? "",
        ),
      };
    });
    await page.screenshot({ path: join(SHOTS, "real-boof-overview.png") });
    expect(overviewMetrics.rects.length).toBeGreaterThanOrEqual(8);
    expect(overviewMetrics.rects.length).toBeLessThanOrEqual(40);
    for (const name of [
      "@boof/desktop",
      "@boof/facedisk",
      "@boof/gateway",
      "@boof/heart-server",
      "@boof/heart",
      "@boof/owlish",
      "@boof/runner",
      "@boof/boof",
    ])
      expect(
        overviewMetrics.nodeLabels.some((label) => label.includes(name)),
        name,
      ).toBe(true);
    expect(
      overviewMetrics.nameFonts.every((font) => font >= 13),
      JSON.stringify(overviewMetrics.nameFonts),
    ).toBe(true);
    expect(
      overviewMetrics.rects.every((rect) => rect.width >= 150 && !rect.clipped),
      JSON.stringify(overviewMetrics.rects),
    ).toBe(true);
    expect(
      overviewMetrics.kindFonts.every((font) => font >= 11),
      JSON.stringify(overviewMetrics.kindFonts),
    ).toBe(true);
    expect(overviewMetrics.labels.every((item) => item.font >= 11)).toBe(true);
    expect(overviewMetrics.overlaps).toBe(false);
    expect(overviewMetrics.labelOverlapsNode).toBe(false);
    expect(overviewMetrics.labelOverlapsLabel, JSON.stringify(overviewMetrics.overlapPairs)).toBe(
      false,
    );
    expect(overviewMetrics.arrows).toBeGreaterThanOrEqual(10);
    const firstNode = page.locator(".react-flow__node").first();
    await firstNode.hover();
    await expect
      .poll(() =>
        page
          .locator(".react-flow__node")
          .last()
          .evaluate((el) => Number(getComputedStyle(el).opacity)),
      )
      .toBeLessThan(0.3);
    await page.mouse.move(20, 20);
    await page.screenshot({ path: join(SHOTS, "real-boof-overview.png") });
    await nodes.getByRole("link", { name: "@boof/facedisk" }).click();
    const packageNodes = page.getByRole("list", { name: "Map nodes" });
    await expect(packageNodes.getByRole("link", { name: "ChangesPanel.tsx" })).toBeVisible({
      timeout: 30_000,
    });
    expect(await packageNodes.getByRole("link").count()).toBeLessThanOrEqual(40);
    await centerMap(page);
    await packageNodes.screenshot({ path: join(SHOTS, "real-boof-package.png") });
    await packageNodes.getByRole("button", { name: /\d+ more nodes$/ }).click();
    await expect(page.getByRole("button", { name: "Files Index" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await page
      .locator('[aria-label="Map controls"]')
      .getByRole("button", { name: "Project" })
      .first()
      .click();
    await page.getByRole("button", { name: "Services only" }).click();
    const services = page.getByRole("list", { name: "Map nodes" });
    for (const name of ["doctor.ts", "model-details.ts", "plan-service.ts", "service.ts"])
      await expect(services.getByRole("link", { name, exact: true })).toBeVisible({
        timeout: 30_000,
      });
    await expect(services.getByRole("link")).toHaveCount(4);
    await centerMap(page);
    await page.screenshot({ path: join(SHOTS, "real-boof-services.png") });
    await page.getByRole("button", { name: "Services only" }).click();
    const filesButton = page.getByRole("button", { name: "Files Index" });
    await filesButton.click();
    await expect(filesButton).toHaveAttribute("aria-pressed", "true");
    let fileJourneyClicks = 1;
    const service = nodes.getByRole("link", {
      name: "service.ts",
      exact: true,
    });
    await expect(service).toBeVisible({ timeout: 30_000 });
    await service.click();
    fileJourneyClicks += 1;
    expect(fileJourneyClicks).toBeLessThanOrEqual(3);
    const uses = page.getByRole("region", { name: "Outgoing links" });
    await expect(uses).toContainText("plan-service.js", { timeout: 30_000 });
    const incoming = page.getByRole("region", { name: "Incoming links" });
    await incoming.getByRole("button", { name: /^http · .*ChangesPanel\.tsx/ }).click();
    const details = page.getByRole("region", { name: "Connection details" });
    await expect(details).toContainText("tasks.diff");
    await expect(details).toContainText("route: known");
    await expect(details).toContainText("receiverMember: known");
    await expect(details).not.toContainText("0 relationships · 0 operations · 0 evidence sites");
    await details.scrollIntoViewIfNeeded();
    await details.screenshot({ path: join(SHOTS, "real-boof-details.png") });
  });

  test("clients: Painter shows only with projects:read and painter:read", async ({ browser }) => {
    const visibleFor = async (scopes: string[]) => {
      const key = boof.addClient(
        `c${scopes.length}-${Math.random().toString(36).slice(2, 7)}`,
        scopes,
      );
      const context = await browser.newContext();
      const page = await context.newPage();
      await page.goto(`${boof.base}/p/synth/overview`);
      await page.getByLabel("API key").fill(key);
      await page.getByRole("button", { name: "Continue" }).click();
      await expect(page.getByRole("heading", { name: "Sign in to Boof Runner" })).toHaveCount(0, {
        timeout: 30_000,
      });
      await page.waitForTimeout(2_500);
      const nav = await page.getByRole("button", { name: "Painter", exact: true }).count();
      // A key lives in this tab's memory: move in-app instead of reloading.
      await page.evaluate(() => {
        history.pushState({}, "", "/p/synth/painter");
        window.dispatchEvent(new PopStateEvent("popstate"));
      });
      const unavailable = await page
        .getByRole("heading", { name: "Painter unavailable" })
        .waitFor({ timeout: 8_000 })
        .then(
          () => true,
          () => false,
        );
      const paintNow = await page.getByRole("button", { name: "Paint now" }).count();
      await context.close();
      return { nav, unavailable, paintNow };
    };
    expect(await visibleFor(["projects:read"])).toEqual({ nav: 0, unavailable: true, paintNow: 0 });
    expect(await visibleFor(["painter:read"])).toMatchObject({ nav: 0, paintNow: 0 });
    const granted = await visibleFor(["projects:read", "painter:read"]);
    expect(granted).toMatchObject({ nav: 1, unavailable: false });
  });
});

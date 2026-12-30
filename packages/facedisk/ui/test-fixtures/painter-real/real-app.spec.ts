import { expect, test, type Page } from "@playwright/test";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { TaskStore } from "../../../../heart/src/store.js";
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

const FULL_SCOPES = [
  "projects:read",
  "painter:read",
  "painter:refresh",
  "painter:edit",
  "tasks:read",
  "tasks:write",
];

/** Moves a task to done by the store's own legal steps, as the runner would. */
async function markDoneInStore(root: string, id: string) {
  const entries = await readdir(root, { recursive: true });
  const file = entries.find((entry) => entry.endsWith(`tasks/drafts/${id}.md`));
  if (!file) throw new Error(`task file for ${id} not found`);
  const store = new TaskStore(join(root, file, "..", "..", ".."));
  await store.transition(id, "pending");
  await store.transition(id, "running");
  await store.transition(id, "done");
}

/** Paints the project the first time; a later visit already has a map. */
async function paintIfNeeded(page: Page) {
  const paint = page.getByRole("button", { name: "Paint now" });
  const card = page.getByTestId("painter-module-card").first();
  await expect(paint.or(card)).toBeVisible({ timeout: 30_000 });
  if (await paint.isVisible()) await paint.click();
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

  test("the owner opens Painter from the nav, paints, opens a module and an arrow", async ({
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
    const cards = page.getByTestId("painter-module-card");
    await expect(cards.first()).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId("painter-section-frame")).toHaveCount(0);
    await expect(page.getByTestId("painter-file-card")).toHaveCount(0);
    await page.screenshot({ path: join(SHOTS, "real-painter-map.png") });

    // The lib module opens its own canvas of files; its arrow's Details opens in the panel.
    await cards
      .filter({
        has: page.getByTestId("painter-card-name").getByText("@synthetic/lib", { exact: true }),
      })
      .getByTestId("painter-card-open")
      .click();
    await expect(page.getByTestId("painter-file-card").first()).toBeVisible();
    await page.getByRole("button", { name: "Files", exact: true }).click();
    await expect(page.getByTestId("painter-file-totals")).toContainText("total");
    await page.getByRole("button", { name: "Connections" }).click();
    await page
      .getByRole("list", { name: "Connections list" })
      .getByRole("button", { name: /^Details: / })
      .first()
      .click();
    const details = page.getByRole("region", { name: "Connection details" });
    await expect(details).toContainText("import");
    await page.screenshot({ path: join(SHOTS, "real-painter-details.png") });
  });

  test("authoring: modules, multi-select, prompts, task status text, Map changes, permissions", async ({
    page,
    browser,
  }) => {
    test.setTimeout(240_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await signIn(page, boof);
    // The signed-in browser session owns the saved edits, so the API checks run inside the page.
    const api = (path: string, init?: { method?: string; body?: string }) =>
      page.evaluate(
        async ([route, request]) => {
          const response = await fetch(`/api/v1/projects/synth${route}`, {
            ...request,
            headers: { "content-type": "application/json" },
          });
          return response.json();
        },
        [path, init ?? {}] as const,
      ) as Promise<any>;

    // 1. Module cards, no frames.
    await page.goto(`${boof.base}/p/synth/painter`);
    await paintIfNeeded(page);
    const cards = page.getByTestId("painter-module-card");
    await expect(cards.first()).toBeVisible({ timeout: 60_000 });
    const count = await cards.count();
    expect(count).toBeGreaterThanOrEqual(2);
    await expect(page.getByTestId("painter-section-frame")).toHaveCount(0);
    const ids = await cards.evaluateAll((els) => els.map((el) => el.getAttribute("data-card-id")!));
    const first = page.locator(`[data-testid="painter-module-card"][data-card-id="${ids[0]}"]`);
    const firstName = (await first.getByTestId("painter-card-name").textContent())!.trim();
    await page.screenshot({ path: join(SHOTS, "authoring-1-module-cards.png") });

    // 2. Details is a separate action from opening; Rename display label is map-only and persists.
    await first.getByTestId("painter-card-details").click();
    const panel = page.getByTestId("painter-panel");
    await expect(panel.getByRole("region", { name: "Module details" })).toBeVisible();
    await expect(cards).toHaveCount(count);
    await panel.getByRole("textbox", { name: /Rename display label/ }).fill("Renamed module");
    await panel.getByRole("button", { name: "Rename label" }).click();
    await expect(first.getByTestId("painter-card-name")).toHaveText("Renamed module", {
      timeout: 30_000,
    });
    await page.reload();
    await expect(first.getByTestId("painter-card-name")).toHaveText("Renamed module", {
      timeout: 60_000,
    });
    await page.getByRole("button", { name: "Coverage" }).click();
    await page.getByRole("button", { name: "Paint now" }).click();
    await expect(first.getByTestId("painter-card-name")).toHaveText("Renamed module", {
      timeout: 60_000,
    });
    await expect(cards).toHaveCount(count);
    expect(firstName).not.toBe("Renamed module");

    // 3. Ctrl-click selects several cards without opening them; chips list the targets.
    await page.keyboard.press("Escape");
    await cards
      .nth(0)
      .getByTestId("painter-card-open")
      .click({ modifiers: ["Control"] });
    await cards
      .nth(1)
      .getByTestId("painter-card-open")
      .click({ modifiers: ["Control"] });
    await expect(cards).toHaveCount(count);
    await expect(
      page.getByRole("list", { name: "Prompt targets" }).getByRole("listitem"),
    ).toHaveCount(2);
    await expect(page.getByTestId("prompt-scope-preview")).toBeVisible();
    const targets = page.getByRole("list", { name: "Prompt targets" }).getByRole("button");
    while ((await targets.count()) > 0) await targets.first().click();

    // 4. Add prompt on a module: the task exists with scope files and relations.
    await cards.nth(0).getByTestId("painter-card-details").click();
    await page
      .getByTestId("painter-panel")
      .getByRole("button", { name: "Add prompt", exact: true })
      .click();
    await page.getByRole("textbox", { name: "Prompt text" }).fill("Improve this flow safely");
    await page.getByRole("button", { name: "Create draft task" }).click();
    await expect(
      page.getByTestId("painter-panel").getByText("Improve this flow safely").first(),
    ).toBeVisible({
      timeout: 30_000,
    });
    await expect
      .poll(async () => (await api("/tasks/improve-this-flow-safely?include=log")).body?.prompt)
      .toBeTruthy();
    const task = await api("/tasks/improve-this-flow-safely?include=log");
    expect(task.body.prompt).toContain("Painter scope (");
    expect(task.body.prompt).toContain("Files:");
    expect(task.body.prompt).toContain("Relations:");
    expect(task.body.prompt).toContain("Evidence paths:");
    expect(task.frontmatter.status).toBe("draft");
    expect(task.frontmatter.labels).toContain(`painter-${ids[0]}`);

    // An arrow prompt from the connection Details (arrows are relations).
    await page.getByRole("button", { name: "Close panel" }).click();
    await page.getByTestId("painter-bundle").first().click();
    await page.getByRole("button", { name: "Add prompt for this arrow" }).click();
    await page.getByRole("textbox", { name: "Prompt text" }).fill("Tighten this arrow");
    await page.getByRole("button", { name: "Create draft task" }).click();
    await expect
      .poll(async () => (await api("/tasks/tighten-this-arrow?include=log")).frontmatter?.status)
      .toBe("draft");
    const arrowTask = await api("/tasks/tighten-this-arrow?include=log");
    expect(arrowTask.body.prompt).toContain("Relations:");
    expect(arrowTask.frontmatter.labels.some((l: string) => l.startsWith("painter-r_"))).toBe(true);

    // 5. Card status text, live. A draft is never shown as queued; done offers Map changes.
    await page.getByRole("button", { name: "Close panel" }).click();
    const status = first.getByTestId("painter-card-status");
    await expect(status).toHaveText("1 draft", { timeout: 30_000 });
    await page.screenshot({ path: join(SHOTS, "authoring-3-draft-status.png") });
    await markDoneInStore(boof.root, "improve-this-flow-safely");
    await expect
      .poll(async () => (await api("/tasks/improve-this-flow-safely")).frontmatter?.status, {
        timeout: 30_000,
      })
      .toBe("done");
    await expect(status).toHaveText("Done · Review", { timeout: 30_000 });
    await status.click();
    const changes = page.getByRole("button", {
      name: "Map changes for Improve this flow safely",
    });
    await expect(changes).toBeVisible();
    await page.screenshot({ path: join(SHOTS, "authoring-4-done-map-changes.png") });
    await changes.click();
    await expect(page).toHaveURL(/task=improve-this-flow-safely/);
    await expect(page.getByRole("region", { name: "Task changes" })).toBeVisible();

    // 6. Permission variants.
    const variant = async (scopes: string[]) => {
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const clientKey = boof.addClient(`variant-${scopes.length}-${Math.random()}`, scopes);
      const other = await context.newPage();
      await other.goto(`${boof.base}/p/synth/painter`);
      // The sign-in form can re-render once as the first request is refused, dropping what was typed.
      await expect(async () => {
        const input = other.getByLabel("API key");
        if (await input.count()) {
          await input.fill(clientKey);
          await other.getByRole("button", { name: "Continue" }).click();
        }
        await expect(other.getByTestId("painter-module-card").first()).toBeVisible({
          timeout: 5_000,
        });
      }).toPass({ timeout: 60_000 });
      return { other, clientKey };
    };
    const promptRequest = (clientKey: string) =>
      fetch(`${boof.base}/api/v1/projects/synth/painter`, {
        method: "POST",
        headers: { authorization: `Bearer ${clientKey}`, "content-type": "application/json" },
        body: JSON.stringify({
          request: {
            action: "prompt",
            at: "00000000-0000-0000-0000-000000000000",
            targets: [`n_${"0".repeat(32)}`],
            text: "x",
          },
        }),
      });
    const noTasks = await variant(FULL_SCOPES.filter((scope) => scope !== "tasks:write"));
    await noTasks.other.getByTestId("painter-card-details").first().click();
    await noTasks.other
      .getByTestId("painter-panel")
      .getByRole("button", { name: "Add prompt", exact: true })
      .click();
    await noTasks.other.getByRole("textbox", { name: "Prompt text" }).fill("Should not run");
    await expect(noTasks.other.getByRole("button", { name: "Create draft task" })).toBeDisabled();
    await expect(noTasks.other.getByText("needs the tasks:write permission")).toBeVisible();
    // The server refuses it too, not just the button.
    expect((await promptRequest(noTasks.clientKey)).status).toBe(403);
    await noTasks.other.screenshot({ path: join(SHOTS, "authoring-5-no-tasks-write.png") });
    const noEdit = await variant(FULL_SCOPES.filter((scope) => scope !== "painter:edit"));
    await noEdit.other.getByTestId("painter-card-details").first().click();
    await expect(
      noEdit.other.getByRole("textbox", { name: /Rename display label/ }),
    ).toBeDisabled();
    await expect(noEdit.other.getByRole("button", { name: "Rename label" })).toBeDisabled();
    await noEdit.other.screenshot({ path: join(SHOTS, "authoring-6-no-painter-edit.png") });
    // Read-only navigation still works without painter:edit.
    await noEdit.other.getByRole("button", { name: "Close panel" }).click();
    await noEdit.other.getByTestId("painter-card-open").first().click();
    await expect(noEdit.other.getByTestId("painter-file-card").first()).toBeVisible();
  });

  test("a real copy of Boof files shows the tasks.diff arrow with route and handler evidence", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signIn(page, boof);
    await page.goto(`${boof.base}/p/boofcopy/painter`);
    await page.getByRole("button", { name: "Paint now" }).click();
    await expect(page.getByTestId("painter-module-card").first()).toBeVisible({ timeout: 90_000 });
    // Search finds the receiver file anywhere in the map and opens its containing module.
    const search = page.getByRole("searchbox", { name: "Search the map" });
    await search.fill("services/service.ts");
    await search.press("Enter");
    await page
      .getByRole("list", { name: "Search matches" })
      .getByRole("button", { name: /api\/services\/service\.ts$/ })
      .first()
      .click();
    // The receiver file lists the UI caller as an incoming HTTP link.
    const incoming = page.getByRole("region", { name: "Incoming links" });
    await expect(incoming).toContainText("ChangesPanel.tsx", { timeout: 30_000 });
    await incoming
      .getByRole("button", { name: /^Details: ChangesPanel\.tsx to service\.ts/ })
      .click();
    const details = page.getByRole("region", { name: "Connection details" });
    await expect(details).toContainText("ChangesPanel.tsx");
    await expect(details).toContainText("service.ts");
    await expect(details).toContainText("http: tasks.diff", { timeout: 30_000 });
    await expect(details).toContainText("Evidence basis: matched");
    await expect(details).toContainText("route: known");
    await expect(details).toContainText("receiverMember: known");
    const rules: string[] = [];
    const paths: string[] = [];
    const count = await details.getByRole("button", { name: /^Source evidence \d+ for/ }).count();
    expect(count).toBeGreaterThanOrEqual(4);
    for (let i = 0; i < count; i += 1) {
      await details
        .getByRole("button", { name: /^Source evidence \d+ for/ })
        .nth(i)
        .click();
      const shown = page.getByRole("region", { name: "Evidence" });
      await expect(shown).toContainText("Lines");
      const text = await shown.innerText();
      rules.push(...(text.match(/http:[a-z-]+/g) ?? []));
      paths.push(text);
      await shown.getByRole("button", { name: "Back" }).click();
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

  test("the 240-file overflow source keeps every canvas within 12 + 4 cards and Browse lists every file once", async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await signIn(page, boof);
    await page.goto(`${boof.base}/p/overflow/painter`);
    await page.getByRole("button", { name: "Paint now" }).click();
    const cards = page.getByTestId("painter-module-card");
    await expect(cards.first()).toBeVisible({ timeout: 60_000 });
    expect(await cards.count()).toBeLessThanOrEqual(12);
    await expect(page.getByTestId("painter-file-card")).toHaveCount(0);
    await expect(page.getByTestId("painter-boundary-card")).toHaveCount(0);
    // Drill down through automatic groups: every canvas obeys the caps until files appear.
    for (let depth = 0; depth < 6; depth += 1) {
      const files = await page.getByTestId("painter-file-card").count();
      expect((await cards.count()) + files).toBeLessThanOrEqual(12);
      expect(await page.getByTestId("painter-boundary-card").count()).toBeLessThanOrEqual(4);
      if (files > 0) break;
      // A long chain extends past the canvas (pan and the minimap reach the rest): open a card in view.
      const canvas = (await page.getByTestId("painter-canvas").boundingBox())!;
      let opened = false;
      for (const card of await cards.all()) {
        const box = await card.boundingBox();
        if (box && box.x >= canvas.x && box.x + box.width <= canvas.x + canvas.width) {
          await card.getByTestId("painter-card-open").click();
          opened = true;
          break;
        }
      }
      expect(opened).toBe(true);
      await expect(page).toHaveURL(/sec=/);
      await page.waitForTimeout(400);
    }
    // A connection at a leaf canvas opens its Details without an unavailable-endpoint error.
    const bundle = page.getByTestId("painter-bundle").first();
    if (await bundle.count()) {
      await bundle.click();
      const details = page.getByRole("region", { name: "Connection details" });
      await expect(details).toBeVisible();
      await expect(details).not.toContainText("Painter endpoint is unavailable");
      // Known gap (server): the connection action returns no items for some file pairs in this 240-file
      // chain even though the card says "1 import"; the panel must still open without an error.
      await page.getByRole("button", { name: "Close panel" }).click();
    }
    await page.screenshot({ path: join(SHOTS, "real-boof-details.png") });
    // Browse reaches all 240 source files exactly once (the list pages past 200).
    await page.getByRole("button", { name: "Files", exact: true }).click();
    await expect(page.getByTestId("painter-file-totals")).toContainText("240 application");
    const more = page.getByRole("button", { name: /^Show more/ });
    if (await more.count()) await more.click();
    await expect(page.getByTestId("painter-file-row")).toHaveCount(241, { timeout: 30_000 });
    const rows = await page.getByTestId("painter-file-row").allTextContents();
    expect(new Set(rows).size).toBe(rows.length);
    expect(rows.filter((row) => /src\/node-\d{3}\.ts$/.test(row))).toHaveLength(240);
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
    await expect(page.getByTestId("painter-module-card").first()).toBeVisible({ timeout: 120_000 });
    expect(await page.getByTestId("painter-module-card").count()).toBeLessThanOrEqual(12);
    const search = page.getByRole("searchbox", { name: "Search the map" });
    await search.fill("service.ts");
    await search.press("Enter");
    await page
      .getByRole("list", { name: "Search matches" })
      .getByRole("button", { name: /service\.ts$/ })
      .first()
      .click();
    const incoming = page.getByRole("region", { name: "Incoming links" });
    await expect(incoming).toBeVisible({ timeout: 30_000 });
  });

  test("clients: Painter shows only with projects:read and painter:read", async ({ browser }) => {
    const visibleFor = async (scopes: string[]) => {
      const key = boof.addClient(
        `c${scopes.length}-${Math.random().toString(36).slice(2, 7)}`,
        scopes,
      );
      // The server re-reads clients.json at most every 5 s (ClientCache), so a key added through
      // the CLI right after another client's request is refused until that window passes.
      await new Promise((resolve) => setTimeout(resolve, 5_200));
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

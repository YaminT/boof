import { expect, test, type Page } from "@playwright/test";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { treeNodes, nodeOf, expectCleanTree, treeMetrics } from "./tree-oracle.js";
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
  const card = page.locator('[data-testid="painter-tree-node"][data-tree-kind="module"]').first();
  await expect(paint.or(card)).toBeVisible({ timeout: 30_000 });
  if (await paint.isVisible()) await paint.click();
}

async function signIn(page: Page, boof: RealBoof, link = boof.signinLink()) {
  await page.goto(link);
  await expect(page).not.toHaveURL(/auth\/browser/);
}

/** Freeze a new baseline from owner/file inventory and canonical server reads, independently of the DOM. */
async function recordBaseline(page: Page, project: string) {
  const baseline = await page.evaluate(async (pid) => {
    const run = async (request: Record<string, unknown>) => {
      const response = await fetch(`/api/v1/projects/${pid}/painter`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ request }),
      });
      if (!response.ok) throw new Error(await response.text());
      return (await response.json()).result;
    };
    const status = await run({ action: "status" });
    const at = status.publication.id;
    const overview = await run({
      action: "view",
      at,
      scope: "overview",
      includeRelationships: false,
    });
    const cards = overview.projection.cards;
    const files = [];
    let cursor: string | undefined;
    do {
      const result = await run({
        action: "files",
        at,
        pageSize: 200,
        ...(cursor ? { cursor } : {}),
      });
      files.push(...result.items);
      cursor = result.nextCursor;
    } while (cursor);
    const matrix = await run({
      action: "view",
      at,
      presentation: "dependencies",
      scope: "overview",
      axisIds: cards.map((card: any) => card.id),
    });
    cursor = matrix.nextCursor;
    while (cursor) {
      const result = await run({
        action: "view",
        at,
        presentation: "dependencies",
        scope: "overview",
        axisIds: cards.map((card: any) => card.id),
        cursor,
      });
      matrix.rows.push(...result.rows);
      cursor = result.nextCursor;
    }
    const children: Record<string, any[]> = {};
    for (const card of cards) {
      if (card.kind !== "file")
        children[card.id] = (
          await run({ action: "view", at, scope: card.id, includeRelationships: false })
        ).projection.cards;
    }
    return {
      publication: status.publication,
      owner: status.ownerState,
      cards,
      children,
      files,
      matrix,
    };
  }, project);
  expect(new Set(baseline.files.map((file) => file.id)).size).toBe(baseline.files.length);
  expect(baseline.matrix.rows).toHaveLength(baseline.matrix.totalPairs);
  for (const card of baseline.cards) {
    expect(baseline.children[card.id].length).toBeLessThanOrEqual(12);
    if (card.kind === "module")
      expect(
        baseline.files.filter(
          (file) =>
            file.sectionId === card.id ||
            file.ancestors.some((ancestor) => ancestor.id === card.id),
        ),
      ).toHaveLength(card.fileCount);
  }
  await writeFile(
    join(SHOTS, `tree2-${project}-manifest.json`),
    JSON.stringify(
      {
        sourceCommit: execFileSync("git", ["rev-parse", "HEAD"], {
          cwd: repoRoot,
          encoding: "utf8",
        }).trim(),
        baseline:
          "Current uncommitted source copy; new baseline, not the historical nine-module screenshot",
        ...baseline,
      },
      null,
      2,
    ),
  );
  return baseline;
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
    // An unpainted project paints itself once on first open; no click is needed.
    const cards = page.locator('[data-testid="painter-tree-node"][data-tree-kind="module"]');
    await expect(cards.first()).toBeVisible({ timeout: 60_000 });
    await expect(page.getByText("No map yet")).toHaveCount(0);
    await expect(page.getByTestId("painter-section-frame")).toHaveCount(0);
    await expect(page.locator('[data-tree-kind="file"]')).toHaveCount(0);
    await page.screenshot({ path: join(SHOTS, "real-painter-map.png") });

    // Chevron expands containment only; a node body opens directional dependency lists.
    await nodeOf(page, "@synthetic/lib").getByTestId("painter-node-expand").click();
    // The package owns its manifest plus its two source files, each exactly once.
    await expect(page.locator('[data-tree-kind="file"]')).toHaveCount(3);
    await expect(page.locator('[data-tree-kind="file"]')).toContainText([
      "package.json",
      "greet.ts",
      "index.ts",
    ]);
    await expect(page.getByTestId("painter-panel")).toHaveCount(0);
    await page.getByRole("button", { name: "Files", exact: true }).click();
    await expect(page.getByTestId("painter-file-totals")).toContainText("total");
    await page.getByRole("button", { name: "Close panel" }).click();
    await nodeOf(page, "@synthetic/app").getByTestId("painter-node-select").click();
    await page
      .getByRole("region", { name: "Uses", exact: true })
      .getByRole("button", { name: /^Details:/ })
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
    const cards = page.locator('[data-testid="painter-tree-node"][data-tree-kind="module"]');
    await expect(cards.first()).toBeVisible({ timeout: 60_000 });
    const count = await cards.count();
    expect(count).toBeGreaterThanOrEqual(2);
    await expect(page.getByTestId("painter-section-frame")).toHaveCount(0);
    const ids = await cards.evaluateAll((els) => els.map((el) => el.getAttribute("data-tree-id")!));
    const first = page.locator(`[data-testid="painter-tree-node"][data-tree-id="${ids[0]}"]`);
    const firstName = (await first.getByTestId("painter-node-name").textContent())!.trim();
    await page.screenshot({ path: join(SHOTS, "authoring-1-module-cards.png") });

    // 2. Details is a separate action from opening; Rename display label is map-only and persists.
    await first.getByTestId("painter-node-select").click();
    const panel = page.getByTestId("painter-panel");
    await expect(panel.getByRole("region", { name: "Module details" })).toBeVisible();
    await expect(cards).toHaveCount(count);
    await panel.getByRole("textbox", { name: /Rename display label/ }).fill("Renamed module");
    await panel.getByRole("button", { name: "Rename label" }).click();
    await expect(first.getByTestId("painter-node-name")).toHaveText("Renamed module", {
      timeout: 30_000,
    });
    await page.reload();
    await expect(first.getByTestId("painter-node-name")).toHaveText("Renamed module", {
      timeout: 60_000,
    });
    await page.getByRole("button", { name: "Coverage" }).click();
    await page.getByRole("button", { name: "Paint now" }).click();
    await expect(first.getByTestId("painter-node-name")).toHaveText("Renamed module", {
      timeout: 60_000,
    });
    await expect(cards).toHaveCount(count);
    expect(firstName).not.toBe("Renamed module");

    // 3. Ctrl-click selects several cards without opening them; chips list the targets.
    await page.keyboard.press("Escape");
    await cards
      .nth(0)
      .getByTestId("painter-node-select")
      .click({ modifiers: ["Control"] });
    await cards
      .nth(1)
      .getByTestId("painter-node-select")
      .click({ modifiers: ["Control"] });
    await expect(cards).toHaveCount(count);
    await expect(
      page.getByRole("list", { name: "Prompt targets" }).getByRole("listitem"),
    ).toHaveCount(2);
    await expect(page.getByTestId("prompt-scope-preview")).toBeVisible();
    const targets = page.getByRole("list", { name: "Prompt targets" }).getByRole("button");
    while ((await targets.count()) > 0) await targets.first().click();

    // 4. Add prompt on a module: the task exists with scope files and relations.
    // The renamed module sorts to a new position, so address it by its canonical id.
    await first.getByTestId("painter-node-select").click();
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
    await first.getByTestId("painter-node-select").click();
    await page
      .getByTestId("painter-uses")
      .getByRole("button", { name: /^Details:/ })
      .first()
      .click();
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
    const status = first.getByTestId("painter-node-status");
    await expect(status).toHaveAttribute("data-state", "draft", { timeout: 30_000 });
    await first.getByTestId("painter-node-select").click();
    await expect(page.getByTestId("painter-details-tasks")).toContainText("draft");
    await page.screenshot({ path: join(SHOTS, "authoring-3-draft-status.png") });
    await markDoneInStore(boof.root, "improve-this-flow-safely");
    await expect
      .poll(async () => (await api("/tasks/improve-this-flow-safely")).frontmatter?.status, {
        timeout: 30_000,
      })
      .toBe("done");
    // The connection task also rolls up onto the source; complete it through legal fake transitions too.
    await markDoneInStore(boof.root, "tighten-this-arrow");
    await expect(status).toHaveAttribute("data-state", "done", { timeout: 30_000 });
    await expect(page.getByTestId("painter-details-tasks")).toHaveText("Done · Review");
    await page.getByRole("tab", { name: "Tasks", exact: true }).click();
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
        await expect(
          other.locator('[data-testid="painter-tree-node"][data-tree-kind="module"]').first(),
        ).toBeVisible({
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
    await noTasks.other
      .locator('[data-testid="painter-tree-node"][data-tree-kind="module"]')
      .first()
      .getByTestId("painter-node-select")
      .click();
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
    await noEdit.other
      .locator('[data-testid="painter-tree-node"][data-tree-kind="module"]')
      .first()
      .getByTestId("painter-node-select")
      .click();
    await expect(
      noEdit.other.getByRole("textbox", { name: /Rename display label/ }),
    ).toBeDisabled();
    await expect(noEdit.other.getByRole("button", { name: "Rename label" })).toBeDisabled();
    await noEdit.other.screenshot({ path: join(SHOTS, "authoring-6-no-painter-edit.png") });
    // Read-only navigation still works without painter:edit.
    await noEdit.other.getByRole("button", { name: "Close panel" }).click();
    await noEdit.other
      .locator('[data-testid="painter-tree-node"][data-tree-kind="module"]')
      .first()
      .getByTestId("painter-node-expand")
      .click();
    await expect(noEdit.other.locator('[data-tree-kind="file"]').first()).toBeVisible();
  });

  test("a real copy of Boof files shows the tasks.diff arrow with route and handler evidence", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signIn(page, boof);
    await page.goto(`${boof.base}/p/boofcopy/painter`);
    await paintIfNeeded(page);
    await expect(
      page.locator('[data-testid="painter-tree-node"][data-tree-kind="module"]').first(),
    ).toBeVisible({ timeout: 90_000 });
    const baseline = await recordBaseline(page, "boofcopy");
    const metrics = await expectCleanTree(page);
    expect(metrics.nodes).toBe(baseline.cards.length + 1);
    expect(metrics.nodes).toBeLessThanOrEqual(64);
    expect(metrics.zoom).toBeGreaterThanOrEqual(0.85);
    await page.screenshot({ path: join(SHOTS, "tree2-boofcopy-initial.png") });
    const timing = await page.evaluate(() => performance.now());
    await page.getByRole("button", { name: "Dependencies", exact: true }).click();
    await expect(page.getByTestId("painter-matrix-summary")).toHaveText(
      `${baseline.cards.length} axes · ${baseline.matrix.totalPairs} ordered pairs`,
    );
    const matrixMs = await page.evaluate((start) => performance.now() - start, timing);
    await writeFile(
      join(SHOTS, "tree2-boofcopy-performance.json"),
      JSON.stringify({
        matrixMs,
        nodes: metrics.nodes,
        files: baseline.files.length,
        pairs: baseline.matrix.totalPairs,
      }),
    );
    await page.screenshot({ path: join(SHOTS, "tree2-boofcopy-dependencies.png") });
    await page.getByRole("button", { name: "Tree", exact: true }).click();
    // Search finds the receiver file anywhere in the map and opens its containing module.
    const search = page.getByRole("searchbox", { name: "Search the map" });
    await search.fill("ChangesPanel.tsx");
    await search.press("Enter");
    await page
      .getByRole("list", { name: "Search matches" })
      .getByRole("button", { name: /components\/ChangesPanel\.tsx$/ })
      .first()
      .click();
    // The receiver file lists the UI caller as an incoming HTTP link.
    const incoming = page.getByRole("region", { name: "Uses", exact: true });
    await expect(incoming.getByRole("heading")).toHaveText(/Uses \(\d+\)/);
    const showAll = incoming.getByRole("button", { name: /^Show all/ });
    if (await showAll.count()) await showAll.click();
    // The neighbour is the destination module; the exact service.ts endpoint is in its connection Details.
    await expect(incoming).toContainText("heart-server", { timeout: 30_000 });
    await incoming
      .getByRole("button", { name: /^Details: ChangesPanel\.tsx to .*heart-server/ })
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

  test("the 240-file overflow source enforces tree caps atomically and Files lists every file once", async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await signIn(page, boof);
    await page.goto(`${boof.base}/p/overflow/painter`);
    await paintIfNeeded(page);
    await expect(nodeOf(page, "General")).toBeVisible({ timeout: 60_000 });
    await nodeOf(page, "General").getByTestId("painter-node-select").click();
    await page.getByRole("button", { name: "Focus tree here", exact: true }).click();
    await expect(treeNodes(page)).toHaveCount(13); // General + twelve persisted groups
    await expect(page.locator('[data-tree-kind="group"]')).toHaveCount(12);
    let refused = false;
    for (let step = 0; step < 30; step++) {
      const metrics = await expectCleanTree(page);
      expect(metrics.nodes).toBeLessThanOrEqual(64);
      const parents = await treeNodes(page).evaluateAll((nodes) =>
        nodes.map((node) => node.getAttribute("data-tree-parent")),
      );
      for (const id of new Set(parents.filter(Boolean)))
        expect(parents.filter((parent) => parent === id).length).toBeLessThanOrEqual(12);
      const ids = await treeNodes(page).evaluateAll((nodes) =>
        nodes.map((node) => node.getAttribute("data-tree-id")),
      );
      const expand = page
        .locator('[data-tree-kind="group"][aria-expanded="false"]')
        .getByTestId("painter-node-expand")
        .first();
      if (!(await expand.count())) break;
      await expand.dispatchEvent("click");
      await expect
        .poll(
          async () =>
            (await treeNodes(page).count()) !== ids.length ||
            (await page
              .getByText("Focus this branch to see its children", { exact: true })
              .count()) > 0,
        )
        .toBe(true);
      if (await page.getByText("Focus this branch to see its children", { exact: true }).count()) {
        expect(
          await treeNodes(page).evaluateAll((nodes) =>
            nodes.map((node) => node.getAttribute("data-tree-id")),
          ),
        ).toEqual(ids);
        await page
          .getByRole("button", { name: "Focus tree here", exact: true })
          .dispatchEvent("click");
        await expect(treeNodes(page)).toHaveCount(11); // subgroup + its ten files
        refused = true;
        break;
      }
    }
    expect(refused).toBe(true);
    await expect(page.locator(".react-flow__edge")).toHaveCount(0);
    await page.screenshot({ path: join(SHOTS, "tree2-overflow-focused.png") });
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

  test("a frozen full Boof copy keeps tree caps, complete matrix counts and evidence navigation", async ({
    page,
  }) => {
    test.setTimeout(300_000);
    test.skip(
      !REAL_TREE,
      "Set BOOF_PAINTER_REAL_TREE to this repo to freeze a full source fixture",
    );
    await page.setViewportSize({ width: 1440, height: 900 });
    await signIn(page, boof);
    const started = Date.now();
    await page.goto(`${boof.base}/p/boof-real/painter`);
    await paintIfNeeded(page);
    await expect(treeNodes(page).nth(1)).toBeVisible({ timeout: 120_000 });
    const firstTreeMs = Date.now() - started;
    const baseline = await recordBaseline(page, "boof-real");
    const initial = await expectCleanTree(page);
    expect(initial.nodes).toBe(baseline.cards.length + 1);
    expect(initial.depths).toEqual([1, baseline.cards.length]);
    expect(initial.zoom).toBeGreaterThanOrEqual(0.85);
    await expect(page.locator('[data-tree-kind="file"]')).toHaveCount(0);
    await expect(page.getByTestId("painter-panel")).toHaveCount(0);
    await page.screenshot({ path: join(SHOTS, "tree2-boof-full-initial.png") });
    const server = baseline.cards.find((card) => card.label === "@boof/heart-server")!;
    const node = page.locator(`[data-tree-id="${server.id}"]`);
    await node.getByTestId("painter-node-select").dispatchEvent("click");
    await expect(page.getByRole("region", { name: "Module details" })).toContainText(
      "@boof/heart-server",
    );
    for (const direction of ["uses", "used-by"]) {
      const list = page.getByTestId(`painter-${direction}`);
      await expect(list.getByRole("heading")).toHaveText(/\(\d+\)/);
      const more = list.getByRole("button", { name: /^Show all/ });
      if (await more.count()) await more.click();
    }
    expect((await expectCleanTree(page)).nodes).toBe(initial.nodes);
    await page.screenshot({ path: join(SHOTS, "tree2-boof-full-details.png") });
    await page.getByRole("button", { name: "Close panel", exact: true }).click();
    const expandStart = Date.now();
    await node.getByTestId("painter-node-expand").dispatchEvent("click");
    const k = baseline.children[server.id].length;
    await expect(treeNodes(page)).toHaveCount(initial.nodes + k);
    const expansionMs = Date.now() - expandStart;
    expect((await expectCleanTree(page)).depths).toEqual([1, baseline.cards.length, k]);
    expect(
      await page
        .locator(`[data-tree-id][data-tree-parent="${server.id}"]`)
        .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-tree-id")).sort()),
    ).toEqual(baseline.children[server.id].map((card) => card.id).sort());
    await page.getByRole("button", { name: "Dependencies", exact: true }).click();
    const matrixStart = Date.now();
    await expect(page.getByTestId("painter-matrix-summary")).toHaveText(
      `${baseline.cards.length} axes · ${baseline.matrix.totalPairs} ordered pairs`,
    );
    const matrixMs = Date.now() - matrixStart;
    await expect(
      page.locator('[data-testid="painter-matrix-cell"]:not([data-count="0"])'),
    ).toHaveCount(baseline.matrix.totalPairs);
    for (const cell of baseline.matrix.rows)
      await expect(
        page.locator(
          `[data-testid="painter-matrix-cell"][data-from="${cell.fromId}"][data-to="${cell.toId}"]`,
        ),
      ).toHaveAttribute("data-count", String(cell.relationCount));
    await page.screenshot({ path: join(SHOTS, "tree2-boof-full-dependencies.png") });
    await writeFile(
      join(SHOTS, "tree2-boof-full-performance.json"),
      JSON.stringify(
        {
          firstTreeMs,
          expansionMs,
          matrixMs,
          initialNodes: initial.nodes,
          expandedNodes: initial.nodes + k,
          heartServerChildren: k,
          files: baseline.files.length,
          axes: baseline.cards.length,
          pairs: baseline.matrix.totalPairs,
        },
        null,
        2,
      ),
    );
    await page.getByRole("button", { name: "Tree", exact: true }).click();
    await expect(treeNodes(page)).toHaveCount(initial.nodes + k);
    await page.setViewportSize({ width: 1024, height: 768 });
    await expectCleanTree(page);
    const search = page.getByRole("searchbox", { name: "Search the map" });
    await search.fill("services/service.ts");
    await search.press("Enter");
    await page
      .getByRole("list", { name: "Search matches" })
      .getByRole("button", { name: /api\/services\/service\.ts$/ })
      .first()
      .click();
    await expect(page.getByRole("region", { name: "Used by", exact: true })).toBeVisible({
      timeout: 30_000,
    });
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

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

test.beforeEach(async ({ page }) => {
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.hostname === "127.0.0.1" && url.port === "5321") return route.continue();
    return route.abort();
  });
});

test("renders the map controls, accessible connection list and selected connection inspector", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("http://127.0.0.1:5321/boof/p/demo/painter");
  await expect(page.getByRole("button", { name: "Paint now" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Follow saves" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Packages" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Services only" })).toBeVisible();
  await expect(page.getByRole("list", { name: "Connections" })).toBeVisible();
  const graphBounds = await page.locator(".react-flow").boundingBox();
  expect(graphBounds?.width).toBeGreaterThan(200);
  expect(graphBounds?.height).toBeGreaterThan(300);
  await page.getByRole("button", { name: "Details: Web UI to Heart Server" }).click();
  await expect(page.getByRole("region", { name: "Connection details" })).toContainText("Web UI");
  await expect(page.getByRole("region", { name: "Connection details" })).toContainText(
    "Heart Server",
  );
  await page.goBack();
  const reciprocal = page
    .getByRole("list", { name: "Connections" })
    .getByRole("button", { name: "Details: Heart Server to Web UI" });
  await expect(reciprocal).toBeVisible();
  await reciprocal.click();
  await expect(page.getByRole("region", { name: "Connection details" })).toContainText(
    "Heart Server → Web UI",
  );
});

test("renders measured minimap markers and supports zoom and minimap viewport input on a long chain", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("http://127.0.0.1:5321/boof/p/demo/painter?long=120");
  const markers = page.locator(".react-flow__minimap-node");
  await expect(markers).toHaveCount(123);
  const viewport = page.locator(".react-flow__viewport");
  const before = await viewport.getAttribute("style");
  await page.getByRole("button", { name: "Zoom in" }).click();
  await expect.poll(() => viewport.getAttribute("style")).not.toBe(before);
  const minimap = page.locator(".react-flow__minimap");
  await expect(minimap).toBeVisible();
  const box = await minimap.boundingBox();
  if (!box) throw new Error("Minimap has no measured bounds");
  await page.mouse.click(box.x + box.width * 0.65, box.y + box.height * 0.5);
  await expect.poll(() => viewport.getAttribute("style")).not.toBe(before);
  await expect(page.getByRole("list", { name: "Connections" }).getByRole("button")).toHaveCount(
    122,
  );
});

test("Back and breadcrumbs restore the previous Painter scope", async ({ page }) => {
  await page.goto(
    "http://127.0.0.1:5321/boof/p/demo/painter?inside=n_service&trail=n_system,n_service",
  );
  await expect(page.getByRole("navigation", { name: "Map breadcrumb" })).toContainText("n_service");
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(page).toHaveURL(/inside=n_system&trail=n_system/);
  await page.getByRole("button", { name: "Project", exact: true }).last().click();
  await expect(page).toHaveURL(/p\/demo\/painter$/);
});

test("nested service publication drills one level at a time and Back restores the folder selection", async ({
  page,
}) => {
  const dataRoot = await mkdtemp(join(tmpdir(), "painter-p11-nested-data-"));
  const service = new PainterService(dataRoot);
  try {
    const graph = {
      schema: 2,
      engine: "fixture",
      rules: [],
      inputHash: "nested-fixture",
      nodes: [
        { id: "n_project", kind: "project", label: "Nested fixture", evidence: [] },
        { id: "n_pkg", parent: "n_project", kind: "package", label: "packages/app", evidence: [] },
        { id: "n_src", parent: "n_pkg", kind: "module", label: "src", evidence: [] },
        { id: "n_deep", parent: "n_src", kind: "module", label: "deep", evidence: [] },
        { id: "n_file", parent: "n_deep", kind: "file", label: "feature.ts", evidence: [] },
      ],
      relations: [],
      evidence: [],
      coverage: {
        files: {
          eligible: 1,
          parsed: 1,
          partial: 0,
          unsupported: 0,
          excluded: 0,
          skipped: 0,
          failed: 0,
        },
        unresolved: [],
      },
    };
    await publishPainterSnapshot(dataRoot, {
      projectId: "demo",
      generation: 1,
      graphBytes: Buffer.from(JSON.stringify(graph)),
      stillAuthorized: async () => true,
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
        "owner_p11fixture",
        request,
        undefined,
        async () => true,
      );
      return route.fulfill({
        json: {
          action: request.action,
          result:
            request.action === "status"
              ? { ...result, capabilities: { edit: true, refresh: true } }
              : result,
        },
      });
    });
    await page.goto("http://127.0.0.1:5321/boof/p/demo/painter?live=1");
    const nodes = page.getByRole("list", { name: "Map nodes" });
    await expect(nodes.getByRole("link", { name: "packages/app" })).toBeVisible();
    await nodes.getByRole("link", { name: "packages/app" }).click();
    await expect(page).toHaveURL(/inside=n_pkg&trail=n_pkg/);
    const packageNodes = page.getByRole("list", { name: "Map nodes" });
    await packageNodes.getByRole("link", { name: "src", exact: true }).click();
    await page.getByRole("button", { name: "Open inside" }).click();
    const srcUrl = new URL(page.url());
    expect(srcUrl.searchParams.get("trail")?.split(",")).toHaveLength(2);
    const folderNodes = page.getByRole("list", { name: "Map nodes" });
    await expect(folderNodes.getByRole("link", { name: "deep", exact: true })).toBeVisible();
    await folderNodes.getByRole("link", { name: "deep", exact: true }).click();
    await page.getByRole("button", { name: "Open inside" }).click();
    const deepNodes = page.getByRole("list", { name: "Map nodes" });
    await expect(deepNodes.getByRole("link", { name: "feature.ts", exact: true })).toBeVisible();
    await deepNodes.getByRole("link", { name: "feature.ts", exact: true }).click();
    await expect(page.getByRole("region", { name: "Node details" })).toContainText("feature.ts");
    await page.getByRole("button", { name: "Back", exact: true }).click();
    expect(new URL(page.url()).searchParams.get("trail")?.split(",")).toHaveLength(2);
    await expect(page.getByRole("region", { name: "Node details" })).toContainText("deep");
    await expect(page.getByRole("navigation", { name: "Map breadcrumb" })).toContainText(
      "packages/app",
    );
    await page.getByRole("button", { name: "Pin", exact: true }).click();
    await expect(page.getByRole("button", { name: "Unpin", exact: true })).toBeVisible();
    const reloadUrl = new URL(page.url());
    reloadUrl.searchParams.set("live", "1");
    await page.goto(reloadUrl.toString());
    await expect(page.getByRole("region", { name: "Node details" })).toContainText("deep");
    await expect(page.getByRole("button", { name: "Unpin", exact: true })).toBeVisible();
  } finally {
    service.close();
    await rm(dataRoot, { recursive: true, force: true });
  }
});

test("Files index is a single-action path to file relations", async ({ page }) => {
  const publication = { id: "file-index-publication", generation: 1, digest: "files", bytes: 42 };
  const views: Array<{ mode?: string; inside?: string }> = [];
  await page.route("**/api/v1/projects/demo/tasks?**", (route) =>
    route.fulfill({ json: { items: [], nextCursor: null } }),
  );
  await page.route("**/api/v1/projects/demo/painter", (route) => {
    const request = route.request().postDataJSON().request;
    if (request.action === "status")
      return route.fulfill({ json: { action: "status", result: { publication } } });
    if (request.action === "view") {
      views.push({ mode: request.mode, inside: request.inside });
      return route.fulfill({
        json: {
          action: "view",
          result: {
            publication,
            projection: {
              nodes: [{ id: "file-deep", label: "src/deep/feature.ts", kind: "file" }],
              bundles: [],
            },
          },
        },
      });
    }
    if (request.action === "node")
      return route.fulfill({
        json: {
          action: "node",
          result: {
            relations: [
              {
                id: "r1",
                from: "file-deep",
                to: "file-user",
                kind: "import",
                operationKey: "feature",
              },
            ],
            total: 1,
          },
        },
      });
    return route.fulfill({ json: { action: request.action, result: { relations: [], total: 0 } } });
  });
  await page.goto("http://127.0.0.1:5321/boof/p/demo/painter?live=1");
  await page.getByRole("button", { name: "Files index" }).click();
  await expect.poll(() => views.at(-1)?.mode).toBe("files");
  await expect(page.getByRole("list", { name: "Map nodes" })).toContainText("src/deep/feature.ts");
  await page.getByRole("list", { name: "Map nodes" }).getByRole("link").click();
  await expect(page.getByRole("region", { name: "Node details" })).toContainText("Uses");
  await expect(page.getByRole("region", { name: "Node details" })).toContainText("Used by");
});

test("cancels an in-flight Paint request and retains the last published map", async ({ page }) => {
  let releasePaint!: () => void;
  let paintMode = "";
  const paintPending = new Promise<void>((resolve) => (releasePaint = resolve));
  await page.route("**/api/v1/projects/demo/tasks?**", (route) =>
    route.fulfill({ json: { items: [], nextCursor: null } }),
  );
  await page.route("**/api/v1/projects/demo/painter", async (route) => {
    const request = route.request().postDataJSON().request;
    if (request.action === "paint") {
      paintMode = request.mode;
      await paintPending;
      return route
        .fulfill({ json: { action: "paint", result: { publication: null } } })
        .catch(() => undefined);
    }
    const publication = { id: "fixture-publication", generation: 1, digest: "fixture", bytes: 1 };
    if (request.action === "status")
      return route.fulfill({
        json: {
          action: "status",
          result: {
            publication,
            ownerState: { revision: 0, edits: [] },
            capabilities: { edit: true, refresh: true },
          },
        },
      });
    if (request.action === "view")
      return route.fulfill({
        json: {
          action: "view",
          result: {
            publication,
            projection: {
              nodes: [
                { id: "ui", label: "Web UI", kind: "system" },
                { id: "server", label: "Heart Server", kind: "system" },
              ],
              bundles: [],
            },
          },
        },
      });
    return route.fulfill({ json: { action: request.action, result: {} } });
  });
  await page.goto("http://127.0.0.1:5321/boof/p/demo/painter?live=1");
  await expect(page.getByRole("link", { name: "Web UI" })).toBeVisible();
  await page.getByRole("button", { name: "Paint now" }).click();
  await expect(page.getByRole("button", { name: "Cancel paint" })).toBeVisible();
  expect(paintMode).toBe("rebuild");
  await page.getByRole("button", { name: "Cancel paint" }).click();
  await expect(page.locator("header [role=status]")).toContainText("Paint cancelled");
  await expect(page.getByRole("link", { name: "Web UI" })).toBeVisible();
  releasePaint();
});

test("searches the local snapshot and compares two keyboard-selectable endpoints with swap history", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("http://127.0.0.1:5321/boof/p/demo/painter");
  await page.getByRole("textbox", { name: "Search this snapshot" }).fill("Heart");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(page.getByRole("button", { name: /Heart Server.*name/ })).toBeVisible();
  await page.getByRole("button", { name: "Compare" }).click();
  await page.getByLabel("Compare endpoint A").focus();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await page.getByLabel("Compare endpoint B").focus();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "Compare pair" }).click();
  const pair = page.getByRole("region", { name: "Pair comparison" });
  await expect(pair).toContainText("A: Web UI");
  await expect(pair).toContainText("Web UI → Heart Server");
  await expect(pair).toContainText("Heart Server → Web UI");
  await expect(
    pair.getByRole("heading", { name: "Shared dependencies and resources" }),
  ).toBeVisible();
  await expect(pair.getByRole("heading", { name: "Gaps" })).toBeVisible();
  await page.getByRole("button", { name: "Swap A and B" }).click();
  await expect(page.getByRole("region", { name: "Pair comparison" })).toContainText(
    "A: Heart Server",
  );
  await page.goBack();
  await expect(page.getByRole("region", { name: "Pair comparison" })).toContainText("A: Web UI");
  await page.getByRole("button", { name: /Inspect hop/ }).click();
  await expect(page.getByRole("region", { name: "Connection details" })).toContainText("Web UI");
  await page.goBack();
  await page.goBack();
  await page.getByRole("textbox", { name: "Search this snapshot" }).fill("nothing-matches");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(page.getByText("No results in this snapshot")).toBeVisible();
  await page.getByRole("link", { name: "Heart Server" }).click();
  await page.getByRole("button", { name: "Impact" }).click();
  await expect(page.getByRole("region", { name: "Impact" })).toContainText("No callers found");
});

test("search results can set pair endpoints by keyboard and Back restores their A/B identities", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("http://127.0.0.1:5321/boof/p/demo/painter");
  await page.getByRole("button", { name: "Compare", exact: true }).click();
  await page.getByRole("textbox", { name: "Search this snapshot" }).fill("Web UI");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await page.getByRole("button", { name: "Use as A" }).focus();
  await page.keyboard.press("Enter");
  await page.getByRole("textbox", { name: "Search this snapshot" }).fill("Heart Server");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await page.getByRole("button", { name: "Use as B" }).focus();
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "Compare pair" }).click();
  const pair = page.getByRole("region", { name: "Pair comparison" });
  await expect(pair).toContainText("A: Web UI");
  await expect(pair).toContainText("B: Heart Server");
  await page.getByRole("button", { name: "Swap A and B" }).click();
  await expect(pair).toContainText("A: Heart Server");
  await expect(pair).toContainText("B: Web UI");
  await page.goBack();
  await expect(pair).toContainText("A: Web UI");
  await expect(pair).toContainText("B: Heart Server");
  await page.reload();
  await expect(pair).toContainText("A: Web UI");
  await expect(pair).toContainText("B: Heart Server");
  await expect(page).not.toHaveURL(/Heart%20Server|Web%20UI/);
});

test("touch can pick both pair endpoints directly from the map", async ({ browser }) => {
  const context = await browser.newContext({
    hasTouch: true,
    isMobile: true,
    viewport: { width: 720, height: 900 },
  });
  const page = await context.newPage();
  await context.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.hostname === "127.0.0.1" && url.port === "5321") return route.continue();
    return route.abort();
  });
  await page.setDefaultTimeout(5000);
  await page.goto("http://127.0.0.1:5321/boof/p/demo/painter");
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.getByRole("button", { name: "Compare", exact: true }).tap();
  const nodeA = page.locator(".react-flow__node").filter({ hasText: "Web UI" }).first();
  const nodeB = page.locator(".react-flow__node").filter({ hasText: "Heart Server" }).first();
  const boxA = await nodeA.boundingBox();
  const boxB = await nodeB.boundingBox();
  if (!boxA || !boxB) throw new Error("Pair endpoints were not laid out for touch input");
  await page.touchscreen.tap(boxA.x + boxA.width / 2, boxA.y + boxA.height / 2);
  await page.touchscreen.tap(boxB.x + boxB.width / 2, boxB.y + boxB.height / 2);
  await expect(page.getByLabel("Compare endpoint A")).toHaveValue("ui");
  await expect(page.getByLabel("Compare endpoint B")).toHaveValue("server");
  await page.getByRole("button", { name: "Compare pair" }).tap();
  await expect(page.getByRole("region", { name: "Pair comparison" })).toContainText("A: Web UI");
  await page
    .getByRole("list", { name: "Connections" })
    .getByRole("button", { name: "Details: Web UI to Heart Server" })
    .tap();
  await expect(page.getByRole("region", { name: "Connection details" })).toBeVisible();
  await context.close();
});

test("a slow stale search cannot replace newer snapshot-local empty results", async ({ page }) => {
  const pendingSearch = new Promise<void>((resolve) => setTimeout(resolve, 300));
  const publication = { id: "live-publication", generation: 1, digest: "live", bytes: 42 };
  await page.route("**/api/v1/projects/demo/tasks?**", (route) =>
    route.fulfill({ json: { items: [], nextCursor: null } }),
  );
  await page.route("**/api/v1/projects/demo/painter", async (route) => {
    const request = route.request().postDataJSON().request;
    if (request.action === "status")
      return route.fulfill({ json: { action: "status", result: { publication } } });
    if (request.action === "view")
      return route.fulfill({
        json: {
          action: "view",
          result: {
            publication,
            projection: {
              nodes: [
                { id: "ui", label: "Web UI", kind: "system" },
                { id: "server", label: "Heart Server", kind: "system" },
              ],
              bundles: [],
            },
          },
        },
      });
    if (request.action === "search" && request.term === "slow-term") {
      await pendingSearch;
      return route
        .fulfill({
          json: {
            action: "search",
            result: {
              publication,
              items: [{ nodeId: "ui", label: "Stale result", path: "stale.ts", field: "name" }],
              total: 1,
              truncated: false,
            },
          },
        })
        .catch(() => undefined);
    }
    if (request.action === "search")
      return route.fulfill({
        json: { action: "search", result: { publication, items: [], total: 0, truncated: false } },
      });
    return route.fulfill({ json: { action: request.action, result: {} } });
  });
  await page.goto("http://127.0.0.1:5321/boof/p/demo/painter?live=1");
  await expect(page.getByRole("link", { name: "Web UI" })).toBeVisible();
  await page.getByRole("textbox", { name: "Search this snapshot" }).fill("slow-term");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await page.getByRole("textbox", { name: "Search this snapshot" }).fill("empty-term");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(page.getByText("No results in this snapshot")).toBeVisible();
  await expect(page.getByText("Stale result")).toHaveCount(0);
});

test("switching projects and losing access clears the previously published private map", async ({
  page,
}) => {
  const publication = { id: "live-publication", generation: 1, digest: "live", bytes: 42 };
  await page.route("**/api/v1/projects/demo/tasks?**", (route) =>
    route.fulfill({ json: { items: [], nextCursor: null } }),
  );
  await page.route("**/api/v1/projects/*/painter", async (route) => {
    const projectId = new URL(route.request().url()).pathname.match(
      /\/projects\/([^/]+)\/painter$/,
    )?.[1];
    if (projectId !== "demo")
      return route.fulfill({
        status: 403,
        json: { error: { code: "forbidden", message: "Project access denied" } },
      });
    const request = route.request().postDataJSON().request;
    if (request.action === "status")
      return route.fulfill({ json: { action: "status", result: { publication } } });
    if (request.action === "view")
      return route.fulfill({
        json: {
          action: "view",
          result: {
            publication,
            projection: {
              nodes: [
                { id: "ui", label: "Private Web UI", kind: "system" },
                { id: "server", label: "Private Server", kind: "system" },
              ],
              bundles: [],
            },
          },
        },
      });
    if (request.action === "pair") {
      await new Promise<void>((resolve) => setTimeout(resolve, 300));
      return route
        .fulfill({
          json: {
            action: "pair",
            result: {
              publication,
              answer: {
                a: request.a,
                b: request.b,
                forward: {
                  direct: [
                    {
                      id: "private-stale-relation",
                      kind: "http",
                      operationKey: "private stale answer",
                      evidence: [],
                    },
                  ],
                  paths: [],
                  truncated: false,
                },
                reverse: { direct: [], paths: [], truncated: false },
                sharedResources: [],
              },
            },
          },
        })
        .catch(() => undefined);
    }
    if (request.action === "impact")
      return route.fulfill({
        json: {
          action: "impact",
          result: {
            publication,
            target: "ui",
            answer: {
              items: [
                {
                  nodeId: "caller",
                  label: "Caller",
                  distance: 1,
                  kind: "direct",
                  relationIds: ["r-caller"],
                },
              ],
              tests: [
                {
                  nodeId: "test",
                  label: "Caller test",
                  kind: "linked",
                  reason: "imports the target",
                  relationIds: ["r-test"],
                },
              ],
              truncated: false,
            },
          },
        },
      });
    return route.fulfill({ json: { action: request.action, result: {} } });
  });
  await page.goto("http://127.0.0.1:5321/boof/p/demo/painter?live=1");
  await expect(page.locator("header [role=status]")).toContainText("Map is ready");
  await expect(page.getByRole("link", { name: "Private Web UI" })).toBeVisible();
  await page.getByRole("link", { name: "Private Web UI" }).click();
  await page.getByRole("button", { name: "Impact" }).click();
  const impact = page.getByRole("region", { name: "Impact" });
  await expect(impact).toContainText("Caller");
  await expect(impact).toContainText("r-caller");
  await expect(impact).toContainText("Caller test");
  await expect(impact).toContainText("r-test");
  await page.goBack();
  await page.getByRole("button", { name: "Compare with…" }).click();
  await page.getByLabel("Compare endpoint B").selectOption("server");
  const pairRequest = page.waitForRequest(
    (request) =>
      request.url().includes("/api/v1/projects/demo/painter") &&
      request.postDataJSON()?.request?.action === "pair",
  );
  await page.getByRole("button", { name: "Compare pair" }).click();
  await pairRequest;
  await page.evaluate(() => {
    history.pushState(null, "", "/boof/p/other/painter?live=1");
    dispatchEvent(new PopStateEvent("popstate"));
  });
  await expect(page.getByRole("link", { name: "Private Web UI" })).toHaveCount(0);
  await expect(page.locator("header [role=status]")).toContainText("Project access denied");
});

test("navigates fixture node and connection links, reloads under proxy base, and clears concierge context", async ({
  page,
}) => {
  await page.goto("http://127.0.0.1:5321/boof/p/demo/painter");
  await expect(page.getByRole("heading", { name: "Painter" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Heart Server" })).toHaveAttribute(
    "href",
    /p\/demo\/painter\/n\/server(?:\?|$)/,
  );
  await page.getByRole("link", { name: "Heart Server" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("region", { name: "Node details" })).toContainText("Heart Server");
  await expect(page.getByLabel("Note")).toBeVisible();
  await expect(page.getByRole("button", { name: "Pin" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Reset saved edits" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("region", { name: "Node details" })).toContainText("Heart Server");
  await page.getByRole("button", { name: "Details: Web UI to Heart Server" }).first().click();
  await expect(page.getByRole("region", { name: "Connection details" })).toContainText("Web UI");
  await expect(page.getByTestId("concierge-context")).toHaveText("true");
  await page.goBack();
  await expect(page).toHaveURL(/\/p\/demo\/painter\/n\/server(?:\?.*)?$/);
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

test("keeps the equivalent connections list reachable at phone widths and keyboard zoom", async ({
  page,
}) => {
  // 640 CSS px is the effective layout viewport of a 1280 px desktop at 200% zoom.
  for (const width of [320, 420, 640, 719, 720, 1024, 1440]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto("http://127.0.0.1:5321/boof/p/demo/painter");
    const skip = page.getByRole("link", { name: "Skip to connections" });
    const sizes = await page.evaluate(() => ({
      viewport: document.documentElement.clientWidth,
      content: document.documentElement.scrollWidth,
      overflow: [...document.querySelectorAll("body *")]
        .filter((element) => {
          const box = element.getBoundingClientRect();
          return box.right > document.documentElement.clientWidth + 1;
        })
        .slice(0, 8)
        .map((element) => {
          const box = element.getBoundingClientRect();
          return `${element.tagName}.${(element as HTMLElement).className}:${element.textContent?.trim().slice(0, 60)}@${box.left}-${box.right}`;
        }),
      controls: (() => {
        const element = document.querySelector('[aria-label="Map controls"]');
        return (
          element && {
            box: element.getBoundingClientRect().toJSON(),
            clientWidth: element.clientWidth,
            scrollWidth: element.scrollWidth,
            wrap: getComputedStyle(element).flexWrap,
          }
        );
      })(),
    }));
    expect(sizes.content, JSON.stringify(sizes)).toBeLessThanOrEqual(sizes.viewport);
    await skip.focus();
    await expect(skip).toBeInViewport();
    const focusStyle = await skip.evaluate((element) => {
      const style = getComputedStyle(element);
      return `${style.outlineStyle}:${style.outlineWidth}:${style.boxShadow}`;
    });
    expect(focusStyle).not.toContain("none:0px:none");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("list", { name: "Connections" })).toBeInViewport();
  }
});

test("connection Details buttons on the graph and in the list name the same directed action", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("http://127.0.0.1:5321/boof/p/demo/painter");
  const graphAction = page.getByRole("button", { name: "Details: Web UI to Heart Server" }).first();
  const listAction = page
    .getByRole("list", { name: "Connections" })
    .getByRole("button", { name: "Details: Web UI to Heart Server" });
  await expect(graphAction).toBeVisible();
  await expect(listAction).toBeVisible();
  await listAction.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("region", { name: "Connection details" })).toBeVisible();
  await page.goBack();
  await expect(listAction).toBeFocused();
  await graphAction.click();
  await expect(page.getByRole("region", { name: "Connection details" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(graphAction).toBeFocused();
});

test("graph arrows expose a generous pointer and keyboard hit target", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("http://127.0.0.1:5321/boof/p/demo/painter");
  const edge = page.locator(".react-flow__edge-path").first();
  await expect(edge).toBeVisible();
  const hit = page.locator(".react-flow__edge-interaction").first();
  await expect(hit).toBeAttached();
  expect(Number(await hit.getAttribute("stroke-width"))).toBeGreaterThanOrEqual(24);
});

test("one user action creates one history entry and leaves focus on the opened panel", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("http://127.0.0.1:5321/boof/p/demo/painter");
  const initialLength = await page.evaluate(() => history.length);
  const details = page
    .getByRole("list", { name: "Connections" })
    .getByRole("button", { name: "Details: Web UI to Heart Server" });
  await details.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("region", { name: "Connection details" })).toBeVisible();
  await expect.poll(() => page.evaluate(() => history.length)).toBe(initialLength + 1);
  await expect(page.getByRole("region", { name: "Connection details" })).toBeFocused();
});

test("honours reduced motion and keeps the painter controls usable in forced colors", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce", forcedColors: "active" });
  await page.goto("http://127.0.0.1:5321/boof/p/demo/painter");
  const motion = await page
    .locator(".react-flow__controls")
    .evaluate((element) => getComputedStyle(element).transitionDuration);
  expect(motion.split(",").every((duration) => Number.parseFloat(duration) <= 0.001)).toBe(true);
  await expect(page.getByRole("button", { name: "Paint now" })).toBeVisible();
  const graphAction = page.getByRole("button", { name: "Details: Web UI to Heart Server" }).first();
  await expect(graphAction).toBeVisible();
  await graphAction.click();
  await expect(page.getByRole("region", { name: "Connection details" })).toBeVisible();
});

test("renders semantic surfaces in both themes and keeps list actions touch-sized", async ({
  page,
}) => {
  await page.setViewportSize({ width: 420, height: 844 });
  await page.goto("http://127.0.0.1:5321/boof/p/demo/painter");
  const light = await page
    .locator("[data-testid=painter-page]")
    .evaluate((element) => getComputedStyle(element).color);
  await page.locator("html").evaluate((element) => element.classList.add("dark"));
  const dark = await page
    .locator("[data-testid=painter-page]")
    .evaluate((element) => getComputedStyle(element).color);
  expect(dark).not.toBe(light);
  const target = await page
    .getByRole("list", { name: "Connections" })
    .getByRole("button", { name: "Details: Web UI to Heart Server" })
    .boundingBox();
  expect(target?.height).toBeGreaterThanOrEqual(44);
  expect(target?.width).toBeGreaterThanOrEqual(44);
});

test("saves a note and pin, restores them on reload, reports a stale-revision conflict and offers Resume only after leaving a drilled view", async ({
  page,
}) => {
  const publication = { id: "fixture-publication", generation: 1, digest: "fixture", bytes: 1 };
  const state = {
    revision: 0,
    edits: [] as Array<{ scope: string; target: string; note?: string; pinned?: boolean }>,
  };
  let forceConflict = false;
  const saves: Array<{ expectedRevision: number; patch: Record<string, unknown> }> = [];
  await page.route("**/api/v1/projects/demo/tasks?**", (route) =>
    route.fulfill({ json: { items: [], nextCursor: null } }),
  );
  await page.route("**/api/v1/projects/demo/painter", async (route) => {
    const request = route.request().postDataJSON().request;
    if (request.action === "status")
      return route.fulfill({
        json: {
          action: "status",
          result: {
            publication,
            ownerState: { ...state },
            capabilities: { edit: true, refresh: true },
          },
        },
      });
    if (request.action === "view")
      return route.fulfill({
        json: {
          action: "view",
          result: {
            publication,
            projection: {
              nodes: [
                { id: "n_ui", label: "Web UI", kind: "system" },
                { id: "n_server", label: "Heart Server", kind: "system" },
              ],
              bundles: [],
            },
          },
        },
      });
    if (request.action === "save") {
      saves.push({ expectedRevision: request.expectedRevision, patch: request.patch });
      if (forceConflict || request.expectedRevision !== state.revision)
        return route.fulfill({
          status: 409,
          json: { error: { code: "painter_edit_conflict", message: "Saved edits changed" } },
        });
      const existing = state.edits.find((edit) => edit.target === request.patch.target);
      if (existing) Object.assign(existing, request.patch);
      else state.edits.push({ ...request.patch });
      state.revision += 1;
      return route.fulfill({
        json: { action: "save", result: { state: { ...state, edits: [...state.edits] } } },
      });
    }
    return route.fulfill({ json: { action: request.action, result: { relations: [], total: 0 } } });
  });
  await page.goto("http://127.0.0.1:5321/boof/p/demo/painter?live=1");
  // Fresh entry never offers Resume.
  await expect(page.getByRole("button", { name: "Resume last view" })).toHaveCount(0);
  await page.getByRole("link", { name: "Web UI" }).click();
  await page.getByLabel("Note").fill("owner note");
  await page.getByRole("button", { name: "Save note" }).click();
  await expect(page.getByText("Owner edit revision 1")).toBeVisible();
  await page.getByRole("button", { name: "Pin", exact: true }).click();
  await expect(page.getByRole("button", { name: "Unpin" })).toBeVisible();
  expect(saves.map((save) => save.expectedRevision)).toEqual([0, 1]);
  // Reload restores the saved note and pin from the service.
  const reloaded = new URL(page.url());
  reloaded.searchParams.set("live", "1");
  await page.goto(reloaded.toString());
  await expect(page.getByLabel("Note")).toHaveValue("owner note");
  await expect(page.getByRole("button", { name: "Unpin" })).toBeVisible();
  // A stale revision is reported and Reload saved edits recovers.
  forceConflict = true;
  await page.getByLabel("Note").fill("conflicting");
  await page.getByRole("button", { name: "Save note" }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  forceConflict = false;
  await page.getByRole("button", { name: "Reload saved edits" }).click();
  await expect(page.getByRole("alert")).toHaveCount(0);
  // Leaving the selected view to the overview offers Resume; a fresh load of a different project does not.
  await page.getByRole("button", { name: "Project", exact: true }).first().click();
  await expect(page.getByRole("button", { name: "Resume last view" })).toBeVisible();
  await page.getByRole("button", { name: "Resume last view" }).click();
  await expect(page).toHaveURL(/painter\/n\/n_ui/);
});

test("uses the disposable owner store for removed edits, rename reattachment and undo", async ({
  page,
}) => {
  const dataRoot = await mkdtemp(join(tmpdir(), "painter-p11-owner-ui-"));
  const service = new PainterService(dataRoot);
  const oldGraph = {
    schema: 2,
    engine: "fixture",
    rules: [],
    inputHash: "old",
    nodes: [
      { id: "n_project", kind: "project", label: "Owner lifecycle", evidence: [] },
      { id: "n_old", parent: "n_project", kind: "file", label: "before.ts", evidence: [] },
      { id: "n_live", parent: "n_project", kind: "file", label: "after.ts", evidence: [] },
    ],
    relations: [],
    evidence: [],
    coverage: {
      files: {
        eligible: 2,
        parsed: 2,
        partial: 0,
        unsupported: 0,
        excluded: 0,
        skipped: 0,
        failed: 0,
      },
      unresolved: [],
    },
  };
  try {
    const first = await publishPainterSnapshot(dataRoot, {
      projectId: "demo",
      generation: 1,
      graphBytes: Buffer.from(JSON.stringify(oldGraph)),
      stillAuthorized: async () => true,
    });
    await service.run(
      "demo",
      undefined,
      1,
      "owner_p11fixture",
      {
        action: "save",
        at: first.id,
        expectedRevision: 0,
        patch: {
          scope: "project",
          target: "n_old",
          note: "carry this through rename",
          x: 120,
          y: 80,
          pinned: true,
        },
      },
      undefined,
      async () => true,
    );
    const nextGraph = {
      ...oldGraph,
      inputHash: "renamed",
      nodes: oldGraph.nodes.filter((node) => node.id !== "n_old"),
    };
    await publishPainterSnapshot(dataRoot, {
      projectId: "demo",
      generation: 1,
      graphBytes: Buffer.from(JSON.stringify(nextGraph)),
      stillAuthorized: async () => true,
    });
    await page.route("**/api/v1/projects/demo/tasks?**", (route) =>
      route.fulfill({ json: { items: [], nextCursor: null } }),
    );
    await page.route("**/api/v1/projects/demo/painter", async (route) => {
      const { request } = route.request().postDataJSON();
      if (request.action === "status") {
        const result = await service.run(
          "demo",
          undefined,
          1,
          "owner_p11fixture",
          request,
          undefined,
          async () => true,
        );
        return route.fulfill({
          json: {
            action: "status",
            result: { ...result, capabilities: { edit: true, refresh: true } },
          },
        });
      }
      const result = await service.run(
        "demo",
        undefined,
        1,
        "owner_p11fixture",
        request,
        undefined,
        async () => true,
      );
      return route.fulfill({ json: { action: request.action, result } });
    });
    await page.goto("http://127.0.0.1:5321/boof/p/demo/painter?live=1");
    const mapNodes = page.getByRole("list", { name: "Map nodes" });
    await mapNodes.getByRole("button", { name: /Expand root files/ }).click();
    await mapNodes.getByRole("link", { name: "after.ts" }).click();
    const removed = page.getByRole("region", { name: "Removed node edits" });
    await expect(removed).toContainText("n_old");
    await page.getByRole("button", { name: "Reattach to after.ts" }).click();
    await expect(removed).toContainText("Undo reattachment");
    expect(
      await new PainterOwnerStore(dataRoot, "demo", "owner_p11fixture", {
        stillAuthorized: async () => true,
      }).read(),
    ).toMatchObject({
      revision: 2,
      edits: [{ target: "n_live", note: "carry this through rename", x: 120, y: 80, pinned: true }],
    });
    await page.getByRole("button", { name: "Undo reattachment" }).click();
    await expect(removed).toContainText("n_old");
    expect(
      await new PainterOwnerStore(dataRoot, "demo", "owner_p11fixture", {
        stillAuthorized: async () => true,
      }).read(),
    ).toMatchObject({
      revision: 3,
      edits: [{ target: "n_old", note: "carry this through rename", x: 120, y: 80, pinned: true }],
    });
  } finally {
    service.close();
    await rm(dataRoot, { recursive: true, force: true });
  }
});

test("shows a read-only owner state and blocks edit and refresh controls", async ({ page }) => {
  await page.route("**/api/v1/projects/demo/tasks?**", (route) =>
    route.fulfill({ json: { items: [], nextCursor: null } }),
  );
  await page.route("**/api/v1/projects/demo/painter", (route) => {
    const request = route.request().postDataJSON().request;
    if (request.action === "status")
      return route.fulfill({
        json: {
          action: "status",
          result: {
            publication: { id: "read-only", generation: 1, digest: "x", bytes: 1 },
            ownerState: { revision: 0, edits: [] },
            capabilities: { edit: false, refresh: false },
          },
        },
      });
    if (request.action === "view")
      return route.fulfill({
        json: {
          action: "view",
          result: {
            publication: { id: "read-only" },
            projection: { nodes: [{ id: "n_ui", label: "Web UI", kind: "system" }], bundles: [] },
          },
        },
      });
    return route.fulfill({ json: { action: request.action, result: { relations: [], total: 0 } } });
  });
  await page.goto("http://127.0.0.1:5321/boof/p/demo/painter?live=1");
  await page.getByRole("list", { name: "Map nodes" }).getByRole("link", { name: "Web UI" }).click();
  await expect(page.getByText(/Read-only map/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Save note" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Paint now" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Follow saves" })).toBeDisabled();
});

test("opens task map changes, stamps verified source, separates live files and returns to selected Changes file", async ({
  page,
}) => {
  const task = {
    projectId: "demo",
    frontmatter: {
      id: "task-one",
      title: "Update operation",
      status: "done",
      updated: "2026-01-01",
    },
    body: { injected: [], log: "" },
    branch: "boof-runner/task-one",
  };
  const base = "a".repeat(40);
  const head = "b".repeat(40);
  const publication = {
    id: "task-comparison-1",
    base: { base, head, provenance: "task-log-ancestry-checked" },
    beforeCommit: base,
    headCommit: head,
    delta: {
      added: [{ id: "added-rel", label: "New operation", kind: "http", from: "ui", to: "server" }],
      removed: [],
      changed: [],
      indeterminate: [],
      evidenceMoved: [],
    },
    liveFiles: {
      observedAt: "2026-01-01T00:00:00Z",
      files: [{ path: "src/route.ts", status: "modified" }],
    },
  };
  await page.route("**/api/v1/projects/demo/tasks?**", (route) =>
    route.fulfill({ json: { items: [task], nextCursor: null } }),
  );
  await page.route("**/api/v1/projects/demo/tasks/task-one?include=log", (route) =>
    route.fulfill({ json: task }),
  );
  await page.route("**/api/v1/projects/demo/tasks/task-one/diff**", (route) =>
    route.fulfill({
      json: {
        base: { ref: base, sha: base },
        head: { ref: "boof-runner/task-one", sha: head },
        files: [
          {
            path: "src/route.ts",
            oldPath: "src/old-route.ts",
            status: "renamed",
            additions: 2,
            deletions: 1,
          },
        ],
        stats: { files: 1, additions: 2, deletions: 1 },
        patch: undefined,
        truncated: true,
        commits: [],
        includesUncommitted: true,
      },
    }),
  );
  await page.route("**/api/v1/projects/demo/painter", (route) => {
    const request = route.request().postDataJSON().request;
    if (request.action === "status")
      return route.fulfill({
        json: {
          action: "status",
          result: {
            publication: { id: "fixture-publication", generation: 1, digest: "fixture", bytes: 1 },
            ownerState: { revision: 0, edits: [] },
          },
        },
      });
    if (request.action === "view")
      return route.fulfill({
        json: {
          action: "view",
          result: {
            publication: { id: "fixture-publication", generation: 1, digest: "fixture", bytes: 1 },
            projection: { nodes: [], bundles: [] },
          },
        },
      });
    if (request.action === "changes")
      return route.fulfill({
        json: {
          action: "changes",
          result: { taskId: "task-one", state: "available", publication },
        },
      });
    return route.fulfill({ json: { action: request.action, result: {} } });
  });
  await page.goto("http://127.0.0.1:5321/boof/p/demo/painter?task=task-one");
  await expect(page.getByRole("combobox", { name: "Task source" })).toHaveValue("task-one");
  await page.getByRole("button", { name: "Map changes" }).click();
  await expect(page.getByText("Task log · ancestry checked")).toBeVisible();
  await expect(page.getByText(/base a{12}.*head b{12}/).first()).toBeVisible();
  await expect(page.getByText("Live touched files · verified source")).toBeVisible();
  await expect(page.getByText("src/route.ts · modified", { exact: true })).toBeVisible();
  await expect(page.getByText(/includes uncommitted edits/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Before" })).toBeVisible();
  await page.getByRole("button", { name: "Before" }).click();
  await expect(page.getByRole("button", { name: "Before" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await page.getByRole("button", { name: "Open file in Changes" }).click();
  await expect(page).toHaveURL(/tasks\/task-one\/changes/);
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
    service.close();
    await rm(dataRoot, { recursive: true, force: true });
  };
}

test("F13 publication through the real service: packages, services only and a file's links within three clicks", async ({
  page,
}) => {
  const external: string[] = [];
  const cleanup = await serveSynthetic(page, await f13Graph(), external);
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("http://127.0.0.1:5321/boof/p/demo/painter?live=1");
    let clicks = 0;
    const click = async (locator: import("@playwright/test").Locator) => {
      clicks += 1;
      await locator.click();
    };
    await page.getByRole("button", { name: "Packages" }).click();
    const nodes = page.getByRole("list", { name: "Map nodes" });
    await expect(nodes.getByRole("link")).toHaveCount(8);
    const connections = page.getByRole("list", { name: "Connections" });
    await expect(connections.getByRole("button")).toHaveCount(18);
    const density = page.getByRole("radiogroup", { name: "Connections:" });
    await expect(density.getByRole("radio", { name: "Strongest" })).toBeChecked();
    await density.getByRole("radio", { name: "All" }).check();
    await expect
      .poll(() => page.locator(".react-flow__edge-path").count())
      .toBeGreaterThanOrEqual(10);
    await page.getByRole("button", { name: "Services only" }).click();
    await page.getByRole("button", { name: "Files index" }).click();
    const files = page.getByRole("list", { name: "Map nodes" });
    await expect(files.getByRole("link")).toHaveCount(4);
    // From the first view: Files index (1), file (2) shows Uses and Used by.
    await page.goto("http://127.0.0.1:5321/boof/p/demo/painter?live=1");
    await expect(page.getByRole("button", { name: "Files index" })).toBeVisible();
    await click(page.getByRole("button", { name: "Files index" }));
    await click(
      page
        .getByRole("list", { name: "Map nodes" })
        .getByRole("link", { name: /service\.ts$/ })
        .first(),
    );
    const details = page.getByRole("region", { name: "Node details" });
    await expect(details).toContainText("Uses");
    await expect(details).toContainText("Used by");
    expect(clicks).toBeLessThanOrEqual(3);
    expect(external).toEqual([]);
  } finally {
    await cleanup();
  }
});

test("F14 120-service chain through the real service: minimap markers and viewport follow pan and zoom", async ({
  page,
}) => {
  const external: string[] = [];
  const cleanup = await serveSynthetic(page, f14Graph(120), external);
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("http://127.0.0.1:5321/boof/p/demo/painter?live=1");
    const markers = page.locator(".react-flow__minimap-node");
    await expect.poll(() => markers.count()).toBeGreaterThan(0);
    const mask = page.locator(".react-flow__minimap-mask");
    const maskBefore = await mask.getAttribute("d");
    expect(maskBefore).toBeTruthy();
    await page.getByRole("button", { name: "Zoom in" }).click();
    await expect.poll(() => mask.getAttribute("d")).not.toBe(maskBefore);
    const maskZoomed = await mask.getAttribute("d");
    await page.locator(".react-flow__pane").hover();
    await page.mouse.wheel(300, 200);
    await expect.poll(() => mask.getAttribute("d")).not.toBe(maskZoomed);
    const connectionButtons = page.getByRole("list", { name: "Connections" }).getByRole("button");
    expect(await connectionButtons.count()).toBeGreaterThan(0);
    expect(await connectionButtons.count()).toBeLessThanOrEqual(40);
    await expect(page.getByRole("button", { name: "Fit" })).toBeVisible();
    expect(external).toEqual([]);
  } finally {
    await cleanup();
  }
});

/** Routes the page's Painter calls to a real in-process Boof HTTP server using a locally minted scoped key. */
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

test("real server: Paint now, Follow saves shows source edits without refresh and closes the watcher", async ({
  page,
}) => {
  const lab = await createPainterLab(SHOP);
  const seen: Array<Record<string, unknown>> = [];
  const external: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (!(url.hostname === "127.0.0.1" && (url.port === "5321" || url.port === "")))
      external.push(request.url());
  });
  try {
    const key = await lab.mint(PAINTER_RW);
    const server = await realBoofRoutes(page, lab, key, seen);
    await page.goto("http://127.0.0.1:5321/boof/p/shop/painter?live=1");
    await expect(page.getByText("No map yet")).toBeVisible();
    await page.getByRole("button", { name: "Paint now" }).click();
    // Switching the view while Paint is still running must neither cancel it nor show the wrong level.
    await page.getByRole("button", { name: "Files index" }).click();
    const nodes = page.getByRole("list", { name: "Map nodes" });
    await expect(nodes).toContainText("a.ts");
    await expect(nodes).toContainText("b.ts");
    await expect(nodes).not.toContainText("c.ts");

    // Follow saves on: save a new importing file in the disposable checkout; the open page updates by itself.
    await page.getByRole("button", { name: "Follow saves" }).click();
    await expect(page.getByText("Following checkout saves")).toBeVisible();
    await writeFile(join(lab.repo, "src/c.ts"), 'import { a } from "./a";\nexport const c = a;\n');
    await lab.git("add", "-A");
    await expect(nodes).toContainText("c.ts", { timeout: 20_000 });

    // A removed source file disappears from the map without a manual refresh.
    await rm(join(lab.repo, "src/c.ts"));
    await lab.git("add", "-A");
    await expect(nodes).not.toContainText("c.ts", { timeout: 20_000 });

    // Switching Follow off closes the watcher: a later save changes nothing, server side or in the page.
    await page.getByRole("button", { name: "Follow saves" }).click();
    await expect
      .poll(() => seen.filter((r) => r.action === "follow").map((r) => r.enabled))
      .toEqual([true, false]);
    const status = async () =>
      (
        await (
          await fetch(`${server.url}/api/v1/projects/shop/painter`, {
            method: "POST",
            headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
            body: JSON.stringify({ projectId: "shop", request: { action: "status" } }),
          })
        ).json()
      ).result.publication.id as string;
    const before = await status();
    await writeFile(join(lab.repo, "src/d.ts"), "export const d = 1;\n");
    await lab.git("add", "-A");
    await page.waitForTimeout(3_000);
    expect(await status()).toBe(before);
    await expect(nodes).not.toContainText("d.ts");
    expect(external).toEqual([]);
  } finally {
    // Stop the page's polling before the disposable server goes away.
    await page.goto("about:blank").catch(() => undefined);
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await lab.close();
  }
});

test("real server: leaving the page stops Follow saves", async ({ page }) => {
  const lab = await createPainterLab(SHOP);
  const seen: Array<Record<string, unknown>> = [];
  try {
    const key = await lab.mint(PAINTER_RW);
    const server = await realBoofRoutes(page, lab, key, seen);
    await page.goto("http://127.0.0.1:5321/boof/p/shop/painter?live=1");
    await page.getByRole("button", { name: "Paint now" }).click();
    await page.getByRole("button", { name: "Files index" }).click();
    await expect(page.getByRole("list", { name: "Map nodes" })).toContainText("a.ts");
    await page.getByRole("button", { name: "Follow saves" }).click();
    await expect(page.getByText("Following checkout saves")).toBeVisible();
    // Leave the Painter route inside the app (no page unload): the page itself stops Follow saves.
    await page.evaluate(() => {
      history.pushState({}, "", "/boof/p/shop");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();
    await expect
      .poll(() => seen.filter((r) => r.action === "follow").map((r) => r.enabled))
      .toEqual([true, false]);
    const statusId = async () =>
      (
        await (
          await fetch(`${server.url}/api/v1/projects/shop/painter`, {
            method: "POST",
            headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
            body: JSON.stringify({ projectId: "shop", request: { action: "status" } }),
          })
        ).json()
      ).result.publication.id as string;
    const before = await statusId();
    await writeFile(join(lab.repo, "src/z.ts"), "export const z = 1;\n");
    await lab.git("add", "-A");
    await page.waitForTimeout(3_000);
    expect(await statusId()).toBe(before);
  } finally {
    // Stop the page's polling before the disposable server goes away.
    await page.goto("about:blank").catch(() => undefined);
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await lab.close();
  }
});

test("real server: note and pin survive reload and repaint, a concurrent save conflicts, a read-only key is blocked", async ({
  page,
}) => {
  const lab = await createPainterLab(SHOP);
  try {
    const key = await lab.mint(PAINTER_RW);
    const server = await realBoofRoutes(page, lab, key);
    const rest = async (request: Record<string, unknown>, bearer = key) =>
      (
        await (
          await fetch(`${server.url}/api/v1/projects/shop/painter`, {
            method: "POST",
            headers: { "content-type": "application/json", authorization: `Bearer ${bearer}` },
            body: JSON.stringify({ projectId: "shop", request }),
          })
        ).json()
      ).result;
    await page.goto("http://127.0.0.1:5321/boof/p/shop/painter?live=1");
    await page.getByRole("button", { name: "Paint now" }).click();
    await page.getByRole("button", { name: "Files index" }).click();
    const nodes = page.getByRole("list", { name: "Map nodes" });
    await expect(nodes).toContainText("a.ts");
    await nodes.getByRole("link", { name: /a\.ts/ }).click();
    await page.getByLabel("Note").fill("real owner note");
    await page.getByRole("button", { name: "Save note" }).click();
    await expect(page.getByText("Owner edit revision 1")).toBeVisible();
    await page.getByRole("button", { name: "Pin", exact: true }).click();
    await expect(page.getByRole("button", { name: "Unpin" })).toBeVisible();
    // Repaint keeps the note and pin.
    await page.getByRole("button", { name: "Paint now" }).click();
    await expect(page.getByText("Map is ready")).toBeVisible();
    await expect(page.getByLabel("Note")).toHaveValue("real owner note");
    // Reload restores them from the owner store.
    const url = new URL(page.url());
    url.searchParams.set("live", "1");
    await page.goto(url.toString());
    await expect(page.getByLabel("Note")).toHaveValue("real owner note");
    await expect(page.getByRole("button", { name: "Unpin" })).toBeVisible();
    // A second session with the same owner saves first; the page's stale save conflicts and recovers.
    const status = await rest({ action: "status" });
    await rest({
      action: "save",
      at: status.publication.id,
      expectedRevision: status.ownerState.revision,
      patch: {
        scope: status.ownerState.edits[0].scope,
        target: status.ownerState.edits[0].target,
        note: "other tab",
      },
    });
    await page.getByLabel("Note").fill("stale tab");
    await page.getByRole("button", { name: "Save note" }).click();
    await expect(page.getByRole("alert")).toBeVisible();
    await page.getByRole("button", { name: "Reload saved edits" }).click();
    await expect(page.getByRole("alert")).toHaveCount(0);
    await expect(page.getByText("Owner edit revision 3")).toBeVisible();
    await expect(page.getByLabel("Note")).toHaveValue("other tab");
    await page.getByLabel("Note").fill("after reload");
    await page.getByRole("button", { name: "Save note" }).click();
    await expect(page.getByText("Owner edit revision 4")).toBeVisible();
    expect((await rest({ action: "status" })).ownerState.edits[0].note).toBe("after reload");
    // A key without painter write scopes can read the map but every write control is disabled.
    const roKey = await lab.mint(["projects:read", "painter:read"]);
    await page.unroute("**/api/v1/projects/shop/painter");
    await page.route("**/api/v1/projects/shop/painter", async (route) =>
      route.fulfill({
        response: await route.fetch({
          url: `${server.url}/api/v1/projects/shop/painter`,
          headers: { "content-type": "application/json", authorization: `Bearer ${roKey}` },
        }),
      }),
    );
    await page.goto(url.toString());
    await expect(page.getByRole("button", { name: "Paint now" })).toBeDisabled();
    await expect(page.getByRole("button", { name: "Follow saves" })).toBeDisabled();
  } finally {
    // Stop the page's polling before the disposable server goes away.
    await page.goto("about:blank").catch(() => undefined);
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await lab.close();
  }
});

import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { getRequestListener } from "@hono/node-server";
import { AuthStore, defaultSettings, execCommand, SettingsStore, type Scope } from "@boof/heart";
import { MockTool, ToolRegistry } from "@boof/runner";
import { TaskService } from "../../api/index.js";
import { createApp } from "../../server/app.js";
import { TEST_LOOPBACK_IS_UI } from "../../server/test-ui-session.js";

/** TEST ONLY. A disposable Boof data root, a disposable git project, locally minted scoped keys and an optional real HTTP listener. */
export const PAINTER_RW: Scope[] = [
  "projects:read",
  "painter:read",
  "painter:refresh",
  "painter:edit",
];
export const PAINTER_RO: Scope[] = ["projects:read", "painter:read"];

export interface PainterLab {
  base: string;
  root: string;
  repo: string;
  service: TaskService;
  authStore: AuthStore;
  git(...args: string[]): Promise<unknown>;
  commit(message: string): Promise<void>;
  mint(scopes: Scope[], trust?: "trusted" | "review"): Promise<string>;
  app(service?: TaskService, store?: AuthStore): ReturnType<typeof createApp>;
  listen(): Promise<{ url: string; close(): Promise<void> }>;
  close(): Promise<void>;
}

export async function createPainterLab(files: Record<string, string>): Promise<PainterLab> {
  const base = await realpath(await mkdtemp(join(tmpdir(), "painter-lab-")));
  const root = join(base, "data");
  const repo = join(base, "repos", "shop");
  await mkdir(repo, { recursive: true });
  const git = (...args: string[]) =>
    execCommand("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], {
      launch: { kind: "direct" },
      cwd: repo,
    });
  await git("init", "-q");
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(repo, path)), { recursive: true });
    await writeFile(join(repo, path), text);
  }
  const commit = async (message: string) => {
    await git("add", "-A");
    await git("commit", "-qm", message);
  };
  await commit("one");
  const service = new TaskService(root, new ToolRegistry([new MockTool()]));
  const authStore = new AuthStore(root);
  await service.projects.create({ workingDirectory: repo, id: "shop" });
  const d = defaultSettings();
  await new SettingsStore(root).save({
    ...d,
    defaultProject: "shop",
    painter: { enabled: true },
    security: { ...d.security, allowedProjectRoots: [repo] },
  } as never);
  const app = (svc = service, store = authStore) =>
    createApp({
      browserSessions: TEST_LOOPBACK_IS_UI,
      service: svc,
      authStore: store,
      peerAddress: () => "10.1.2.3",
    });
  const servers: Server[] = [];
  return {
    base,
    root,
    repo,
    service,
    authStore,
    git,
    commit,
    app,
    async mint(scopes, trust = "trusted") {
      return (
        await authStore.create({
          name: `k-${Math.random().toString(36).slice(2, 8)}`,
          scopes,
          trust,
          projects: ["shop"],
        })
      ).key;
    },
    async listen() {
      const server = createServer(getRequestListener(app().fetch));
      servers.push(server);
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      return {
        url: `http://127.0.0.1:${port}`,
        close: () => new Promise<void>((resolve) => server.close(() => resolve())),
      };
    },
    async close() {
      await Promise.all(
        servers.map(
          (s) =>
            new Promise<void>((resolve) => (s.closeAllConnections(), s.close(() => resolve()))),
        ),
      );
      await rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    },
  };
}

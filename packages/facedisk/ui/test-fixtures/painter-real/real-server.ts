import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { copyPainterShop } from "../../../../../scripts/painter-shop-demo.ts";

export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../../../..");
const tsx = join(repoRoot, "node_modules/.bin/tsx");
const cli = join(repoRoot, "bin/src/boof-runner.ts");

/** Never reach the owner's real gateway or account: scratch HOME, no Anthropic variables. */
function cleanEnv(home: string): NodeJS.ProcessEnv {
  const env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: join(home, ".config"),
  };
  for (const k of Object.keys(env)) if (k.startsWith("ANTHROPIC_")) delete env[k];
  return env;
}

export interface RealBoof {
  base: string;
  root: string;
  home: string;
  link: string;
  /** Mint another single-use sign-in link. */
  signinLink(): string;
  /** Create an API client; returns its key. */
  addClient(name: string, scopes: string[]): string;
  /** The server's stdout and stderr so far, for failure messages. */
  log(): string;
  stop(): Promise<void>;
}

export function git(cwd: string, ...args: string[]): void {
  execFileSync(
    "git",
    [
      "-c",
      "user.name=test",
      "-c",
      "user.email=test@example.invalid",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ],
    { cwd, stdio: "ignore" },
  );
}

/** A tiny synthetic workspace: two packages, one importing the other, plus a test. */
export async function makeSyntheticProject(dir: string): Promise<void> {
  const files: Record<string, string> = {
    "package.json": JSON.stringify({
      name: "synthetic-root",
      private: true,
      workspaces: ["packages/*"],
    }),
    "packages/app/package.json": JSON.stringify({
      name: "@synthetic/app",
      version: "1.0.0",
      dependencies: { "@synthetic/lib": "1.0.0" },
    }),
    "packages/app/src/index.ts":
      'import { greet } from "@synthetic/lib";\nexport const hello = () => greet("world");\n',
    "packages/app/src/index.test.ts":
      'import { hello } from "./index";\nexport const t = hello();\n',
    "packages/lib/package.json": JSON.stringify({ name: "@synthetic/lib", version: "1.0.0" }),
    "packages/lib/src/index.ts": 'export { greet } from "./greet";\n',
    "packages/lib/src/greet.ts":
      "export function greet(name: string): string {\n  return `hello ${name}`;\n}\n",
  };
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), text);
  }
  git(dir, "init", "-q");
  git(dir, "add", ".");
  git(dir, "commit", "-qm", "synthetic");
}

/** Real copies of the Boof files the task-diff relation is traced through (see the p11 journey test). */
export const BOOF_COPY_PATHS = [
  "packages/facedisk/ui/src/api.ts",
  "packages/heart-server/src/server/app.ts",
  "packages/heart-server/src/api/ops/tasks.ts",
  "packages/heart-server/src/api/ops/common.ts",
  "packages/heart-server/src/api/services/service.ts",
  "packages/heart-server/src/server/ui-document.ts",
  "packages/heart-server/src/api/schemas.ts",
  "packages/heart-server/src/server/task-diff.test.ts",
  "packages/heart-server/openapi/openapi.json",
  "packages/heart-server/src/api/registry.ts",
  "packages/heart-server/src/server/rest.ts",
  "packages/facedisk/ui/src/components/ChangesPanel.tsx",
];

export async function makeBoofCopyProject(dir: string): Promise<void> {
  for (const path of BOOF_COPY_PATHS) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await cp(join(repoRoot, path), join(dir, path));
  }
  git(dir, "init", "-q");
  git(dir, "add", ".");
  git(dir, "commit", "-qm", "boof copy");
}

/** The Painter Shop sample (examples/painter-shop) as a fresh git project; `dir` must not exist or be empty. */
export async function makePainterShopProject(dir: string): Promise<void> {
  // startRealBoof pre-creates an empty directory; the copier refuses existing paths, so copy beside and move.
  await rm(dir, { recursive: true, force: true });
  await copyPainterShop(dir);
}

export async function startRealBoof(opts: {
  port: number;
  painter: boolean | "absent";
  projects: Array<{ id: string; make: (dir: string) => Promise<void> }>;
}): Promise<RealBoof> {
  const uiDir = join(repoRoot, "packages/facedisk/ui/dist");
  if (!existsSync(join(uiDir, "index.html"))) throw new Error("build the UI first: npm run build");
  const scratch = await mkdtemp(join(tmpdir(), "painter-real-"));
  const home = join(scratch, "home");
  const root = join(scratch, "data");
  await mkdir(home, { recursive: true });
  const env = cleanEnv(home);
  const run = (...args: string[]) =>
    execFileSync(tsx, [cli, ...args], {
      cwd: repoRoot,
      env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  for (const p of opts.projects) {
    const dir = join(scratch, "projects", p.id);
    await mkdir(dir, { recursive: true });
    await p.make(dir);
    run("project", "add", dir, "--id", p.id, "-d", root);
  }
  if (opts.painter !== "absent") {
    const file = join(root, "settings.json");
    const current = existsSync(file) ? JSON.parse(await readFile(file, "utf8")) : {};
    await writeFile(
      file,
      JSON.stringify(
        {
          ...current,
          painter: { enabled: opts.painter },
          // API clients (not the signed-in browser) may only reach projects under this scratch root.
          security: { allowedProjectRoots: [join(scratch, "projects")] },
        },
        null,
        2,
      ),
    );
  }
  const child: ChildProcess = spawn(
    tsx,
    [cli, "-d", root, "-p", String(opts.port), "--no-runner"],
    {
      cwd: repoRoot,
      env,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let out = "";
  const link = await new Promise<string>((ok, fail) => {
    const timer = setTimeout(() => fail(new Error(`server did not start:\n${out}`)), 60_000);
    const onData = (d: Buffer) => {
      out += d.toString();
      const m = out.match(/http:\/\/[^\s]+\/auth\/browser\?code=[^\s]+/);
      if (m) {
        clearTimeout(timer);
        ok(m[0]);
      }
    };
    child.stdout!.on("data", onData);
    child.stderr!.on("data", (d) => (out += d.toString()));
    child.on("exit", () => fail(new Error(`server exited:\n${out}`)));
  });
  return {
    base: `http://127.0.0.1:${opts.port}`,
    root,
    home,
    link,
    log: () => out,
    signinLink: () => {
      const text = run("open", "-d", root, "--port", String(opts.port));
      const m = text.match(/http:\/\/[^\s]+\/auth\/browser\?code=[^\s]+/);
      if (!m) throw new Error(`no sign-in link:\n${text}`);
      return m[0];
    },
    addClient: (name, scopes) => {
      const text = run(
        "auth",
        "add",
        "--name",
        name,
        "--scopes",
        scopes.join(","),
        "--trust",
        "trusted",
        "-d",
        root,
      );
      const m = text.match(/boof_[A-Za-z0-9_-]+/);
      if (!m) throw new Error(`no key:\n${text}`);
      return m[0];
    },
    stop: async () => {
      // Wait for the server process to exit before deleting its data: a background write
      // during shutdown would otherwise race the removal (ENOTEMPTY).
      const exited =
        child.exitCode !== null || child.signalCode !== null
          ? Promise.resolve()
          : new Promise<void>((resolve) => child.once("exit", () => resolve()));
      try {
        process.kill(-child.pid!, "SIGTERM");
      } catch {
        /* already gone */
      }
      const killTimer = setTimeout(() => {
        try {
          process.kill(-child.pid!, "SIGKILL");
        } catch {
          /* already gone */
        }
      }, 10_000);
      await exited;
      clearTimeout(killTimer);
      await rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    },
  };
}

/** Copies the explicitly supplied real checkout into the test's private project directory. */
export async function makeRealBoofProject(dir: string): Promise<void> {
  const source = process.env.BOOF_PAINTER_REAL_TREE;
  if (!source) throw new Error("BOOF_PAINTER_REAL_TREE is required for the real Boof project");
  // Freeze source only, never copy another checkout's git metadata, installed tools or live data.
  const excluded = new Set([
    ".git",
    "node_modules",
    ".codex-out",
    "dist",
    "test-results",
    "playwright-report",
    ".boof",
  ]);
  await cp(source, dir, {
    recursive: true,
    force: true,
    filter: (path) =>
      !path
        .slice(source.length)
        .split(/[\\/]/)
        .some((part) => excluded.has(part)),
  });
  git(dir, "init", "-q");
  git(dir, "add", ".");
  git(dir, "commit", "-qm", "frozen current Boof source fixture");
}

/** A bounded large file scope that produces an overflow endpoint and a verifiable edge. */
export async function makeOverflowProject(dir: string): Promise<void> {
  await mkdir(join(dir, "src"), { recursive: true });
  await writeFile(
    join(dir, "package.json"),
    JSON.stringify({ name: "overflow-fixture", private: true }),
  );
  for (let index = 0; index < 240; index++) {
    const next = index + 1;
    await writeFile(
      join(dir, "src", `node-${String(index).padStart(3, "0")}.ts`),
      next < 240
        ? `import { node${next} } from "./node-${String(next).padStart(3, "0")}.js";\nexport const node${index} = node${next};\n`
        : `export const node${index} = ${index};\n`,
    );
  }
  git(dir, "init", "-q");
  git(dir, "add", ".");
  git(dir, "commit", "-qm", "overflow fixture");
}

/** The scratch checkout of a registered project (startRealBoof registers each under `<scratch>/projects/<id>`). */
export const projectDirOf = (boof: RealBoof, id: string) =>
  join(dirname(boof.root), "projects", id);

const gitOut = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

/**
 * The fixed, simulated result of the stale-price task (design section 5): exactly two files change.
 * It adds a literal value import of catalog/catalog.ts, so Checkout gains an eighth outgoing bundle.
 */
export async function stalePriceResult(dir: string): Promise<Record<string, string>> {
  const order = join(dir, "src/checkout/order/place-order.ts");
  const test = join(dir, "src/checkout/tests/place-order.test.ts");
  const orderText = await readFile(order, "utf8");
  const testText = await readFile(test, "utf8");
  return {
    "src/checkout/order/place-order.ts":
      `import { quotePrice } from "../../catalog/catalog.js";\n` +
      orderText.replace(
        "    const errors = validateCheckout(",
        "    // Simulated result: re-quote each line immediately before payment.\n    for (const item of items) quotePrice(item.productId, item.quantity);\n    const errors = validateCheckout(",
      ),
    "src/checkout/tests/place-order.test.ts": testText.replace(
      /\}\);\s*$/,
      `  it("quotes current prices before payment (simulated result)", () => {\n    const shop = createShop();\n    const { token } = shop.auth.login("customer@example.test");\n    expect(shop.placeOrder(token, [{ productId: "p-mug", quantity: 1 }], "4242").ok).toBe(true);\n  });\n});\n`,
    ),
  };
}

/** Commits `files` on the task's own branch (`boof-runner/<id>`) without touching the checkout; returns the base sha. */
export function makeTaskBranch(dir: string, taskId: string, files: Record<string, string>): string {
  const base = gitOut(dir, "rev-parse", "HEAD");
  const worktree = join(dirname(dir), `wt-${taskId}`);
  git(dir, "worktree", "add", "-q", "-b", `boof-runner/${taskId}`, worktree, base);
  try {
    for (const [path, text] of Object.entries(files)) writeFileSync(join(worktree, path), text);
    git(worktree, "add", "-A");
    git(worktree, "commit", "-qm", `simulated result for ${taskId}`);
  } finally {
    git(dir, "worktree", "remove", "--force", worktree);
  }
  return base;
}

/** Applies a result to the checkout itself and commits it, as an independently verified checkout change. */
export function applyToCheckout(dir: string, files: Record<string, string>): void {
  for (const [path, text] of Object.entries(files)) writeFileSync(join(dir, path), text);
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "apply the simulated result");
}

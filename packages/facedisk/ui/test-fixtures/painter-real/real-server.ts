import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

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
  for (const k of ["ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_API_KEY"])
    delete env[k];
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
      JSON.stringify({ ...current, painter: { enabled: opts.painter } }, null, 2),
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
  await cp(source, dir, { recursive: true, force: true });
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

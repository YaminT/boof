import { execFileSync, execSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { runPainterCli } from "./cli.js";

describe("portable Painter CLI", () => {
  let root = "";
  afterEach(async () => {
    if (root) await rm(root, { recursive: true, force: true });
  });

  it("checks read-only and paints a portable file without rewriting a no-op", async () => {
    root = await mkdtemp(join(tmpdir(), "painter-cli-"));
    const source = join(root, "source");
    const outDir = join(root, "out");
    await import("node:fs/promises").then(({ mkdir }) =>
      Promise.all([mkdir(source), mkdir(outDir)]),
    );
    await writeFile(join(source, "index.ts"), "export const answer = 42;\n");
    const output = join(outDir, "map.json");
    const lines: string[] = [];
    expect(await runPainterCli(["check", source], (line) => lines.push(line))).toBe(0);
    expect(await runPainterCli(["paint", source, output], (line) => lines.push(line))).toBe(0);
    const bytes = await readFile(output);
    const future = new Date(Date.now() - 10_000);
    await utimes(output, future, future);
    const mtime = (await import("node:fs/promises").then(({ stat }) => stat(output))).mtimeMs;
    expect(await runPainterCli(["paint", source, output], (line) => lines.push(line))).toBe(0);
    expect(await readFile(output)).toEqual(bytes);
    expect((await import("node:fs/promises").then(({ stat }) => stat(output))).mtimeMs).toBe(mtime);
    expect(JSON.parse(lines.at(-1)!).written).toBe(false);
  });

  it("rejects malformed command lines with usage status", async () => {
    const lines: string[] = [];
    expect(await runPainterCli(["paint"], (line) => lines.push(line))).toBe(2);
    expect(lines[0]).toContain("Usage:");
  });

  it("runs the built dist/cli.js binary, which bundles TypeScript for ESM", async () => {
    const packageDir = fileURLToPath(new URL("..", import.meta.url));
    const cli = join(packageDir, "dist/cli.js");
    if (!existsSync(cli)) execSync("npx tsup", { cwd: packageDir, stdio: "pipe" });
    root = await mkdtemp(join(tmpdir(), "painter-built-cli-"));
    await writeFile(join(root, "index.ts"), "export const answer = 42;\n");
    const out = execFileSync(process.execPath, [cli, "check", root], {
      encoding: "utf8",
      env: {
        ...process.env,
        ANTHROPIC_BASE_URL: "",
        ANTHROPIC_AUTH_TOKEN: "",
        ANTHROPIC_API_KEY: "",
      },
    });
    const parsed = JSON.parse(out.trim().split("\n").at(-1)!) as { digest: string; nodes: number };
    expect(parsed.digest).toMatch(/^[0-9a-f]{64}$/);
    expect(parsed.nodes).toBeGreaterThan(0);
  }, 180_000);
});

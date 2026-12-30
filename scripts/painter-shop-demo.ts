// Copies the Painter Shop sample (examples/painter-shop) into a fresh scratch project with a
// local Git base commit, registers it in a scratch Boof data root and enables Painter there only.
// Run from the repository root: node --import tsx scripts/painter-shop-demo.ts
// Makes no network or model calls and never touches an existing project or your real data.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const painterShopSource = join(repoRoot, "examples/painter-shop");

/** Copy the sample into a NEW directory and make a local Git base commit. Refuses an existing destination. */
export async function copyPainterShop(dest: string): Promise<string> {
  const target = resolve(dest);
  if (existsSync(target)) throw new Error(`refusing to overwrite existing path: ${target}`);
  await mkdir(dirname(target), { recursive: true });
  await cp(painterShopSource, target, {
    recursive: true,
    filter: (src) =>
      !/(^|[\\/])(node_modules|\.git|dist)([\\/]|$)/.test(src.slice(painterShopSource.length)),
  });
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=painter-shop",
        "-c",
        "user.email=painter-shop@example.invalid",
        "-c",
        "commit.gpgsign=false",
        ...args,
      ],
      { cwd: target, stdio: "ignore" },
    );
  git("init", "-q");
  git("add", ".");
  git("commit", "-qm", "Painter Shop base");
  return target;
}

async function main(): Promise<void> {
  const scratch = await mkdtemp(join(tmpdir(), "painter-shop-demo-"));
  const project = await copyPainterShop(join(scratch, "projects", "painter-shop"));
  const root = join(scratch, "data");
  const home = join(scratch, "home");
  await mkdir(home, { recursive: true });
  await mkdir(root, { recursive: true });
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: join(home, ".config"),
  };
  for (const k of ["ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_API_KEY"])
    delete env[k];
  const tsx = join(repoRoot, "node_modules/.bin/tsx");
  const cli = join(repoRoot, "bin/src/boof-runner.ts");
  execFileSync(tsx, [cli, "project", "add", project, "--id", "painter-shop", "-d", root], {
    cwd: repoRoot,
    env,
    stdio: "ignore",
  });
  await writeFile(
    join(root, "settings.json"),
    JSON.stringify({ painter: { enabled: true } }, null, 2),
  );
  console.log(`Painter Shop project: ${project}`);
  console.log(`Scratch data root:    ${root}  (Painter enabled here only; runner off)`);
  console.log("Start the server and note the local sign-in URL it prints:");
  console.log(`  HOME=${home} node --import tsx bin/src/boof-runner.ts -d ${root} --no-runner`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}

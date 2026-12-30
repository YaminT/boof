import { readdir, readFile, stat } from "node:fs/promises";
import { join, relative } from "node:path";
import { performance } from "node:perf_hooks";
import {
  MAX_SOURCE,
  clearMaskCache,
  codeMask,
  joinFetchHono,
} from "../src/adapters/http/fetch-hono.js";

/**
 * Times the whole HTTP adapter (fetch -> Hono join, including TypeScript-AST masking) over a real
 * source tree and over worst-case 2,000,000-character files. Usage:
 *   npx tsx packages/painter/bench/http.ts [--runs 20] [--root <dir>]
 * It only reads files; it never runs them.
 */
const args = process.argv.slice(2);
const flag = (name: string, fallback: string) => {
  const i = args.indexOf(name);
  return i < 0 ? fallback : (args[i + 1] ?? fallback);
};
const runs = Number(flag("--runs", "20"));
const root = flag("--root", process.cwd());
const skip = new Set(["node_modules", "dist", ".git", ".codex-out", ".tsc-typecheck", "coverage"]);
const files: Record<string, string> = {};
async function walk(dir: string): Promise<void> {
  for (const name of await readdir(dir)) {
    if (skip.has(name)) continue;
    const full = join(dir, name);
    const info = await stat(full);
    if (info.isDirectory()) await walk(full);
    else if (/\.(?:[cm]?[jt]sx?)$/.test(name) && info.size <= 2_000_000)
      files[relative(root, full)] = await readFile(full, "utf8");
  }
}
await walk(root);
const pct = (xs: number[], p: number) => {
  const sorted = [...xs].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)]!;
};
const time = (label: string, fn: () => unknown, cold = true) => {
  const xs: number[] = [];
  for (let i = 0; i < runs; i++) {
    if (cold) clearMaskCache();
    const t = performance.now();
    fn();
    xs.push(performance.now() - t);
  }
  console.log(
    `${label}: runs=${runs} p50=${pct(xs, 0.5).toFixed(1)}ms p95=${pct(xs, 0.95).toFixed(1)}ms max=${Math.max(...xs).toFixed(1)}ms`,
  );
};
const chars = Object.values(files).reduce((n, t) => n + t.length, 0);
const candidates = Object.values(files).filter((t) => /fetch|Hono/.test(t)).length;
console.log(`files=${Object.keys(files).length} chars=${chars} parsed(candidates)=${candidates}`);
time("repository source, cold, whole HTTP adapter", () => joinFetchHono(files));

const route = 'const app = new Hono();\napp.get("/x", (c) => c.json({}));\n';
const unit = 'export function f(a: number, b: string) { return `${a}-${b}` + fetch("/x"); }\n';
const huge = (body: string) => body.repeat(Math.floor((MAX_SOURCE - 1000) / body.length)) + route;
const valid = huge(unit);
const dense = huge("const o = { a: [1, 2, 3], b: (x: number) => x / 2, c: /re/g, d: 'str' };\n");
const malformed = huge(unit) + "const broken = `${";
const oversize = unit.repeat(Math.ceil(2_000_000 / unit.length));
console.log(
  `MAX_SOURCE=${MAX_SOURCE}; 2M-char file is skipped with a gap:`,
  JSON.stringify(joinFetchHono({ "big.ts": oversize }).gaps),
);
console.log(`worst-case lengths: ${valid.length} ${dense.length} ${malformed.length}`);
time("largest allowed valid file, whole adapter", () => joinFetchHono({ "big.ts": valid }));
time("largest allowed dense-token file, whole adapter", () => joinFetchHono({ "big.ts": dense }));
time("largest allowed malformed file, whole adapter", () => joinFetchHono({ "big.ts": malformed }));
time("largest allowed valid file, codeMask only", () => codeMask(valid, "big.ts"));
// One-file edit: the mask cache is warm for every unchanged file; only the edited file is new.
joinFetchHono(files);
let edit = 0;
time(
  "one-file edit (warm cache, changed file re-parsed)",
  () => joinFetchHono({ ...files, "edit.ts": `${unit}// ${edit++}\n${route}` }),
  false,
);

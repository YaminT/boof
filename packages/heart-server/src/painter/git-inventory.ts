import { spawn } from "node:child_process";
import { lstat, realpath } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import {
  dataRootPaths,
  effectiveSettings,
  hardenedGitCommand,
  resolveWorktreeRoot,
  type Project,
  type Settings,
} from "@boof/heart";
import { directorySource } from "@boof/painter";
import type { ScanPolicy, VirtualSource } from "@boof/painter";

export type GitInventoryPolicy = {
  maxFiles: number;
  maxOutputBytes: number;
  timeoutMs: number;
  excludedPaths: readonly string[];
};
export type GitTreePolicy = Omit<GitInventoryPolicy, "excludedPaths">;
const MAX_PATH_BYTES = 32_768;

function within(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function decodeNulPaths(buffer: Buffer): string[] {
  if (buffer.length === 0) return [];
  if (buffer[buffer.length - 1] !== 0) throw new Error("Git inventory is not NUL terminated");
  const values: string[] = [];
  let start = 0;
  for (let i = 0; i < buffer.length; i += 1) {
    if (buffer[i] !== 0) continue;
    const raw = buffer.subarray(start, i);
    let path = raw.toString("utf8");
    if (Buffer.from(path, "utf8").compare(raw) !== 0)
      throw new Error("Git returned an invalid UTF-8 path");
    if (path.endsWith("/")) path = path.slice(0, -1);
    if (
      !path ||
      raw.length > MAX_PATH_BYTES ||
      path.includes("\ufffd") ||
      path.includes("\\") ||
      isAbsolute(path)
    )
      throw new Error("Git returned an unsafe path");
    if (
      path
        .split("/")
        .some(
          (part) =>
            !part ||
            part === "." ||
            part === ".." ||
            /[<>:"|?*]/.test(part) ||
            /[. ]$/.test(part) ||
            /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part),
        )
    )
      throw new Error("Git returned an unsafe path");
    values.push(path);
    start = i + 1;
  }
  return values;
}

export async function runBoundedGit(
  root: string,
  args: string[],
  maxOutputBytes: number,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<Buffer> {
  const prepared = await hardenedGitCommand(
    root,
    ["--no-optional-locks", "--no-replace-objects", "--no-pager", "--literal-pathspecs", ...args],
    { GIT_NO_LAZY_FETCH: "1", GIT_TERMINAL_PROMPT: "0" },
    timeoutMs,
  );
  return new Promise((resolvePromise, reject) => {
    if (signal?.aborted) {
      reject(new Error("Git inventory cancelled"));
      return;
    }
    const child = spawn("git", prepared.args, {
      cwd: root,
      env: prepared.env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    const chunks: Buffer[] = [];
    let size = 0;
    let stderrBytes = 0;
    let timer: ReturnType<typeof setTimeout>;
    let settled = false;
    const finish = (error?: Error, output?: Buffer) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      if (error) reject(error);
      else resolvePromise(output ?? Buffer.alloc(0));
    };
    const abort = () => {
      child.kill("SIGKILL");
      finish(new Error("Git inventory cancelled"));
    };
    timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish(new Error("Git inventory timed out"));
    }, timeoutMs);
    signal?.addEventListener("abort", abort, { once: true });
    child.stdout.on("data", (part: Buffer) => {
      size += part.length;
      if (size > maxOutputBytes) {
        child.kill("SIGKILL");
        finish(new Error("Git inventory output limit exceeded"));
        return;
      }
      chunks.push(Buffer.from(part));
    });
    child.stderr.on("data", (part: Buffer) => {
      stderrBytes += part.length;
      if (stderrBytes > 4096) child.kill("SIGKILL");
    });
    child.once("error", (error) => finish(error));
    child.once("close", (code) =>
      finish(
        code === 0 ? undefined : new Error("Git inventory command failed"),
        Buffer.concat(chunks),
      ),
    );
  });
}

async function runBoundedGitBytes(
  root: string,
  args: string[],
  maxOutputBytes: number,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<Buffer> {
  return runBoundedGit(root, args, maxOutputBytes, timeoutMs, signal);
}

/** List tracked and non-ignored untracked checkout paths without touching the index. */
export async function listGitInventory(
  rootPath: string,
  policy: GitInventoryPolicy,
  signal?: AbortSignal,
): Promise<string[]> {
  const root = await realpath(rootPath);
  const exclusions = await Promise.all(
    policy.excludedPaths.map(async (path) => realpath(path).catch(() => resolve(path))),
  );
  const outputLimit = Math.min(policy.maxOutputBytes, policy.maxFiles * (MAX_PATH_BYTES + 1));
  const cached = decodeNulPaths(
    await runBoundedGit(
      root,
      ["ls-files", "--cached", "--deduplicate", "-z"],
      outputLimit,
      policy.timeoutMs,
      signal,
    ),
  );
  const others = decodeNulPaths(
    await runBoundedGit(
      root,
      ["ls-files", "--others", "--exclude-standard", "--deduplicate", "-z"],
      outputLimit,
      policy.timeoutMs,
      signal,
    ),
  );
  const paths = [...new Set([...cached, ...others])];
  if (paths.length > policy.maxFiles) throw new Error("Git inventory file count limit exceeded");
  const unique = new Set<string>();
  for (const path of paths) {
    const absolute = resolve(root, ...path.split("/"));
    if (!within(root, absolute)) throw new Error("Git inventory path escapes project root");
    if (exclusions.some((excluded) => within(excluded, absolute))) continue;
    let nested = false;
    let parent = dirname(resolve(root, path));
    while (parent !== root) {
      try {
        await lstat(resolve(parent, ".git"));
        nested = true;
        break;
      } catch (error) {
        if (!["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? ""))
          throw error;
      }
      parent = relative(root, parent)
        .split(sep)
        .slice(0, -1)
        .reduce((current, part) => resolve(current, part), root);
    }
    if (nested) continue;
    const info = await lstat(absolute).catch((error: NodeJS.ErrnoException) =>
      error.code === "ENOENT" ? null : Promise.reject(error),
    );
    // A cached path with no working-tree file is a deletion, not a read candidate.
    if (!info || info.isDirectory()) continue;
    unique.add(path);
  }
  return [...unique].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

export const gitInventoryInternals = { decodeNulPaths };

/** Compose hardened Git membership with the engine's no-follow worktree reader. Callers must
 * resolve rootPath and exclusions from the registered project and private data-root records. */
export async function gitDirectorySource(
  rootPath: string,
  scanPolicy: ScanPolicy,
  gitPolicy: Omit<GitInventoryPolicy, "excludedPaths">,
  excludedPaths: readonly string[],
): Promise<VirtualSource> {
  const root = await realpath(rootPath);
  const trustedExclusions = [...excludedPaths];
  return directorySource(root, scanPolicy, {
    excludedPaths: trustedExclusions,
    inventoryPaths: () =>
      listGitInventory(root, { ...gitPolicy, excludedPaths: trustedExclusions }),
  });
}

/** Resolve all source exclusions from registered server state, never request paths. */
export async function registeredGitDirectorySource(input: {
  project: Project;
  settings: Settings;
  dataRoot: string;
  scanPolicy: ScanPolicy;
  gitPolicy: GitTreePolicy;
  registeredProjectRoots?: readonly string[];
}): Promise<VirtualSource> {
  const projectRoot = await realpath(input.project.workingDirectory);
  const effective = effectiveSettings(input.settings, input.project);
  const worktreeRoot = resolveWorktreeRoot(effective.worktree ?? { root: undefined }, projectRoot);
  const dataRoot = await realpath(input.dataRoot).catch(() => resolve(input.dataRoot));
  const registeredRoots = await Promise.all(
    (input.registeredProjectRoots ?? []).map((path) => realpath(path).catch(() => resolve(path))),
  );
  const exclusions = [
    dataRoot,
    dataRootPaths(dataRoot).painter,
    dataRootPaths(dataRoot).painterEdits,
    worktreeRoot,
    ...registeredRoots.filter((path) => path !== projectRoot),
  ];
  return gitDirectorySource(projectRoot, input.scanPolicy, input.gitPolicy, exclusions);
}

type TreeEntry = { path: string; oid: string; size?: number };
const OID_PATTERN = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i;
const TREE_EXCLUDED_DIRS = new Set([
  "node_modules",
  ".yarn",
  ".pnpm-store",
  "vendor",
  ".venv",
  "venv",
  "__pycache__",
  "dist",
  "build",
  "coverage",
  ".next",
  ".nuxt",
  ".output",
  ".cache",
  ".turbo",
  ".parcel-cache",
  ".vite",
  "playwright-report",
  "test-results",
  ".ssh",
  ".aws",
  "secrets",
  "credentials",
]);

function treePathExcluded(path: string): boolean {
  const parts = path.split("/");
  return (
    parts.some((part) => part === ".git" || TREE_EXCLUDED_DIRS.has(part.toLowerCase())) ||
    parts.some((part) => {
      const lower = part.toLowerCase();
      return (
        lower.startsWith(".env") ||
        lower.endsWith(".pem") ||
        lower.endsWith(".key") ||
        lower === "id_rsa" ||
        lower === "id_ed25519" ||
        lower.includes("credential") ||
        lower.includes("secret")
      );
    })
  );
}

function parseTree(buffer: Buffer): TreeEntry[] {
  const entries: TreeEntry[] = [];
  let start = 0;
  while (start < buffer.length) {
    const end = buffer.indexOf(0, start);
    if (end < 0) throw new Error("Git tree is not NUL terminated");
    const record = buffer.subarray(start, end);
    const tab = record.indexOf(9);
    if (tab < 0) throw new Error("Git tree record is malformed");
    const metadata = record.subarray(0, tab).toString("ascii").trim().split(/\s+/);
    const rawPath = record.subarray(tab + 1);
    const path = rawPath.toString("utf8");
    if (Buffer.from(path, "utf8").compare(rawPath) !== 0 || !OID_PATTERN.test(metadata[2] ?? ""))
      throw new Error("Git tree record is unsafe");
    // Regular blobs only. Symlinks and gitlinks (submodules) never enter the source.
    if ((metadata[0] === "100644" || metadata[0] === "100755") && metadata[1] === "blob") {
      const [validPath] = decodeNulPaths(Buffer.concat([rawPath, Buffer.from([0])]));
      const size = Number(metadata[3]);
      if (!Number.isSafeInteger(size) || size < 0)
        throw new Error("Git tree blob size is unavailable");
      entries.push({ path: validPath!, oid: metadata[2]!, size });
    }
    start = end + 1;
  }
  return entries;
}

/** Read an immutable commit tree by object id; no checkout, ref expression, filters or hooks. */
export async function committedGitSource(
  rootPath: string,
  commit: string,
  policy: GitInventoryPolicy,
  scanPolicy: ScanPolicy,
): Promise<VirtualSource> {
  if (!OID_PATTERN.test(commit)) throw new Error("Painter commit must be a full object id");
  const root = await realpath(rootPath);
  const tree = parseTree(
    await runBoundedGitBytes(
      root,
      ["ls-tree", "-r", "-l", "-z", "--full-tree", commit],
      policy.maxOutputBytes,
      policy.timeoutMs,
    ),
  );
  if (tree.length > policy.maxFiles) throw new Error("Git tree file count limit exceeded");
  const accepted = tree
    .filter((entry) => {
      const { path } = entry;
      const abs = resolve(root, ...path.split("/"));
      return (
        within(root, abs) &&
        !treePathExcluded(path) &&
        !policy.excludedPaths.some((excluded) => within(resolve(excluded), abs)) &&
        entry.size! <= scanPolicy.maxFileBytes &&
        scanPolicy.includeExtensions.some((ext) => path.toLowerCase().endsWith(ext.toLowerCase()))
      );
    })
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const byPath = new Map(accepted.map((entry) => [entry.path, entry]));
  return {
    async *entries(signal) {
      if (signal.aborted) throw new Error("Git tree capture cancelled");
      for (const entry of accepted) {
        if (signal.aborted) throw new Error("Git tree capture cancelled");
        yield { path: entry.path, size: entry.size! };
      }
    },
    async read(entry, signal) {
      if (signal.aborted) throw new Error("Git tree capture cancelled");
      const selected = byPath.get(entry.path);
      if (!selected) throw new Error("Unknown committed source entry");
      const bytes = await runBoundedGitBytes(
        root,
        ["cat-file", "blob", selected.oid],
        Math.min(policy.maxOutputBytes, scanPolicy.maxFileBytes),
        policy.timeoutMs,
        signal,
      );
      if (bytes.length !== selected.size)
        throw new Error(`Committed object size mismatch (${bytes.length}/${selected.size})`);
      return bytes;
    },
  };
}

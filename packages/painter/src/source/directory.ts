import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, opendir, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import ignore from "ignore";
import type { ScanPolicy, VirtualEntry, VirtualSource } from "../contracts.js";

export type SourceOmission = {
  reason: "ignored" | "excluded" | "unsupported" | "limit";
  count: number;
};
export type CapturedFile = { path: string; hash: string; bytes: Uint8Array };
export type CaptureResult = {
  files: CapturedFile[];
  inputHash: string;
  omissions: SourceOmission[];
};
export type DirectorySourceOptions = {
  excludedPaths?: string[];
  outputPath?: string;
  inventoryPaths?: () => Promise<readonly string[]>;
};

const DEFAULT_DEPTH = 64;
const DEFAULT_TIME_MS = 60_000;
const MAX_IGNORE_BYTES = 1_048_576;
type CachedBytes = { key: string; bytes: Uint8Array; hash: string };
const capturedBytes = new Map<string, CachedBytes>();
let capturedBytesTotal = 0;
const MAX_CAPTURED_BYTES = 128 * 1024 * 1024;
export function clearDirectoryCaptureCache(): void {
  capturedBytes.clear();
  capturedBytesTotal = 0;
}
const EXCLUDED_DIRECTORY_NAMES = new Set([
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

function sensitiveName(name: string): boolean {
  const lower = name.toLowerCase();
  return (
    lower.startsWith(".env") ||
    lower.endsWith(".pem") ||
    lower.endsWith(".key") ||
    lower === "id_rsa" ||
    lower === "id_ed25519" ||
    lower.includes("credential") ||
    lower.includes("secret")
  );
}

function safeRelativePath(path: string): boolean {
  if (!path || path.includes("\0") || isAbsolute(path) || path.includes("\\")) return false;
  return path
    .split("/")
    .every(
      (part) =>
        part !== "" &&
        part !== "." &&
        part !== ".." &&
        !/[<>:"|?*]/.test(part) &&
        !/[. ]$/.test(part) &&
        !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part),
    );
}

function inside(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel));
}

function extensionAllowed(path: string, policy: ScanPolicy): boolean {
  const lower = path.toLowerCase();
  const base = lower.slice(lower.lastIndexOf("/") + 1);
  if (base === "package.json" || base === "tsconfig.json" || base === "jsconfig.json") return true;
  if (lower === ".boof/painter.json") return true;
  return policy.includeExtensions.some((ext) => lower.endsWith(ext.toLowerCase()));
}

function checkCancelled(signal: AbortSignal): void {
  if (signal.aborted) throw new Error("Painter capture cancelled");
}

async function readBounded(
  handle: Awaited<ReturnType<typeof open>>,
  maxBytes: number,
): Promise<Uint8Array> {
  const buffer = Buffer.alloc(Math.min(maxBytes + 1, 1_048_577));
  let offset = 0;
  while (offset < buffer.length) {
    const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, null);
    if (bytesRead === 0) break;
    offset += bytesRead;
  }
  if (offset > maxBytes) throw new Error("Painter bounded read limit exceeded");
  return buffer.subarray(0, offset);
}

async function addIgnoreFile(
  matcher: ReturnType<typeof ignore>,
  path: string,
  prefix = "",
): Promise<void> {
  try {
    const before = await lstat(path);
    if (
      !before.isFile() ||
      before.isSymbolicLink() ||
      before.nlink !== 1 ||
      before.size > MAX_IGNORE_BYTES
    )
      throw new Error("Unsafe or oversized ignore file");
    const handle = await open(
      path,
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
    );
    try {
      const info = await handle.stat();
      if (
        !info.isFile() ||
        info.dev !== before.dev ||
        info.ino !== before.ino ||
        info.nlink !== 1 ||
        info.size > MAX_IGNORE_BYTES
      )
        throw new Error("Unsafe or oversized ignore file");
      const text = Buffer.from(await readBounded(handle, MAX_IGNORE_BYTES)).toString("utf8");
      matcher.add(
        prefix
          ? text
              .split(/\r?\n/)
              .map((line) => {
                if (!line || line.startsWith("#")) return line;
                const negate = line.startsWith("!");
                const pattern = negate ? line.slice(1) : line;
                return `${negate ? "!" : ""}${prefix}/${pattern.replace(/^\//, "")}`;
              })
              .join("\n")
          : text,
      );
    } finally {
      await handle.close();
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

/** Build a no-follow directory source. Root and exclusions must come from trusted host state. */
export async function directorySource(
  requestedRoot: string,
  policy: ScanPolicy,
  options: DirectorySourceOptions = {},
): Promise<VirtualSource> {
  const requestedInfo = await lstat(requestedRoot);
  if (!requestedInfo.isDirectory() || requestedInfo.isSymbolicLink())
    throw new Error("Unsafe Painter root");
  const root = await realpath(requestedRoot);
  const rootInfo = await lstat(root);
  if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) throw new Error("Unsafe Painter root");
  const rootIdentity = { dev: rootInfo.dev, ino: rootInfo.ino };
  const exclusions = await Promise.all(
    [...(options.excludedPaths ?? []), ...(options.outputPath ? [options.outputPath] : [])].map(
      async (path) => {
        try {
          return await realpath(path);
        } catch {
          return resolve(path);
        }
      },
    ),
  );
  let latestOmissions: SourceOmission[] = [];
  let latestDirectories = new Map<string, string>();
  const statKey = (info: {
    dev: bigint;
    ino: bigint;
    size: bigint;
    mtimeNs: bigint;
    ctimeNs: bigint;
  }) => `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`;
  const verifyRoot = async () => {
    const now = await lstat(root);
    if (
      !now.isDirectory() ||
      now.isSymbolicLink() ||
      now.dev !== rootIdentity.dev ||
      now.ino !== rootIdentity.ino
    )
      throw new Error("Painter root identity changed");
  };
  const verifyComponents = async (relativePath: string) => {
    const parts = relativePath.split("/");
    let current = root;
    for (let i = 0; i < parts.length; i += 1) {
      current = resolve(current, parts[i]!);
      const component = await lstat(current);
      if (component.isSymbolicLink() || (i < parts.length - 1 && !component.isDirectory()))
        throw new Error("Unsafe source path component");
    }
    const actual = await realpath(current);
    if (!inside(root, actual)) throw new Error("Source path escapes project root");
    return current;
  };
  return {
    omissions: () => latestOmissions,
    stableReads: true,
    readConcurrency: 8,
    async validate(entries, signal) {
      await verifyRoot();
      for (let offset = 0; offset < entries.length; offset += 64) {
        checkCancelled(signal);
        await Promise.all(
          entries.slice(offset, offset + 64).map(async (entry) => {
            let current;
            try {
              current = await lstat(resolve(root, entry.path), { bigint: true });
            } catch {
              throw new Error("Unstable Painter inventory file");
            }
            if (
              !current.isFile() ||
              current.isSymbolicLink() ||
              current.nlink !== 1n ||
              statKey(current) !== entry.statKey
            )
              throw new Error("Unstable Painter inventory file");
          }),
        );
      }
      const directories = [...latestDirectories];
      for (let offset = 0; offset < directories.length; offset += 64) {
        checkCancelled(signal);
        await Promise.all(
          directories.slice(offset, offset + 64).map(async ([path, expected]) => {
            const absolute = path ? resolve(root, path) : root;
            let current;
            try {
              current = await lstat(absolute, { bigint: true });
            } catch {
              throw new Error("Unstable Painter inventory directory");
            }
            if (
              !current.isDirectory() ||
              current.isSymbolicLink() ||
              statKey({ ...current, size: 0n }) !== expected
            )
              throw new Error("Unstable Painter inventory directory");
          }),
        );
      }
    },
    async *entries(signal) {
      await verifyRoot();
      latestDirectories = new Map();
      const started = Date.now();
      const allowedPaths = options.inventoryPaths
        ? new Set(await options.inventoryPaths())
        : undefined;
      const found: VirtualEntry[] = [];
      const counts = new Map<SourceOmission["reason"], number>();
      const count = (reason: SourceOmission["reason"]) =>
        counts.set(reason, (counts.get(reason) ?? 0) + 1);
      const walk = async (
        directory: string,
        depth: number,
        matcher: ReturnType<typeof ignore>,
      ): Promise<void> => {
        checkCancelled(signal);
        if (Date.now() - started > (policy.maxTimeMs ?? DEFAULT_TIME_MS))
          throw new Error("Painter inventory time limit exceeded");
        if (depth > (policy.maxDepth ?? DEFAULT_DEPTH))
          throw new Error("Painter inventory depth limit exceeded");
        const realDirectory = await realpath(directory);
        if (!inside(root, realDirectory)) throw new Error("Directory path escapes project root");
        const beforeDirectory = await lstat(directory, { bigint: true });
        if (!beforeDirectory.isDirectory() || beforeDirectory.isSymbolicLink())
          throw new Error("Unsafe directory component");
        // Node supports the documented `buffer` encoding here; current @types/node narrows it.
        const handle = await opendir(directory, { encoding: "buffer" as BufferEncoding });
        const children = [];
        try {
          for await (const entry of handle) {
            const rawName = entry.name as unknown as Buffer;
            const name = rawName.toString("utf8");
            if (Buffer.from(name, "utf8").compare(rawName) !== 0)
              throw new Error("Invalid UTF-8 source name");
            children.push({
              name,
              symlink: entry.isSymbolicLink(),
              directory: entry.isDirectory(),
              file: entry.isFile(),
            });
          }
        } finally {
          await handle.close().catch(() => undefined);
        }
        const actualDirectory = await lstat(directory, { bigint: true });
        const actualRealPath = await realpath(directory);
        if (
          actualDirectory.isSymbolicLink() ||
          actualDirectory.dev !== beforeDirectory.dev ||
          actualDirectory.ino !== beforeDirectory.ino ||
          actualDirectory.mtimeNs !== beforeDirectory.mtimeNs ||
          actualDirectory.ctimeNs !== beforeDirectory.ctimeNs ||
          !inside(root, actualRealPath)
        )
          throw new Error("Unstable Painter inventory directory");
        const relativeDirectory = relative(root, directory).split(sep).join("/");
        latestDirectories.set(relativeDirectory, statKey({ ...actualDirectory, size: 0n }));
        const normalizedChildren = [];
        normalizedChildren.push(...children);
        normalizedChildren.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
        const pendingStats: Array<() => Promise<void>> = [];
        const flushStats = async () => {
          const batch = pendingStats.splice(0, pendingStats.length);
          await Promise.all(batch.map((stat) => stat()));
        };
        for (const child of normalizedChildren) {
          checkCancelled(signal);
          if (child.name === ".git") {
            count("excluded");
            continue;
          }
          if (EXCLUDED_DIRECTORY_NAMES.has(child.name.toLowerCase())) {
            count("excluded");
            continue;
          }
          const absolute = resolve(directory, child.name);
          const rel = relative(root, absolute).split(sep).join("/");
          if (!safeRelativePath(rel)) throw new Error("Unsafe source path");
          if (
            policy.excludedPrefixes.some((prefix) => rel === prefix || rel.startsWith(`${prefix}/`))
          ) {
            count("excluded");
            continue;
          }
          if (
            exclusions.some((excluded) => inside(excluded, absolute) || inside(absolute, excluded))
          ) {
            count("excluded");
            continue;
          }
          // Dirent classification avoids a per-entry lstat/realpath on ordinary files. Eligible
          // files are opened and identity-checked by read(); directories are checked immediately
          // before traversal. Unknown entries take the slower fail-closed stat path.
          let info: Awaited<ReturnType<typeof lstat>> | undefined;
          const isLink = child.symlink;
          const isDirectory = child.directory;
          const isFile = child.file;
          if (isLink) {
            if (allowedPaths?.has(rel) || (!allowedPaths && !matcher.ignores(rel)))
              throw new Error("Unsafe symlink in eligible project source");
            count(allowedPaths ? "excluded" : "ignored");
            continue;
          }
          if (isDirectory) {
            const real = await realpath(absolute);
            if (!inside(root, real)) throw new Error("Source path escapes project root");
            info = await lstat(absolute);
            if (!info.isDirectory() || info.isSymbolicLink())
              throw new Error("Unsafe directory component");
            if (!allowedPaths && matcher.ignores(`${rel}/`)) {
              count("ignored");
              continue;
            }
            const localMatcher = ignore().add(matcher);
            await addIgnoreFile(localMatcher, resolve(absolute, ".gitignore"), rel);
            await walk(absolute, depth + 1, localMatcher);
            continue;
          }
          if (!isFile) {
            info = await lstat(absolute);
            if (info.isSymbolicLink()) {
              if (allowedPaths?.has(rel) || (!allowedPaths && !matcher.ignores(rel)))
                throw new Error("Unsafe symlink in eligible project source");
              count(allowedPaths ? "excluded" : "ignored");
              continue;
            }
          }
          if (sensitiveName(child.name)) {
            count("excluded");
            continue;
          }
          if (!allowedPaths && matcher.ignores(rel)) {
            count("ignored");
            continue;
          }
          if (!extensionAllowed(rel, policy)) {
            count("unsupported");
            continue;
          }
          if (allowedPaths && !allowedPaths.has(rel)) continue;
          pendingStats.push(async () => {
            const exactInfo = await lstat(absolute, { bigint: true });
            if (!exactInfo.isFile() || exactInfo.nlink !== 1n)
              throw new Error("Unsafe non-regular or hard-linked source file");
            const size = Number(exactInfo.size);
            if (size > policy.maxFileBytes) throw new Error("Painter per-file byte limit exceeded");
            found.push({
              path: rel,
              size,
              statKey: statKey(exactInfo),
              captureKey: `${root}:${rel}`,
            });
            if (found.length > policy.maxFiles)
              throw new Error("Painter file count limit exceeded");
          });
          if (pendingStats.length >= 64) await flushStats();
        }
        await flushStats();
      };
      const matcher = ignore();
      await addIgnoreFile(matcher, resolve(root, ".gitignore"));
      await walk(root, 0, matcher);
      found.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
      if (found.reduce((sum, entry) => sum + entry.size, 0) > policy.maxBytes)
        throw new Error("Painter total byte limit exceeded");
      latestOmissions = [...counts]
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([reason, count]) => ({ reason, count }));
      for (const entry of found) {
        checkCancelled(signal);
        yield entry;
      }
    },
    async read(entry, signal) {
      checkCancelled(signal);
      await verifyRoot();
      if (!safeRelativePath(entry.path)) throw new Error("Unsafe source path");
      if (!Number.isSafeInteger(entry.size) || entry.size < 0 || entry.size > policy.maxFileBytes)
        throw new Error("Painter per-file byte limit exceeded");
      const path = await verifyComponents(entry.path);
      if (!inside(root, path)) throw new Error("Source path escapes project root");
      const before = await lstat(path);
      if (!before.isFile() || before.isSymbolicLink())
        throw new Error("Source changed or has unsafe file type");
      if (before.nlink !== 1) throw new Error("Unsafe hard-linked source file");
      if (before.size !== entry.size) throw new Error("Source changed or has unsafe file type");
      const handle = await open(
        path,
        constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
      );
      try {
        const opened = await handle.stat();
        if (
          !opened.isFile() ||
          opened.dev !== before.dev ||
          opened.ino !== before.ino ||
          opened.nlink !== 1 ||
          opened.size !== before.size
        )
          throw new Error("Source descriptor identity changed");
        const exactBefore = await lstat(path, { bigint: true });
        const key = `${exactBefore.dev}:${exactBefore.ino}:${exactBefore.size}:${exactBefore.mtimeNs}:${exactBefore.ctimeNs}`;
        const cacheKey = `${root}:${entry.path}`;
        const cached = capturedBytes.get(cacheKey);
        const bytes =
          cached?.key === key ? cached.bytes : await readBounded(handle, policy.maxFileBytes);
        const after = await lstat(path);
        if (
          after.dev !== opened.dev ||
          after.ino !== opened.ino ||
          after.size !== opened.size ||
          bytes.length !== opened.size ||
          (cached?.key === key &&
            (after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs))
        )
          throw new Error("Source changed during capture");
        if (cached?.key !== key) {
          const previous = capturedBytes.get(cacheKey);
          if (previous) capturedBytesTotal -= previous.bytes.byteLength;
          if (bytes.byteLength <= MAX_CAPTURED_BYTES) {
            capturedBytes.set(cacheKey, {
              key,
              bytes,
              hash: createHash("sha256").update(bytes).digest("hex"),
            });
            capturedBytesTotal += bytes.byteLength;
            if (capturedBytesTotal > MAX_CAPTURED_BYTES) {
              // Drop oldest insertion(s) until the module cache remains bounded.
              for (const [oldPath, old] of capturedBytes) {
                capturedBytes.delete(oldPath);
                capturedBytesTotal -= old.bytes.byteLength;
                if (capturedBytesTotal <= MAX_CAPTURED_BYTES * 0.75) break;
              }
            }
          }
        }
        await verifyComponents(entry.path);
        await verifyRoot();
        return bytes;
      } finally {
        await handle.close();
      }
    },
  };
}

/** Capture in canonical order, verify the manifest twice, and retry one unstable pass. */
export async function captureSource(
  source: VirtualSource,
  policy: ScanPolicy,
  signal: AbortSignal,
  stageTimings?: Record<string, number>,
): Promise<CaptureResult> {
  let lastError: unknown;
  const started = Date.now();
  const checkTime = () => {
    checkCancelled(signal);
    if (Date.now() - started > (policy.maxTimeMs ?? DEFAULT_TIME_MS))
      throw new Error("Painter capture time limit exceeded");
  };
  for (let attempt = 0; attempt < 2; attempt += 1) {
    checkTime();
    try {
      const first: VirtualEntry[] = [];
      let stageStart = performance.now();
      for await (const entry of source.entries(signal)) {
        checkTime();
        if (!safeRelativePath(entry.path)) throw new Error("Unsafe source path");
        if (first.length >= policy.maxFiles) throw new Error("Painter file count limit exceeded");
        first.push(entry);
      }
      if (stageTimings)
        stageTimings.walkStat = (stageTimings.walkStat ?? 0) + performance.now() - stageStart;
      first.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
      const pathKeys = new Set<string>();
      for (const entry of first) {
        const key = entry.path.normalize("NFC").toLowerCase();
        if (pathKeys.has(key)) throw new Error("Ambiguous normalized source paths");
        pathKeys.add(key);
      }
      let total = 0;
      const files: CapturedFile[] = [];
      for (const entry of first) {
        total += entry.size;
        if (entry.size > policy.maxFileBytes || total > policy.maxBytes)
          throw new Error("Painter byte limit exceeded");
      }
      // Directory sources can verify the captured manifest with one stat pass over
      // the recorded directories and files. Generic sources retain the second
      // inventory because they may not expose stable filesystem identities.
      const secondInventoryPromise = source.validate
        ? undefined
        : (async () => {
            const second: VirtualEntry[] = [];
            const walkStart = performance.now();
            try {
              for await (const entry of source.entries(signal)) {
                checkTime();
                second.push(entry);
              }
            } finally {
              if (stageTimings)
                stageTimings.walkStat =
                  (stageTimings.walkStat ?? 0) + performance.now() - walkStart;
            }
            second.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
            return second;
          })().then(
            (second) => ({ second }),
            (error: unknown) => ({ error }),
          );
      const readConcurrency = source.readConcurrency ?? 1;
      if (!Number.isSafeInteger(readConcurrency) || readConcurrency < 1 || readConcurrency > 8)
        throw new Error("Invalid Painter source read concurrency");
      for (let offset = 0; offset < first.length; offset += readConcurrency) {
        checkTime();
        const batch = first.slice(offset, offset + readConcurrency).filter((entry) => {
          if (!source.stableReads || !entry.statKey) return true;
          const cached = entry.captureKey ? capturedBytes.get(entry.captureKey) : undefined;
          return cached?.key !== entry.statKey;
        });
        const skipped = first.slice(offset, offset + readConcurrency).filter((entry) => {
          if (!source.stableReads || !entry.statKey) return false;
          const cached = entry.captureKey ? capturedBytes.get(entry.captureKey) : undefined;
          return cached?.key === entry.statKey;
        });
        const values = await Promise.all(
          batch.map(async (entry) => {
            const readStart = performance.now();
            const bytes = await source.read(entry, signal);
            const readMs = performance.now() - readStart;
            const hashStart = performance.now();
            const hash = createHash("sha256").update(bytes).digest("hex");
            return { path: entry.path, bytes, hash, readMs, hashMs: performance.now() - hashStart };
          }),
        );
        for (const value of values) {
          files.push({ path: value.path, bytes: value.bytes, hash: value.hash });
          if (stageTimings) {
            stageTimings.read = (stageTimings.read ?? 0) + value.readMs;
            stageTimings.hash = (stageTimings.hash ?? 0) + value.hashMs;
          }
        }
        for (const entry of skipped) {
          const cached = capturedBytes.get(entry.captureKey!)!;
          files.push({ path: entry.path, bytes: cached.bytes, hash: cached.hash });
        }
      }
      files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
      checkTime();
      if (source.validate) {
        const validationStart = performance.now();
        await source.validate(first, signal);
        if (stageTimings)
          stageTimings.walkStat =
            (stageTimings.walkStat ?? 0) + performance.now() - validationStart;
      } else {
        const secondResult = await secondInventoryPromise!;
        if ("error" in secondResult) throw secondResult.error;
        const { second } = secondResult;
        if (
          first.length !== second.length ||
          first.some(
            (entry, i) =>
              entry.path !== second[i]?.path ||
              entry.size !== second[i]?.size ||
              entry.statKey !== second[i]?.statKey,
          )
        )
          throw new Error("Unstable Painter inventory");
      }
      // Each source.read performs a no-follow open and verifies the path, descriptor identity,
      // size, and path identity again after reading. Re-reading every file here used to double
      // the full-tree I/O cost without strengthening that per-file guarantee. The second
      // inventory above still rejects additions, removals, and size changes during capture.
      if (!source.stableReads) {
        for (const file of files) {
          checkTime();
          const current = await source.read({ path: file.path, size: file.bytes.length }, signal);
          if (createHash("sha256").update(current).digest("hex") !== file.hash)
            throw new Error("Unstable Painter source bytes");
        }
      }
      const inputHash = createHash("sha256");
      for (const file of files)
        inputHash.update(file.path).update("\0").update(file.hash).update("\0");
      return { files, inputHash: inputHash.digest("hex"), omissions: source.omissions?.() ?? [] };
    } catch (error) {
      lastError = error;
      const unstable = /unstable|source changed|identity changed/i.test(String(error));
      if (signal.aborted || attempt === 1 || !unstable) throw error;
    }
  }
  throw lastError;
}

export function isPainterPathExcluded(path: string, exclusions: readonly string[]): boolean {
  const candidate = resolve(path);
  return exclusions.some((excluded) => {
    const root = resolve(excluded);
    const rel = relative(root, candidate);
    return rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel));
  });
}

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { performance } from "node:perf_hooks";
import { gzipSync, gunzipSync } from "node:zlib";
import { lstat, mkdir, open, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { atomicWrite, dataRootPaths } from "@boof/heart";
import type { SyntaxFactsCache } from "@boof/painter";

const MAX_CACHE_BYTES = 64 * 1024 * 1024;
const projectPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const cachePath = (root: string, projectId: string) => {
  if (!projectPattern.test(projectId)) throw new Error("invalid Painter cache project");
  return join(dataRootPaths(root).painter, projectId, "cache", "syntax-facts.json");
};

export type PainterCaptureSnapshot = {
  version: 1;
  capturedAtMs: number;
  ownerKeyHash: string;
  rootRealpath: string;
  rootDev: string;
  engineVersion: string;
  adapterVersion: string;
  policyHash: string;
  graphDigest: string;
  graphText: string;
  files: Record<string, { statKey: string; hash: string }>;
  captureDataDigest?: string;
  mac?: string;
};
const snapshotPath = (root: string, projectId: string) =>
  join(dataRootPaths(root).painter, projectId, "cache", "capture-snapshot.json");
const captureDataPath = (root: string, projectId: string) =>
  join(dataRootPaths(root).painter, projectId, "cache", "capture-data.json");
const secretPath = (root: string) => join(dataRootPaths(root).painter, "capture-snapshot.key");
const canonical = (value: unknown) => JSON.stringify(value);

async function readSecret(root: string, create: boolean): Promise<Buffer | undefined> {
  const file = secretPath(root);
  try {
    const info = await lstat(file);
    if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || (info.mode & 0o077) !== 0)
      return undefined;
    const value = await readFile(file);
    return value.byteLength === 32 ? value : undefined;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT" || !create) return undefined;
  }
  await mkdir(join(dataRootPaths(root).painter), { recursive: true, mode: 0o700 });
  const value = randomBytes(32);
  try {
    const handle = await open(file, "wx", 0o600);
    try {
      await handle.writeFile(value);
    } finally {
      await handle.close();
    }
    return value;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") return undefined;
    return readSecret(root, false);
  }
}

export type PainterCaptureData = { files: Record<string, string>; facts: string };

export async function readPainterCaptureData(
  root: string,
  projectId: string,
  expectedDigest: string,
  stages?: Record<string, number>,
): Promise<PainterCaptureData | undefined> {
  try {
    const started = performance.now();
    const secret = await readSecret(root, false);
    if (!secret) return undefined;
    const file = captureDataPath(root, projectId);
    const info = await lstat(file);
    if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || info.size > MAX_CACHE_BYTES)
      return undefined;
    const bytes = Buffer.from(await readFile(file, "utf8"), "base64");
    if (createHmac("sha256", secret).update(bytes).digest("hex") !== expectedDigest)
      return undefined;
    stages && (stages.captureDataReadAuth = performance.now() - started);
    const decodeStarted = performance.now();
    const value = JSON.parse(gunzipSync(bytes).toString("utf8")) as PainterCaptureData;
    stages && (stages.captureDataDecompressParse = performance.now() - decodeStarted);
    if (
      !value ||
      typeof value.facts !== "string" ||
      !value.files ||
      typeof value.files !== "object"
    )
      return undefined;
    return value;
  } catch {
    return undefined;
  }
}

export async function writePainterCaptureData(
  root: string,
  projectId: string,
  data: PainterCaptureData,
  stillAuthorized: () => Promise<boolean>,
): Promise<string | undefined> {
  const secret = await readSecret(root, true);
  if (!secret) return undefined;
  const bytes = gzipSync(Buffer.from(canonical(data)), { level: 6 });
  if (bytes.byteLength > MAX_CACHE_BYTES) return undefined;
  if (!(await stillAuthorized()))
    throw new Error("Painter capture data write is no longer authorized");
  const file = captureDataPath(root, projectId);
  await mkdir(join(dataRootPaths(root).painter, projectId, "cache"), {
    recursive: true,
    mode: 0o700,
  });
  await atomicWrite(file, bytes.toString("base64"), { mode: 0o600 });
  return createHmac("sha256", secret).update(bytes).digest("hex");
}

/** Cheap identity of the stored capture snapshot (no read, no HMAC); undefined when absent. */
export async function painterCaptureSnapshotSignature(
  root: string,
  projectId: string,
): Promise<string | undefined> {
  try {
    const info = await lstat(snapshotPath(root, projectId));
    return `${info.ino}:${info.size}:${info.mtimeMs}:${info.ctimeMs}`;
  } catch {
    return undefined;
  }
}

export async function readPainterCaptureSnapshot(
  root: string,
  projectId: string,
  stages?: Record<string, number>,
): Promise<PainterCaptureSnapshot | undefined> {
  try {
    const started = performance.now();
    const file = snapshotPath(root, projectId);
    const info = await lstat(file);
    if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || info.size > MAX_CACHE_BYTES)
      return undefined;
    const bytes = await readFile(file);
    const newline = bytes.indexOf(0x0a);
    if (newline !== 64 || bytes.byteLength <= newline + 1) return undefined;
    const mac = bytes.subarray(0, newline).toString("ascii");
    if (!/^[a-f0-9]{64}$/.test(mac)) return undefined;
    const secret = await readSecret(root, false);
    if (!secret) return undefined;
    const payload = bytes.subarray(newline + 1);
    const expected = createHmac("sha256", secret).update(payload).digest();
    if (!timingSafeEqual(Buffer.from(mac, "hex"), expected)) return undefined;
    const value = JSON.parse(payload.toString("utf8")) as Partial<PainterCaptureSnapshot>;
    if (
      value.version !== 1 ||
      !Number.isSafeInteger(value.capturedAtMs) ||
      !/^[a-f0-9]{64}$/.test(value.ownerKeyHash ?? "") ||
      typeof value.rootRealpath !== "string" ||
      typeof value.rootDev !== "string" ||
      typeof value.engineVersion !== "string" ||
      typeof value.adapterVersion !== "string" ||
      typeof value.policyHash !== "string" ||
      !/^[a-f0-9]{64}$/.test(value.graphDigest ?? "") ||
      typeof value.graphText !== "string" ||
      !value.files ||
      typeof value.files !== "object" ||
      Array.isArray(value.files)
    )
      return undefined;
    for (const [path, file] of Object.entries(value.files))
      if (!path || !file || typeof file.statKey !== "string" || !/^[a-f0-9]{64}$/.test(file.hash))
        return undefined;
    stages && (stages.captureSnapshotReadAuth = performance.now() - started);
    return value as PainterCaptureSnapshot;
  } catch {
    return undefined;
  }
}

export async function writePainterCaptureSnapshot(
  root: string,
  projectId: string,
  snapshot: PainterCaptureSnapshot,
  stillAuthorized: () => Promise<boolean>,
): Promise<void> {
  if (typeof stillAuthorized !== "function")
    throw new Error("Painter snapshot write requires authorization");
  const secret = await readSecret(root, true);
  if (!secret) return;
  const { mac: _ignored, ...payload } = snapshot as PainterCaptureSnapshot & { mac?: string };
  const payloadBytes = Buffer.from(JSON.stringify(payload));
  const mac = createHmac("sha256", secret).update(payloadBytes).digest("hex");
  const bytes = Buffer.concat([Buffer.from(`${mac}\n`), payloadBytes]);
  const file = snapshotPath(root, projectId);
  if (Buffer.byteLength(bytes) > MAX_CACHE_BYTES) {
    const allowed = await stillAuthorized();
    if (!allowed) throw new Error("Painter snapshot write is no longer authorized");
    await rm(file, { force: true });
    return;
  }
  await stillAuthorized().then((allowed) => {
    if (!allowed) throw new Error("Painter snapshot write is no longer authorized");
  });
  await mkdir(join(dataRootPaths(root).painter, projectId, "cache"), {
    recursive: true,
    mode: 0o700,
  });
  await stillAuthorized().then((allowed) => {
    if (!allowed) throw new Error("Painter snapshot write is no longer authorized");
  });
  await atomicWrite(file, bytes.toString("utf8"), { mode: 0o600 });
}

export async function readPainterFactsCache(
  root: string,
  projectId: string,
): Promise<SyntaxFactsCache | undefined> {
  const file = cachePath(root, projectId);
  try {
    const info = await lstat(file);
    if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || info.size > MAX_CACHE_BYTES)
      throw new Error("unsafe Painter facts cache");
    const value: unknown = JSON.parse(await readFile(file, "utf8"));
    if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
    const record = value as Record<string, unknown>;
    if (
      record.version !== 1 ||
      !record.entries ||
      typeof record.entries !== "object" ||
      Array.isArray(record.entries)
    )
      return undefined;
    return value as SyntaxFactsCache;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new Error("Painter syntax cache is unsafe or malformed");
  }
}

export async function writePainterFactsCache(
  root: string,
  projectId: string,
  facts: SyntaxFactsCache | string,
  stillAuthorized: () => Promise<boolean>,
): Promise<void> {
  if (typeof stillAuthorized !== "function")
    throw new Error("Painter cache write requires an authorization check");
  const authorize = async () => {
    if (!(await stillAuthorized())) throw new Error("Painter cache write is no longer authorized");
  };
  const file = cachePath(root, projectId);
  const bytes = `${typeof facts === "string" ? facts : JSON.stringify(facts)}\n`;
  if (Buffer.byteLength(bytes) > MAX_CACHE_BYTES)
    throw new Error("Painter syntax cache exceeds limit");
  const directory = join(dataRootPaths(root).painter, projectId, "cache");
  await authorize();
  await mkdir(directory, {
    recursive: true,
    mode: 0o700,
  });
  const current = await lstat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  if (current) {
    if (
      !current.isFile() ||
      current.isSymbolicLink() ||
      current.nlink !== 1 ||
      current.size > MAX_CACHE_BYTES
    )
      throw new Error("unsafe Painter facts cache");
    if ((await readFile(file, "utf8")) === bytes) return;
  }
  await authorize();
  await atomicWrite(file, bytes, { mode: 0o600 });
}

/**
 * Removes only Painter's own private derived caches. Intentionally NOT
 * authorization-guarded, like the other cleanup sites: it is not reachable from any service, ops
 * or admin path (only internal cleanup and tests), and deleting derived data never grants access.
 */
export async function clearPainterFactsCache(root: string, projectId: string): Promise<void> {
  await Promise.all([
    rm(cachePath(root, projectId), { force: true }),
    rm(snapshotPath(root, projectId), { force: true }),
    rm(captureDataPath(root, projectId), { force: true }),
  ]);
}

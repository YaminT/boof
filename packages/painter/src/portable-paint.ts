import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, readFile, realpath, rename, rm } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import type { PainterEngine, PaintOptions, ScanResult, DirectoryEnvelopeV2 } from "./contracts.js";
import { validateEnvelope } from "./contracts.js";
import { migrateV1Envelope, reconcileEnvelope } from "./reconcile/envelope.js";

/** Portable `paint` entry shim. Output reconciliation is supplied by the host. */
export function paintDirectory(
  engine: Pick<PainterEngine, "paintDirectory">,
  root: string,
  options: PaintOptions,
): Promise<ScanResult> {
  return engine.paintDirectory(root, options);
}

const writers = new Map<string, Promise<void>>();

/** Paints a portable v2 file, converting v1 on read and preserving validated owner overlays. */
export async function paintPortable(
  engine: Pick<PainterEngine, "paintDirectory">,
  root: string,
  outputPath: string,
  options: PaintOptions,
): Promise<{ result: ScanResult; envelope: DirectoryEnvelopeV2; written: boolean }> {
  const output = resolve(outputPath);
  const parent = dirname(output);
  if ((await realpath(parent)) !== parent)
    throw new Error("Painter output parent must not use a link");
  const pathStat = await lstat(output).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  if (pathStat?.isSymbolicLink() || (pathStat && !pathStat.isFile()))
    throw new Error("Painter output must be a regular file, not a link");
  const result = await engine.paintDirectory(root, { ...options, outputPath: output });
  let previous: DirectoryEnvelopeV2 | undefined;
  let previousBytes: string | undefined;
  if (pathStat) {
    previousBytes = await readFile(output, "utf8");
    let value: unknown;
    try {
      value = JSON.parse(previousBytes);
    } catch {
      throw new Error("refusing to overwrite an unrelated or malformed output file");
    }
    if (isRecord(value) && value.version === 1) previous = migrateV1Envelope(value);
    else {
      try {
        validateEnvelope(value);
        previous = value;
      } catch {
        throw new Error("refusing to overwrite an unrelated or malformed output file");
      }
    }
  }
  const envelope = reconcileEnvelope(previous, result.graph);
  const bytes = `${JSON.stringify(envelope, null, 2)}\n`;
  if (bytes === previousBytes) return { result, envelope, written: false };
  await withOutputLock(output, async () => {
    const latest = await lstat(output).catch((error: NodeJS.ErrnoException) =>
      error.code === "ENOENT" ? undefined : Promise.reject(error),
    );
    if (latest?.isSymbolicLink() || (latest && !latest.isFile()))
      throw new Error("Painter output changed to an unsafe file");
    if (latest) {
      const current = await readFile(output, "utf8");
      if (current !== previousBytes) throw new Error("Painter output changed during paint");
      if (current === bytes) return;
    } else if (previousBytes !== undefined)
      throw new Error("Painter output disappeared during paint");
    const temporary = resolve(
      parent,
      `.${basename(output)}.${randomBytes(12).toString("hex")}.tmp`,
    );
    try {
      const handle = await open(
        temporary,
        constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0),
        0o600,
      );
      try {
        await handle.writeFile(bytes, "utf8");
        await handle.sync();
      } finally {
        await handle.close();
      }
      await rename(temporary, output);
    } finally {
      await rm(temporary, { force: true });
    }
  });
  return { result, envelope, written: true };
}

async function withOutputLock<T>(path: string, fn: () => Promise<T>): Promise<T> {
  const previous = writers.get(path) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolveGate) => {
    release = resolveGate;
  });
  const current = previous.then(() => gate);
  writers.set(path, current);
  await previous;
  try {
    return await fn();
  } finally {
    release();
    if (writers.get(path) === current) writers.delete(path);
  }
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

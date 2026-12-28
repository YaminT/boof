import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { atomicWrite, withProcessLock, type ProcessLockOptions } from "@boof/heart";

export interface PainterPublication {
  id: string;
  generation: number;
  digest: string;
  bytes: number;
  shards?: Array<{
    name: "nodes" | "relations" | "evidence" | "coverage";
    digest: string;
    bytes: number;
  }>;
}
export interface PublishOptions {
  projectId: string;
  generation: number;
  graphBytes: Uint8Array;
  /** Re-reads the current registration, generation and permissions immediately before pointer swap. */
  stillAuthorized: () => Promise<boolean>;
  lock?: ProcessLockOptions;
}
const idPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const digest = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");
const RETAIN_SNAPSHOTS = 3;

export function validatePainterManifest(value: unknown): value is PainterPublication {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  if (!(
    typeof record.id === "string" &&
    /^[0-9a-f-]{36}$/.test(record.id) &&
    Number.isSafeInteger(record.generation) &&
    (record.generation as number) >= 0 &&
    typeof record.digest === "string" &&
    /^[a-f0-9]{64}$/.test(record.digest) &&
    Number.isSafeInteger(record.bytes) &&
    (record.bytes as number) >= 0 &&
    (record.bytes as number) <= 256 * 1024 * 1024
  ))
    return false;
  if (
    record.shards !== undefined &&
    (!Array.isArray(record.shards) ||
      record.shards.length !== 4 ||
      record.shards.some(
        (shard) =>
          !shard ||
          typeof shard !== "object" ||
          !["nodes", "relations", "evidence", "coverage"].includes(
            String((shard as Record<string, unknown>).name),
          ) ||
          typeof (shard as Record<string, unknown>).digest !== "string" ||
          !/^[a-f0-9]{64}$/.test((shard as Record<string, unknown>).digest as string) ||
          !Number.isSafeInteger((shard as Record<string, unknown>).bytes) ||
          ((shard as Record<string, unknown>).bytes as number) < 0,
      ))
  )
    return false;
  if (
    Array.isArray(record.shards) &&
    (record.shards as Array<{ bytes: number }>).reduce(
      (sum, shard) => sum + shard.bytes,
      record.bytes as number,
    ) >
      256 * 1024 * 1024
  )
    return false;
  return (
    typeof record.id === "string" &&
    /^[0-9a-f-]{36}$/.test(record.id) &&
    Number.isSafeInteger(record.generation) &&
    (record.generation as number) >= 0 &&
    typeof record.digest === "string" &&
    /^[a-f0-9]{64}$/.test(record.digest) &&
    Number.isSafeInteger(record.bytes) &&
    (record.bytes as number) >= 0 &&
    (record.bytes as number) <= 256 * 1024 * 1024
  );
}

/** Publishes a validated graph as an immutable snapshot, then atomically swaps its current pointer. */
export async function publishPainterSnapshot(
  dataRoot: string,
  options: PublishOptions,
): Promise<PainterPublication> {
  if (
    !idPattern.test(options.projectId) ||
    !Number.isSafeInteger(options.generation) ||
    options.generation < 0
  )
    throw new Error("invalid Painter publication identity");
  if (options.graphBytes.byteLength > 256 * 1024 * 1024)
    throw new Error("Painter snapshot exceeds staging limit");
  const projectRoot = join(dataRoot, "painter", options.projectId);
  const lockRoot = join(dataRoot, "painter", ".locks");
  const snapshots = join(projectRoot, "snapshots");
  const scanLock = join(lockRoot, `${options.projectId}.scan.lock`);
  const lifecycleLock = join(lockRoot, `${options.projectId}.lifecycle.lock`);
  const authorize = async () => {
    if (!(await options.stillAuthorized())) throw new Error("Painter publication invalidated");
  };
  await authorize();
  await mkdir(snapshots, { recursive: true, mode: 0o700 });
  await mkdir(lockRoot, { recursive: true, mode: 0o700 });
  return withProcessLock(
    scanLock,
    options.lock ?? {},
    async () => {
      const id = randomUUID();
      const hash = digest(options.graphBytes);
      const staging = join(projectRoot, "staging", `${options.projectId}-${id}`);
      const destination = join(snapshots, id);
      let promoted = false;
      try {
        await authorize();
        await mkdir(staging, { recursive: true, mode: 0o700 });
        // A previous process may have died before it removed these private partial trees.
        await mkdir(join(projectRoot, "staging"), { recursive: true, mode: 0o700 });
        await authorize();
        for (const abandoned of await readdir(join(projectRoot, "staging")))
          if (abandoned !== `${options.projectId}-${id}`)
            await rm(join(projectRoot, "staging", abandoned), { recursive: true, force: true });
        await authorize();
        await writeFile(join(staging, "graph.json"), options.graphBytes, {
          mode: 0o600,
          flag: "wx",
        });
        let graph: unknown;
        try {
          graph = JSON.parse(Buffer.from(options.graphBytes).toString("utf8"));
        } catch {
          graph = undefined;
        }
        const shardBytes =
          graph && typeof graph === "object"
            ? ([
                ["nodes", (graph as Record<string, unknown>).nodes],
                ["relations", (graph as Record<string, unknown>).relations],
                ["evidence", (graph as Record<string, unknown>).evidence],
                ["coverage", (graph as Record<string, unknown>).coverage],
              ] as const)
            : [];
        const shards: NonNullable<PainterPublication["shards"]> = [];
        let stagingBytes = options.graphBytes.byteLength;
        if (shardBytes.length === 4) {
          for (const [name, value] of shardBytes) {
            const bytes = Buffer.from(JSON.stringify(value));
            stagingBytes += bytes.byteLength;
            if (stagingBytes > 256 * 1024 * 1024)
              throw new Error("Painter snapshot exceeds staging limit");
            await authorize();
            await writeFile(join(staging, `${name}.json`), bytes, {
              mode: 0o600,
              flag: "wx",
            });
            const saved = await readFile(join(staging, `${name}.json`));
            if (!saved.equals(bytes)) throw new Error("Painter shard staging verification failed");
            shards.push({ name, bytes: bytes.byteLength, digest: digest(bytes) });
          }
        }
        const manifest: PainterPublication = {
          id,
          generation: options.generation,
          digest: hash,
          bytes: options.graphBytes.byteLength,
          ...(shards.length === 4 ? { shards } : {}),
        };
        await authorize();
        await writeFile(join(staging, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, {
          mode: 0o600,
          flag: "wx",
        });
        const verify = await readFile(join(staging, "graph.json"));
        if (verify.byteLength !== manifest.bytes || digest(verify) !== hash)
          throw new Error("Painter staging verification failed");
        await authorize();
        await rename(staging, destination);
        promoted = true;
        await withProcessLock(
          lifecycleLock,
          options.lock ?? {},
          async () => {
            await authorize();
            const pointer = `${JSON.stringify({ id, generation: options.generation, digest: hash }, null, 2)}\n`;
            await atomicWrite(join(projectRoot, "current.json"), pointer, { mode: 0o600 });
          },
          (holder) => new Error(`Painter lifecycle is busy (${holder})`),
        );
        await pruneSnapshots(snapshots, id);
        return manifest;
      } catch (error) {
        // Intentionally NOT authorization-guarded: this removes only Painter's own private,
        // derived staging/snapshot data, and a revoked run must still be able to clean up after itself.
        // Best effort, each removal independent: a cleanup failure must not mask the original error
        // or skip the remaining cleanup.
        await rm(staging, { recursive: true, force: true }).catch(() => undefined);
        if (promoted)
          await rm(destination, { recursive: true, force: true }).catch(() => undefined);
        throw error;
      }
    },
    (holder) => new Error(`Painter scan is busy (${holder})`),
  );
}

async function pruneSnapshots(snapshots: string, currentId: string): Promise<void> {
  const entries = await Promise.all(
    (await readdir(snapshots)).map(async (id) => {
      const dir = join(snapshots, id);
      try {
        const manifest: unknown = JSON.parse(await readFile(join(dir, "manifest.json"), "utf8"));
        if (!validatePainterManifest(manifest) || manifest.id !== id) return undefined;
        const info = await stat(dir);
        return { id, mtimeMs: info.mtimeMs };
      } catch {
        return undefined;
      }
    }),
  );
  const valid = entries
    .filter((entry): entry is { id: string; mtimeMs: number } => !!entry)
    .sort((a, b) => b.mtimeMs - a.mtimeMs || a.id.localeCompare(b.id));
  const keep = new Set([currentId, ...valid.slice(0, RETAIN_SNAPSHOTS).map((entry) => entry.id)]);
  // Intentionally NOT authorization-guarded: pruning removes only Painter's own private derived
  // snapshots, and a revoked run must not leave them behind.
  for (const entry of valid)
    if (!keep.has(entry.id)) await rm(join(snapshots, entry.id), { recursive: true, force: true });
}

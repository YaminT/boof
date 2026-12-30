import { mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { publishPainterSnapshot, validatePainterManifest } from "./publication.js";

describe("Painter snapshot publication", () => {
  let root = "";
  afterEach(async () => {
    if (root) await rm(root, { recursive: true, force: true });
  });

  it("publishes a verified immutable snapshot and atomically points to it", async () => {
    root = await mkdtemp(join(tmpdir(), "painter-publish-"));
    const graph = Buffer.from(
      '{"schema":2,"nodes":[],"relations":[],"evidence":[],"coverage":{}}\n',
    );
    const result = await publishPainterSnapshot(root, {
      projectId: "fixture-project",
      generation: 7,
      graphBytes: graph,
      stillAuthorized: async () => true,
    });
    const project = join(root, "painter", "fixture-project");
    const pointer = JSON.parse(await readFile(join(project, "current.json"), "utf8"));
    expect(pointer).toEqual({ id: result.id, generation: 7, digest: result.digest });
    expect(await readFile(join(project, "snapshots", result.id, "graph.json"))).toEqual(graph);
    expect(await readFile(join(project, "snapshots", result.id, "nodes.json"), "utf8")).toBe("[]");
    expect(
      JSON.parse(await readFile(join(project, "snapshots", result.id, "manifest.json"), "utf8")),
    ).toEqual(result);
    expect(await readdir(join(project, "staging"))).toEqual([]);
  });

  it("rejects malformed or oversized shard manifests", () => {
    expect(
      validatePainterManifest({
        id: "0".repeat(36),
        generation: 1,
        digest: "a".repeat(64),
        bytes: 1,
      }),
    ).toBe(true);
    expect(
      validatePainterManifest({
        id: "0".repeat(36),
        generation: 1,
        digest: "a".repeat(64),
        bytes: 1,
        shards: [{ name: "../../x", digest: "a".repeat(64), bytes: 1 }],
      }),
    ).toBe(false);
    expect(
      validatePainterManifest({
        id: "0".repeat(36),
        generation: 1,
        digest: "a".repeat(64),
        bytes: 999_999_999,
      }),
    ).toBe(false);
  });

  it("does not replace the last valid pointer after lifecycle invalidation", async () => {
    root = await mkdtemp(join(tmpdir(), "painter-publish-"));
    const base = { projectId: "fixture-project", generation: 7, stillAuthorized: async () => true };
    const first = await publishPainterSnapshot(root, { ...base, graphBytes: Buffer.from("first") });
    await expect(
      publishPainterSnapshot(root, {
        ...base,
        graphBytes: Buffer.from("second"),
        stillAuthorized: async () => false,
      }),
    ).rejects.toThrow("invalidated");
    const pointer = JSON.parse(
      await readFile(join(root, "painter", "fixture-project", "current.json"), "utf8"),
    );
    expect(pointer.id).toBe(first.id);
  });

  it("keeps a valid single current pointer when refresh writers overlap", async () => {
    root = await mkdtemp(join(tmpdir(), "painter-publish-race-"));
    const project = join(root, "painter", "fixture-project");
    const [first, second] = await Promise.all([
      publishPainterSnapshot(root, {
        projectId: "fixture-project",
        generation: 7,
        graphBytes: Buffer.from(
          '{"nodes":[],"relations":[],"evidence":[],"coverage":{"run":"server"}}',
        ),
        stillAuthorized: async () => true,
      }),
      publishPainterSnapshot(root, {
        projectId: "fixture-project",
        generation: 7,
        graphBytes: Buffer.from(
          '{"nodes":[],"relations":[],"evidence":[],"coverage":{"run":"cli"}}',
        ),
        stillAuthorized: async () => true,
      }),
    ]);
    const pointer = JSON.parse(await readFile(join(project, "current.json"), "utf8")) as {
      id: string;
      generation: number;
      digest: string;
    };
    expect([first.id, second.id]).toContain(pointer.id);
    expect(pointer.generation).toBe(7);
    const manifest = JSON.parse(
      await readFile(join(project, "snapshots", pointer.id, "manifest.json"), "utf8"),
    ) as { digest: string };
    expect(manifest.digest).toBe(pointer.digest);
    expect(await readdir(join(project, "staging"))).toEqual([]);
  });

  it("serializes server and CLI refresh writers in separate processes", async () => {
    root = await mkdtemp(join(tmpdir(), "painter-publish-process-race-"));
    const moduleUrl = new URL("./publication.ts", import.meta.url).href;
    const worker = `
      const { publishPainterSnapshot } = await import(${JSON.stringify(moduleUrl)});
      const [dataRoot, label, delayed] = process.argv.slice(1);
      const graphBytes = Buffer.from(JSON.stringify({ schema: 2, label, nodes: [], relations: [], evidence: [], coverage: {} }));
      const result = await publishPainterSnapshot(dataRoot, {
        projectId: 'fixture-project', generation: 3, graphBytes,
        stillAuthorized: async () => {
          if (delayed === 'yes') await new Promise(resolve => setTimeout(resolve, 180));
          return true;
        },
        lock: { lockTimeoutMs: 3000, lockPollMs: 10 }
      });
      process.stdout.write(JSON.stringify({ id: result.id, digest: result.digest }));
    `;
    const launch = (label: string, delayed: boolean) =>
      new Promise<{ id: string; digest: string }>((resolve, reject) => {
        const child = spawn(
          process.execPath,
          [
            "--import",
            "tsx",
            "--input-type=module",
            "-e",
            worker,
            root,
            label,
            delayed ? "yes" : "no",
          ],
          { cwd: process.cwd(), stdio: ["ignore", "pipe", "pipe"] },
        );
        let stdout = "";
        let stderr = "";
        child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
        child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
        child.once("error", reject);
        child.once("close", (code) => {
          if (code !== 0) reject(new Error(`refresh child failed (${code}): ${stderr}`));
          else {
            try {
              resolve(JSON.parse(stdout) as { id: string; digest: string });
            } catch (error) {
              reject(error);
            }
          }
        });
      });

    const results = await Promise.all([launch("server", true), launch("cli", false)]);
    const project = join(root, "painter", "fixture-project");
    const pointer = JSON.parse(await readFile(join(project, "current.json"), "utf8")) as {
      id: string;
      digest: string;
    };
    expect(results.map((result) => result.id)).toContain(pointer.id);
    const manifest = JSON.parse(
      await readFile(join(project, "snapshots", pointer.id, "manifest.json"), "utf8"),
    ) as { digest: string };
    expect(pointer.digest).toBe(manifest.digest);
    expect((await readdir(join(project, "staging"))).sort()).toEqual([]);
    expect((await readdir(join(project, "snapshots"))).sort()).toHaveLength(2);
  });

  it("retains only the newest three verified snapshots and recovers abandoned staging", async () => {
    root = await mkdtemp(join(tmpdir(), "painter-publish-"));
    const project = join(root, "painter", "fixture-project");
    const staging = join(project, "staging", "crashed-run");
    await import("node:fs/promises").then(({ mkdir, writeFile }) =>
      mkdir(staging, { recursive: true }).then(() =>
        writeFile(join(staging, "graph.json"), "partial"),
      ),
    );
    const values = [];
    for (let i = 0; i < 5; i++)
      values.push(
        await publishPainterSnapshot(root, {
          projectId: "fixture-project",
          generation: 7,
          graphBytes: Buffer.from(`graph-${i}`),
          stillAuthorized: async () => true,
        }),
      );
    const names = await readdir(join(project, "snapshots"));
    expect(names.sort()).toEqual(
      values
        .slice(-3)
        .map((value) => value.id)
        .sort(),
    );
    expect(await readdir(join(project, "staging"))).toEqual([]);
    const pointer = JSON.parse(await readFile(join(project, "current.json"), "utf8"));
    expect(pointer.id).toBe(values[4]!.id);
  });
});

describe("Painter publication write-time authorization", () => {
  it("writes nothing once access is revoked at any point before a write", async () => {
    const graph = Buffer.from('{"nodes":[],"relations":[],"evidence":[],"coverage":{}}');
    let succeeded = false;
    for (let revokeAfter = 0; revokeAfter < 30 && !succeeded; revokeAfter++) {
      const scratch = await mkdtemp(join(tmpdir(), "painter-publish-revoke-"));
      try {
        let calls = 0;
        const result = await publishPainterSnapshot(scratch, {
          projectId: "fixture-project",
          generation: 1,
          graphBytes: graph,
          stillAuthorized: async () => calls++ < revokeAfter,
        }).then(
          () => "ok",
          (error: Error) => error.message,
        );
        const project = join(scratch, "painter", "fixture-project");
        if (result === "ok") {
          succeeded = true;
          continue;
        }
        expect(result).toContain("invalidated");
        expect(await readdir(join(project, "snapshots")).catch(() => [])).toEqual([]);
        expect(await readdir(join(project, "staging")).catch(() => [])).toEqual([]);
        await expect(readFile(join(project, "current.json"))).rejects.toThrow();
        if (revokeAfter === 0) await expect(readdir(project)).rejects.toThrow();
      } finally {
        await rm(scratch, { recursive: true, force: true });
      }
    }
    expect(succeeded).toBe(true);
  });

  it("does not remove abandoned staging entries before a fresh authorization", async () => {
    const graph = Buffer.from('{"nodes":[],"relations":[],"evidence":[],"coverage":{}}');
    let succeeded = false;
    for (let revokeAfter = 0; revokeAfter < 30 && !succeeded; revokeAfter++) {
      const scratch = await mkdtemp(join(tmpdir(), "painter-publish-abandoned-"));
      try {
        const staging = join(scratch, "painter", "fixture-project", "staging");
        await mkdir(join(staging, "abandoned-entry"), { recursive: true });
        // At each authorization call, record whether this run's own staging directory exists yet.
        const seen: Array<{ abandoned: boolean; own: boolean }> = [];
        const snapshot = async () => {
          const names = await readdir(staging).catch(() => [] as string[]);
          return { abandoned: names.includes("abandoned-entry"), own: names.length > 1 };
        };
        let calls = 0;
        const result = await publishPainterSnapshot(scratch, {
          projectId: "fixture-project",
          generation: 1,
          graphBytes: graph,
          stillAuthorized: async () => {
            seen.push(await snapshot());
            return calls++ < revokeAfter;
          },
        }).then(
          () => "ok",
          (error: Error) => error.message,
        );
        seen.push(await snapshot());
        if (result === "ok") succeeded = true;
        // The abandoned entry may only vanish in an interval whose opening authorization came
        // after this run created its own staging directory (a guard right before the removal).
        for (let k = 0; k + 1 < seen.length; k++)
          if (seen[k]!.abandoned && !seen[k + 1]!.abandoned) expect(seen[k]!.own).toBe(true);
      } finally {
        await rm(scratch, { recursive: true, force: true });
      }
    }
    expect(succeeded).toBe(true);
  });

  it("still cleans up its own private staging after revocation mid-run (intentionally unguarded)", async () => {
    const graph = Buffer.from('{"nodes":[],"relations":[],"evidence":[],"coverage":{}}');
    const scratch = await mkdtemp(join(tmpdir(), "painter-publish-cleanup-"));
    try {
      const project = join(scratch, "painter", "fixture-project");
      let revoked = false;
      const result = await publishPainterSnapshot(scratch, {
        projectId: "fixture-project",
        generation: 1,
        graphBytes: graph,
        stillAuthorized: async () => {
          // Revoke once graph.json has been staged, so there is real data to clean up.
          const staged = await readdir(join(project, "staging")).catch(() => [] as string[]);
          for (const name of staged) {
            const files = await readdir(join(project, "staging", name)).catch(() => [] as string[]);
            if (files.includes("graph.json")) revoked = true;
          }
          return !revoked;
        },
      }).then(
        () => "ok",
        (error: Error) => error.message,
      );
      expect(revoked).toBe(true);
      expect(result).toContain("invalidated");
      expect(await readdir(join(project, "staging"))).toEqual([]);
      expect(await readdir(join(project, "snapshots"))).toEqual([]);
      await expect(readFile(join(project, "current.json"))).rejects.toThrow();
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  });
});

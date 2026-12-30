import { execSync } from "node:child_process";
import { existsSync } from "node:fs";
import { Worker } from "node:worker_threads";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { canonicalDigest, digestSource } from "./index.js";
import type { WorkerResponse } from "./contracts.js";

const workerPath = fileURLToPath(new URL("../dist/painter-worker.cjs", import.meta.url));
const packageDir = fileURLToPath(new URL("..", import.meta.url));
const fixtureSource = "export const answer: number = 42;\n";

// CI runs the unit tests before `npm run build`, so a fresh checkout has no bundled worker yet.
// Build it once on demand; an existing bundle is used as is.
beforeAll(() => {
  if (!existsSync(workerPath)) execSync("npx tsup", { cwd: packageDir, stdio: "pipe" });
}, 180_000);

describe("Painter worker packaging contract", () => {
  it("returns a deterministic canonical digest through the bundled parser worker", async () => {
    const first = await digestSource(fixtureSource);
    const second = await digestSource(fixtureSource);
    expect(first).toEqual(second);
    expect(first.digest).toBe(canonicalDigest({ schema: 2, statements: 1, source: fixtureSource }));
    expect(first.parsedStatements).toBe(1);
  });

  it("rejects malformed source rather than returning a digest", async () => {
    await expect(digestSource("export const = ;")).rejects.toThrow("parse_failed");
  });

  it("terminates a cancelled worker and rejects pre-cancelled work", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(digestSource(fixtureSource, controller.signal)).rejects.toMatchObject({
      name: "AbortError",
    });
  });

  it("terminates active work when its signal is aborted", async () => {
    const controller = new AbortController();
    const pending = digestSource(
      `${fixtureSource}${"// bounded fixture\n".repeat(20_000)}`,
      controller.signal,
    );
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  });

  it("reports a missing worker asset", async () => {
    await expect(
      digestSource(fixtureSource, undefined, "/missing/painter-worker.cjs"),
    ).rejects.toThrow(/Cannot find module|Cannot find file|ENOENT/);
  });

  it("returns a typed invalid-message response from the worker", async () => {
    const worker = new Worker(workerPath);
    try {
      const response = await new Promise<WorkerResponse>((resolve, reject) => {
        worker.once("message", resolve);
        worker.once("error", reject);
        worker.postMessage({ action: "digest", source: fixtureSource });
      });
      expect(response).toEqual({ id: "invalid", ok: false, code: "invalid_message" });
    } finally {
      await worker.terminate();
    }
  });
});

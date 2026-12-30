import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createAuthorizedCheckoutWatcher, PainterFollowController } from "./follow.js";

const tick = (ms = 10) => new Promise((resolve) => setTimeout(resolve, ms));

describe("Painter save following", () => {
  it("coalesces a burst and makes a final check when bytes change during processing", async () => {
    let notify!: () => void;
    let version = "a";
    let starts = 0;
    let closed = 0;
    const seen: string[] = [];
    let first = true;
    const controller = new PainterFollowController(
      (hint) => {
        notify = hint;
        return {
          close: () => {
            closed++;
          },
        };
      },
      async () => version,
      async (v) => {
        starts++;
        seen.push(v);
        if (first) {
          first = false;
          version = "b";
        }
      },
      { quietMs: 1, maxPassesPerBurst: 3 },
    );
    controller.start();
    notify();
    notify();
    notify();
    await tick(8);
    await tick(8);
    expect(starts).toBe(2);
    expect(seen).toEqual(["a", "b"]);
    await controller.stop();
    expect(closed).toBe(1);
    notify();
    await tick(8);
    expect(starts).toBe(2);
  });

  it("stops the worker and closes its watcher on teardown", async () => {
    let notify!: () => void;
    let stopped = 0;
    let entered!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const controller = new PainterFollowController(
      (hint) => {
        notify = hint;
        return {
          close: () => {
            stopped++;
          },
        };
      },
      async () => "a",
      async (_v, signal) => {
        entered();
        await new Promise<void>((resolve) =>
          signal.addEventListener("abort", () => resolve(), { once: true }),
        );
      },
      { quietMs: 0 },
    );
    controller.start();
    notify();
    await started;
    await controller.stop();
    expect(stopped).toBe(1);
  });

  it("requires refresh authorization before opening the real filesystem watcher", async () => {
    const root = await mkdtemp(join(tmpdir(), "painter-follow-"));
    try {
      await expect(
        createAuthorizedCheckoutWatcher(
          root,
          async () => false,
          () => undefined,
        ),
      ).rejects.toThrow(/access/);
      const watcher = await createAuthorizedCheckoutWatcher(
        root,
        async () => true,
        () => undefined,
      );
      await watcher.close();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("delivers disposable checkout changes, excludes the data root, and stops after close", async () => {
    const root = await mkdtemp(join(tmpdir(), "painter-follow-checkout-"));
    const dataRoot = join(root, ".boof-data");
    let hints = 0;
    try {
      await mkdir(dataRoot);
      const watcher = await createAuthorizedCheckoutWatcher(
        root,
        async () => true,
        () => {
          hints++;
        },
        [dataRoot],
      );
      await tick(120);
      await writeFile(join(root, "source.ts"), "export const value = 1;\n");
      await tick(400);
      expect(hints).toBe(1);
      await writeFile(join(dataRoot, "private.json"), "{}\n");
      await tick(250);
      expect(hints).toBe(1);
      await watcher.close();
      await writeFile(join(root, "source.ts"), "export const value = 2;\n");
      await tick(250);
      expect(hints).toBe(1);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

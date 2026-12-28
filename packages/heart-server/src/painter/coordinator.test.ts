import { describe, expect, it } from "vitest";
import { PainterCoordinator } from "./coordinator.js";

describe("Painter coordinator", () => {
  it("coalesces same-generation waiters and cancels the shared job after the last waiter", async () => {
    const coordinator = new PainterCoordinator<number>();
    let starts = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const task = async () => {
      starts++;
      await gate;
      return 42;
    };
    const a = new AbortController();
    const first = coordinator.run("p", 1, task, a.signal);
    const second = coordinator.run("p", 1, task);
    a.abort();
    await expect(first).rejects.toMatchObject({ name: "AbortError" });
    release();
    await expect(second).resolves.toBe(42);
    expect(starts).toBe(1);
    expect(coordinator.activeJobs).toBe(0);
  });

  it("invalidates an old generation and aborts all work on shutdown", async () => {
    const coordinator = new PainterCoordinator<number>();
    let oldSignal: AbortSignal | undefined;
    const old = coordinator.run(
      "p",
      1,
      ({ signal }) =>
        new Promise<number>((_resolve, reject) => {
          oldSignal = signal;
          signal.addEventListener("abort", () =>
            reject(Object.assign(new Error("cancelled"), { name: "AbortError" })),
          );
        }),
    );
    await Promise.resolve();
    const fresh = coordinator.run("p", 2, async () => 2);
    await expect(old).rejects.toMatchObject({ name: "AbortError" });
    expect(oldSignal?.aborted).toBe(true);
    await expect(fresh).resolves.toBe(2);
    const pending = coordinator.run(
      "q",
      1,
      ({ signal }) =>
        new Promise<number>((_resolve, reject) => {
          signal.addEventListener("abort", () =>
            reject(Object.assign(new Error("cancelled"), { name: "AbortError" })),
          );
        }),
    );
    await Promise.resolve();
    coordinator.close();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    await expect(coordinator.run("x", 0, async () => 3)).rejects.toThrow("closed");
    expect(coordinator.activeJobs).toBe(0);
  });

  it("bounds distinct project jobs and coalesced waiters", async () => {
    const coordinator = new PainterCoordinator<number>(1, 1);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const task = async () => {
      await gate;
      return 1;
    };
    const first = coordinator.run("p", 1, task);
    await expect(coordinator.run("p", 1, task)).rejects.toThrow("waiter limit");
    await expect(coordinator.run("q", 1, task)).rejects.toThrow("queue is full");
    release();
    await expect(first).resolves.toBe(1);
  });

  it("aborts the shared scan when its final waiter leaves", async () => {
    const coordinator = new PainterCoordinator<number>();
    const waiter = new AbortController();
    let taskSignal: AbortSignal | undefined;
    const pending = coordinator.run(
      "p",
      1,
      ({ signal }) =>
        new Promise<number>((_resolve, reject) => {
          taskSignal = signal;
          signal.addEventListener("abort", () =>
            reject(Object.assign(new Error("cancelled"), { name: "AbortError" })),
          );
        }),
      waiter.signal,
    );
    await Promise.resolve();
    waiter.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(taskSignal?.aborted).toBe(true);
    expect(coordinator.activeJobs).toBe(0);
  });
});

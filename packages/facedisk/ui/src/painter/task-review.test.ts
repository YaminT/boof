import { afterEach, describe, expect, it, vi } from "vitest";
import { createTaskReviewCoalescer } from "./task-review.js";

describe("task review coalescing", () => {
  afterEach(() => vi.useRealTimers());

  it("rechecks an active task once after repeated writes and reconnect catch-up", () => {
    vi.useFakeTimers();
    const run = vi.fn();
    const review = createTaskReviewCoalescer(run);
    review.activate("task-one");
    review.schedule("task-one"); // matched write
    vi.advanceTimersByTime(200);
    review.schedule("task-one"); // completion event
    review.schedule("task-one"); // reconnect catch-up
    vi.advanceTimersByTime(449);
    expect(run).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith("task-one");
  });

  it("drops queued checks when the active task closes or changes", () => {
    vi.useFakeTimers();
    const run = vi.fn();
    const review = createTaskReviewCoalescer(run);
    review.activate("task-one");
    review.schedule("task-one");
    review.activate("");
    review.activate("task-two");
    review.schedule("task-one");
    vi.advanceTimersByTime(500);
    expect(run).not.toHaveBeenCalled();
    review.schedule("task-two");
    review.cancel();
    vi.advanceTimersByTime(500);
    expect(run).not.toHaveBeenCalled();
  });
});

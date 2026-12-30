export interface PainterJobContext {
  signal: AbortSignal;
  generation: number;
}

interface Job<T> {
  generation: number;
  controller: AbortController;
  promise: Promise<T>;
  waiters: number;
}

/** Per-project single-flight work with independent waiter cancellation and generation invalidation. */
export class PainterCoordinator<T> {
  private readonly jobs = new Map<string, Job<T>>();
  private closed = false;
  constructor(
    private readonly maxJobs = 64,
    private readonly maxWaitersPerJob = 128,
  ) {
    if (
      !Number.isSafeInteger(maxJobs) ||
      maxJobs < 1 ||
      !Number.isSafeInteger(maxWaitersPerJob) ||
      maxWaitersPerJob < 1
    )
      throw new Error("invalid Painter coordinator bounds");
  }

  run(
    key: string,
    generation: number,
    task: (context: PainterJobContext) => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    if (this.closed) return Promise.reject(new Error("Painter coordinator is closed"));
    if (!key || !Number.isSafeInteger(generation) || generation < 0)
      return Promise.reject(new Error("invalid Painter job identity"));
    if (signal?.aborted) return Promise.reject(cancelled());
    let job = this.jobs.get(key);
    if (job && job.generation !== generation) {
      job.controller.abort();
      this.jobs.delete(key);
      job = undefined;
    }
    if (!job) {
      if (this.jobs.size >= this.maxJobs)
        return Promise.reject(new Error("Painter job queue is full"));
      const controller = new AbortController();
      const next: Job<T> = {
        generation,
        controller,
        waiters: 0,
        promise: Promise.resolve().then(() => task({ signal: controller.signal, generation })),
      };
      job = next;
      this.jobs.set(key, next);
      void next.promise
        .finally(() => {
          if (this.jobs.get(key) === next) this.jobs.delete(key);
        })
        .catch(() => undefined);
    }
    if (job.waiters >= this.maxWaitersPerJob)
      return Promise.reject(new Error("Painter waiter limit reached"));
    job.waiters++;
    return this.waitFor(key, job, signal);
  }

  invalidate(key: string, generation?: number): void {
    const job = this.jobs.get(key);
    if (!job || (generation !== undefined && job.generation !== generation)) return;
    this.jobs.delete(key);
    job.controller.abort();
  }

  close(): void {
    this.closed = true;
    for (const job of this.jobs.values()) job.controller.abort();
    this.jobs.clear();
  }

  get activeJobs(): number {
    return this.jobs.size;
  }

  private waitFor(key: string, job: Job<T>, signal?: AbortSignal): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      let done = false;
      const finish = (fn: () => void) => {
        if (done) return;
        done = true;
        signal?.removeEventListener("abort", onAbort);
        job.waiters--;
        if (job.waiters === 0 && this.jobs.get(key) === job) {
          this.jobs.delete(key);
          job.controller.abort();
        }
        fn();
      };
      const onAbort = () => finish(() => reject(cancelled()));
      signal?.addEventListener("abort", onAbort, { once: true });
      job.promise.then(
        (value) => finish(() => resolve(value)),
        (error: unknown) => finish(() => reject(error)),
      );
    });
  }
}

function cancelled(): Error {
  const error = new Error("Painter work cancelled");
  error.name = "AbortError";
  return error;
}

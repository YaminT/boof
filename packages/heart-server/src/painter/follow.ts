import { watch } from "chokidar";
import { realpath } from "node:fs/promises";
import { relative, resolve, sep } from "node:path";

export interface CheckoutWatcher {
  close(): Promise<void> | void;
}
export type WatchFactory = (onSaveHint: () => void) => CheckoutWatcher;

/** Creates an opt-in bounded checkout watcher after the host has rechecked authorization and root identity. */
export async function createAuthorizedCheckoutWatcher(
  root: string,
  authorized: () => Promise<boolean>,
  onSaveHint: () => void,
  excludedPaths: readonly string[] = [],
  onUnauthorized: () => void = () => undefined,
): Promise<CheckoutWatcher> {
  if (!(await authorized())) throw new Error("Painter refresh access is required to watch saves");
  const actual = await realpath(root);
  const excluded = await Promise.all(
    excludedPaths.map(async (path) => {
      const target = resolve(path);
      const rel = relative(actual, target);
      if (!rel || rel === ".." || rel.startsWith(`..${sep}`) || resolve(actual, rel) !== target)
        throw new Error("Painter watcher exclusion must be a strict child of the checkout");
      return await realpath(target).catch(() => target);
    }),
  );
  const watcher = watch(actual, {
    ignoreInitial: true,
    persistent: true,
    depth: 64,
    awaitWriteFinish: { stabilityThreshold: 150, pollInterval: 50 },
    ignored: (path) => {
      if (
        /(^|[/\\])\.git([/\\]|$)|(^|[/\\])node_modules([/\\]|$)|(^|[/\\])(?:dist|build|coverage)([/\\]|$)/.test(
          path,
        )
      )
        return true;
      const rel = relative(actual, resolve(path));
      return excluded.some(
        (target) =>
          resolve(actual, rel) === target || resolve(actual, rel).startsWith(`${target}${sep}`),
      );
    },
  });
  watcher.on("add", () => {
    void authorized()
      .then((allowed) => {
        if (allowed) onSaveHint();
        else onUnauthorized();
      })
      .catch(() => onUnauthorized());
  });
  watcher.on("change", () => {
    void authorized()
      .then((allowed) => {
        if (allowed) onSaveHint();
        else onUnauthorized();
      })
      .catch(() => onUnauthorized());
  });
  watcher.on("unlink", () => {
    void authorized()
      .then((allowed) => {
        if (allowed) onSaveHint();
        else onUnauthorized();
      })
      .catch(() => onUnauthorized());
  });
  return { close: () => watcher.close() };
}

export interface FollowOptions {
  quietMs?: number;
  maxHints?: number;
  maxPassesPerBurst?: number;
  onError?: (error: unknown) => void;
}

/** Foreground-only save following. Hints coalesce; every pass is followed by a final source check. */
export class PainterFollowController {
  private watcher?: CheckoutWatcher;
  private timer?: ReturnType<typeof setTimeout>;
  private running?: Promise<void>;
  private hints = 0;
  private stopped = true;
  private revision = 0;
  private activeController?: AbortController;
  private readonly quietMs: number;
  private readonly maxHints: number;
  private readonly maxPasses: number;
  private readonly onError: (error: unknown) => void;

  constructor(
    private readonly watch: WatchFactory,
    private readonly verify: () => Promise<string>,
    private readonly process: (sourceVersion: string, signal: AbortSignal) => Promise<void>,
    options: FollowOptions = {},
  ) {
    this.quietMs = options.quietMs ?? 250;
    this.maxHints = options.maxHints ?? 256;
    this.maxPasses = options.maxPassesPerBurst ?? 3;
    this.onError = options.onError ?? (() => undefined);
    if (
      ![this.quietMs, this.maxHints, this.maxPasses].every(Number.isSafeInteger) ||
      this.quietMs < 0 ||
      this.maxHints < 1 ||
      this.maxPasses < 1 ||
      this.maxPasses > 8
    )
      throw new Error("invalid Painter follow bounds");
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.watcher = this.watch(() => this.hint());
  }

  hint(): void {
    if (this.stopped) return;
    this.revision++;
    this.hints = Math.min(this.maxHints, this.hints + 1);
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.drain();
    }, this.quietMs);
  }

  async stop(): Promise<void> {
    if (this.stopped && !this.watcher) return;
    this.stopped = true;
    this.activeController?.abort();
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    this.revision++;
    const watcher = this.watcher;
    this.watcher = undefined;
    await watcher?.close();
    await this.running;
    this.hints = 0;
  }

  private async drain(): Promise<void> {
    if (this.stopped || this.running || this.hints === 0) return;
    this.running = this.runBurst();
    try {
      await this.running;
    } catch (error) {
      this.onError(error);
    } finally {
      this.running = undefined;
    }
    if (!this.stopped && this.hints > 0 && !this.timer)
      this.timer = setTimeout(() => {
        this.timer = undefined;
        void this.drain();
      }, this.quietMs);
  }

  private async runBurst(): Promise<void> {
    const controller = new AbortController();
    this.activeController = controller;
    let passes = 0;
    try {
      while (!this.stopped && this.hints > 0 && passes < this.maxPasses) {
        this.hints = 0;
        const observedRevision = this.revision;
        const version = await this.verify();
        if (this.stopped) return;
        await this.process(version, controller.signal);
        passes++;
        if (this.stopped) return;
        const latest = await this.verify();
        if (latest !== version || this.revision !== observedRevision)
          this.hints = Math.min(this.maxHints, this.hints + 1);
        else if (this.hints === 0) return;
      }
    } finally {
      if (this.activeController === controller) this.activeController = undefined;
    }
  }
}

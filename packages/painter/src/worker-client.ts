import { Worker } from "node:worker_threads";
import { fileURLToPath } from "node:url";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { setImmediate as yieldImmediate } from "node:timers/promises";
import { setFlagsFromString } from "node:v8";
import type {
  ScanResult,
  ScanPolicy,
  SyntaxFactsCache,
  WorkerDigestResponse,
  WorkerPaintResponse,
  WorkerRequest,
  WorkerResponse,
} from "./contracts.js";
import { paint, paintDirectory } from "./engine.js";
import { captureSource } from "./source/directory.js";
import type { VirtualSource } from "./contracts.js";

function bundledWorkerPath(): string {
  if (typeof import.meta.url === "string")
    return fileURLToPath(new URL("../dist/painter-worker.cjs", import.meta.url));
  // CJS application bundles erase import.meta. Resolve only beside the trusted application entry,
  // never relative to the analyzed project or its working directory.
  const entryDirectory = dirname(process.argv[1] ?? process.execPath);
  const candidates = [
    resolve(entryDirectory, "../../packages/painter/dist/painter-worker.cjs"),
    resolve(entryDirectory, "../../painter/dist/painter-worker.cjs"),
    resolve(entryDirectory, "../painter/dist/painter-worker.cjs"),
  ];
  return candidates.find((candidate) => existsSync(candidate)) ?? candidates[0]!;
}
const defaultWorkerPath = bundledWorkerPath();

let paintWorker: Worker | undefined;
let paintQueue = Promise.resolve();
let nextPaintId = 0;
let workerWarmup: Promise<void> | undefined;
let warmFlagsSet = false;

function setPainterWarmFlags(): void {
  if (warmFlagsSet) return;
  warmFlagsSet = true;
  try {
    setFlagsFromString("--always-sparkplug --no-lazy-feedback-allocation");
  } catch {
    // V8 flags are optional for older Node or Electron runtimes.
  }
}

/** Resolve only after the persistent engine worker and its nested parse pool are ready. */
export function warmPainterWorker(): Promise<void> {
  if (workerWarmup) return workerWarmup;
  const task = paintQueue.then(async () => {
    let worker: Worker;
    try {
      worker = persistentPaintWorker();
    } catch {
      return;
    }
    worker.ref();
    const id = `warm-${++nextPaintId}`;
    await new Promise<void>((resolve) => {
      const cleanup = () => {
        worker.off("message", onMessage);
        worker.off("error", onError);
        worker.off("exit", onError);
        worker.unref();
      };
      const onMessage = (message: WorkerResponse) => {
        if (message.id !== id && message.ok) return;
        cleanup();
        resolve();
      };
      const onError = () => {
        cleanup();
        resolve();
      };
      worker.on("message", onMessage);
      worker.once("error", onError);
      worker.once("exit", onError);
      worker.postMessage({ id, action: "warm" } satisfies WorkerRequest);
    });
  });
  paintQueue = task.then(
    () => undefined,
    () => undefined,
  );
  workerWarmup = task;
  return workerWarmup;
}

function persistentPaintWorker(): Worker {
  if (!paintWorker) {
    setPainterWarmFlags();
    paintWorker = new Worker(defaultWorkerPath);
    paintWorker.once("exit", () => {
      paintWorker = undefined;
    });
    paintWorker.once("error", () => {
      paintWorker = undefined;
    });
  }
  return paintWorker;
}

/** Run capture, parse, link, projection and canonical JSON work outside the caller thread. */
export function paintDirectoryInWorker(
  root: string,
  options: {
    policy: ScanPolicy;
    signal: AbortSignal;
    previousFacts?: SyntaxFactsCache;
    stageTimings?: Record<string, number>;
    includeGraph?: boolean;
    includeFacts?: boolean;
  },
): Promise<ScanResult> {
  const task = paintQueue.then(async () => {
    if (options.signal.aborted) throw new DOMException("Painter worker cancelled", "AbortError");
    let worker: Worker;
    try {
      worker = persistentPaintWorker();
    } catch {
      return paintDirectory(root, options);
    }
    worker.ref();
    const id = `paint-${++nextPaintId}`;
    const roundTripStart = performance.now();
    const response = await new Promise<WorkerPaintResponse | undefined>((resolve, reject) => {
      const onAbort = () => {
        options.signal.removeEventListener("abort", onAbort);
        paintWorker = undefined;
        void worker.terminate();
        reject(new DOMException("Painter worker cancelled", "AbortError"));
      };
      const onMessage = (message: WorkerResponse) => {
        if (message.id !== id) return;
        cleanup();
        if (!message.ok) resolve(undefined);
        else if ("action" in message && message.action === "paint-directory") resolve(message);
        else resolve(undefined);
      };
      const onError = () => {
        cleanup();
        resolve(undefined);
      };
      const cleanup = () => {
        options.signal.removeEventListener("abort", onAbort);
        worker.off("message", onMessage);
        worker.off("error", onError);
        worker.off("exit", onError);
        worker.unref();
      };
      options.signal.addEventListener("abort", onAbort, { once: true });
      worker.on("message", onMessage);
      worker.once("error", onError);
      worker.once("exit", onError);
      const request: WorkerRequest = {
        id,
        action: "paint-directory",
        root,
        policy: options.policy,
        ...(options.includeGraph === false ? { includeGraph: false } : {}),
        ...(options.includeFacts ? { includeFacts: true } : {}),
        ...(options.previousFacts && Object.keys(options.previousFacts.entries).length > 0
          ? { previousFacts: options.previousFacts }
          : {}),
      };
      const postStart = performance.now();
      worker.postMessage(request);
      if (options.stageTimings)
        options.stageTimings.workerPostMessage = performance.now() - postStart;
    });
    if (options.stageTimings)
      options.stageTimings.workerRoundTrip = performance.now() - roundTripStart;
    if (!response) return paintDirectory(root, options);
    if (options.stageTimings) Object.assign(options.stageTimings, response.stages);
    return {
      // Service paint paths only inspect coverage; keep the large graph as canonical text so it
      // never has to be structured-cloned or parsed back onto the request thread.
      graph: { coverage: response.coverage } as ScanResult["graph"],
      digest: response.digest,
      ...(response.serializedGraph ? { serializedGraph: response.serializedGraph } : {}),
      diagnostics: response.diagnostics,
      facts: { version: 1 as const, entries: {} },
      ...(response.factsJson ? { serializedFacts: response.factsJson } : {}),
    };
  });
  paintQueue = task.then(
    () => undefined,
    () => undefined,
  );
  return task;
}

/** Capture callback-backed sources on the caller thread, then send only validated plain data. */
export function paintSourceInWorker(
  source: VirtualSource,
  sourceKey: string,
  options: {
    policy: ScanPolicy;
    signal: AbortSignal;
    previousFacts?: SyntaxFactsCache;
    stageTimings?: Record<string, number>;
    includeGraph?: boolean;
    includeFacts?: boolean;
  },
): Promise<ScanResult> {
  const task = paintQueue.then(async () => {
    if (options.signal.aborted) throw new DOMException("Painter worker cancelled", "AbortError");
    const capture = await captureSource(
      source,
      options.policy,
      options.signal,
      options.stageTimings,
    );
    let worker: Worker;
    try {
      worker = persistentPaintWorker();
    } catch {
      return paint(source, options);
    }
    worker.ref();
    const id = `capture-${++nextPaintId}`;
    // Captured buffers may be retained by the directory byte cache, so copy them into private
    // buffers. Yield every 32 files, then transfer ownership to avoid structured-clone copies.
    const files: Array<{ path: string; hash: string; bytes: Uint8Array }> = [];
    const transfer: ArrayBuffer[] = [];
    const bundleStart = performance.now();
    let maxBundleSliceMs = 0;
    let offset = 0;
    while (offset < capture.files.length) {
      const sliceStart = performance.now();
      if (options.signal.aborted) throw new DOMException("Painter worker cancelled", "AbortError");
      let batchBytes = 0;
      let batchFiles = 0;
      while (offset < capture.files.length && batchFiles < 32 && batchBytes < 4 * 1024 * 1024) {
        const file = capture.files[offset++]!;
        const bytes = Uint8Array.from(file.bytes);
        files.push({ path: file.path, hash: file.hash, bytes });
        transfer.push(bytes.buffer as ArrayBuffer);
        batchBytes += bytes.byteLength;
        batchFiles += 1;
      }
      maxBundleSliceMs = Math.max(maxBundleSliceMs, performance.now() - sliceStart);
      if (offset < capture.files.length) await yieldImmediate();
    }
    if (options.stageTimings) {
      options.stageTimings.workerBundleCopy = performance.now() - bundleStart;
      options.stageTimings.workerBundleCopyMaxSlice = maxBundleSliceMs;
    }
    const response = await new Promise<WorkerPaintResponse | undefined>((resolve, reject) => {
      const onAbort = () => {
        cleanup();
        paintWorker = undefined;
        void worker.terminate();
        reject(new DOMException("Painter worker cancelled", "AbortError"));
      };
      const onMessage = (message: WorkerResponse) => {
        if (message.id !== id) return;
        cleanup();
        resolve(
          message.ok && "action" in message && message.action === "paint-directory"
            ? message
            : undefined,
        );
      };
      const onError = () => {
        cleanup();
        resolve(undefined);
      };
      const cleanup = () => {
        options.signal.removeEventListener("abort", onAbort);
        worker.off("message", onMessage);
        worker.off("error", onError);
        worker.off("exit", onError);
        worker.unref();
      };
      options.signal.addEventListener("abort", onAbort, { once: true });
      worker.on("message", onMessage);
      worker.once("error", onError);
      worker.once("exit", onError);
      const postStart = performance.now();
      worker.postMessage(
        {
          id,
          action: "paint-capture",
          sourceKey,
          files,
          omissions: capture.omissions,
          policy: options.policy,
          ...(options.includeGraph === false ? { includeGraph: false } : {}),
          ...(options.includeFacts ? { includeFacts: true } : {}),
          ...(options.previousFacts && Object.keys(options.previousFacts.entries).length > 0
            ? { previousFacts: options.previousFacts }
            : {}),
        },
        transfer,
      );
      if (options.stageTimings)
        options.stageTimings.workerPostMessage = performance.now() - postStart;
    });
    if (!response) return paint(source, options);
    if (options.stageTimings) Object.assign(options.stageTimings, response.stages);
    return {
      graph: { coverage: response.coverage } as ScanResult["graph"],
      digest: response.digest,
      ...(response.serializedGraph ? { serializedGraph: response.serializedGraph } : {}),
      diagnostics: response.diagnostics,
      facts: { version: 1 as const, entries: {} },
      ...(response.factsJson ? { serializedFacts: response.factsJson } : {}),
    };
  });
  paintQueue = task.then(
    () => undefined,
    () => undefined,
  );
  return task;
}

/** Clear persistent worker facts in message order with any active paint. */
export function clearPainterWorkerCaches(): void {
  const task = paintQueue.then(() => {
    paintWorker?.postMessage({
      id: `clear-${++nextPaintId}`,
      action: "clear-cache",
    } satisfies WorkerRequest);
  });
  paintQueue = task.then(
    () => undefined,
    () => undefined,
  );
}

export function digestSource(
  source: string,
  signal?: AbortSignal,
  workerPath = defaultWorkerPath,
): Promise<WorkerDigestResponse> {
  if (source.length > 1_048_576) return Promise.reject(new Error("source exceeds worker limit"));
  if (signal?.aborted)
    return Promise.reject(new DOMException("Painter worker cancelled", "AbortError"));
  return new Promise((resolve, reject) => {
    const worker = new Worker(workerPath);
    const id = "digest-1";
    const onAbort = () => {
      const request: WorkerRequest = { id, action: "cancel" };
      worker.postMessage(request);
      void worker.terminate();
      reject(new DOMException("Painter worker cancelled", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    worker.once("message", (message: WorkerResponse) => {
      signal?.removeEventListener("abort", onAbort);
      void worker.terminate();
      if (!message.ok) reject(new Error(`Painter worker failed: ${message.code}`));
      else if ("parsedStatements" in message) resolve(message);
      else reject(new Error("Painter worker returned an unexpected response"));
    });
    worker.once("error", (error) => {
      signal?.removeEventListener("abort", onAbort);
      reject(error);
    });
    worker.postMessage({ id, action: "digest", source } satisfies WorkerRequest);
  });
}

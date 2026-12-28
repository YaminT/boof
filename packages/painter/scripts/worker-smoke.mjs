import { readFileSync } from "node:fs";
import { Worker } from "node:worker_threads";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

const workerPath = resolve(process.argv[2] ?? "packages/painter/dist/painter-worker.cjs");
const fixturePath = new URL("../fixtures/worker-source.ts", import.meta.url);
const source = readFileSync(fixturePath, "utf8");
const worker = new Worker(workerPath);
const response = await new Promise((resolveResponse, reject) => {
  worker.once("message", resolveResponse);
  worker.once("error", reject);
  worker.postMessage({ id: "p02-fixture", action: "digest", source });
});
await worker.terminate();
if (!response?.ok || response.id !== "p02-fixture") throw new Error("Painter worker smoke failed");
process.stdout.write(`${response.digest}\n`);

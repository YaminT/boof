#!/usr/bin/env node
import { pathToFileURL } from "node:url";
import { checkDirectory, paintDirectory } from "./engine.js";
import { paintPortable } from "./portable-paint.js";
import type { PaintOptions } from "./contracts.js";

const policy: PaintOptions["policy"] = {
  maxFiles: 25_000,
  maxBytes: 128 * 1024 * 1024,
  maxFileBytes: 2 * 1024 * 1024,
  maxDepth: 64,
  maxTimeMs: 60_000,
  includeExtensions: [".js", ".jsx", ".mjs", ".cjs", ".ts", ".tsx", ".mts", ".cts"],
  excludedPrefixes: [],
};

export async function runPainterCli(
  args: string[],
  write: (text: string) => void = console.log,
): Promise<number> {
  const [command, root, output, ...extra] = args;
  if (
    extra.length ||
    !root ||
    (command !== "check" && command !== "paint") ||
    (command === "check" && output)
  ) {
    write("Usage: painter check <directory> | painter paint <directory> <output.json>");
    return 2;
  }
  try {
    const options: PaintOptions = { policy, signal: new AbortController().signal };
    if (command === "check") {
      const result = await checkDirectory(root, options);
      write(
        JSON.stringify({
          digest: result.digest,
          nodes: result.graph.nodes.length,
          relations: result.graph.relations.length,
          coverage: result.graph.coverage,
        }),
      );
      return result.graph.coverage.files.failed ? 1 : 0;
    }
    if (!output) {
      write("Painter paint requires an output file");
      return 2;
    }
    const result = await paintPortable({ paintDirectory }, root, output, options);
    write(
      JSON.stringify({
        digest: result.result.digest,
        written: result.written,
        nodes: result.result.graph.nodes.length,
        relations: result.result.graph.relations.length,
        coverage: result.result.graph.coverage,
      }),
    );
    return result.result.graph.coverage.files.failed ? 1 : 0;
  } catch (error) {
    write(error instanceof Error ? error.message : "Painter failed");
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runPainterCli(process.argv.slice(2)).then((status) => {
    process.exitCode = status;
  });
}

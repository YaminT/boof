import { defineConfig } from "tsup";

export default defineConfig([
  {
    entry: { index: "src/index.ts", "worker-client": "src/worker-client.ts", cli: "src/cli.ts" },
    format: ["esm"],
    outDir: "dist",
    clean: true,
    dts: false,
    platform: "node",
    target: "node22",
    // Bundled CommonJS dependencies call require(); give the ESM output a real one.
    banner: {
      js: 'import { createRequire as __painterCreateRequire } from "node:module"; import { fileURLToPath as __painterFileURLToPath } from "node:url"; import { dirname as __painterDirname } from "node:path"; const require = __painterCreateRequire(import.meta.url); const __filename = __painterFileURLToPath(import.meta.url); const __dirname = __painterDirname(__filename);',
    },
    external: ["node:crypto", "node:worker_threads"],
  },
  {
    entry: { "painter-worker": "src/worker-entry.ts" },
    format: ["cjs"],
    outDir: "dist",
    clean: false,
    dts: false,
    platform: "node",
    target: "node22",
    noExternal: ["painter-typescript"],
    external: ["node:crypto", "node:worker_threads"],
  },
]);

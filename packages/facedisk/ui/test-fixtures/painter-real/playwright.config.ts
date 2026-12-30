import { defineConfig } from "@playwright/test";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const configDir = dirname(fileURLToPath(import.meta.url));
// Real-app run: the spec starts disposable Boof servers itself (built UI, scratch HOME and data
// roots, ports >= 4800). No Vite dev server and no window test seam.
export default defineConfig({
  testDir: configDir,
  testMatch: ["real-app.spec.ts", "shop-overview.spec.ts", "draft-authoring.spec.ts"],
  workers: 1,
  timeout: 120_000,
  reporter: "list",
  use: { browserName: "chromium", headless: true },
});

import { defineConfig } from "@playwright/test";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const configDir = dirname(fileURLToPath(import.meta.url));
const requestedBrowser = process.env.PAINTER_BROWSER;
const browserName =
  requestedBrowser === "firefox" || requestedBrowser === "webkit" ? requestedBrowser : "chromium";
export default defineConfig({
  testDir: configDir,
  testMatch: "painter.spec.ts",
  workers: 1,
  reporter: "list",
  use: { browserName, headless: true },
  webServer: {
    command: `packages/facedisk/node_modules/.bin/vite --config ${configDir}/vite.config.ts`,
    cwd: process.cwd(),
    url: "http://127.0.0.1:5321/boof/",
    reuseExistingServer: false,
    timeout: 30_000,
  },
});

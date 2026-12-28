import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const root = dirname(fileURLToPath(import.meta.url));
export default defineConfig({
  root,
  base: "/boof/",
  plugins: [react(), tailwindcss()],
  resolve: { alias: { "@": join(root, "../../src") } },
  server: { host: "127.0.0.1", port: 5321, strictPort: true },
});

import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("../..", import.meta.url));

describe("heart-server production build input", () => {
  it("includes no test-only helper (test-support, test-ui-session, *.test.ts)", () => {
    const out = execFileSync(
      "npx",
      ["tsc", "-p", "packages/heart-server/tsconfig.json", "--listFilesOnly"],
      { cwd: root, encoding: "utf8", shell: process.platform === "win32" },
    );
    const own = out
      .split("\n")
      .map((line) => line.trim().replaceAll("\\", "/"))
      .filter((line) => line.includes("/packages/heart-server/src/"));
    expect(own.length).toBeGreaterThan(10);
    const leaked = own.filter((file) =>
      /\/test-support\/|\/test-ui-session\.ts$|\.test\.ts$/.test(file),
    );
    expect(leaked).toEqual([]);
  }, 120_000);
});

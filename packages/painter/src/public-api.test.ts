import { describe, expect, it } from "vitest";
import * as api from "./index.js";

describe("Painter public API", () => {
  it("does not expose project-specific adapter internals", () => {
    expect(api).not.toHaveProperty("traceTaskDiff");
    expect(api).not.toHaveProperty("extractRegistryOperation");
  });
});

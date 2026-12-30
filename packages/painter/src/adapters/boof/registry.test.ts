import { describe, expect, it } from "vitest";
import { extractRegistryOperation } from "./registry.js";

describe("bounded Boof operation registry adapter", () => {
  it("extracts explicit REST method, path, scope and strict input fields", () => {
    expect(
      extractRegistryOperation(
        `export const diff = defineOp({
      name: "tasks.diff", scope: "tasks:read", projectScoped: true,
      input: z.strictObject({ projectId: id, taskId: id, path: z.string().optional() }),
      rest: { method: "GET", path: "/projects/{projectId}/tasks/{taskId}/diff" },
    });`,
        "tasks.diff",
      ),
    ).toEqual({
      name: "tasks.diff",
      scope: "tasks:read",
      projectScoped: true,
      method: "GET",
      path: "/projects/{projectId}/tasks/{taskId}/diff",
      inputFields: ["projectId", "taskId", "path"],
    });
  });

  it("does not infer an operation from an oversized or non-REST record", () => {
    expect(extractRegistryOperation("x".repeat(2_000_001), "tasks.diff")).toBeUndefined();
    expect(
      extractRegistryOperation(
        `defineOp({ name: "tasks.diff", scope: "tasks:read" });`,
        "tasks.diff",
      ),
    ).toBeUndefined();
  });
});

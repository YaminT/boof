import { describe, expect, it } from "vitest";
import { compareOpenApiOperation, matchHttpEndpoint } from "./index.js";

describe("local OpenAPI operation comparison", () => {
  it("matches only the exact path and method", () => {
    const document = { paths: { "/api/v1/projects/{projectId}/tasks/{taskId}/diff": { get: {} } } };
    const operation = { method: "GET", path: "/api/v1/projects/{projectId}/tasks/{taskId}/diff" };
    expect(compareOpenApiOperation(document, operation)).toBe("match");
    expect(compareOpenApiOperation(document, { ...operation, method: "POST" })).toBe("mismatch");
    expect(compareOpenApiOperation({}, operation)).toBe("unknown");
  });

  it("keeps F03-like same-path origins, methods, reverse calls and unmounted receivers distinct", () => {
    const path = "/v1/items/{id}";
    const receiver = { method: "GET", path, origin: "http://server-a", mounted: true };
    expect(
      matchHttpEndpoint(
        { method: "GET", path, origin: "http://server-a", mounted: true },
        receiver,
      ),
    ).toBe("match");
    expect(
      matchHttpEndpoint(
        { method: "GET", path, origin: "http://server-b", mounted: true },
        receiver,
      ),
    ).toBe("mismatch");
    expect(
      matchHttpEndpoint(
        { method: "POST", path, origin: "http://server-a", mounted: true },
        receiver,
      ),
    ).toBe("mismatch");
    expect(
      matchHttpEndpoint(
        { method: "GET", path, origin: "http://server-a", mounted: true },
        { ...receiver, mounted: false },
      ),
    ).toBe("mismatch");
    expect(matchHttpEndpoint({ method: "GET", path, mounted: true }, receiver)).toBe("unknown");
    expect(
      matchHttpEndpoint(
        { method: "POST", path: "/v1/callback", origin: "http://server-a", mounted: true },
        { ...receiver, method: "POST", path: "/v1/callback" },
      ),
    ).toBe("match");
  });
});

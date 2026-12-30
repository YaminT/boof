import { describe, expect, it } from "vitest";
import { createAuth, requireSession } from "./auth.js";

describe("auth", () => {
  const auth = createAuth([{ id: "u1", email: "a@example.test" }]);
  it("signs in a known customer", () => {
    const s = auth.login("a@example.test");
    expect(requireSession(auth.sessions, s.token).email).toBe("a@example.test");
  });
  it("rejects unknown customers and missing sessions", () => {
    expect(() => auth.login("x@example.test")).toThrow("unknown customer");
    expect(() => requireSession(auth.sessions, "bad")).toThrow("not signed in");
  });
});

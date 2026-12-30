import { describe, expect, it } from "vitest";
import { createSessionStore } from "./session.js";

describe("sessions", () => {
  it("opens, reads and closes a session", () => {
    const store = createSessionStore();
    const s = store.open({ id: "u1", email: "a@example.test" });
    expect(store.get(s.token)?.userId).toBe("u1");
    store.close(s.token);
    expect(store.get(s.token)).toBeUndefined();
  });
});

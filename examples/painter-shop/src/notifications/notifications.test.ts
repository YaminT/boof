import { describe, expect, it } from "vitest";
import { createOutbox, notifyOrderPlaced } from "./notifications.js";

const sessions = {
  get: (t: string) => (t === "ok" ? { userId: "u1", email: "a@example.test" } : undefined),
};

describe("notifications", () => {
  it("records a confirmation for the signed-in customer", () => {
    const outbox = createOutbox();
    const m = notifyOrderPlaced({ sessions, outbox }, "ok", "o-1", 1100);
    expect(m.to).toBe("a@example.test");
    expect(outbox.sent).toHaveLength(1);
  });
  it("refuses anonymous callers", () => {
    expect(() => notifyOrderPlaced({ sessions, outbox: createOutbox() }, "bad", "o-1", 1)).toThrow(
      "not signed in",
    );
  });
});

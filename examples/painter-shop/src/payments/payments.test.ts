import { describe, expect, it } from "vitest";
import { createFakeGateway } from "./gateway.js";
import { authorizePayment } from "./payments.js";

const sessions = {
  get: (t: string) => (t === "ok" ? { userId: "u1", email: "a@example.test" } : undefined),
};

describe("payments", () => {
  it("authorizes a signed-in payment", () => {
    const r = authorizePayment({ sessions, gateway: createFakeGateway() }, "ok", {
      amountCents: 100,
      card: "4242",
    });
    expect(r.ok).toBe(true);
  });
  it("reports gateway failure and rejects anonymous callers", () => {
    const deps = { sessions, gateway: createFakeGateway() };
    expect(authorizePayment(deps, "ok", { amountCents: 100, card: "0000" })).toEqual({
      ok: false,
      reason: "card declined",
    });
    expect(() => authorizePayment(deps, "bad", { amountCents: 100, card: "4242" })).toThrow(
      "not signed in",
    );
  });
});

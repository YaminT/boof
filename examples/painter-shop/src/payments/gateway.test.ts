import { describe, expect, it } from "vitest";
import { createFakeGateway } from "./gateway.js";

describe("fake gateway", () => {
  it("approves and records a charge", () => {
    const g = createFakeGateway();
    expect(g.charge({ amountCents: 500, card: "4242" })).toEqual({ ok: true, reference: "pay-1" });
    expect(g.charges).toHaveLength(1);
  });
  it("declines a failing card", () => {
    expect(createFakeGateway().charge({ amountCents: 500, card: "0000" }).ok).toBe(false);
  });
});

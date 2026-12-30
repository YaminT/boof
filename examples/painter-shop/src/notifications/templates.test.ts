import { describe, expect, it } from "vitest";
import { orderConfirmation } from "./templates.js";

describe("templates", () => {
  it("builds an order confirmation", () => {
    const m = orderConfirmation("a@example.test", "o-1", 2200);
    expect(m.subject).toBe("Order o-1 confirmed");
    expect(m.body).toContain("$22.00");
  });
});

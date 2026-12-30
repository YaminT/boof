import { describe, expect, it } from "vitest";
import { validateCheckout } from "../validation/validate-checkout.js";
import { validateStock } from "../validation/validate-stock.js";

describe("checkout validation", () => {
  it("rejects an empty cart and a bad card", () => {
    expect(validateCheckout({ lines: [], card: "x" }, () => 1)).toEqual([
      "cart is empty",
      "card is invalid",
    ]);
  });
  it("rejects lines beyond stock", () => {
    expect(validateStock([{ productId: "p-mug", quantity: 3 }], () => 2)).toEqual([
      "insufficient stock for p-mug",
    ]);
  });
});

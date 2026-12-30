import { describe, expect, it } from "vitest";
import { cartTotals } from "./totals.js";

describe("cart totals", () => {
  it("adds ten percent tax", () => {
    const t = cartTotals({ lines: [{ productId: "p-mug", quantity: 2, unitCents: 1000 }] });
    expect(t).toEqual({ subtotalCents: 2000, taxCents: 200, totalCents: 2200 });
  });
  it("is zero for an empty cart", () => {
    expect(cartTotals({ lines: [] }).totalCents).toBe(0);
  });
});

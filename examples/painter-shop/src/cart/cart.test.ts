import { describe, expect, it } from "vitest";
import { addItem, createCart, removeItem, totalsFor } from "./cart.js";

describe("cart", () => {
  it("merges repeated items and totals them", () => {
    const cart = createCart();
    addItem(cart, "p-mug", 1);
    addItem(cart, "p-mug", 2);
    expect(cart.lines).toHaveLength(1);
    expect(totalsFor(cart).subtotalCents).toBe(3600);
  });
  it("rejects unknown products and removes lines", () => {
    const cart = createCart();
    expect(() => addItem(cart, "nope", 1)).toThrow("unknown product");
    addItem(cart, "p-shirt", 1);
    expect(removeItem(cart, "p-shirt").lines).toHaveLength(0);
  });
});

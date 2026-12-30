import { describe, expect, it } from "vitest";
import { getProduct, listProducts, quotePrice } from "./catalog.js";

describe("catalog", () => {
  it("lists products and finds one by id", () => {
    expect(listProducts()).toHaveLength(3);
    expect(getProduct("p-mug")?.name).toBe("Mug");
    expect(getProduct("nope")).toBeUndefined();
  });
  it("quotes a line price and rejects unknown products", () => {
    expect(quotePrice("p-mug", 2)).toBe(2400);
    expect(() => quotePrice("nope", 1)).toThrow("unknown product");
  });
});

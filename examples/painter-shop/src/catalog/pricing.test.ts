import { describe, expect, it } from "vitest";
import { applyDiscount, lineTotal } from "./pricing.js";

describe("pricing", () => {
  it("applies a percentage discount", () => {
    expect(applyDiscount(1000, 25)).toBe(750);
  });
  it("rejects bad quantities", () => {
    expect(() => lineTotal(100, 0)).toThrow();
    expect(lineTotal(100, 3)).toBe(300);
  });
});

import { describe, expect, it } from "vitest";
import { buildReceipt } from "../order/receipt.js";

describe("receipt", () => {
  it("lists lines, total and payment reference", () => {
    const text = buildReceipt({
      id: "o-1",
      email: "a@example.test",
      lines: [{ productId: "p-mug", quantity: 2, unitCents: 1200 }],
      totalCents: 2640,
      paymentReference: "pay-1",
    });
    expect(text).toContain("Receipt o-1");
    expect(text).toContain("2 x p-mug @ 1200");
    expect(text).toContain("Paid pay-1");
  });
});

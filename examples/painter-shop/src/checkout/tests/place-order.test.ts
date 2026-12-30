import { describe, expect, it } from "vitest";
import { createShop } from "../order/place-order.js";

describe("place order", () => {
  it("places a paid order, totals it and notifies the customer", () => {
    const shop = createShop();
    const { token } = shop.auth.login("customer@example.test");
    const result = shop.placeOrder(token, [{ productId: "p-mug", quantity: 2 }], "4242");
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.order.totalCents).toBe(2640);
    expect(shop.gateway.charges).toHaveLength(1);
    expect(shop.outbox.sent[0]?.body).toContain("$26.40");
  });
  it("reports gateway failure without creating an order", () => {
    const shop = createShop();
    const { token } = shop.auth.login("customer@example.test");
    const result = shop.placeOrder(token, [{ productId: "p-mug", quantity: 1 }], "0000");
    expect(result).toEqual({ ok: false, errors: ["card declined"] });
    expect(shop.orders).toHaveLength(0);
  });
});

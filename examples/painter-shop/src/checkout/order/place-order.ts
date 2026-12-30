import { createCart, addItem, totalsFor } from "../../cart/cart.js";
import { createFakeGateway } from "../../payments/gateway.js";
import { authorizePayment } from "../../payments/payments.js";
import { createAuth } from "../../auth/auth.js";
import { createOutbox, notifyOrderPlaced } from "../../notifications/notifications.js";
import { validateCheckout } from "../validation/validate-checkout.js";
import { buildReceipt } from "./receipt.js";
import type { Order } from "./types.js";

/** Wires the in-memory shop: one customer, a fake gateway and an outbox. No network. */
export function createShop(
  stock: Record<string, number> = { "p-mug": 10, "p-shirt": 5, "p-poster": 0 },
) {
  const auth = createAuth([{ id: "u1", email: "customer@example.test" }]);
  const gateway = createFakeGateway();
  const outbox = createOutbox();
  const orders: Order[] = [];

  function placeOrder(
    token: string,
    items: { productId: string; quantity: number }[],
    card: string,
  ) {
    const cart = createCart();
    for (const item of items) addItem(cart, item.productId, item.quantity);
    const errors = validateCheckout({ lines: cart.lines, card }, (id) => stock[id] ?? 0);
    if (errors.length > 0) return { ok: false as const, errors };
    const totals = totalsFor(cart);
    const payment = authorizePayment({ sessions: auth.sessions, gateway }, token, {
      amountCents: totals.totalCents,
      card,
    });
    if (!payment.ok) return { ok: false as const, errors: [payment.reason ?? "payment failed"] };
    const order: Order = {
      id: `o-${orders.length + 1}`,
      email: auth.sessions.get(token)!.email,
      lines: cart.lines,
      totalCents: totals.totalCents,
      paymentReference: payment.reference!,
    };
    orders.push(order);
    for (const line of cart.lines)
      stock[line.productId] = (stock[line.productId] ?? 0) - line.quantity;
    notifyOrderPlaced({ sessions: auth.sessions, outbox }, token, order.id, order.totalCents);
    return { ok: true as const, order, receipt: buildReceipt(order) };
  }

  return { auth, gateway, outbox, orders, placeOrder };
}

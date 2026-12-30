import type { Order } from "./types.js";

export function buildReceipt(order: Order): string {
  const lines = order.lines.map((l) => `${l.quantity} x ${l.productId} @ ${l.unitCents}`);
  return [
    `Receipt ${order.id}`,
    ...lines,
    `Total ${order.totalCents}`,
    `Paid ${order.paymentReference}`,
  ].join("\n");
}

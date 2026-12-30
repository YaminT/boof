import type { Cart, Totals } from "./types.js";

export const TAX_PERCENT = 10;

export function cartTotals(cart: Cart): Totals {
  const subtotalCents = cart.lines.reduce((sum, l) => sum + l.unitCents * l.quantity, 0);
  const taxCents = Math.round((subtotalCents * TAX_PERCENT) / 100);
  return { subtotalCents, taxCents, totalCents: subtotalCents + taxCents };
}

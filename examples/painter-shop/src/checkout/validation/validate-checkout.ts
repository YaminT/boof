import { validateStock, type StockLookup } from "./validate-stock.js";

export interface CheckoutInput {
  lines: { productId: string; quantity: number }[];
  card: string;
}

export function validateCheckout(input: CheckoutInput, stockOf: StockLookup): string[] {
  const errors: string[] = [];
  if (input.lines.length === 0) errors.push("cart is empty");
  if (!/^\d{4,}$/.test(input.card)) errors.push("card is invalid");
  return [...errors, ...validateStock(input.lines, stockOf)];
}

import { getProduct } from "../catalog/catalog.js";
import { cartTotals } from "./totals.js";
import type { Cart, Totals } from "./types.js";

export function createCart(): Cart {
  return { lines: [] };
}

export function addItem(cart: Cart, productId: string, quantity: number): Cart {
  const product = getProduct(productId);
  if (!product) throw new Error(`unknown product ${productId}`);
  if (!Number.isInteger(quantity) || quantity < 1)
    throw new Error("quantity must be a positive integer");
  const existing = cart.lines.find((l) => l.productId === productId);
  if (existing) existing.quantity += quantity;
  else cart.lines.push({ productId, quantity, unitCents: product.priceCents });
  return cart;
}

export function removeItem(cart: Cart, productId: string): Cart {
  cart.lines = cart.lines.filter((l) => l.productId !== productId);
  return cart;
}

export function totalsFor(cart: Cart): Totals {
  return cartTotals(cart);
}

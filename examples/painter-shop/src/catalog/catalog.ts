import { PRODUCTS, type Product } from "./products.js";
import { lineTotal } from "./pricing.js";

export function listProducts(): Product[] {
  return PRODUCTS.map((p) => ({ ...p }));
}

export function getProduct(id: string): Product | undefined {
  const found = PRODUCTS.find((p) => p.id === id);
  return found ? { ...found } : undefined;
}

export function quotePrice(id: string, quantity: number): number {
  const product = getProduct(id);
  if (!product) throw new Error(`unknown product ${id}`);
  return lineTotal(product.priceCents, quantity);
}

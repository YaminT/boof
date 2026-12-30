export function applyDiscount(priceCents: number, percent: number): number {
  if (percent < 0 || percent > 100) throw new Error("discount must be between 0 and 100");
  return Math.round((priceCents * (100 - percent)) / 100);
}

export function lineTotal(priceCents: number, quantity: number): number {
  if (!Number.isInteger(quantity) || quantity < 1)
    throw new Error("quantity must be a positive integer");
  return priceCents * quantity;
}

export type StockLookup = (productId: string) => number;

export function validateStock(
  lines: { productId: string; quantity: number }[],
  stockOf: StockLookup,
): string[] {
  return lines
    .filter((l) => stockOf(l.productId) < l.quantity)
    .map((l) => `insufficient stock for ${l.productId}`);
}

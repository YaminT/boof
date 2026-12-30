export interface Product {
  id: string;
  name: string;
  priceCents: number;
  stock: number;
}

export const PRODUCTS: readonly Product[] = [
  { id: "p-mug", name: "Mug", priceCents: 1200, stock: 10 },
  { id: "p-shirt", name: "T-shirt", priceCents: 2500, stock: 5 },
  { id: "p-poster", name: "Poster", priceCents: 800, stock: 0 },
];

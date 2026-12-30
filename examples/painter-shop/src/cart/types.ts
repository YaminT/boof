export interface CartLine {
  productId: string;
  quantity: number;
  unitCents: number;
}

export interface Cart {
  lines: CartLine[];
}

export interface Totals {
  subtotalCents: number;
  taxCents: number;
  totalCents: number;
}

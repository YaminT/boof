export interface OrderLine {
  productId: string;
  quantity: number;
  unitCents: number;
}

export interface Order {
  id: string;
  email: string;
  lines: OrderLine[];
  totalCents: number;
  paymentReference: string;
}

export interface PaymentRequest {
  amountCents: number;
  card: string;
}

export interface PaymentResult {
  ok: boolean;
  reference?: string;
  reason?: string;
}

export interface SessionSource {
  get(token: string): { userId: string; email: string } | undefined;
}

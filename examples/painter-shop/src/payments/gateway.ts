import type { PaymentRequest, PaymentResult } from "./types.js";

export interface Gateway {
  charge(request: PaymentRequest): PaymentResult;
  charges: PaymentRequest[];
}

/** A fake gateway: no network. Cards ending in "0000" are declined. */
export function createFakeGateway(): Gateway {
  const charges: PaymentRequest[] = [];
  return {
    charges,
    charge(request) {
      if (request.card.endsWith("0000")) return { ok: false, reason: "card declined" };
      charges.push(request);
      return { ok: true, reference: `pay-${charges.length}` };
    },
  };
}

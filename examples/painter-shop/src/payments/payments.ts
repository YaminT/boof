import { requireSession } from "../auth/auth.js";
import type { Gateway } from "./gateway.js";
import type { PaymentRequest, PaymentResult, SessionSource } from "./types.js";

export function authorizePayment(
  deps: { sessions: SessionSource; gateway: Gateway },
  token: string,
  request: PaymentRequest,
): PaymentResult {
  requireSession(deps.sessions, token);
  if (request.amountCents <= 0) return { ok: false, reason: "amount must be positive" };
  return deps.gateway.charge(request);
}

import { requireSession } from "../auth/auth.js";
import { orderConfirmation } from "./templates.js";

export interface Notification {
  to: string;
  subject: string;
  body: string;
}

export interface Outbox {
  sent: Notification[];
}

export function createOutbox(): Outbox {
  return { sent: [] };
}

export function notifyOrderPlaced(
  deps: {
    sessions: { get(token: string): { userId: string; email: string } | undefined };
    outbox: Outbox;
  },
  token: string,
  orderId: string,
  totalCents: number,
): Notification {
  const session = requireSession(deps.sessions, token);
  const message = { to: session.email, ...orderConfirmation(session.email, orderId, totalCents) };
  deps.outbox.sent.push(message);
  return message;
}

export function orderConfirmation(
  email: string,
  orderId: string,
  totalCents: number,
): { subject: string; body: string } {
  const dollars = (totalCents / 100).toFixed(2);
  return {
    subject: `Order ${orderId} confirmed`,
    body: `Hi ${email}, your order ${orderId} for $${dollars} is confirmed.`,
  };
}

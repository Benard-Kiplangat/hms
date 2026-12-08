export function getBulkPaymentHistory(items = []) {
  const paymentsByKey = new Map();

  for (const item of items) {
    const history = Array.isArray(item?.paymentHistory) ? item.paymentHistory : [];
    for (const payment of history) {
      if (!payment || typeof payment !== "object") continue;
      const key = JSON.stringify([
        payment.date || "",
        Number(payment.amount ?? payment.paid ?? payment.payment ?? 0),
        payment.method || "",
        payment.note || "",
        payment.recordedBy || "",
        payment.reference || payment.transactionId || payment.receipt || "",
      ]);
      if (!paymentsByKey.has(key)) paymentsByKey.set(key, payment);
    }
  }

  return [...paymentsByKey.values()].sort((left, right) => {
    const leftTime = Date.parse(left.date || "");
    const rightTime = Date.parse(right.date || "");
    if (!Number.isFinite(leftTime) || !Number.isFinite(rightTime)) return 0;
    return leftTime - rightTime;
  });
}

export function getPaymentHistoryTotal(paymentHistory = []) {
  return paymentHistory.reduce(
    (total, payment) =>
      total +
      (Number(payment.amount) ||
        Number(payment.paid) ||
        Number(payment.payment) ||
        0),
    0
  );
}

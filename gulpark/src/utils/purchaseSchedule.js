export function toLocalDateKey(value = new Date()) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function normalizeDateKey(value) {
  if (!value) return "";
  if (typeof value === "string") {
    const match = value.trim().match(/^(\d{4}-\d{2}-\d{2})/);
    if (match) {
      const [year, month, day] = match[1].split("-").map(Number);
      const probe = new Date(year, month - 1, day);
      if (
        probe.getFullYear() === year &&
        probe.getMonth() === month - 1 &&
        probe.getDate() === day
      ) {
        return match[1];
      }
      return "";
    }
  }
  return toLocalDateKey(value);
}

export function formatScheduleDate(value) {
  const dateKey = normalizeDateKey(value);
  if (!dateKey) return "—";
  return new Date(`${dateKey}T12:00:00`).toLocaleDateString();
}

export function getPurchasePayOnDate(purchase) {
  return normalizeDateKey(purchase?.scheduledPaymentDate || purchase?.payOnDate || "");
}

export function getPurchaseProcessedOnDate(purchase) {
  return normalizeDateKey(purchase?.processedOn || purchase?.paymentProcessedOn || "");
}

export function getDuesStatus(purchase, outstanding, today = toLocalDateKey()) {
  if ((Number(outstanding) || 0) <= 0) return "paid";
  const payOn = getPurchasePayOnDate(purchase);
  if (!payOn) return "unscheduled";
  if (today && payOn < today) return "overdue";
  return "scheduled";
}

export function getDuesStatusLabel(status, payOn = "", today = toLocalDateKey()) {
  if (status === "paid") return "Paid";
  if (status === "overdue") return "Overdue";
  if (status === "scheduled") {
    return payOn && today && payOn === today ? "Due today" : "Scheduled";
  }
  return "Outstanding";
}

export function schedulePurchasePaymentRecord(
  purchase,
  payOnDate,
  processedOnDate = toLocalDateKey()
) {
  const normalizedPayOn = normalizeDateKey(payOnDate);
  if (!normalizedPayOn) {
    throw new Error("A valid Pay on date is required.");
  }
  const normalizedProcessedOn = normalizeDateKey(processedOnDate) || toLocalDateKey();
  return {
    ...purchase,
    scheduledPaymentDate: normalizedPayOn,
    processedOn: normalizedProcessedOn,
  };
}

export function matchesDuesScopeFilters(purchase, filters, outstanding, today = toLocalDateKey()) {
  const query = String(filters?.query || "").trim().toLowerCase();
  const supplierFilter = filters?.supplierFilter || "all";
  const selectedSupplierName = String(filters?.selectedSupplierName || "").trim().toLowerCase();
  const processedOnFilter = normalizeDateKey(filters?.processedOnFilter || "");
  const payOnFilter = normalizeDateKey(filters?.payOnFilter || "");

  const payOn = getPurchasePayOnDate(purchase);
  const processedOn = getPurchaseProcessedOnDate(purchase);
  const status = getDuesStatus(purchase, outstanding, today);
  const statusLabel = getDuesStatusLabel(status, payOn, today);

  const matchesSupplier =
    supplierFilter === "all" ||
    purchase?.supplierId === supplierFilter ||
    (selectedSupplierName &&
      String(purchase?.supplierName || "").trim().toLowerCase() === selectedSupplierName);

  if (!matchesSupplier) return false;
  if (processedOnFilter && processedOn !== processedOnFilter) return false;
  if (payOnFilter && payOn !== payOnFilter) return false;

  if (!query) return true;
  const searchable = [
    purchase?.item,
    purchase?.supplierName,
    purchase?.notes,
    purchase?.paymentReference,
    processedOn,
    payOn,
    statusLabel,
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();

  return searchable.includes(query);
}

export function matchesDuesStatusFilter(purchase, statusFilter, outstanding, today = toLocalDateKey()) {
  const numericOutstanding = Number(outstanding) || 0;
  const status = getDuesStatus(purchase, numericOutstanding, today);
  switch (statusFilter) {
    case "all":
      return true;
    case "unpaid":
      return numericOutstanding > 0;
    case "overdue":
      return status === "overdue";
    case "scheduled":
      return status === "scheduled";
    case "unscheduled":
      return status === "unscheduled";
    case "paid":
      return status === "paid";
    default:
      return true;
  }
}

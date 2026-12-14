import React, { useEffect, useRef, useState } from "react";
import { db, getSuppliers, addSupplier } from "../db";
import { loadPurchasesInRange } from "../utils/loadPurchases";
import { RANGE_PRESETS, getDateRange, matchPreset } from "../utils/dateRanges";
import { useBusinessConfig } from "../config";
import { importPurchasesCsv } from "../utils/importPurchasesCsv";
import { showToast } from "../utils/toast";
import { usePurchaseData } from "../hooks/usePurchaseData";
import { removeAndQueueSyncDoc } from "../utils/syncQueue";
import { getProductSources } from "../utils/productStock";
import { getPaymentHistoryTotal } from "../utils/paymentHistory";
import {
  formatScheduleDate,
  getDuesStatus,
  getDuesStatusLabel,
  getPurchasePayOnDate,
  getPurchaseProcessedOnDate,
  matchesDuesScopeFilters,
  matchesDuesStatusFilter,
  normalizeDateKey,
  schedulePurchasePaymentRecord,
  toLocalDateKey,
} from "../utils/purchaseSchedule";
import { jsPDF } from "jspdf";
import supplierSuggestionsData from "../components/purchases/suppliers?raw";

const LEGACY_SUPPLIER_SUGGESTIONS = JSON.parse(supplierSuggestionsData);
if (!Array.isArray(LEGACY_SUPPLIER_SUGGESTIONS)) {
  throw new Error("The purchase supplier suggestions must be a list.");
}

const CATEGORIES = [
  "Food & Ingredients",
  "Beverages",
  "Shop Merchandise",
  "Packaging",
  "Kitchen Supplies",
  "Equipment & Utensils",
  "Cleaning Supplies",
  "Utilities",
  "Rent",
  "Wages & Salaries",
  "Transport & Delivery",
  "Maintenance & Repairs",
  "Other",
];
const SOURCES = [
  "restaurant",
  "chomazone",
  "butchery",
  "shop",
  "grocery",
  "kitchen",
  "freezer",
  "others",
];
const PURCHASE_UNITS = [
  "Pcs", "Pkts", "Kgs", "Ltrs", "Prts", "Bundles", "Sacks", "Tins", "Cups",
  "2kgs", "Bottles", "Tablets", "20ltrs", "10ltrs", "5ltrs", "2ltrs", "1ltr",
  "0.5ltr", "500mls", "450mls", "250mls", "100mls", "50kgs", "25kgs",
  "10kgs", "5kgs", "1kg", "500gms", "450gms", "250gms", "100gms", "1pc",
  "1Sack", "1Bale", "1Pkt", "1Box", "1Bottle",
];
const PURCHASE_LOCATIONS = [
  "Kitchen", "Dispenser", "Shop", "Grocery", "Deep freezer", "Restaurant",
  "Chomazone", "Butchery",
];
const uniqueNames = (names) => {
  const byName = new Map();
  names.forEach((value) => {
    const name = String(value || "").trim();
    if (name && !byName.has(name.toLowerCase())) byName.set(name.toLowerCase(), name);
  });
  return [...byName.values()].sort((a, b) => a.localeCompare(b));
};
const PAYMENT_CHANNELS = {
  Mpesa: ["Till", "Agent", "Personal"],
  Bank: ["KCB Bank", "Equity Bank", "Coop Bank"],
};

const NON_PAYMENT_STATUSES = ["production", "reverted", "counting"];
const PAYMENT_MODES = [
  ["Cash", "Cash"], ["Virtual", "Virtual"], ["Credit", "Credit"], ["Mpesa", "M-Pesa Payment"],
  ["Bank", "Bank Transfer"], ["Stock Record", "Stock Record"], ["Loan", "Loan"], ["Fund Transfer", "Fund Transfer"],
];
const localToday = () => new Date().toLocaleDateString("en-CA");
// "INV", "RCT" or "" (typed by hand), same rule as index.html
const documentKind = ({ paymentStatus, modeOfPayment }) => {
  if (modeOfPayment === "Credit" || paymentStatus === "unpaid") return "INV";
  return paymentStatus === "paid" && modeOfPayment && !["Loan", "Stock Record", "Virtual"].includes(modeOfPayment) ? "RCT" : "";
};
// Rct/12/11/028 = kind / month / day / running number for that kind on that day.
const DOCUMENT_LABEL = { INV: "Inv", RCT: "Rct" };
const documentPrefix = (kind, date) => {
  const [, month, day] = date.split("-");
  return `${DOCUMENT_LABEL[kind]}/${month}/${day}/`;
};
// Highest number already used for this kind on this date (reads the day's saved purchases).
const lastDocumentSequence = async (kind, date) => {
  const prefix = documentPrefix(kind, date).toLowerCase();
  const result = await db.allDocs({
    include_docs: true,
    startkey: `purchase:${date}`,
    endkey: `purchase:${date}\uffff`,
  });
  return result.rows.reduce((max, row) => {
    const no = String(row.doc?.notes || "").trim().toLowerCase();
    const n = no.startsWith(prefix) ? parseInt(no.slice(prefix.length), 10) : 0;
    return Number.isFinite(n) && n > max ? n : max;
  }, 0);
};
// Returns an async (entry, date) => number. Lines of one save with the same kind and date share one number.
const makeDocumentNumberer = () => {
  const assigned = new Map();
  return async (entry, date) => {
    const kind = documentKind(entry);
    if (!kind) return entry.notes.trim(); // typed by hand
    const key = `${kind}:${date}`;
    if (!assigned.has(key)) {
      const next = (await lastDocumentSequence(kind, date)) + 1;
      assigned.set(key, `${documentPrefix(kind, date)}${String(next).padStart(3, "0")}`);
    }
    return assigned.get(key);
  };
};
const amountPaid = (entry, total) => {
  if (entry.paymentStatus !== "paid" || entry.modeOfPayment === "Credit") return 0;
  return entry.paidAmount === "" ? total : Math.min(total, Math.max(0, Number(entry.paidAmount) || 0));
};
const savedStatus = (status, paid, total) => (status === "paid" && paid < total ? "unpaid" : status);
const emptyForm = {
  entryType: "stock",
  item: "",
  category: "Food & Ingredients",
  supplierId: "",
  supplierName: "",
  source: "restaurant",
  location: "",
  productId: "",
  payee: "",
  quantity: 1,
  unitCost: "",
  units: "",
  modeOfPayment: "",
  paidAmount: "",
  remarks: "",
  paymentChannel: "",
  paymentReference: "",
  paymentStatus: "paid",
  purchaseDate: localToday(),
  scheduledPaymentDate: "",
  notes: ""
};

const getPurchasePaidAmount = (purchase) => {
  const total = Math.max(0, Number(purchase?.totalCost) || 0);
  if (Array.isArray(purchase?.paymentHistory) && purchase.paymentHistory.length > 0) {
    const paid = getPaymentHistoryTotal(purchase.paymentHistory);
    return Math.round(Math.min(total, Math.max(0, paid)) * 100) / 100;
  }
  if (Number.isFinite(Number(purchase?.paidAmount))) {
    return Math.round(Math.min(total, Math.max(0, Number(purchase.paidAmount))) * 100) / 100;
  }
  const mode = String(purchase?.modeOfPayment || "").trim().toLowerCase();
  const status = String(purchase?.paymentStatus || "").trim().toLowerCase();
  if (["credit", "loan", "unpaid"].includes(mode) || ["credit", "unpaid"].includes(status)) {
    return 0;
  }
  return total;
};

const getPurchaseOutstanding = (purchase) =>
  NON_PAYMENT_STATUSES.includes(purchase?.paymentStatus) ? 0 : Math.round(Math.max(0, (Number(purchase?.totalCost) || 0) - getPurchasePaidAmount(purchase)) * 100) / 100;

const getPurchaseUnitCost = (purchase) => {
  if (purchase?.unitCost !== null && purchase?.unitCost !== "" &&
    Number.isFinite(Number(purchase?.unitCost))) {
    return Number(purchase.unitCost);
  }
  const quantity = Number(purchase?.quantity);
  return quantity > 0 ? (Number(purchase?.totalCost) || 0) / quantity : 0;
};

const parseUnitCostExpression = (expression) => {
  const normalized = expression
    .trim()
    .replace(/[×]/g, "*")
    .replace(/[÷]/g, "/")
    .replace(/[−]/g, "-");
  const parts = normalized.match(/(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?|[+*/-]/gi);
  if (
    !parts ||
    parts.join("") !== normalized.replace(/\s/g, "") ||
    parts.length % 2 === 0
  ) {
    return null;
  }
  let sum = 0;
  let term = Number(parts[0]);
  for (let index = 1; index < parts.length; index += 2) {
    const operator = parts[index];
    const number = Number(parts[index + 1]);
    if (!Number.isFinite(number)) return null;
    if (operator === "*") term *= number;
    else if (operator === "/") term /= number;
    else if (operator === "+" || operator === "-") {
      sum += term;
      term = operator === "-" ? -number : number;
    } else {
      return null;
    }
  }
  const result = sum + term;
  return Number.isFinite(result) && result >= 0 ? result : null;
};

const getLatestPurchasePayment = (purchase) => {
  const history = Array.isArray(purchase?.paymentHistory) ? purchase.paymentHistory : [];
  return history.reduce((latest, payment) => {
    if (!payment || typeof payment !== "object") return latest;
    const paymentTime = Date.parse(payment.date || "");
    const latestTime = Date.parse(latest?.date || "");
    if (!latest || (Number.isFinite(paymentTime) && (!Number.isFinite(latestTime) || paymentTime >= latestTime))) {
      return payment;
    }
    return latest;
  }, null);
};

const escapeCssString = (value) =>
  String(value ?? "")
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\r?\n/g, " ");

const formatPrintTimestamp = () =>
  new Date().toLocaleString([], { dateStyle: "short", timeStyle: "short" });

export default function Purchase() {
  const { products, addStockToProduct } = usePurchaseData();
  const { config } = useBusinessConfig();
  const businessName = String(config?.businessName || "").trim() || "Hotel HMS";
  const purchaseLoadId = useRef(0);
  // Core state
  const [form, setForm] = useState(emptyForm);
  const [showPurchaseModal, setShowPurchaseModal] = useState(false);
  const [activePurchaseTab, setActivePurchaseTab] = useState("expenses");
  const [purchaseHistory, setPurchaseHistory] = useState([]);
  const [expenses, setExpenses] = useState([]);
  const [showExpenseModal, setShowExpenseModal] = useState(false);
  const [editingExpense, setEditingExpense] = useState(null);
  const [expenseForm, setExpenseForm] = useState({ date: localToday(), amount: "", expenseType: "", paymentCategory: "M-Pesa", paymentSource: "", payee: "", details: "", remarks: "" });
  const [expenseFilters, setExpenseFilters] = useState({ from: getDateRange("today").from, to: getDateRange("today").to, expenseType: "all", paymentCategory: "all", paymentSource: "all", payee: "all", search: "" });
  const [suppliers, setSuppliers] = useState([]);
  const [showSupplierModal, setShowSupplierModal] = useState(false);
  const [supplierForm, setSupplierForm] = useState({ name: "", phone: "", email: "", contactPerson: "", krapin: "", address: "", idNumber: "" });
  const [duesQuery, setDuesQuery] = useState("");
  const [duesSupplierFilter, setDuesSupplierFilter] = useState("all");
  const [duesStatusFilter, setDuesStatusFilter] = useState("unpaid");
  const [duesProcessedOnFilter, setDuesProcessedOnFilter] = useState("");
  const [duesPayOnFilter, setDuesPayOnFilter] = useState("");
  const [selectedDuesIds, setSelectedDuesIds] = useState([]);
  const [duesGroupBy, setDuesGroupBy] = useState("item"); // "item" | "supplier"
  const [paymentGroup, setPaymentGroup] = useState(null);
  const [scheduleTargetPurchases, setScheduleTargetPurchases] = useState(null);
  const [schedulePayOn, setSchedulePayOn] = useState("");
  const [isSavingSchedule, setIsSavingSchedule] = useState(false);
  const [paymentPurchase, setPaymentPurchase] = useState(null);
  const [paymentForm, setPaymentForm] = useState({ amount: "", method: "Mpesa", reference: "", date: localToday() });
  const [printPurchase, setPrintPurchase] = useState(null);
  const [printTimestamp, setPrintTimestamp] = useState("");
  const [dateFrom, setDateFrom] = useState(() => getDateRange("today").from);
  const [dateTo, setDateTo] = useState(() => getDateRange("today").to);
  const DEFAULT_HISTORY_FILTERS = {
    search: "",
    supplier: "all",
    invoice: "",
    department: "all",
    recordType: "all",
    paymentMode: "all",
    paymentStatus: "all",
    groupBy: "none",
    sortBy: "newest",
  };
  const [historyFilters, setHistoryFilters] = useState(DEFAULT_HISTORY_FILTERS);
  // Bulk purchase state
  const [batchItems, setBatchItems] = useState([]);
  const [batchError, setBatchError] = useState("");
  const [showUnitCostCalculator, setShowUnitCostCalculator] = useState(false);
  const [unitCostExpression, setUnitCostExpression] = useState("");
  // Duplicated state declarations removed

  useEffect(() => {
    loadPurchases(dateFrom, dateTo);
  }, [dateFrom, dateTo]);

  useEffect(() => {
    loadSuppliersData();
  }, []);

  useEffect(() => {
    if (!printPurchase) return undefined;
    const previousTitle = document.title;
    document.title = businessName;
    setPrintTimestamp(formatPrintTimestamp());
    document.body.classList.add("purchase-printing");
    const printTimer = window.setTimeout(() => window.print(), 100);
    const clearPrint = () => {
      document.body.classList.remove("purchase-printing");
      document.title = previousTitle;
      setPrintPurchase(null);
    };
    window.addEventListener("afterprint", clearPrint);
    return () => {
      window.clearTimeout(printTimer);
      window.removeEventListener("afterprint", clearPrint);
      document.body.classList.remove("purchase-printing");
      document.title = previousTitle;
    };
  }, [printPurchase, businessName]);

  const loadPurchases = async (startKey = dateFrom, endKey = dateTo) => {
    const requestId = ++purchaseLoadId.current;
    if (startKey && endKey && startKey > endKey) {
      setPurchaseHistory([]);
      return;
    }
    const isInRange = (purchase) => {
      const timestamp = Date.parse(purchase?.date || "");
      if (!Number.isFinite(timestamp)) return false;
      const day = new Date(timestamp).toISOString().slice(0, 10);
      return (!startKey || day >= startKey) && (!endKey || day <= endKey);
    };
    try {
      const purchases = (await loadPurchasesInRange(db, startKey, endKey)).filter(isInRange);
      if (requestId === purchaseLoadId.current) {
        setPurchaseHistory(purchases);
      }
    } catch (error) {
      console.error("Failed to load purchases for the selected date range:", error);
      if (requestId === purchaseLoadId.current) setPurchaseHistory([]);
      showToast("Could not load purchases for the selected date range.");
    }
  };

  const loadSuppliersData = async () => {
    const list = await getSuppliers();
    setSuppliers(list);
  };

  const loadExpenses = async () => {
    try {
      const result = await db.allDocs({ startkey: "expense:", endkey: "expense:\uffff", include_docs: true });
      setExpenses(result.rows.map((row) => row.doc).filter((doc) => doc && doc.type === "expense"));
    } catch (error) {
      console.error("Failed to load expenses", error);
      showToast("Could not load expenses.");
    }
  };

  useEffect(() => { loadExpenses(); }, []);

  const PAYMENT_SOURCE_OPTIONS = {
    "M-Pesa": ["M-Pesa Till", "M-Pesa Agent", "Director's Personal M-Pesa"],
    Cash: ["Cash Collection", "Cash Float", "Director's Personal Cash"],
    Bank: ["KCB Bank", "Equity Bank", "Co-operative Bank", "Other Bank"],
    Card: ["Card Terminal"],
    Other: ["Other Source"],
  };
  const expenseTypes = uniqueNames(expenses.map((item) => item.expenseType));
  const expensePayees = uniqueNames(expenses.map((item) => item.payee));
  const expenseSources = uniqueNames(expenses.map((item) => item.paymentSource));
  const filteredExpenses = expenses.filter((item) => {
    const day = String(item.date || "").slice(0, 10);
    const f = expenseFilters;
    if (f.from && day < f.from) return false;
    if (f.to && day > f.to) return false;
    if (f.expenseType !== "all" && item.expenseType !== f.expenseType) return false;
    if (f.paymentCategory !== "all" && item.paymentCategory !== f.paymentCategory) return false;
    if (f.paymentSource !== "all" && item.paymentSource !== f.paymentSource) return false;
    if (f.payee !== "all" && item.payee !== f.payee) return false;
    const query = f.search.trim().toLowerCase();
    return !query || [item.expenseType, item.payee, item.details, item.remarks, item.paymentSource, item.paymentCategory].some((v) => String(v || "").toLowerCase().includes(query));
  }).sort((a, b) => String(b.date).localeCompare(String(a.date)));
  const expenseTotal = filteredExpenses.reduce((sum, item) => sum + (Number(item.amount) || 0), 0);
  const expenseTypeTotals = filteredExpenses.reduce((acc, item) => { const key = item.expenseType || "Unspecified"; acc[key] = (acc[key] || 0) + (Number(item.amount) || 0); return acc; }, {});
  const biggestExpenseType = Object.entries(expenseTypeTotals).sort((a, b) => b[1] - a[1])[0];
  const expenseSourceTotals = filteredExpenses.reduce((acc, item) => { const key = item.paymentSource || "Unspecified"; acc[key] = (acc[key] || 0) + (Number(item.amount) || 0); return acc; }, {});

  const openExpenseForm = (expense = null) => {
    setEditingExpense(expense);
    setExpenseForm(expense ? { date: String(expense.date || "").slice(0, 10), amount: String(expense.amount ?? ""), expenseType: expense.expenseType || "", paymentCategory: expense.paymentCategory || "M-Pesa", paymentSource: expense.paymentSource || "", payee: expense.payee || "", details: expense.details || "", remarks: expense.remarks || "" } : { date: localToday(), amount: "", expenseType: "", paymentCategory: "M-Pesa", paymentSource: "", payee: "", details: "", remarks: "" });
    setShowExpenseModal(true);
  };
  const saveExpense = async (event) => {
    event?.preventDefault();
    const amount = Number(expenseForm.amount);
    if (!expenseForm.date) return alert("Select the expense date.");
    if (!expenseForm.expenseType.trim()) return alert("Enter the expense type.");
    if (!Number.isFinite(amount) || amount <= 0) return alert("Enter an amount greater than zero.");
    if (!expenseForm.paymentCategory) return alert("Select a payment category.");
    if (!expenseForm.paymentSource.trim()) return alert("Select or enter the payment source.");
    if (!expenseForm.payee.trim()) return alert("Enter whom the payment was made to.");
    const timestamp = new Date(`${expenseForm.date}T12:00:00`).toISOString();
    const record = {
      ...(editingExpense || {}),
      _id: editingExpense?._id || `expense:${expenseForm.date}:${Date.now()}:${Math.floor(Math.random() * 1000)}`,
      type: "expense", entryType: "expense", date: timestamp, amount: Number(amount.toFixed(2)), totalCost: Number(amount.toFixed(2)),
      expenseType: expenseForm.expenseType.trim(), category: expenseForm.expenseType.trim(),
      paymentCategory: expenseForm.paymentCategory, paymentSource: expenseForm.paymentSource.trim(),
      payee: expenseForm.payee.trim(), details: expenseForm.details.trim(), remarks: expenseForm.remarks.trim(),
    };
    try {
      await db.put(record);
      setShowExpenseModal(false); setEditingExpense(null);
      await loadExpenses();
      window.dispatchEvent(new CustomEvent("bosco:db-changed", { detail: { types: ["expense"] } }));
      showToast(editingExpense ? "Expense updated" : "Expense saved");
    } catch (error) { console.error("Failed to save expense", error); alert(error.message || "Could not save expense."); }
  };
  const deleteExpense = async (expense) => {
    if (!window.confirm(`Delete expense “${expense.expenseType}” paid to “${expense.payee}”?`)) return;
    try {
      await removeAndQueueSyncDoc(db, expense);
      await loadExpenses();
      window.dispatchEvent(new CustomEvent("bosco:db-changed", { detail: { types: ["expense"] } }));
      showToast("Expense deleted");
    } catch (error) { console.error("Failed to delete expense", error); alert(error.message || "Could not delete expense."); }
  };
  const exportExpensesCsv = () => {
    const rows = [["Date", "Expense type", "Whom paid", "Details", "Payment category", "Payment source", "Amount", "Remarks"], ...filteredExpenses.map((e) => [String(e.date || "").slice(0, 10), e.expenseType, e.payee, e.details, e.paymentCategory, e.paymentSource, e.amount, e.remarks])];
    const csv = rows.map((row) => row.map((v) => `"${String(v ?? "").replace(/"/g, '""')}"`).join(",")).join("\r\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a"); a.href = url; a.download = `expenses-${expenseFilters.from}-to-${expenseFilters.to}.csv`; a.click(); URL.revokeObjectURL(url);
  };
  const exportExpensesPdf = () => {
    const pdf = new jsPDF({ orientation: "landscape" });
    pdf.setFontSize(16); pdf.text("Expense Report", 14, 16);
    pdf.setFontSize(9); pdf.text(`Period: ${expenseFilters.from || "All"} to ${expenseFilters.to || "All"}`, 14, 23);
    let y = 32; const cols = ["Date", "Type", "Payee", "Details", "Category", "Source", "Amount", "Remarks"];
    pdf.setFont(undefined, "bold"); pdf.text(cols, [14, 39, 66, 96, 139, 174, 218, 244], y);
    y += 7; pdf.setFont(undefined, "normal");
    filteredExpenses.forEach((e) => {
      if (y > 185) { pdf.addPage(); y = 18; } const vals = [String(e.date || "").slice(0, 10), e.expenseType || "", e.payee || "", e.details || "", e.paymentCategory || "", e.paymentSource || "", `KSh ${Number(e.amount || 0).toLocaleString()}`, e.remarks || ""];
      pdf.text(vals.map((v, i) => pdf.splitTextToSize(String(v), [23, 24, 27, 40, 32, 40, 24, 38][i])[0]), [14, 39, 66, 96, 139, 174, 218, 244], y); y += 7;
    });
    y += 4; pdf.setFont(undefined, "bold"); pdf.text(`Total: KSh ${expenseTotal.toLocaleString()}`, 244, Math.min(y, 195), { align: "right" });
    pdf.save(`expenses-${expenseFilters.from}-to-${expenseFilters.to}.pdf`);
  };

  const handleImportCsv = async (event) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    const result = await importPurchasesCsv(await file.text(), {
      products,
      suppliers,
      existing: purchaseHistory,        // your loaded purchases array
      persist: persistPurchase,
      addStock: false,            // true = also add the quantities to stock
    });
    await loadPurchases(dateFrom, dateTo);
    alert(`Imported ${result.saved}, skipped ${result.skipped.length}, errors ${result.errors.length}` +
      result.errors.slice(0, 5).map((e) => `\nLine ${e.line ?? "?"}: ${e.message}`).join(""));
  };

  const handleChange = (field, value) => {
    if (field === "item") {
      const matchingProducts = products.filter(
        (product) => String(product.name || "").trim().toLowerCase() === value.trim().toLowerCase()
      );
      const product = matchingProducts.find(
        (candidate) => String(candidate.unit || "").trim().toLowerCase() === form.units.trim().toLowerCase()
      ) || matchingProducts[0];
      setForm((prev) => {
        const matched = prev.entryType === "expense" ? undefined : product; // expenses never link to a product
        return {
          ...prev,
          item: value,
          productId: matched?._id || "",
          source: matched
            ? getProductSources(matched).includes(prev.source)
              ? prev.source
              : getProductSources(matched)[0] || prev.source
            : prev.source,
          units: matched?.unit || prev.units,
        };
      });
      return;
    }
    if (field === "supplierName") {
      const matchingSupplier = suppliers.find(
        (supplier) => String(supplier.name || "").trim().toLowerCase() === value.trim().toLowerCase()
      );
      setForm((prev) => ({
        ...prev,
        supplierName: value,
        supplierId: matchingSupplier?._id || "",
      }));
      return;
    }
    if (field === "supplierId") {
      const matchingSupplier = suppliers.find((supplier) => supplier._id === value);
      setForm((prev) => ({
        ...prev,
        supplierId: value,
        supplierName: matchingSupplier?.name || "",
      }));
      return;
    }
    if (field === "paymentStatus") {
      setForm((prev) => ({
        ...prev,
        paymentStatus: value,
        modeOfPayment: value === "unpaid"
          ? "Credit"
          : value === "paid" && prev.modeOfPayment === "Credit" ? "" : prev.modeOfPayment,
        paymentChannel: value === "unpaid" ? "" : prev.paymentChannel,
        paidAmount: "",
      }));
      return;
    }
    if (field === "modeOfPayment") {
      setForm((prev) => ({
        ...prev,
        modeOfPayment: value,
        paymentChannel: "",
        paymentStatus: value === "Virtual" ? "paid"
          : value === "Credit" ? "unpaid"
            : prev.paymentStatus === "unpaid" ? "paid" : prev.paymentStatus,
      }));
      return;
    }
    if (field === "category" && value === "Wages & Salaries") {
      setForm((prev) => ({
        ...prev,
        category: value,
        entryType: "expense",
      }));
      return;
    }
    if (field === "entryType") {
      setForm((prev) => ({
        ...prev,
        entryType: value,
        category:
          value === "stock" && prev.category === "Wages & Salaries"
            ? "Food & Ingredients"
            : value === "expense" && prev.category === "Food & Ingredients"
              ? "Other"
              : prev.category,
      }));
      return;
    }
    setForm((prev) => ({ ...prev, [field]: value }));
  };

  const openUnitCostCalculator = () => {
    setUnitCostExpression(form.unitCost);
    setShowUnitCostCalculator(true);
  };

  const handleUnitCostCalculatorKey = (key) => {
    if (key === "Cancel") {
      setShowUnitCostCalculator(false);
      return;
    }
    if (key === "Use") {
      const result = parseUnitCostExpression(unitCostExpression);
      if (result !== null) {
        handleChange("unitCost", String(result));
        setShowUnitCostCalculator(false);
      }
      return;
    }
    if (key === "=") {
      const result = parseUnitCostExpression(unitCostExpression);
      if (result !== null) setUnitCostExpression(String(result));
      return;
    }
    if (key === "C") {
      setUnitCostExpression("");
      return;
    }
    if (key === "⌫") {
      setUnitCostExpression((expression) => expression.slice(0, -1));
      return;
    }
    setUnitCostExpression((expression) => expression + key);
  };

  const persistPurchase = async (record) => {
    const result = await db.put(record);
    if (record.entryType !== "stock") return;

    try {
      await addStockToProduct(record.productId, record.quantity, record.source);
    } catch (error) {
      try {
        await db.put({
          ...record,
          _rev: result.rev,
          stockAdded: false,
          stockError: error.message,
        });
      } catch (saveError) {
        console.error("Could not record failed stock update", saveError);
      }
      const saveError = new Error(`Purchase was saved, but stock was not updated: ${error.message}`);
      saveError.purchaseSaved = true;
      throw saveError;
    }
    try {
      await db.put({ ...record, _rev: result.rev, stockAdded: true });
    } catch (error) {
      console.error("Stock was updated but purchase status could not be saved", error);
      const saveError = new Error("Stock was updated, but the purchase status could not be saved. Check the product stock before retrying.");
      saveError.purchaseSaved = true;
      throw saveError;
    }
  };

  const savePurchaseRecord = async () => {
    if (!form.item.trim()) return alert("Please enter the item name purchased.");
    if (!form.purchaseDate) return alert("Select a purchase date.");
    const quantity = Number(form.quantity);
    const unitCost = Number(form.unitCost);
    const totalCost = Number((quantity * unitCost).toFixed(2));
    const units = form.units;
    const productObj = products.find((product) => product._id === form.productId);

    if (!Number.isFinite(quantity) || quantity <= 0) {
      return alert("Quantity must be greater than 0.");
    }

    if (!Number.isFinite(unitCost) || unitCost < 0 || !Number.isFinite(totalCost)) {
      return alert("Unit cost must be 0 or greater.");
    }
    if (
      PAYMENT_CHANNELS[form.modeOfPayment] &&
      !form.paymentChannel
    ) {
      return alert("Choose the payment channel.");
    }
    if (form.entryType === "stock" && !productObj) {
      return alert("Select the inventory product that should receive this stock.");
    }
    if (
      form.entryType === "stock" &&
      !getProductSources(productObj).includes(form.source)
    ) {
      return alert("Select a source assigned to this inventory product.");
    }
    if (form.category === "Wages & Salaries" && !form.payee.trim()) {
      return alert("Enter the employee or payee for this wage expense.");
    }

    const supplierObj = suppliers.find(s => s._id === form.supplierId);
    const purchaseTimestamp = new Date(`${form.purchaseDate}T12:00:00`).toISOString();
    const initialPaidAmount = amountPaid(form, totalCost);
    const documentNo = await makeDocumentNumberer()(form, form.purchaseDate);
    const record = {
      _id: `purchase:${form.purchaseDate}:${Date.now()}:${Math.floor(Math.random() * 1000)}`,
      type: "purchase",
      entryType: form.entryType,
      item: form.item.trim(),
      category: form.category,
      source: (form.source || "others").trim().toLowerCase(),
      productId: productObj?._id || null,
      productName: productObj?.name || null,
      payee: form.payee.trim(),
      stockAdded: false,
      supplierId: form.supplierId || null,
      supplierName: supplierObj?.name || form.supplierName.trim() || "Unspecified Supplier",
      supplierPin: supplierObj ? supplierObj.krapin : null,
      quantity,
      units,
      location: form.location,
      unitCost,
      modeOfPayment: form.paymentStatus === "unpaid" ? "Credit" : form.modeOfPayment,
      paymentChannel: form.paymentStatus === "unpaid" ? "" : form.paymentChannel,
      paymentReference: form.paymentStatus === "paid" ? form.paymentReference : "",
      totalCost,
      notes: documentNo,
      remarks: form.remarks.trim(),
      date: purchaseTimestamp,
      paymentStatus: savedStatus(form.paymentStatus, initialPaidAmount, totalCost),
      paidAmount: initialPaidAmount,
      paymentHistory: initialPaidAmount
        ? [{
          amount: initialPaidAmount,
          method: form.modeOfPayment,
          channel: form.paymentChannel,
          reference: form.paymentReference,
          date: purchaseTimestamp,
        }]
        : [],
      paymentDate: initialPaidAmount ? purchaseTimestamp : null,
      scheduledPaymentDate: form.paymentStatus === "unpaid" ? form.scheduledPaymentDate || null : null,
    };

    try {
      await persistPurchase(record);
      setForm(emptyForm);
      setShowPurchaseModal(false);
      await loadPurchases(dateFrom, dateTo);
      showToast(form.entryType === "stock" ? "Purchase saved and stock updated" : "Expense saved");
    } catch (e) {
      console.error("Failed to save purchase", e);
      if (e.purchaseSaved) {
        setForm(emptyForm);
        setShowPurchaseModal(false);
        await loadPurchases(dateFrom, dateTo);
      }
      alert(e.message || "Failed to save purchase.");
    }
  };

  const addSupplierRecord = async (event) => {
    event?.preventDefault();
    if (!supplierForm.name.trim()) return alert("Supplier Name is required.");
    if (suppliers.some((supplier) =>
      supplier.name.trim().toLowerCase() === supplierForm.name.trim().toLowerCase()
    )) {
      return alert("A supplier with this name already exists.");
    }
    try {
      const newSupplier = await addSupplier(supplierForm);
      await loadSuppliersData();
      setForm((prev) => ({
        ...prev,
        supplierId: newSupplier._id,
        supplierName: newSupplier.name,
      }));
      setSupplierForm({ name: "", phone: "", email: "", contactPerson: "", krapin: "", address: "", idNumber: "" });
      setShowSupplierModal(false);
    } catch (e) {
      alert("Failed to add supplier: " + e.message);
    }
  };

  const handleAddToBatch = () => {
    if (!form.item.trim()) return alert("Please enter the item name purchased.");
    if (!form.purchaseDate) return alert("Select a purchase date.");
    const quantity = Number(form.quantity);
    const unitCost = Number(form.unitCost);
    const totalCost = Number((quantity * unitCost).toFixed(2));
    const productObj = products.find((product) => product._id === form.productId);

    if (!Number.isFinite(quantity) || quantity <= 0) {
      return alert("Quantity must be greater than 0.");
    }
    if (!Number.isFinite(unitCost) || unitCost < 0 || !Number.isFinite(totalCost)) {
      return alert("Unit cost must be 0 or greater.");
    }
    if (
      PAYMENT_CHANNELS[form.modeOfPayment] &&
      !form.paymentChannel
    ) {
      return alert("Choose the payment channel.");
    }
    if (form.entryType === "stock" && !productObj) {
      return alert("Select the inventory product that should receive this stock.");
    }
    if (
      form.entryType === "stock" &&
      !getProductSources(productObj).includes(form.source)
    ) {
      return alert("Select a source assigned to this inventory product.");
    }
    if (form.category === "Wages & Salaries" && !form.payee.trim()) {
      return alert("Enter the employee or payee for this wage expense.");
    }

    const supplierObj = suppliers.find(s => s._id === form.supplierId);

    const itemToAdd = {
      _tempId: `batch-item-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      entryType: form.entryType,
      item: form.item.trim(),
      category: form.category,
      source: (form.source || "others").trim().toLowerCase(),
      productId: productObj?._id || null,
      productName: productObj?.name || null,
      payee: form.payee.trim(),
      supplierId: form.supplierId || null,
      supplierName: supplierObj?.name || form.supplierName.trim() || "Unspecified Supplier",
      supplierPin: supplierObj ? supplierObj.krapin : null,
      quantity,
      unitCost,
      units: form.units,
      location: form.location,
      modeOfPayment: form.modeOfPayment,
      paymentChannel: form.paymentChannel,
      paymentReference: form.paymentReference,
      paymentStatus: form.paymentStatus,
      scheduledPaymentDate: form.paymentStatus === "unpaid" ? form.scheduledPaymentDate || null : null,
      totalCost,
      notes: form.notes,
      remarks: form.remarks.trim(),
      paidAmount: form.paidAmount,
      purchaseDate: form.purchaseDate,
    };

    setBatchItems(prev => [...prev, itemToAdd]);
    // Keep supplier and payment details to make logging multiple items from the same supplier effortless
    setForm(prev => ({
      ...emptyForm,
      supplierId: prev.supplierId,
      supplierName: prev.supplierName,
      modeOfPayment: prev.modeOfPayment,
      paymentChannel: prev.paymentChannel,
      paymentReference: prev.paymentReference,
      paymentStatus: prev.paymentStatus,
      purchaseDate: prev.purchaseDate,
      scheduledPaymentDate: prev.scheduledPaymentDate,
      location: prev.location,
      notes: prev.notes,
      source: prev.source,
      entryType: prev.entryType,
      category: prev.category,
    }));
    showToast(`Added "${itemToAdd.item}" to invoice`);
    return itemToAdd;
  };

  const handleRemoveFromBatch = (tempId) => {
    setBatchItems(prev => prev.filter(it => it._tempId !== tempId));
  };

  const handleClearBatch = () => {
    if (batchItems.length === 0) return;
    if (window.confirm("Clear all items currently in this bulk batch?")) {
      setBatchItems([]);
      setBatchError("");
    }
  };

  const savePurchaseBatch = async (items = batchItems) => {
    if (items.length === 0) {
      alert("Please add at least one item to the bulk batch before saving.");
      return;
    }

    const batchId = `batch:${Date.now()}:${Math.floor(Math.random() * 1000)}`;
    const numberFor = makeDocumentNumberer();
    const numbers = [];
    for (const item of items) numbers.push(await numberFor(item, item.purchaseDate));
    const records = items.map((item, index) => ({
      _id: `purchase:${item.purchaseDate}:${Date.now()}:${index}`,
      type: "purchase",
      entryType: item.entryType,
      batchId,
      item: item.item,
      category: item.category,
      source: item.source,
      productId: item.productId,
      productName: item.productName,
      payee: item.payee,
      stockAdded: false,
      supplierId: item.supplierId,
      supplierName: item.supplierName,
      supplierPin: item.supplierPin,
      quantity: item.quantity,
      units: item.units,
      location: item.location,
      unitCost: item.unitCost,
      modeOfPayment: item.paymentStatus === "unpaid" ? "Credit" : item.modeOfPayment,
      paymentChannel: item.paymentStatus === "unpaid" ? "" : item.paymentChannel,
      paymentReference: item.paymentStatus === "paid" ? item.paymentReference : "",
      totalCost: item.totalCost,
      notes: numbers[index],
      remarks: item.remarks,
      date: new Date(`${item.purchaseDate}T12:00:00`).toISOString(),
      paymentStatus: savedStatus(item.paymentStatus, amountPaid(item, item.totalCost), item.totalCost),
      paidAmount: amountPaid(item, item.totalCost),
      paymentHistory: amountPaid(item, item.totalCost)
        ? [{
          amount: amountPaid(item, item.totalCost),
          method: item.modeOfPayment,
          channel: item.paymentChannel,
          reference: item.paymentReference,
          date: new Date(`${item.purchaseDate}T12:00:00`).toISOString(),
        }]
        : [],
      paymentDate: amountPaid(item, item.totalCost)
        ? new Date(`${item.purchaseDate}T12:00:00`).toISOString()
        : null,
      scheduledPaymentDate: item.scheduledPaymentDate || null,
    }));

    try {
      for (let index = 0; index < records.length; index += 1) {
        try {
          await persistPurchase(records[index]);
        } catch (error) {
          const attemptedCount = index + (error.purchaseSaved ? 1 : 0);
          setBatchItems((items) => items.slice(attemptedCount));
          await loadPurchases(dateFrom, dateTo);
          throw error;
        }
      }
      setBatchItems([]);
      setForm(emptyForm);
      setShowPurchaseModal(false);
      await loadPurchases(dateFrom, dateTo);
      showToast(`Saved batch with ${records.length} items; stock purchases were updated.`);
    } catch (e) {
      console.error("Failed to save bulk batch", e);
      alert("Batch save stopped. Some earlier items may already be saved. " + e.message);
    }
  };

  const handleDelete = async (purchase) => {
    if (!window.confirm(`Delete purchase "${purchase.item}"?`)) return;
    try {
      await deletePurchaseRecord(purchase);
      await loadPurchases(dateFrom, dateTo);
      window.dispatchEvent(new CustomEvent("bosco:db-changed", {
        detail: { types: ["purchase", "product"] },
      }));
      showToast("Purchase deleted");
    } catch (e) {
      console.error("Failed to delete purchase", e);
      alert(e.message || "Failed to delete purchase.");
    }
  };

  const deletePurchaseRecord = async (purchase) => {
    if (purchase.entryType === "stock" && purchase.stockAdded && purchase.productId) {
      const quantity = Number(purchase.quantity) || 0;
      await addStockToProduct(purchase.productId, -quantity, purchase.source);
      try {
        await removeAndQueueSyncDoc(db, purchase);
      } catch (error) {
        try {
          await addStockToProduct(purchase.productId, quantity, purchase.source);
        } catch (rollbackError) {
          console.error("Failed to restore stock after purchase deletion failed", rollbackError);
        }
        throw error;
      }
      return;
    }
    await removeAndQueueSyncDoc(db, purchase);
  };

  const departmentOptions = [...new Set([
    ...SOURCES,
    ...products.flatMap(getProductSources),
    ...purchaseHistory.map((purchase) => purchase.source),
  ].map((source) => (source || "").toString().trim().toLowerCase() || "others"))]
    .sort((a, b) => {
      const ai = SOURCES.indexOf(a);
      const bi = SOURCES.indexOf(b);
      if (ai === -1 && bi === -1) return a.localeCompare(b);
      if (ai === -1) return 1;
      if (bi === -1) return -1;
      return ai - bi;
    });

  const purchaseItemSuggestions = uniqueNames([
    ...products.map((product) => product.name),
    ...purchaseHistory.map((purchase) => purchase.item),
  ]);
  const stockItemSuggestions = uniqueNames(products.map((product) => product.name));
  const expenseSuggestions = uniqueNames(
    purchaseHistory.filter((purchase) => purchase.entryType === "expense").map((purchase) => purchase.item)
  );
  const purchaseSupplierSuggestions = uniqueNames([
    ...LEGACY_SUPPLIER_SUGGESTIONS,
    ...suppliers.map((supplier) => supplier.name),
    ...purchaseHistory.map((purchase) => purchase.supplierName),
  ]);
  const registeredSupplierIds = new Set(suppliers.map((supplier) => supplier._id));
  const supplierFilterOptions = [
    ...suppliers.map((supplier) => ({ value: supplier._id, label: supplier.name })),
    ...uniqueNames(purchaseHistory
      .filter((purchase) => !registeredSupplierIds.has(purchase.supplierId))
      .map((purchase) => purchase.supplierName))
      .map((name) => ({ value: `name:${name.toLowerCase()}`, label: name })),
  ];

  const getHistoryPaymentMode = (purchase) => {
    const latestPayment = getLatestPurchasePayment(purchase);
    return [
      latestPayment?.method || purchase.latestPaymentMethod || purchase.modeOfPayment,
      latestPayment?.channel || purchase.paymentChannel,
    ].filter(Boolean).join(" / ") || "Unspecified";
  };
  const getHistoryStatus = (purchase) => {
    const outstanding = getPurchaseOutstanding(purchase);
    if (outstanding === 0) return "paid";
    return getPurchasePaidAmount(purchase) > 0 ? "partial" : "unpaid";
  };
  const getHistoryRecordType = (purchase) => {
    if (purchase.entryType === "stock") return "stock";
    if (purchase.entryType === "expense") return "expense";
    return "legacy";
  };
  const getHistoryGroupLabel = (purchase) => {
    switch (historyFilters.groupBy) {
      case "supplier": return purchase.supplierName || "Unspecified Supplier";
      case "invoice": return purchase.notes || "No invoice number";
      case "department": return String(purchase.source || "Unassigned");
      case "recordType": return getHistoryRecordType(purchase);
      case "paymentMode": return getHistoryPaymentMode(purchase);
      case "paymentStatus": return getHistoryStatus(purchase);
      default: return "All purchases";
    }
  };

  const filteredPurchases = purchaseHistory.filter((purchase) => {
    const purchaseDate = Date.parse(purchase.date || "");
    const purchaseDay = Number.isFinite(purchaseDate)
      ? new Date(purchaseDate).toISOString().slice(0, 10)
      : "";
    const query = historyFilters.search.trim().toLowerCase();
    const invoice = historyFilters.invoice.trim().toLowerCase();
    const supplierName = String(purchase.supplierName || "Unspecified Supplier").trim().toLowerCase();
    const selectedSupplierName = historyFilters.supplier.startsWith("name:")
      ? historyFilters.supplier.slice(5)
      : suppliers.find((supplier) => supplier._id === historyFilters.supplier)?.name?.trim().toLowerCase();
    const searchable = [
      purchase.item,
      purchase.supplierName,
      purchase.notes,
      purchase.paymentReference,
      purchase.source,
      purchase.quantity,
      purchase.units,
      purchase.totalCost,
      getHistoryPaymentMode(purchase),
      getHistoryRecordType(purchase),
    ].join(" ").toLowerCase();

    return (
      (!dateFrom || (purchaseDay && purchaseDay >= dateFrom)) &&
      (!dateTo || (purchaseDay && purchaseDay <= dateTo)) &&
      (!query || searchable.includes(query)) &&
      (!invoice || String(purchase.notes || "").toLowerCase().includes(invoice)) &&
      (historyFilters.supplier === "all" || purchase.supplierId === historyFilters.supplier || supplierName === selectedSupplierName) &&
      (historyFilters.department === "all" || String(purchase.source || "others").trim().toLowerCase() === historyFilters.department) &&
      (historyFilters.recordType === "all" || getHistoryRecordType(purchase) === historyFilters.recordType) &&
      (historyFilters.paymentMode === "all" || getHistoryPaymentMode(purchase) === historyFilters.paymentMode) &&
      (historyFilters.paymentStatus === "all" || getHistoryStatus(purchase) === historyFilters.paymentStatus)
    );
  });

  const rangePreset = matchPreset(dateFrom, dateTo);
  const applyRangePreset = (value) => {
    if (value === "custom") return;
    const range = getDateRange(value);
    setDateFrom(range.from);
    setDateTo(range.to);
  };
  const renderRangePicker = () => (
    <label className="text-xs font-semibold text-slate-600">
      Quick range
      <select value={rangePreset} onChange={(e) => applyRangePreset(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 bg-white p-2 text-sm">
        {rangePreset === "custom" && <option value="custom">Custom range</option>}
        {RANGE_PRESETS.map((preset) => <option key={preset.value} value={preset.value}>{preset.label}</option>)}
      </select>
    </label>
  );

  const clearPurchaseFilters = () => {
    setHistoryFilters(DEFAULT_HISTORY_FILTERS);
    applyRangePreset("today");
  };

  const paymentModeOptions = [...new Set(purchaseHistory.map(getHistoryPaymentMode))]
    .sort((a, b) => a.localeCompare(b));

  const renderPurchaseFilters = ({ toolbarClass, gridClass, includeGroupingAndSort = false }) => (
    <div className={`${toolbarClass} grid gap-3 ${gridClass}`}>
      <label className="text-xs font-semibold text-slate-600">
        Search records
        <input
          type="search"
          value={historyFilters.search}
          onChange={(event) => setHistoryFilters((filters) => ({ ...filters, search: event.target.value }))}
          placeholder="Item, supplier, receipt, amount"
          className="mt-1 w-full rounded-lg border border-slate-300 p-2 text-sm"
        />
      </label>
      {renderRangePicker()}
      <label className="text-xs font-semibold text-slate-600">
        Purchase from
        <input
          type="date"
          value={dateFrom}
          onChange={(event) => setDateFrom(event.target.value)}
          className="mt-1 w-full rounded-lg border border-slate-300 p-2 text-sm"
        />
      </label>
      <label className="text-xs font-semibold text-slate-600">
        Purchase through
        <input
          type="date"
          value={dateTo}
          onChange={(event) => setDateTo(event.target.value)}
          className="mt-1 w-full rounded-lg border border-slate-300 p-2 text-sm"
        />
      </label>
      <label className="text-xs font-semibold text-slate-600">
        Supplier
        <select
          value={historyFilters.supplier}
          onChange={(event) => setHistoryFilters((filters) => ({ ...filters, supplier: event.target.value }))}
          className="mt-1 w-full rounded-lg border border-slate-300 bg-white p-2 text-sm"
        >
          <option value="all">All suppliers</option>
          {supplierFilterOptions.map((supplier) => (
            <option key={supplier.value} value={supplier.value}>{supplier.label}</option>
          ))}
        </select>
      </label>
      <label className="text-xs font-semibold text-slate-600">
        Receipt / invoice number
        <input
          type="search"
          value={historyFilters.invoice}
          onChange={(event) => setHistoryFilters((filters) => ({ ...filters, invoice: event.target.value }))}
          placeholder="Filter by receipt or invoice"
          className="mt-1 w-full rounded-lg border border-slate-300 p-2 text-sm"
        />
      </label>
      <label className="text-xs font-semibold text-slate-600">
        Department
        <select
          value={historyFilters.department}
          onChange={(event) => setHistoryFilters((filters) => ({ ...filters, department: event.target.value }))}
          className="mt-1 w-full rounded-lg border border-slate-300 bg-white p-2 text-sm"
        >
          <option value="all">All departments</option>
          {departmentOptions.map((source) => (
            <option key={source} value={source}>{source === "others" ? "Others / unassigned" : source}</option>
          ))}
        </select>
      </label>
      <label className="text-xs font-semibold text-slate-600">
        Record type
        <select
          value={historyFilters.recordType}
          onChange={(event) => setHistoryFilters((filters) => ({ ...filters, recordType: event.target.value }))}
          className="mt-1 w-full rounded-lg border border-slate-300 bg-white p-2 text-sm"
        >
          <option value="all">All record types</option>
          <option value="stock">Inventory purchase</option>
          <option value="expense">Expense</option>
          <option value="legacy">Legacy / unclassified</option>
        </select>
      </label>
      <label className="text-xs font-semibold text-slate-600">
        Payment method
        <select
          value={historyFilters.paymentMode}
          onChange={(event) => setHistoryFilters((filters) => ({ ...filters, paymentMode: event.target.value }))}
          className="mt-1 w-full rounded-lg border border-slate-300 bg-white p-2 text-sm"
        >
          <option value="all">All payment methods</option>
          {paymentModeOptions.map((mode) => (
            <option key={mode} value={mode}>{mode}</option>
          ))}
        </select>
      </label>
      <label className="text-xs font-semibold text-slate-600">
        Payment status
        <select
          value={historyFilters.paymentStatus}
          onChange={(event) => setHistoryFilters((filters) => ({ ...filters, paymentStatus: event.target.value }))}
          className="mt-1 w-full rounded-lg border border-slate-300 bg-white p-2 text-sm"
        >
          <option value="all">All statuses</option>
          <option value="paid">Paid</option>
          <option value="partial">Partially paid</option>
          <option value="unpaid">Unpaid</option>
        </select>
      </label>
      {includeGroupingAndSort && (
        <>
          <label className="text-xs font-semibold text-slate-600">
            Group by
            <select
              value={historyFilters.groupBy}
              onChange={(event) => setHistoryFilters((filters) => ({ ...filters, groupBy: event.target.value }))}
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white p-2 text-sm"
            >
              <option value="none">No grouping</option>
              <option value="supplier">Supplier</option>
              <option value="invoice">Receipt / invoice</option>
              <option value="department">Department</option>
              <option value="recordType">Record type</option>
              <option value="paymentMode">Payment method</option>
              <option value="paymentStatus">Payment status</option>
            </select>
          </label>
          <label className="text-xs font-semibold text-slate-600">
            Sort by
            <select
              value={historyFilters.sortBy}
              onChange={(event) => setHistoryFilters((filters) => ({ ...filters, sortBy: event.target.value }))}
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white p-2 text-sm"
            >
              <option value="newest">Newest purchase</option>
              <option value="oldest">Oldest purchase</option>
              <option value="amountHigh">Amount: high to low</option>
              <option value="amountLow">Amount: low to high</option>
            </select>
          </label>
        </>
      )}
      <div className="flex items-end">
        <button
          type="button"
          onClick={clearPurchaseFilters}
          className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50"
        >
          Clear filters
        </button>
      </div>
    </div>
  );

  const formatCurrency = (amount) =>
    Number(amount || 0).toLocaleString(undefined, {
      minimumFractionDigits: 0,
      maximumFractionDigits: 2
    });

  const sortedPurchases = [...filteredPurchases].sort((a, b) => {
    if (historyFilters.sortBy === "oldest") return new Date(a.date) - new Date(b.date);
    if (historyFilters.sortBy === "amountHigh") return (Number(b.totalCost) || 0) - (Number(a.totalCost) || 0);
    if (historyFilters.sortBy === "amountLow") return (Number(a.totalCost) || 0) - (Number(b.totalCost) || 0);
    return new Date(b.date) - new Date(a.date);
  });
  const groupedHistoryPurchases = (() => {
    const groups = new Map();
    sortedPurchases.forEach((purchase) => {
      const label = getHistoryGroupLabel(purchase);
      const key = label.trim().toLowerCase();
      if (!groups.has(key)) groups.set(key, { key, label, purchases: [] });
      groups.get(key).purchases.push(purchase);
    });
    return [...groups.values()].sort((a, b) => a.label.localeCompare(b.label));
  })();
  const purchaseHistoryExportOrder = groupedHistoryPurchases.flatMap((group) => group.purchases);

  const todayKey = toLocalDateKey();
  const selectedDuesSupplierName = duesSupplierFilter.startsWith("name:")
    ? duesSupplierFilter.slice(5)
    : suppliers.find((supplier) => supplier._id === duesSupplierFilter)?.name?.trim().toLowerCase();
  const duesScopePurchases = purchaseHistory.filter((purchase) =>
    matchesDuesScopeFilters(
      purchase,
      {
        query: duesQuery,
        supplierFilter: duesSupplierFilter,
        selectedSupplierName: selectedDuesSupplierName,
        processedOnFilter: duesProcessedOnFilter,
        payOnFilter: duesPayOnFilter,
      },
      getPurchaseOutstanding(purchase),
      todayKey
    )
  );
  const duesPurchases = duesScopePurchases
    .filter((purchase) =>
      matchesDuesStatusFilter(
        purchase,
        duesStatusFilter,
        getPurchaseOutstanding(purchase),
        todayKey
      )
    )
    .sort((a, b) => new Date(b.date) - new Date(a.date));
  const dueTotal = duesScopePurchases.reduce(
    (total, purchase) => total + getPurchaseOutstanding(purchase),
    0
  );
  const overdueDuesPurchases = duesScopePurchases.filter(
    (purchase) =>
      getDuesStatus(purchase, getPurchaseOutstanding(purchase), todayKey) === "overdue"
  );
  const overdueTotal = overdueDuesPurchases.reduce(
    (total, purchase) => total + getPurchaseOutstanding(purchase),
    0
  );
  const paidTotal = duesScopePurchases.reduce(
    (total, purchase) => total + getPurchasePaidAmount(purchase),
    0
  );
  const selectableDuesPurchases = duesPurchases.filter(
    (purchase) => getPurchaseOutstanding(purchase) > 0
  );
  const selectedDuesIdSet = new Set(selectedDuesIds);
  const selectedDuesPurchases = selectableDuesPurchases.filter((purchase) =>
    selectedDuesIdSet.has(purchase._id)
  );
  const allSelectableDuesSelected =
    selectableDuesPurchases.length > 0 &&
    selectedDuesPurchases.length === selectableDuesPurchases.length;
  // One row per supplier, built only from the purchases currently in view (after every filter).
  const duesSupplierGroups = duesGroupBy !== "supplier" ? [] : (() => {
    const map = new Map();
    duesPurchases.forEach((p) => {
      const name = (p.supplierName || "Unspecified Supplier").trim();
      const key = p.supplierId || `name:${name.toLowerCase()}`;
      if (!map.has(key)) map.set(key, { key, supplierName: name, purchases: [] });
      map.get(key).purchases.push(p);
    });
    const sum = (list, fn) => Number(list.reduce((t, p) => t + fn(p), 0).toFixed(2));
    return [...map.values()]
      .map((g) => {
        const purchases = g.purchases.slice().sort((a, b) => new Date(a.date) - new Date(b.date)); // oldest first
        const due = purchases.filter((p) => getPurchaseOutstanding(p) > 0);
        const payOns = [...new Set(due.map((p) => getPurchasePayOnDate(p) || ""))];
        const statuses = due.map((p) => getDuesStatus(p, getPurchaseOutstanding(p), todayKey));
        return {
          ...g,
          purchases,
          due,
          total: sum(purchases, (p) => Number(p.totalCost) || 0),
          paid: sum(purchases, getPurchasePaidAmount),
          outstanding: sum(purchases, getPurchaseOutstanding),
          payOn: payOns.length === 1 ? payOns[0] : "",
          mixedPayOn: payOns.length > 1,
          status: !due.length ? "paid" : statuses.includes("overdue") ? "overdue" : statuses.every((x) => x === "scheduled") ? "scheduled" : "unpaid",
          latestPayment: purchases.map(getLatestPurchasePayment).filter(Boolean).sort((a, b) => new Date(b.date) - new Date(a.date))[0],
        };
      })
      .sort((a, b) => b.outstanding - a.outstanding || a.supplierName.localeCompare(b.supplierName));
  })();
  const paymentDueTotal = paymentGroup
    ? Number(paymentGroup.due.reduce((t, p) => t + getPurchaseOutstanding(p), 0).toFixed(2))
    : paymentPurchase ? getPurchaseOutstanding(paymentPurchase) : 0;
  const paymentActivity = sortedPurchases.flatMap((purchase) => {
    const history = Array.isArray(purchase.paymentHistory) ? purchase.paymentHistory : [];
    const payments = history.length > 0
      ? history
      : getPurchasePaidAmount(purchase) > 0
        ? [{
          amount: getPurchasePaidAmount(purchase),
          method: purchase.latestPaymentMethod || purchase.modeOfPayment,
          channel: purchase.paymentChannel,
          reference: purchase.paymentReference,
          date: purchase.paymentDate || purchase.date,
        }]
        : [];
    return payments.map((payment, index) => ({
      id: `${purchase._id}:${index}`,
      purchase,
      date: payment.date || purchase.date,
      amount: Number(payment.amount) || 0,
      method: [payment.method || purchase.latestPaymentMethod || purchase.modeOfPayment, payment.channel || purchase.paymentChannel]
        .filter(Boolean)
        .join(" / ") || "Unspecified",
      reference: payment.reference || purchase.paymentReference || "",
    }));
  }).sort((a, b) => Date.parse(b.date || "") - Date.parse(a.date || ""));
  const reportTotal = sortedPurchases.reduce((total, purchase) => total + (Number(purchase.totalCost) || 0), 0);
  const reportPaid = paymentActivity.reduce((total, payment) => total + payment.amount, 0);
  const reportOutstanding = sortedPurchases.reduce((total, purchase) => total + getPurchaseOutstanding(purchase), 0);

  const exportRows = purchaseHistoryExportOrder.map((purchase) => [
    new Date(purchase.date).toLocaleDateString(),
    purchase.item,
    purchase.supplierName || "Unspecified Supplier",
    `${purchase.quantity} ${purchase.units || ""}`.trim(),
    getPurchaseUnitCost(purchase),
    Number(purchase.totalCost) || 0,
    ({ paid: "Paid", partial: "Partial", unpaid: "Unpaid" })[getHistoryStatus(purchase)],
    getHistoryPaymentMode(purchase),
    purchase.notes || "",
    purchase.source || "Unassigned",
    ({ stock: "Inventory", expense: "Expense", legacy: "Purchase" })[getHistoryRecordType(purchase)],
    purchase.paymentDate || getLatestPurchasePayment(purchase)?.date || "",
  ]);
  const exportHeaders = [
    "Date", "Item", "Supplier", "Qty", "Unit_Cost", "Total_Cost",
    "Status", "Mode", "Invoice", "Department", "Type", "Pay_Date",
  ];
  const paymentExportHeaders = [
    "Pay_Date", "Supplier", "Item", "Amount", "Method", "Reference", "Invoice", "Department",
  ];
  const paymentExportRows = paymentActivity.map((payment) => [
    payment.date && Number.isFinite(Date.parse(payment.date)) ? new Date(payment.date).toLocaleDateString() : "",
    payment.purchase.supplierName || "Unspecified Supplier",
    payment.purchase.item || "",
    payment.amount,
    payment.method,
    payment.reference,
    payment.purchase.notes || "",
    payment.purchase.source || "Unassigned",
  ]);

  const downloadPurchaseCSV = () => {
    try {
      const escapeCell = (value) => {
        let text = String(value ?? "");
        if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
        return `"${text.replace(/"/g, '""')}"`;
      };
      const csv = [exportHeaders, ...exportRows]
        .map((row) => row.map(escapeCell).join(","))
        .join("\r\n");
      const url = URL.createObjectURL(new Blob([`\uFEFF${csv}`], { type: "text/csv;charset=utf-8" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = `purchases-${dateFrom || "start"}-to-${dateTo || "end"}.csv`;
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (error) {
      console.error("Failed to export purchase CSV", error);
      alert("Could not export purchase CSV.");
    }
  };

  const downloadPurchasePDF = () => {
    try {
      const pdf = new jsPDF({ orientation: "landscape", unit: "mm", format: "a4" });
      const left = 10;
      const widths = [17, 30, 27, 17, 18, 20, 16, 24, 28, 20, 18, 18];
      let y = 16;
      pdf.setFontSize(15);
      pdf.text("Purchase register", left, y);
      y += 3.5;
      pdf.setFontSize(9);
      pdf.text(`Period: ${dateFrom || "All"} to ${dateTo || "All"}; ${sortedPurchases.length} entries`, left, y);
      y += 5;
      const drawRow = (values, bold = false) => {
        pdf.setFont("helvetica", bold ? "bold" : "normal");
        pdf.setFontSize(7);
        const cellLines = values.map((value, index) =>
          pdf.splitTextToSize(String(value ?? "").replace(/[^\x20-\x7E]/g, "?"), widths[index] - 2)
        );
        const lineCount = Math.max(1, ...cellLines.map((lines) => lines.length));
        const rowHeight = lineCount * 3.2 + 3;
        if (y + rowHeight > 200) {
          pdf.addPage();
          y = 15;
          if (!bold) drawRow(exportHeaders, true);
        }
        let x = left;
        cellLines.forEach((lines, index) => {
          pdf.text(lines, x, y);
          x += widths[index];
        });
        y += lineCount * 3.2 + 3;
        if (bold) pdf.line(left, y - 2, left + widths.reduce((sum, width) => sum + width, 0), y - 2);
      };
      drawRow(exportHeaders, true);
      y += 2;
      exportRows.forEach((row) => drawRow(row));
      pdf.save(`purchases-${dateFrom || "start"}-to-${dateTo || "end"}.pdf`);
    } catch (error) {
      console.error("Failed to export purchase PDF", error);
      alert("Could not export purchase PDF.");
    }
  };

  const downloadPaymentCSV = () => {
    try {
      const escapeCell = (value) => {
        let text = String(value ?? "");
        if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
        return `"${text.replace(/"/g, '""')}"`;
      };
      const csv = [paymentExportHeaders, ...paymentExportRows]
        .map((row) => row.map(escapeCell).join(","))
        .join("\r\n");
      const url = URL.createObjectURL(new Blob([`\uFEFF${csv}`], { type: "text/csv;charset=utf-8" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = `payments-${dateFrom || "start"}-to-${dateTo || "end"}.csv`;
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (error) {
      console.error("Failed to export payment CSV", error);
      alert("Could not export payment CSV.");
    }
  };

  const downloadPaymentPDF = () => {
    try {
      const pdf = new jsPDF({ orientation: "landscape", unit: "mm", format: "a4" });
      const widths = [22, 32, 32, 22, 30, 30, 34, 24];
      let y = 16;
      const drawRow = (values, bold = false) => {
        pdf.setFont("helvetica", bold ? "bold" : "normal");
        pdf.setFontSize(8);
        const lines = values.map((value, index) => pdf.splitTextToSize(String(value ?? ""), widths[index] - 2));
        const lineCount = Math.max(1, ...lines.map((cellLines) => cellLines.length));
        const rowHeight = lineCount * 3.2 + 3;
        if (y + rowHeight > 195) {
          pdf.addPage();
          y = 15;
          if (!bold) drawRow(paymentExportHeaders, true);
        }
        let x = 10;
        lines.forEach((cellLines, index) => {
          pdf.text(cellLines, x, y);
          x += widths[index];
        });
        y += rowHeight;
        if (bold) pdf.line(10, y - 2, 10 + widths.reduce((total, width) => total + width, 0), y - 2);
      };
      pdf.setFontSize(15);
      pdf.text("Payment activity report", 10, y);
      y += 7;
      pdf.setFontSize(9);
      pdf.text(`Period: ${dateFrom || "All"} to ${dateTo || "All"}; ${paymentActivity.length} payments`, 10, y);
      y += 8;
      drawRow(paymentExportHeaders, true);
      paymentExportRows.forEach((row) => drawRow(row));
      pdf.save(`payments-${dateFrom || "start"}-to-${dateTo || "end"}.pdf`);
    } catch (error) {
      console.error("Failed to export payment PDF", error);
      alert("Could not export payment PDF.");
    }
  };

  const triggerWindowPrint = (printClass) => {
    const previousTitle = document.title;
    document.title = businessName;
    setPrintTimestamp(formatPrintTimestamp());
    document.body.classList.add(printClass);
    const clearPrintState = () => {
      document.body.classList.remove(printClass);
      document.title = previousTitle;
    };
    window.addEventListener("afterprint", clearPrintState, { once: true });
    window.setTimeout(() => window.print(), 100);
  };

  const printPurchaseHistory = () => triggerWindowPrint("purchase-history-printing");

  const printPaymentsReport = () => triggerWindowPrint("payments-report-printing");

  const duesExportHeaders = [
    "Purchase_Date", "Supplier", "Item", "Invoice_No", "Total_Cost",
    "Paid", "Outstanding", "Processed_On", "Pay_On", "Status", "Last_Payment",
  ];
  const duesExportRows = duesPurchases.map((purchase) => {
    const outstanding = getPurchaseOutstanding(purchase);
    const paid = getPurchasePaidAmount(purchase);
    const latestPayment = getLatestPurchasePayment(purchase);
    const processedOn = getPurchaseProcessedOnDate(purchase);
    const payOn = getPurchasePayOnDate(purchase);
    const duesStatus = getDuesStatus(purchase, outstanding, todayKey);
    const statusText = duesStatus === "overdue"
      ? "Overdue (Outstanding)"
      : getDuesStatusLabel(duesStatus, payOn, todayKey);
    return [
      new Date(purchase.date).toLocaleDateString(),
      purchase.supplierName || "Unspecified Supplier",
      purchase.item || "",
      purchase.notes || "",
      Number(purchase.totalCost) || 0,
      paid,
      outstanding,
      processedOn ? formatScheduleDate(processedOn) : "—",
      payOn ? formatScheduleDate(payOn) : "—",
      statusText,
      latestPayment?.date ? new Date(latestPayment.date).toLocaleDateString() : "—",
    ];
  });

  const downloadDuesCSV = () => {
    try {
      const escapeCell = (value) => {
        let text = String(value ?? "");
        if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
        return `"${text.replace(/"/g, '""')}"`;
      };
      const csv = [duesExportHeaders, ...duesExportRows]
        .map((row) => row.map(escapeCell).join(","))
        .join("\r\n");
      const url = URL.createObjectURL(new Blob([`\uFEFF${csv}`], { type: "text/csv;charset=utf-8" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = `supplier-dues-${dateFrom || "start"}-to-${dateTo || "end"}.csv`;
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (error) {
      console.error("Failed to export supplier dues CSV", error);
      alert("Could not export supplier dues CSV.");
    }
  };

  const downloadDuesPDF = () => {
    try {
      const pdf = new jsPDF({ orientation: "landscape", unit: "mm", format: "a4" });
      const left = 10;
      const widths = [20, 32, 32, 28, 22, 22, 24, 22, 22, 30, 22];
      let y = 16;
      const drawRow = (values, bold = false) => {
        pdf.setFont("helvetica", bold ? "bold" : "normal");
        pdf.setFontSize(7);
        const lines = values.map((value, index) =>
          pdf.splitTextToSize(String(value ?? "").replace(/[^\x20-\x7E]/g, "?"), widths[index] - 2)
        );
        const lineCount = Math.max(1, ...lines.map((cellLines) => cellLines.length));
        const rowHeight = lineCount * 3.2 + 3;
        if (y + rowHeight > 195) {
          pdf.addPage();
          y = 15;
          if (!bold) drawRow(duesExportHeaders, true);
        }
        let x = left;
        lines.forEach((cellLines, index) => {
          pdf.text(cellLines, x, y);
          x += widths[index];
        });
        y += rowHeight;
        if (bold) pdf.line(left, y - 2, left + widths.reduce((total, width) => total + width, 0), y - 2);
      };
      pdf.setFontSize(15);
      pdf.text("Supplier dues & payment schedule report", left, y);
      y += 6;
      pdf.setFontSize(9);
      pdf.text(
        `Period: ${dateFrom || "All"} to ${dateTo || "All"}; ${duesPurchases.length} entries; Outstanding Ksh ${formatCurrency(dueTotal)}`,
        left,
        y
      );
      y += 7;
      drawRow(duesExportHeaders, true);
      duesExportRows.forEach((row) => drawRow(row));
      pdf.save(`supplier-dues-${dateFrom || "start"}-to-${dateTo || "end"}.pdf`);
    } catch (error) {
      console.error("Failed to export supplier dues PDF", error);
      alert("Could not export supplier dues PDF.");
    }
  };

  const printDuesReport = () => triggerWindowPrint("dues-report-printing");

  const toggleDuesSelection = (purchaseId) => {
    setSelectedDuesIds((prev) =>
      prev.includes(purchaseId)
        ? prev.filter((id) => id !== purchaseId)
        : [...prev, purchaseId]
    );
  };

  const toggleAllDuesSelection = () => {
    const visibleIds = selectableDuesPurchases.map((purchase) => purchase._id);
    if (visibleIds.length === 0) return;
    if (allSelectableDuesSelected) {
      const visibleSet = new Set(visibleIds);
      setSelectedDuesIds((prev) => prev.filter((id) => !visibleSet.has(id)));
      return;
    }
    setSelectedDuesIds((prev) => [...new Set([...prev, ...visibleIds])]);
  };

  const openScheduleModal = (purchasesOverride = null) => {
    const targets = Array.isArray(purchasesOverride) ? purchasesOverride : selectedDuesPurchases;
    const validTargets = targets.filter((purchase) => getPurchaseOutstanding(purchase) > 0);
    if (validTargets.length === 0) {
      showToast("Select at least one outstanding purchase using the checkboxes to schedule payment.");
      return;
    }
    setScheduleTargetPurchases(validTargets);
    setSchedulePayOn("");
  };

  const saveScheduledPayments = async (event) => {
    event.preventDefault();
    if (!Array.isArray(scheduleTargetPurchases) || scheduleTargetPurchases.length === 0) return;
    const normalizedPayOn = normalizeDateKey(schedulePayOn);
    if (!normalizedPayOn) {
      return alert("Select a valid Pay on date.");
    }
    const processedDate = toLocalDateKey();
    const hasOverdueTarget = scheduleTargetPurchases.some(
      (purchase) =>
        getDuesStatus(purchase, getPurchaseOutstanding(purchase), processedDate) === "overdue"
    );
    if (hasOverdueTarget && normalizedPayOn < processedDate) {
      return alert("Choose today or a later date to reschedule an overdue payment.");
    }
    setIsSavingSchedule(true);
    try {
      const scheduledIds = new Set();
      for (const purchase of scheduleTargetPurchases) {
        const updated = schedulePurchasePaymentRecord(purchase, normalizedPayOn, processedDate);
        await db.put(updated);
        scheduledIds.add(purchase._id);
      }
      setSelectedDuesIds((prev) => prev.filter((id) => !scheduledIds.has(id)));
      setScheduleTargetPurchases(null);
      setSchedulePayOn("");
      await loadPurchases(dateFrom, dateTo);
      window.dispatchEvent(new CustomEvent("bosco:db-changed", {
        detail: { types: ["purchase"] },
      }));
      showToast(
        `Scheduled ${scheduledIds.size} ${scheduledIds.size === 1 ? "purchase" : "purchases"} for payment on ${formatScheduleDate(normalizedPayOn)}`
      );
    } catch (error) {
      console.error("Failed to schedule supplier payments", error);
      alert(error.message || "Failed to schedule supplier payments.");
    } finally {
      setIsSavingSchedule(false);
    }
  };

  const openPaymentForm = (purchase) => {
    const outstanding = getPurchaseOutstanding(purchase);
    setPaymentGroup(null);
    setPaymentPurchase(purchase);
    setPaymentForm({
      amount: outstanding.toFixed(2),
      method: "Mpesa",
      reference: "",
      date: localToday(),
    });
  };

  // Pays every outstanding purchase of this supplier that is in the current view.
  const openGroupPaymentForm = (group) => {
    if (group.due.length === 0) return;
    const total = group.due.reduce((t, p) => t + getPurchaseOutstanding(p), 0);
    setPaymentPurchase(null);
    setPaymentGroup(group);
    setPaymentForm({
      amount: total.toFixed(2),
      method: "Mpesa",
      reference: "",
      date: localToday(),
    });
  };

  const closePayment = () => {
    setPaymentPurchase(null);
    setPaymentGroup(null);
  };

  const toggleGroupSelection = (group) => {
    const ids = group.due.map((p) => p._id);
    const allSelected = ids.length > 0 && ids.every((id) => selectedDuesIdSet.has(id));
    setSelectedDuesIds((prev) =>
      allSelected ? prev.filter((id) => !ids.includes(id)) : [...new Set([...prev, ...ids])]
    );
  };

  const recordSupplierPayment = async (event) => {
    event.preventDefault();
    const targets = paymentGroup ? paymentGroup.due : paymentPurchase ? [paymentPurchase] : [];
    if (targets.length === 0) return;
    const amount = Number(paymentForm.amount);
    const outstanding = Number(targets.reduce((t, p) => t + getPurchaseOutstanding(p), 0).toFixed(2));
    if (!Number.isFinite(amount) || amount <= 0 || amount > outstanding) {
      return alert(`Enter a payment greater than 0 and no more than Ksh ${formatCurrency(outstanding)}.`);
    }
    const paymentDate = new Date(`${paymentForm.date}T12:00:00`).toISOString();
    let remaining = amount;
    let paidCount = 0;
    try {
      for (const purchase of targets) { // oldest first; the full amount clears every line
        const part = Number(Math.min(getPurchaseOutstanding(purchase), remaining).toFixed(2));
        if (part <= 0) continue;
        remaining = Number((remaining - part).toFixed(2));
        const paidAmount = Number((getPurchasePaidAmount(purchase) + part).toFixed(2));
        const cleared = paidAmount >= Number(purchase.totalCost);
        await db.put({
          ...purchase,
          paymentHistory: [
            ...(Array.isArray(purchase.paymentHistory) ? purchase.paymentHistory : []),
            { amount: part, method: paymentForm.method, reference: paymentForm.reference.trim(), date: paymentDate },
          ],
          paidAmount,
          paymentStatus: cleared ? "paid" : "unpaid",
          paymentDate: cleared ? paymentDate : null,
          latestPaymentMethod: paymentForm.method,
        });
        paidCount += 1;
      }
      setSelectedDuesIds((prev) => prev.filter((id) => !targets.some((p) => p._id === id)));
      closePayment();
      await loadPurchases(dateFrom, dateTo);
      window.dispatchEvent(new CustomEvent("bosco:db-changed", {
        detail: { types: ["purchase"] },
      }));
      showToast(paymentGroup
        ? `Paid ${paidCount} ${paidCount === 1 ? "purchase" : "purchases"} for ${paymentGroup.supplierName}`
        : "Supplier payment recorded");
    } catch (error) {
      console.error("Failed to record supplier payment", error);
      alert(error.message || "Failed to record supplier payment.");
      await loadPurchases(dateFrom, dateTo);
    }
  };

  // ---- Double-submit protection -------------------------------------------------
  // The ref blocks a second click instantly (state would still be stale for that click);
  // the state only drives the disabled buttons and "Saving…" labels.
  const submitLocks = useRef(new Set());
  const [busy, setBusy] = useState({});
  const runOnce = async (key, task) => {
    if (submitLocks.current.has(key)) return;
    submitLocks.current.add(key);
    setBusy((prev) => ({ ...prev, [key]: true }));
    try {
      return await task();
    } finally {
      submitLocks.current.delete(key);
      setBusy((prev) => ({ ...prev, [key]: false }));
    }
  };
  // Single and batch saves share one lock so they can never run together.
  const handleSave = () => runOnce("purchase", savePurchaseRecord);
  const handleExpenseSubmit = (event) => { event.preventDefault(); return runOnce("expense", saveExpense); };
  const handleSaveBatch = (items) => runOnce("purchase", () => savePurchaseBatch(items));
  const handleAddSupplier = (event) => {
    event?.preventDefault();
    return runOnce("supplier", () => addSupplierRecord());
  };
  const saveSupplierPayment = (event) => {
    event?.preventDefault();
    return runOnce("payment", () => recordSupplierPayment(event));
  };

  const handleHardRefresh = async () => {
    try {
      // Unregister all service workers
      if ("serviceWorker" in navigator) {
        const registrations =
          await navigator.serviceWorker.getRegistrations();

        await Promise.all(
          registrations.map(registration =>
            registration.unregister()
          )
        );
      }

      // Clear Cache Storage only.
      // This does NOT touch IndexedDB.
      if ("caches" in window) {
        const cacheNames = await caches.keys();

        await Promise.all(
          cacheNames.map(cacheName =>
            caches.delete(cacheName)
          )
        );
      }

      // Reload the application
      window.location.reload();
    } catch (error) {
      console.error("Hard refresh failed:", error);

      // Still reload if cleanup encounters an error
      window.location.reload();
    }
  };

  const deleteSupplier = async (supplier) => {
    const confirmed = window.confirm(
      `Delete supplier "${supplier.name}"?`
    );

    if (!confirmed) return;

    try {
      await removeAndQueueSyncDoc(db, supplier);

      showToast(`${supplier.name} deleted`);
      if (duesSupplierFilter === supplier._id) setDuesSupplierFilter("all");

      await loadSuppliersData();
    } catch (error) {
      console.error("Failed to delete supplier:", error);
      alert(`Could not delete supplier: ${error.message}`);
    }
  };

  const printLines = printPurchase
    ? (Array.isArray(printPurchase.items) ? printPurchase.items : [printPurchase])
    : [];
  const printTotal = printLines.reduce(
    (total, purchase) => total + (Number(purchase.totalCost) || 0),
    0
  );
  const printPaid = printLines.reduce(
    (total, purchase) => total + getPurchasePaidAmount(purchase),
    0
  );
  const printDue = Math.max(0, printTotal - printPaid);

  return (
    <>
      <style>{`
      .purchase-print { display: none; }
      @media print {
        @page {
          margin: 14mm;
          @top-left {
            content: "${escapeCssString(printTimestamp || formatPrintTimestamp())}";
            font-family: system-ui, -apple-system, sans-serif;
            font-size: 8pt;
            color: #475569;
            vertical-align: bottom;
            padding-bottom: 4mm;
          }
          @top-right {
            content: "${escapeCssString(businessName)}";
            font-family: system-ui, -apple-system, sans-serif;
            font-size: 8pt;
            font-weight: 600;
            color: #172f36;
            vertical-align: bottom;
            padding-bottom: 4mm;
          }
          @bottom-left {
            content: none;
          }
          @bottom-right {
            content: counter(page) " / " counter(pages);
            font-family: system-ui, -apple-system, sans-serif;
            font-size: 8pt;
            color: #475569;
            vertical-align: top;
            padding-top: 4mm;
          }
        }
        html, body, #root {
          height: auto !important;
          min-height: 0 !important;
          margin: 0 !important;
          padding: 0 !important;
          background: #fff !important;
        }
        body.purchase-history-printing #root > div > *:not(main),
        body.payments-report-printing #root > div > *:not(main),
        body.dues-report-printing #root > div > *:not(main),
        body.purchase-printing #root > div > *:not(main) {
          display: none !important;
        }
        body.purchase-history-printing main,
        body.payments-report-printing main,
        body.dues-report-printing main,
        body.purchase-printing main {
          display: block !important;
          max-width: none !important;
          margin: 0 !important;
          padding: 0 !important;
        }
        body.purchase-history-printing .purchase-page,
        body.payments-report-printing .purchase-page,
        body.dues-report-printing .purchase-page,
        body.purchase-printing .purchase-page {
          min-height: 0 !important;
          margin: 0 !important;
          padding: 0 !important;
          background: #fff !important;
          gap: 0 !important;
        }
        body.purchase-history-printing .purchase-page > *:not(.purchase-sections-wrap),
        body.payments-report-printing .purchase-page > *:not(.purchase-sections-wrap),
        body.dues-report-printing .purchase-page > *:not(.purchase-sections-wrap) {
          display: none !important;
        }
        body.purchase-printing .purchase-page > *:not(.purchase-print) {
          display: none !important;
        }
        body.purchase-history-printing .purchase-sections-wrap,
        body.purchase-history-printing .purchase-sections-grid,
        body.purchase-history-printing .purchase-sections-inner,
        body.payments-report-printing .purchase-sections-wrap,
        body.payments-report-printing .purchase-sections-grid,
        body.payments-report-printing .purchase-sections-inner,
        body.dues-report-printing .purchase-sections-wrap,
        body.dues-report-printing .purchase-sections-grid,
        body.dues-report-printing .purchase-sections-inner {
          display: block !important;
          margin: 0 !important;
          padding: 0 !important;
          gap: 0 !important;
        }
        body.purchase-history-printing .purchase-sections-inner > *:not(.purchase-history-report),
        body.payments-report-printing .purchase-sections-inner > *:not(.payments-report),
        body.dues-report-printing .purchase-sections-inner > *:not(.dues-report) {
          display: none !important;
        }
        body.purchase-history-printing .purchase-sections-inner > *,
        body.payments-report-printing .purchase-sections-inner > *,
        body.dues-report-printing .purchase-sections-inner > * {
          margin-top: 0 !important;
        }
        body.purchase-history-printing .purchase-history-report,
        body.payments-report-printing .payments-report,
        body.dues-report-printing .dues-report {
          display: block !important;
          position: static !important;
          width: 100% !important;
          margin: 0 !important;
          padding: 0 !important;
          border: 0 !important;
          border-radius: 0 !important;
          box-shadow: none !important;
          background: #fff !important;
        }
        body.purchase-history-printing .purchase-history-toolbar,
        body.payments-report-printing .payments-report-toolbar,
        body.dues-report-printing .dues-report-toolbar {
          display: none !important;
        }
        .purchase-history-report table,
        .payments-report table,
        .dues-report table {
          border-collapse: collapse;
        }
        .purchase-history-report thead,
        .payments-report thead,
        .dues-report thead {
          display: table-header-group;
        }
        .purchase-history-report tr,
        .payments-report tr,
        .dues-report tr {
          break-inside: avoid;
          page-break-inside: avoid;
        }
        .purchase-history-report .overflow-x-auto { overflow: visible !important; border: 0 !important; }
        .purchase-history-report table { width: 100% !important; min-width: 0 !important; table-layout: fixed; font-size: 6pt; }
        .purchase-history-report th, .purchase-history-report td { padding: 3px !important; overflow-wrap: anywhere; }
        .purchase-history-report th:last-child, .purchase-history-report td:last-child { display: none !important; }
        .payments-report .overflow-x-auto { overflow: visible !important; border: 0 !important; }
        .payments-report table { width: 100% !important; min-width: 0 !important; table-layout: fixed; font-size: 7pt; }
        .payments-report th, .payments-report td { padding: 4px !important; overflow-wrap: anywhere; }
        .dues-report .overflow-x-auto { overflow: visible !important; border: 0 !important; }
        .dues-report table { width: 100% !important; min-width: 0 !important; table-layout: fixed; font-size: 6.5pt; }
        .dues-report th, .dues-report td { padding: 3px !important; overflow-wrap: anywhere; }
        .dues-report .dues-select-col,
        .dues-report th:last-child,
        .dues-report td:last-child { display: none !important; }
        .dues-report .dues-summary-grid {
          display: grid !important;
          grid-template-columns: repeat(4, minmax(0, 1fr)) !important;
          gap: 6px !important;
        }
        .payments-report .payments-summary-grid {
          display: grid !important;
          grid-template-columns: repeat(3, minmax(0, 1fr)) !important;
          gap: 6px !important;
        }
        .dues-report .dues-summary-grid > div,
        .payments-report .payments-summary-grid > div {
          padding: 6px !important;
        }
        body.purchase-printing .purchase-print {
          display: block !important;
          position: static !important;
          width: 100% !important;
          margin: 0 !important;
          padding: 0 !important;
          color: #172f36;
          background: #fff;
          font: 12px Arial, sans-serif;
        }
        .purchase-print h1 { margin: 0 0 4px; font-size: 24px; }
        .purchase-print table { width: 100%; margin-top: 20px; border-collapse: collapse; }
        .purchase-print th, .purchase-print td { padding: 8px; border-bottom: 1px solid #d6e1df; text-align: left; }
        .purchase-print th { background: #eaf3ef !important; }
        .purchase-print .purchase-print-total { margin-top: 18px; text-align: right; font-size: 15px; font-weight: bold; }
      }
    `}</style>
      <div className="purchase-page min-h-screen w-full max-w-none min-w-0 space-y-6 bg-[#f4f7f8] pb-20 text-[#172f36]">
        <button
          type="button"
          onClick={handleHardRefresh}
          className="px-3 py-2 text-xs font-semibold text-slate-600 bg-white border border-slate-200 rounded-xl hover:bg-slate-50 transition"
          title="Clear cached files and service workers, then reload"
        >
          ↻ Hard Refresh
        </button>
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 rounded-2xl border border-[#133e42] bg-[#133e42] p-4 text-white shadow-sm">
          <div>
            <h1 className="flex items-center gap-2 text-2xl font-bold text-white">
              🚚 Purchases & Expenses
            </h1>
            <p className="mt-1 text-sm text-teal-50">
              Record inventory purchases separately from operating expenses.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => { setForm({ ...emptyForm, entryType: "stock", purchaseDate: localToday() }); setBatchItems([]); setShowPurchaseModal(true); }} className="rounded-xl bg-emerald-500 px-4 py-2 text-sm font-semibold text-white transition hover:bg-emerald-600">Add Purchase</button>
            <button type="button" onClick={() => setShowSupplierModal(true)} className="rounded-xl bg-white px-4 py-2 text-sm font-semibold text-[#133e42] transition hover:bg-teal-50">Add Supplier</button>
            <label className="cursor-pointer rounded-xl bg-white px-4 py-2 text-sm font-semibold text-[#133e42] transition hover:bg-teal-50">
              Import CSV
              <input type="file" accept=".csv" hidden onChange={handleImportCsv} />
            </label>
          </div>
        </div>
        <nav role="tablist" aria-label="Purchase workspace" className="flex overflow-x-auto border-b border-slate-200">
          {[
            { id: "expenses", label: "Expenses" },
            { id: "history", label: "Purchase History" },
            { id: "dues", label: "Supplier Dues & Scheduling" },
            { id: "payments", label: "Payment Reports" },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={activePurchaseTab === tab.id}
              aria-controls={`${tab.id}-tab-panel`}
              onClick={() => setActivePurchaseTab(tab.id)}
              className={`shrink-0 border-b-2 px-4 py-3 text-sm font-semibold transition ${activePurchaseTab === tab.id ? "border-[#14645b] text-[#133e42]" : "border-transparent text-slate-500 hover:border-slate-300 hover:text-slate-800"}`}
            >
              {tab.label}
            </button>
          ))}
        </nav>
        <div className="purchase-sections-wrap">
          <div className="purchase-sections-grid grid grid-cols-1 gap-6">
            <div className="purchase-sections-inner grid grid-cols-1 gap-6 sm:space-y-6">
              {showPurchaseModal && (() => {
                const field = "mt-1 block w-full rounded-lg border border-slate-300 bg-white p-2 text-sm font-normal text-slate-900 read-only:bg-slate-50";
                const label = "block text-xs font-semibold text-slate-600";
                const button = "rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50";
                const product = products.find((p) => p._id === form.productId);
                const sources = product ? getProductSources(product) : [];
                const units = uniqueNames([...PURCHASE_UNITS, ...products.map((p) => p.unit)]);
                const kind = documentKind(form);
                const isExpense = form.entryType === "expense";
                const itemInvalid = !isExpense && form.item.trim() !== "" && !product;
                const showPayment = form.paymentStatus === "paid" && form.modeOfPayment !== "Credit";
                const total = (Number(form.quantity) || 0) * (Number(form.unitCost) || 0);
                const input = (name) => ({ value: form[name], onChange: (e) => handleChange(name, e.target.value), className: field });
                const options = (list) => list.map((v) => <option key={v} value={v}>{v}</option>);

                return (
                  <div className="fixed inset-0 z-40 flex items-center justify-center bg-slate-900/50 p-3" onClick={(e) => { if (e.target === e.currentTarget) setShowPurchaseModal(false); }}>
                    <div role="dialog" aria-modal="true" aria-labelledby="purchase-form-title" className="max-h-[94vh] w-full max-w-3xl overflow-y-auto rounded-2xl bg-white p-5 shadow-xl">
                      <h2 id="purchase-form-title" className="mb-4 text-lg font-bold text-slate-900">{isExpense ? "Record expense" : "Record purchase"}</h2>
                      <form
                        className="grid gap-3 grid-cols-3"
                        onSubmit={(e) => {
                          e.preventDefault();
                          if (!batchItems.length) return handleSave();
                          if (!form.item.trim() && form.unitCost === "") return handleSaveBatch();
                          if (!e.currentTarget.reportValidity()) return;
                          const line = handleAddToBatch();
                          if (line) handleSaveBatch([...batchItems, line]);
                        }}
                      >
                        <label className={label}>Date<input type="date" required readOnly {...input("purchaseDate")} /></label>
                        <label className={label}>{isExpense ? "Description" : "Item"}
                          <input required list="purchase-item-suggestions" autoComplete="off" placeholder={isExpense ? "e.g. Electricity, Transport" : "Search and select a product"} {...input("item")} />
                          {itemInvalid && <span className="mt-1 block text-[11px] font-normal text-red-600">Not in your products. Pick one from the list, or use Add Expense for non-stock costs.</span>}
                        </label>
                        <label className={label}>{isExpense ? "Supplier / payee" : "Supplier"}<input required={!isExpense} list="purchase-supplier-suggestions" autoComplete="off" placeholder="Select Supplier" {...input("supplierName")} /></label>
                        <button type="button" className={`${button} self-end`} onClick={() => setShowSupplierModal(true)}>Create supplier</button>
                        <label className={label}>Quantity<input type="number" min="0.000001" step="any" required {...input("quantity")} /></label>
                        {!isExpense && (
                          <label className={label}>Unit<input required list="purchase-unit-suggestions" autoComplete="off" placeholder="Select Unit" readOnly={!!product?.unit} {...input("units")} /></label>
                        )}
                        <label className={label}>Unit cost<input type="number" min="0" step="any" required inputMode="none" aria-haspopup="dialog" onClick={openUnitCostCalculator} {...input("unitCost")} /></label>
                        <label className={label}>Status
                          <select {...input("paymentStatus")}>
                            <option value="unpaid">Invoiced</option>
                            <option value="paid">Cash/PoD</option>
                            <option value="production">Production</option>
                            <option value="reverted">Reverted Item</option>
                            <option value="counting">Counting</option>
                          </select>
                        </label>
                        <label className={label}>Mode
                          <select required {...input("modeOfPayment")}>
                            <option value="">Choose payment method</option>
                            {PAYMENT_MODES.map(([value, text]) => <option key={value} value={value}>{text}</option>)}
                          </select>
                        </label>
                        {PAYMENT_CHANNELS[form.modeOfPayment] && (
                          <label className={label}>{form.modeOfPayment === "Bank" ? "Bank" : "M-Pesa type"}
                            <select required {...input("paymentChannel")}>
                              <option value="">Choose type</option>
                              {options(PAYMENT_CHANNELS[form.modeOfPayment])}
                            </select>
                          </label>
                        )}
                        <label className={label}>Location
                          <select {...input("location")}>
                            <option value="">Select location</option>
                            {options(PURCHASE_LOCATIONS)}
                          </select>
                        </label>
                        <label className={label}>Receipt / invoice
                          <input {...input("notes")} readOnly={!!kind} value={kind ? "" : form.notes} placeholder={kind ? `${kind === "INV" ? "Invoice" : "Receipt"} number assigned on save` : ""} />
                        </label>
                        {showPayment && (
                          <>
                            <label className={label}>Payment date<input type="date" readOnly value={form.purchaseDate} className={field} /></label>
                            <label className={label}>Paid amount<input type="number" min="0" max={total.toFixed(2)} step="any" placeholder={formatCurrency(total)} {...input("paidAmount")} /></label>
                          </>
                        )}
                        <label className={label}>Remarks<input {...input("remarks")} /></label>

                        {isExpense && (
                          <>
                            <label className={label}>Expense category<select required {...input("category")}>{options(CATEGORIES)}</select></label>
                            <label className={label}>Department
                              <select {...input("source")}>
                                <option value="">Unassigned / General</option>
                                {departmentOptions.map((d) => <option key={d} value={d}>{d === "others" ? "Others" : d}</option>)}
                              </select>
                            </label>
                          </>
                        )}
                        {form.category === "Wages & Salaries" && (
                          <label className={label}>Employee / Payee<input required {...input("payee")} /></label>
                        )}
                        {/* Stock purchases only: when the product belongs to more than one department */}
                        {!isExpense && sources.length > 1 && (
                          <label className={label}>Department<select {...input("source")}>{options(sources)}</select></label>
                        )}

                        <datalist id="purchase-item-suggestions">{(isExpense ? expenseSuggestions : stockItemSuggestions).map((n) => <option key={n} value={n} />)}</datalist>
                        <datalist id="purchase-supplier-suggestions">{purchaseSupplierSuggestions.map((n) => <option key={n} value={n} />)}</datalist>
                        <datalist id="purchase-unit-suggestions">{units.map((n) => <option key={n} value={n} />)}</datalist>

                        <footer className="col-span-full space-y-3">
                          <div className="flex flex-wrap gap-2">
                            <button type="button" className={button} onClick={() => setShowPurchaseModal(false)}>Cancel</button>
                            <button type="button" disabled={itemInvalid} className={`${button} disabled:opacity-50`} onClick={(e) => { if (e.currentTarget.form.reportValidity()) handleAddToBatch(); }}>{isExpense ? "Add expense to list" : "Add item to invoice"}</button>
                          </div>
                          {batchItems.length > 0 && (
                            <ul className="space-y-1 text-sm">
                              {batchItems.map((it) => (
                                <li key={it._tempId}>
                                  {it.item} · {it.quantity} {it.units} · KSh {formatCurrency(it.totalCost)}{" "}
                                  <button type="button" className="font-semibold text-red-600" onClick={() => handleRemoveFromBatch(it._tempId)}>Remove</button>
                                </li>
                              ))}
                            </ul>
                          )}
                          <button type="submit" formNoValidate={batchItems.length > 0 && !form.item.trim()} disabled={busy.purchase || itemInvalid} className="rounded-lg bg-emerald-700 px-5 py-2 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-60">{busy.purchase ? "Saving…" : isExpense ? "Save expense" : "Save purchase"}</button>
                        </footer>
                      </form>
                    </div>
                  </div>
                );
              })()}

              <section id="dues-tab-panel" role="tabpanel" hidden={activePurchaseTab !== "dues"} className="dues-report lg:col-span-2 space-y-4 rounded-2xl border border-[#d6e1df] bg-white p-6 shadow-sm">
                <div className="flex flex-col gap-3 border-b border-slate-100 pb-3 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <h2 className="text-lg font-bold text-[#133e42]">Supplier dues &amp; payments</h2>
                    <p className="mt-1 text-xs text-slate-500">Review supplier balances, select purchases to schedule Pay on dates, and track overdue or paid items.</p>
                  </div>
                  <div className="dues-report-toolbar flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => openScheduleModal()}
                      className="rounded-lg bg-[#14645b] px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-[#10534d]"
                    >
                      {selectedDuesPurchases.length > 0
                        ? `Schedule payments (${selectedDuesPurchases.length})`
                        : "Schedule payments"}
                    </button>
                    <button type="button" onClick={printDuesReport} className="rounded-lg border border-[#bdcecf] bg-white px-3 py-1.5 text-xs font-semibold text-[#133e42] hover:bg-[#eaf3ef]">Print report</button>
                    <button type="button" onClick={downloadDuesCSV} className="rounded-lg border border-[#bdcecf] bg-white px-3 py-1.5 text-xs font-semibold text-[#133e42] hover:bg-[#eaf3ef]">Export CSV</button>
                    <button type="button" onClick={downloadDuesPDF} className="rounded-lg border border-[#bdcecf] bg-white px-3 py-1.5 text-xs font-semibold text-[#133e42] hover:bg-[#eaf3ef]">Export PDF</button>
                  </div>
                </div>
                <div className="dues-summary-grid grid gap-2 grid-cols-2 lg:grid-cols-4">
                  <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                    <div className="text-xs font-semibold uppercase tracking-wide text-slate-600">{duesGroupBy === "supplier" ? "Suppliers" : "Purchase lines"}</div>
                    <div className="mt-1 text-lg font-black text-slate-900">{duesGroupBy === "supplier" ? duesSupplierGroups.length : duesPurchases.length}</div>
                  </div>
                  <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3">
                    <div className="text-xs font-semibold uppercase tracking-wide text-emerald-800">Paid in view</div>
                    <div className="mt-1 text-lg font-black text-emerald-950">Ksh {formatCurrency(paidTotal)}</div>
                  </div>
                  <div className="rounded-xl border border-amber-200 bg-amber-50 p-3">
                    <div className="text-xs font-semibold uppercase tracking-wide text-amber-800">Outstanding</div>
                    <div className="mt-1 text-lg font-black text-amber-950">Ksh {formatCurrency(dueTotal)}</div>
                  </div>
                  <div className="rounded-xl border border-red-200 bg-red-50 p-3">
                    <div className="text-xs font-semibold uppercase tracking-wide text-red-800">Overdue</div>
                    <div className="mt-1 text-lg font-black text-red-950">Ksh {formatCurrency(overdueTotal)}</div>
                  </div>
                </div>
                <div className="dues-report-toolbar grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  {renderRangePicker()}
                  <label className="text-xs font-semibold text-slate-600">
                    From
                    <input type="date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 p-2 text-sm" />
                  </label>
                  <label className="text-xs font-semibold text-slate-600">
                    Through
                    <input type="date" value={dateTo} onChange={(e) => setDateTo(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 p-2 text-sm" />
                  </label>
                  <label className="text-xs font-semibold text-slate-600">
                    Supplier
                    <select value={duesSupplierFilter} onChange={(e) => setDuesSupplierFilter(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 bg-white p-2 text-sm">
                      <option value="all">All suppliers</option>
                      {supplierFilterOptions.map((supplier) => (
                        <option key={supplier.value} value={supplier.value}>{supplier.label}</option>
                      ))}
                    </select>
                  </label>
                  <label className="text-xs font-semibold text-slate-600">
                    Payment status
                    <select value={duesStatusFilter} onChange={(e) => setDuesStatusFilter(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 bg-white p-2 text-sm">
                      <option value="unpaid">Outstanding</option>
                      <option value="overdue">Overdue</option>
                      <option value="scheduled">Scheduled</option>
                      <option value="unscheduled">Unscheduled</option>
                      <option value="paid">Paid</option>
                      <option value="all">All statuses</option>
                    </select>
                  </label>
                  <label className="text-xs font-semibold text-slate-600">
                    Processed on
                    <input type="date" value={duesProcessedOnFilter} onChange={(e) => setDuesProcessedOnFilter(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 p-2 text-sm" />
                  </label>
                  <label className="text-xs font-semibold text-slate-600">
                    Pay on
                    <input type="date" value={duesPayOnFilter} onChange={(e) => setDuesPayOnFilter(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 p-2 text-sm" />
                  </label>
                  <label className="text-xs font-semibold text-slate-600">
                    View
                    <select value={duesGroupBy} onChange={(e) => setDuesGroupBy(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 bg-white p-2 text-sm">
                      <option value="item">Per purchase item</option>
                      <option value="supplier">Per supplier (combined)</option>
                    </select>
                  </label>
                  <label className="text-xs font-semibold text-slate-600">
                    Search
                    <input type="search" value={duesQuery} onChange={(e) => setDuesQuery(e.target.value)} placeholder="Supplier, item, invoice, date" className="mt-1 w-full rounded-lg border border-slate-300 p-2 text-sm" />
                  </label>
                  <div className="flex items-end">
                    <button
                      type="button"
                      onClick={() => {
                        setDuesSupplierFilter("all");
                        setDuesStatusFilter("unpaid");
                        setDuesProcessedOnFilter("");
                        setDuesPayOnFilter("");
                        setDuesQuery("");
                      }}
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50"
                    >
                      Clear filters
                    </button>
                  </div>
                </div>
                <div className="overflow-x-auto rounded-xl border border-slate-200">
                  <table className="w-full min-w-[1100px] text-left text-sm">
                    <thead className="bg-[#eaf3ef] text-xs uppercase text-slate-600">
                      <tr>
                        <th className="dues-select-col p-3 w-10">
                          <input
                            type="checkbox"
                            checked={allSelectableDuesSelected}
                            disabled={selectableDuesPurchases.length === 0}
                            onChange={toggleAllDuesSelection}
                            aria-label="Select all outstanding purchases"
                            className="h-4 w-4 rounded border-slate-300 text-[#14645b] focus:ring-[#14645b]"
                          />
                        </th>
                        <th className="p-3">{duesGroupBy === "supplier" ? "Oldest purchase" : "Purchase date"}</th>
                        <th className="p-3">Supplier</th>
                        <th className="p-3">{duesGroupBy === "supplier" ? "Items / invoices" : "Item / invoice"}</th>
                        <th className="p-3">Total</th>
                        <th className="p-3">Paid</th>
                        <th className="p-3">Outstanding</th>
                        <th className="p-3">Processed on</th>
                        <th className="p-3">Pay on</th>
                        <th className="p-3">Status</th>
                        <th className="p-3">Last payment</th>
                        <th className="p-3">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {duesGroupBy === "supplier" ? duesSupplierGroups.map((group) => {
                        const ids = group.due.map((p) => p._id);
                        const isSelected = ids.length > 0 && ids.every((id) => selectedDuesIdSet.has(id));
                        const badge = group.status === "paid" ? "bg-emerald-100 text-emerald-800" : group.status === "overdue" ? "bg-red-100 text-red-800" : group.status === "scheduled" ? "bg-sky-100 text-sky-800" : "bg-amber-100 text-amber-800";
                        const itemNames = [...new Set(group.purchases.map((p) => p.item).filter(Boolean))];
                        const invoices = [...new Set(group.purchases.map((p) => p.notes).filter(Boolean))];
                        return (
                          <tr key={group.key} className={isSelected ? "bg-emerald-50/40" : ""}>
                            <td className="dues-select-col p-3">
                              <input type="checkbox" checked={isSelected} disabled={ids.length === 0} onChange={() => toggleGroupSelection(group)} aria-label={`Select all outstanding purchases from ${group.supplierName}`} className="h-4 w-4 rounded border-slate-300 text-[#14645b] focus:ring-[#14645b] disabled:opacity-40" />
                            </td>
                            <td className="whitespace-nowrap p-3">{new Date(group.purchases[0].date).toLocaleDateString()}</td>
                            <td className="p-3 font-semibold">{group.supplierName}</td>
                            <td className="whitespace-nowrap p-3">
                              {group.purchases.length} {group.purchases.length === 1 ? "purchase" : "purchases"}
                              <span className="block text-xs text-slate-500">{itemNames.slice(0, 3).join(", ")}{itemNames.length > 3 ? ` +${itemNames.length - 3} more` : ""}</span>
                              {invoices.length > 0 && <span className="block text-xs text-slate-500">Invoices: {invoices.slice(0, 3).join(", ")}{invoices.length > 3 ? ` +${invoices.length - 3}` : ""}</span>}
                            </td>
                            <td className="whitespace-nowrap p-3">Ksh {formatCurrency(group.total)}</td>
                            <td className="whitespace-nowrap p-3">Ksh {formatCurrency(group.paid)}</td>
                            <td className="whitespace-nowrap p-3 font-semibold">{formatCurrency(group.outstanding)}</td>
                            <td className="whitespace-nowrap p-3 text-xs text-slate-700">—</td>
                            <td className="whitespace-nowrap p-3 text-xs font-semibold text-slate-800">{group.mixedPayOn ? "Mixed" : formatScheduleDate(group.payOn)}</td>
                            <td className="p-3">
                              <span className={`inline-block rounded-full px-2 py-1 text-xs font-semibold ${badge}`}>{getDuesStatusLabel(group.status, group.payOn, todayKey)}</span>
                            </td>
                            <td className="p-3 text-xs text-slate-600">
                              {group.latestPayment?.date ? new Date(group.latestPayment.date).toLocaleDateString() : "—"}
                              {group.latestPayment?.method && <span className="block">{group.latestPayment.method}</span>}
                            </td>
                            <td className="p-3">
                              <div className="flex gap-2">
                                {group.due.length > 0 && (
                                  <>
                                    <button type="button" onClick={() => openGroupPaymentForm(group)} className="whitespace-nowrap rounded-lg bg-[#14645b] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#10534d]">Pay all</button>
                                    <button type="button" onClick={() => openScheduleModal(group.due)} className="rounded-lg border border-[#14645b] px-3 py-1.5 text-xs font-semibold text-[#14645b] hover:bg-[#eaf3ef]">{group.payOn ? "Reschedule" : "Schedule"}</button>
                                  </>
                                )}
                                <button type="button" onClick={() => setPrintPurchase({ ...group.purchases[0], supplierName: group.supplierName, items: group.purchases })} className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50">Print</button>
                              </div>
                            </td>
                          </tr>
                        );
                      }) : duesPurchases.map((purchase) => {
                        const outstanding = getPurchaseOutstanding(purchase);
                        const latestPayment = getLatestPurchasePayment(purchase);
                        const processedOn = getPurchaseProcessedOnDate(purchase);
                        const payOn = getPurchasePayOnDate(purchase);
                        const duesStatus = getDuesStatus(purchase, outstanding, todayKey);
                        const duesStatusLabel = getDuesStatusLabel(duesStatus, payOn, todayKey);
                        const statusBadgeClass =
                          duesStatus === "paid"
                            ? "bg-emerald-100 text-emerald-800"
                            : duesStatus === "overdue"
                              ? "bg-red-100 text-red-800"
                              : duesStatus === "scheduled"
                                ? "bg-sky-100 text-sky-800"
                                : "bg-amber-100 text-amber-800";
                        const isSelected = selectedDuesIdSet.has(purchase._id);
                        return (
                          <tr key={purchase._id} className={isSelected ? "bg-emerald-50/40" : ""}>
                            <td className="dues-select-col p-3">
                              <input
                                type="checkbox"
                                checked={isSelected}
                                disabled={outstanding <= 0}
                                onChange={() => toggleDuesSelection(purchase._id)}
                                aria-label={`Select ${purchase.item || "purchase"} from ${purchase.supplierName || "Unspecified Supplier"}`}
                                className="h-4 w-4 rounded border-slate-300 text-[#14645b] focus:ring-[#14645b] disabled:opacity-40"
                              />
                            </td>
                            <td className="whitespace-nowrap p-3">{new Date(purchase.date).toLocaleDateString()}</td>
                            <td className="p-3">{purchase.supplierName || "Unspecified Supplier"}</td>
                            <td className="p-3 whitespace-nowrap">
                              {purchase.item}
                              {purchase.notes && <span className="block text-xs text-slate-500">Invoice: {purchase.notes}</span>}
                              {purchase.paymentReference && <span className="block text-xs text-slate-500">Ref: {purchase.paymentReference}</span>}
                            </td>
                            <td className="whitespace-nowrap p-3">Ksh {formatCurrency(purchase.totalCost)}</td>
                            <td className="whitespace-nowrap p-3">Ksh {formatCurrency(getPurchasePaidAmount(purchase))}</td>
                            <td className="whitespace-nowrap p-3 font-semibold">{formatCurrency(outstanding)}</td>
                            <td className="whitespace-nowrap p-3 text-xs text-slate-700">{formatScheduleDate(processedOn)}</td>
                            <td className="whitespace-nowrap p-3 text-xs font-semibold text-slate-800">{formatScheduleDate(payOn)}</td>
                            <td className="p-3">
                              <span className={`inline-block rounded-full px-2 py-1 text-xs font-semibold ${statusBadgeClass}`}>
                                {duesStatusLabel}
                              </span>
                              {duesStatus === "overdue" && (
                                <span className="mt-0.5 block text-[11px] font-medium text-amber-800">
                                  Still outstanding
                                </span>
                              )}
                            </td>
                            <td className="p-3 text-xs text-slate-600">
                              {latestPayment?.date ? new Date(latestPayment.date).toLocaleDateString() : "—"}
                              {(latestPayment?.method || purchase.latestPaymentMethod) && <span className="block">{latestPayment?.method || purchase.latestPaymentMethod}</span>}
                            </td>
                            <td className="p-3">
                              <div className="flex gap-2">
                                <button type="button" onClick={() => setPrintPurchase(purchase)} className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50">
                                  Print
                                </button>
                                {outstanding > 0 && (
                                  <button
                                    type="button"
                                    onClick={() => openScheduleModal([purchase])}
                                    className="rounded-lg border border-[#14645b] px-3 py-1.5 text-xs font-semibold text-[#14645b] hover:bg-[#eaf3ef]"
                                  >
                                    {payOn ? "Reschedule" : "Schedule"}
                                  </button>
                                )}
                                {outstanding > 0 && (
                                  <button type="button" onClick={() => openPaymentForm(purchase)} className="rounded-lg bg-[#14645b] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#10534d]">
                                    Pay
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                      {(duesGroupBy === "supplier" ? duesSupplierGroups.length : duesPurchases.length) === 0 && (
                        <tr><td colSpan="12" className="p-6 text-center text-sm text-slate-500">No supplier purchases match these filters.</td></tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </section>
              {showExpenseModal && (() => {
                const field = "mt-1 block w-full rounded-lg border border-slate-300 bg-white p-2.5 text-sm text-slate-900";
                const label = "block text-xs font-semibold text-slate-600";
                const sources = PAYMENT_SOURCE_OPTIONS[expenseForm.paymentCategory] || [];
                const setField = (name, value) => setExpenseForm((prev) => ({ ...prev, [name]: value, ...(name === "paymentCategory" ? { paymentSource: "" } : {}) }));
                return <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-3" onClick={(e) => { if (e.target === e.currentTarget) setShowExpenseModal(false); }}>
                  <form onSubmit={handleExpenseSubmit} className="max-h-[92vh] w-full max-w-2xl space-y-4 overflow-y-auto rounded-2xl bg-white p-5 shadow-2xl">
                    <div className="flex items-center justify-between"><h2 className="text-lg font-bold text-slate-900">{editingExpense ? "Edit expense" : "Add expense"}</h2><button type="button" onClick={() => setShowExpenseModal(false)} className="rounded-lg px-3 py-1 text-slate-500 hover:bg-slate-100">✕</button></div>
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                      <label className={label}>Date<input required type="date" className={field} value={expenseForm.date} onChange={(e) => setField("date", e.target.value)} /></label>
                      <label className={label}>Amount (KSh)<input required min="0.01" step="0.01" type="number" className={field} placeholder="0.00" value={expenseForm.amount} onChange={(e) => setField("amount", e.target.value)} /></label>
                      <label className={label}>Expense type<input required list="expense-type-suggestions" className={field} placeholder="e.g. Electricity, Transport" value={expenseForm.expenseType} onChange={(e) => setField("expenseType", e.target.value)} /><datalist id="expense-type-suggestions">{expenseTypes.map((v) => <option key={v} value={v} />)}</datalist></label>
                      <label className={label}>Whom paid<input required list="expense-payee-suggestions" className={field} placeholder="Payee / recipient" value={expenseForm.payee} onChange={(e) => setField("payee", e.target.value)} /><datalist id="expense-payee-suggestions">{expensePayees.map((v) => <option key={v} value={v} />)}</datalist></label>
                      <label className={label}>Payment category<select required className={field} value={expenseForm.paymentCategory} onChange={(e) => setField("paymentCategory", e.target.value)}>{["M-Pesa", "Cash", "Bank", "Card", "Other"].map((v) => <option key={v}>{v}</option>)}</select></label>
                      <label className={label}>Payment source<input required list="expense-source-suggestions" className={field} placeholder="Choose or enter source" value={expenseForm.paymentSource} onChange={(e) => setField("paymentSource", e.target.value)} /><datalist id="expense-source-suggestions">{[...new Set([...sources, ...expenseSources])].map((v) => <option key={v} value={v} />)}</datalist></label>
                      <label className={`${label} sm:col-span-2`}>Details (optional)<input className={field} placeholder="What was the expense for?" value={expenseForm.details} onChange={(e) => setField("details", e.target.value)} /></label>
                      <label className={`${label} sm:col-span-2`}>Remarks (optional)<textarea rows="2" className={field} value={expenseForm.remarks} onChange={(e) => setField("remarks", e.target.value)} /></label>
                    </div>
                    <div className="flex justify-end gap-2 border-t border-slate-100 pt-3"><button type="button" onClick={() => setShowExpenseModal(false)} className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-600">Cancel</button><button type="submit" disabled={busy.expense} className="rounded-lg bg-[#14645b] px-5 py-2 text-sm font-semibold text-white disabled:opacity-60">{busy.expense ? "Saving…" : editingExpense ? "Update expense" : "Save expense"}</button></div>
                  </form>
                </div>;
              })()}

              <section id="expenses-tab-panel" role="tabpanel" hidden={activePurchaseTab !== "expenses"} className="lg:col-span-2 min-w-0 space-y-4 rounded-2xl border border-[#d6e1df] bg-white p-5 shadow-sm">
                <div className="flex flex-col gap-3 border-b border-slate-100 pb-3 sm:flex-row sm:items-center sm:justify-between"><div><h2 className="text-lg font-bold text-slate-900">Expenses ({filteredExpenses.length})</h2><p className="text-xs text-slate-500">Independent expense records; these do not create stock or supplier balances.</p></div><div className="flex flex-wrap gap-2"><button type="button" onClick={exportExpensesCsv} className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold">Export CSV</button><button type="button" onClick={exportExpensesPdf} className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold">Export PDF</button><button type="button" onClick={() => openExpenseForm()} className="rounded-lg bg-[#14645b] px-4 py-2 text-xs font-semibold text-white">+ Add Expense</button></div></div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4"><div className="rounded-xl bg-[#eaf3ef] p-4"><p className="text-xs text-slate-600">Total spent</p><p className="mt-1 text-xl font-bold">KSh {expenseTotal.toLocaleString(undefined, { maximumFractionDigits: 2 })}</p></div><div className="rounded-xl bg-slate-50 p-4"><p className="text-xs text-slate-600">Number of entries</p><p className="mt-1 text-xl font-bold">{filteredExpenses.length}</p></div><div className="rounded-xl bg-slate-50 p-4"><p className="text-xs text-slate-600">Biggest expense type</p><p className="mt-1 truncate text-base font-bold">{biggestExpenseType?.[0] || "—"}</p><p className="text-xs text-slate-500">{biggestExpenseType ? `KSh ${biggestExpenseType[1].toLocaleString()}` : "No entries"}</p></div><div className="rounded-xl bg-slate-50 p-4"><p className="text-xs text-slate-600">Payment sources</p><div className="mt-1 space-y-1">{Object.entries(expenseSourceTotals).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([name, amount]) => <p key={name} className="flex justify-between gap-2 text-xs"><span className="truncate">{name}</span><b>KSh {amount.toLocaleString()}</b></p>)}{!Object.keys(expenseSourceTotals).length && <p className="text-sm">—</p>}</div></div></div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4"><label className="text-xs font-semibold text-slate-600">From<input type="date" className="mt-1 w-full rounded-lg border border-slate-300 p-2" value={expenseFilters.from} onChange={(e) => setExpenseFilters((f) => ({ ...f, from: e.target.value }))} /></label><label className="text-xs font-semibold text-slate-600">To<input type="date" className="mt-1 w-full rounded-lg border border-slate-300 p-2" value={expenseFilters.to} onChange={(e) => setExpenseFilters((f) => ({ ...f, to: e.target.value }))} /></label><label className="text-xs font-semibold text-slate-600">Expense type<select className="mt-1 w-full rounded-lg border border-slate-300 p-2" value={expenseFilters.expenseType} onChange={(e) => setExpenseFilters((f) => ({ ...f, expenseType: e.target.value }))}><option value="all">All types</option>{expenseTypes.map((v) => <option key={v}>{v}</option>)}</select></label><label className="text-xs font-semibold text-slate-600">Payment category<select className="mt-1 w-full rounded-lg border border-slate-300 p-2" value={expenseFilters.paymentCategory} onChange={(e) => setExpenseFilters((f) => ({ ...f, paymentCategory: e.target.value }))}><option value="all">All categories</option>{["M-Pesa", "Cash", "Bank", "Card", "Other"].map((v) => <option key={v}>{v}</option>)}</select></label><label className="text-xs font-semibold text-slate-600">Payment source<select className="mt-1 w-full rounded-lg border border-slate-300 p-2" value={expenseFilters.paymentSource} onChange={(e) => setExpenseFilters((f) => ({ ...f, paymentSource: e.target.value }))}><option value="all">All sources</option>{expenseSources.map((v) => <option key={v}>{v}</option>)}</select></label><label className="text-xs font-semibold text-slate-600">Whom paid<select className="mt-1 w-full rounded-lg border border-slate-300 p-2" value={expenseFilters.payee} onChange={(e) => setExpenseFilters((f) => ({ ...f, payee: e.target.value }))}><option value="all">All payees</option>{expensePayees.map((v) => <option key={v}>{v}</option>)}</select></label><label className="text-xs font-semibold text-slate-600 sm:col-span-2">Search<input className="mt-1 w-full rounded-lg border border-slate-300 p-2" placeholder="Search type, payee, details, remarks..." value={expenseFilters.search} onChange={(e) => setExpenseFilters((f) => ({ ...f, search: e.target.value }))} /></label></div>
                <div className="overflow-x-auto rounded-xl border border-slate-200"><table className="w-full min-w-[1050px] text-left text-sm"><thead className="bg-[#eaf3ef] text-xs uppercase text-slate-600"><tr>{["Date", "Expense type", "Whom paid", "Details", "Payment category", "Payment source", "Amount", "Remarks", "Actions"].map((v) => <th key={v} className="whitespace-nowrap p-3">{v}</th>)}</tr></thead><tbody className="divide-y divide-slate-100">{Object.entries(filteredExpenses.reduce((groups, item) => { const day = String(item.date || "").slice(0, 10); (groups[day] ||= []).push(item); return groups; }, {})).map(([day, items]) => <React.Fragment key={day}><tr className="bg-slate-50"><th colSpan="9" className="px-3 py-2 text-left text-xs font-bold">{day} <span className="font-normal text-slate-500">· {items.length} entries · Daily subtotal: KSh {items.reduce((sum, e) => sum + (Number(e.amount) || 0), 0).toLocaleString()}</span></th></tr>{items.map((e) => <tr key={e._id} className="hover:bg-slate-50"><td className="whitespace-nowrap p-3">{day}</td><td className="p-3 font-semibold">{e.expenseType || e.category || "—"}</td><td className="p-3">{e.payee || "—"}</td><td className="p-3">{e.details || "—"}</td><td className="p-3">{e.paymentCategory || "—"}</td><td className="p-3">{e.paymentSource || "—"}</td><td className="whitespace-nowrap p-3 font-semibold">KSh {Number(e.amount || e.totalCost || 0).toLocaleString()}</td><td className="p-3">{e.remarks || "—"}</td><td className="whitespace-nowrap p-3"><div className="flex gap-2"><button type="button" onClick={() => openExpenseForm(e)} className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold">Edit</button><button type="button" onClick={() => deleteExpense(e)} className="rounded-lg bg-red-50 px-3 py-1.5 text-xs font-semibold text-red-600">Delete</button></div></td></tr>)}</React.Fragment>)}{filteredExpenses.length === 0 && <tr><td colSpan="9" className="p-8 text-center text-sm text-slate-500">No expenses match the selected filters.</td></tr>}</tbody></table></div>
                <div className="rounded-xl border border-slate-200 p-4"><h3 className="mb-2 text-sm font-bold">Expense type breakdown</h3>{Object.entries(expenseTypeTotals).sort((a, b) => b[1] - a[1]).map(([name, amount]) => <div key={name} className="flex justify-between border-b border-slate-100 py-2 text-sm"><span>{name}</span><b>KSh {amount.toLocaleString()}</b></div>)}{!Object.keys(expenseTypeTotals).length && <p className="text-sm text-slate-500">No expense breakdown for this period.</p>}</div>
              </section>

              <div id="history-tab-panel" role="tabpanel" hidden={activePurchaseTab !== "history"} className="purchase-history-report lg:col-span-2 min-w-0 space-y-4 rounded-2xl border border-[#d6e1df] bg-white p-6 shadow-sm">
                <div className="flex flex-col gap-3 border-b border-slate-100 pb-3 sm:flex-row sm:items-center sm:justify-between">
                  <h2 className="text-lg font-bold text-slate-900">Purchase History ({sortedPurchases.length})</h2>
                  <div className="purchase-history-toolbar flex flex-wrap items-center gap-2">
                    <button type="button" onClick={printPurchaseHistory} className="rounded-lg border border-[#bdcecf] bg-white px-3 py-1.5 text-xs font-semibold text-[#133e42] hover:bg-[#eaf3ef]">Print</button>
                    <button type="button" onClick={downloadPurchaseCSV} className="rounded-lg border border-[#bdcecf] bg-white px-3 py-1.5 text-xs font-semibold text-[#133e42] hover:bg-[#eaf3ef]">Export CSV</button>
                    <button type="button" onClick={downloadPurchasePDF} className="rounded-lg bg-[#14645b] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#10534d]">Export PDF</button>
                  </div>
                </div>
                {renderPurchaseFilters({
                  toolbarClass: "purchase-history-toolbar",
                  gridClass: "sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-6",
                  includeGroupingAndSort: true,
                })}
                <div className="overflow-x-auto rounded-xl border border-slate-200">
                  <table className="w-full min-w-[1500px] text-left text-sm">
                    <thead className="bg-[#eaf3ef] text-xs uppercase text-slate-600">
                      <tr>{["Date", "Item", "Supplier", "Qty", "Unit Cost", "Amount", "Status", "Mode", "Invoice", "Department", "Type", "Pay Date", "Actions"].map((heading) => <th key={heading} className="whitespace-nowrap p-3">{heading}</th>)}</tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {groupedHistoryPurchases.map((group) => (
                        <React.Fragment key={group.key}>
                          {historyFilters.groupBy !== "none" && (
                            <tr className="bg-slate-50">
                              <th colSpan="13" className="border-y border-slate-200 px-3 py-2 text-left text-xs font-bold uppercase text-slate-700">
                                {group.label} <span className="font-normal normal-case text-slate-500">({group.purchases.length} records)</span>
                              </th>
                            </tr>
                          )}
                          {group.purchases.map((purchase) => {
                            const outstanding = getPurchaseOutstanding(purchase);
                            const paid = getPurchasePaidAmount(purchase);
                            const latestPayment = getLatestPurchasePayment(purchase);
                            const paymentDate = purchase.paymentDate || latestPayment?.date;
                            const status = outstanding === 0 ? "Paid" : paid > 0 ? "Partial" : "Unpaid";
                            const mode = [latestPayment?.method || purchase.latestPaymentMethod || purchase.modeOfPayment, latestPayment?.channel || purchase.paymentChannel].filter(Boolean).join(" / ");
                            const recordType = purchase.entryType === "stock" ? "Inventory" : purchase.entryType === "expense" ? "Expense" : "Purchase";
                            return (
                              <tr key={purchase._id} className="hover:bg-slate-50">
                                <td className="whitespace-nowrap p-3">{new Date(purchase.date).toLocaleDateString()}</td>
                                <td className="p-3">{purchase.item || "\u2014"}</td>
                                <td className="p-3">{purchase.supplierName || "Unspecified Supplier"}</td>
                                <td className="whitespace-nowrap p-3">{purchase.quantity} {purchase.units || ""}</td>
                                <td className="whitespace-nowrap p-3">Ksh {formatCurrency(getPurchaseUnitCost(purchase))}</td>
                                <td className="whitespace-nowrap p-3">Ksh {formatCurrency(purchase.totalCost)}</td>
                                <td className="p-3"><span className={`rounded-full px-2 py-1 text-xs font-semibold ${outstanding > 0 ? "bg-amber-100 text-amber-800" : "bg-emerald-100 text-emerald-800"}`}>{status}</span></td>
                                <td className="p-3">{mode || "\u2014"}</td>
                                <td className="p-3">{purchase.notes || "\u2014"}</td>
                                <td className="p-3">{purchase.source || "Unassigned"}</td>
                                <td className="p-3">{recordType}</td>
                                <td className="whitespace-nowrap p-3">{paymentDate && Number.isFinite(Date.parse(paymentDate)) ? new Date(paymentDate).toLocaleDateString() : "\u2014"}</td>
                                <td className="whitespace-nowrap p-3"><div className="flex gap-2">
                                  <button type="button" onClick={() => setPrintPurchase(purchase)} className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50">Print</button>
                                  {outstanding > 0 && <button type="button" onClick={() => openPaymentForm(purchase)} className="rounded-lg bg-[#14645b] px-3 py-1.5 text-xs font-semibold text-white">Pay</button>}
                                  <button type="button" onClick={() => handleDelete(purchase)} className="rounded-lg bg-red-50 px-3 py-1.5 text-xs font-semibold text-red-600 hover:bg-red-100">Delete</button>
                                </div></td>
                              </tr>
                            );
                          })}
                        </React.Fragment>
                      ))}
                      {sortedPurchases.length === 0 && <tr><td colSpan="13" className="p-6 text-center text-sm text-slate-500">No purchases recorded in this date range.</td></tr>}
                    </tbody>
                  </table>
                </div>
              </div>

              <div hidden={activePurchaseTab !== "dues"} className="lg:col-span-2 space-y-4 rounded-2xl border border-[#d6e1df] bg-white p-6 shadow-sm">
                <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                  <h2 className="text-lg font-bold text-slate-900">🏢 Approved Suppliers</h2>
                  <span className="text-[10px] bg-slate-100 px-2 py-1 rounded-full">{suppliers.length} Active</span>
                </div>

                <div className="space-y-3">
                  {suppliers.map(s => (
                    <div
                      key={s._id}
                      className="p-3 bg-slate-50 border border-slate-200/80 rounded-xl text-xs space-y-1"
                    >
                      <div className="flex items-center justify-between gap-3">
                        <div className="font-bold text-slate-900 text-sm">
                          {s.name}
                        </div>

                        <button
                          type="button"
                          onClick={() => deleteSupplier(s)}
                          className="shrink-0 text-slate-400 hover:text-red-600 transition"
                          title={`Delete ${s.name}`}
                          aria-label={`Delete ${s.name}`}
                        >
                          Delete
                        </button>
                      </div>
                      {s.name && <div className="text-slate-600">🏢 {s.name}</div>}
                      {s.contactPerson && <div className="text-slate-600">👤 {s.contactPerson}</div>}
                      {s.krapin && <div className="text-slate-600"> {s.krapin}</div>}
                      {s.idNumber && <div className="text-slate-600">ID: {s.idNumber}</div>}
                      {s.phone && <div className="text-slate-600">📞 {s.phone}</div>}
                      {s.email && <div className="text-slate-500">✉️ {s.email}</div>}
                      {s.address && <div className="text-slate-500">📍 {s.address}</div>}
                    </div>
                  ))}
                </div>
              </div>
              <section id="payments-tab-panel" role="tabpanel" hidden={activePurchaseTab !== "payments"} className="payments-report lg:col-span-2 min-w-0 space-y-4 rounded-2xl border border-[#d6e1df] bg-white p-6 shadow-sm">
                <div className="flex flex-col gap-3 border-slate-100 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <h2 className="text-lg font-bold text-[#133e42]">Payments Reports</h2>
                    <p className="mt-1 text-xs text-slate-500">Filter purchases to review payment activity and purchase totals.</p>
                    <div className="payments-report-toolbar pt-3 flex flex-wrap items-center gap-2 w-full justify-start">
                      <button type="button" onClick={printPaymentsReport} className="rounded-lg border border-[#bdcecf] bg-white px-3 py-1.5 text-xs font-semibold text-[#133e42] hover:bg-[#eaf3ef]">Print report</button>
                      <button type="button" onClick={downloadPaymentCSV} className="rounded-lg border border-[#bdcecf] bg-white px-3 py-1.5 text-xs font-semibold text-[#133e42] hover:bg-[#eaf3ef]">Export payments CSV</button>
                      <button type="button" onClick={downloadPaymentPDF} className="rounded-lg bg-[#14645b] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#10534d]">Export payments PDF</button>
                    </div>
                  </div>
                  <div className="payments-summary-grid grid gap-2 grid-cols-3 border-b border-slate-100 pb-4">
                    <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                      <div className="text-xs font-semibold uppercase tracking-wide text-slate-600">Purchase total</div>
                      <div className="mt-1 text-lg font-black text-slate-900">Ksh {formatCurrency(reportTotal)}</div>
                    </div>
                    <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3">
                      <div className="text-xs font-semibold uppercase tracking-wide text-emerald-800">Payments recorded</div>
                      <div className="mt-1 text-lg font-black text-emerald-950">Ksh {formatCurrency(reportPaid)}</div>
                    </div>
                    <div className="rounded-xl border border-amber-200 bg-amber-50 p-3">
                      <div className="text-xs font-semibold uppercase tracking-wide text-amber-800">Outstanding</div>
                      <div className="mt-1 text-lg font-black text-amber-950">Ksh {formatCurrency(reportOutstanding)}</div>
                    </div>
                  </div>
                </div>

                {renderPurchaseFilters({
                  toolbarClass: "payments-report-toolbar",
                  gridClass: "sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-5",
                })}
                <div className="overflow-x-auto rounded-xl border border-slate-200">
                  <table className="w-full min-w-[1000px] text-left text-sm">
                    <thead className="bg-[#eaf3ef] text-xs uppercase text-slate-600">
                      <tr>{["Payment Date", "Supplier", "Item", "Amount", "Method", "Reference", "Inv. Number", "Department"].map((heading) => <th key={heading} className="whitespace-nowrap p-3">{heading}</th>)}</tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {paymentActivity.map((payment) => (
                        <tr key={payment.id} className="hover:bg-slate-50">
                          <td className="whitespace-nowrap p-3">{payment.date && Number.isFinite(Date.parse(payment.date)) ? new Date(payment.date).toLocaleDateString() : "—"}</td>
                          <td className="p-3">{payment.purchase.supplierName || "Unspecified Supplier"}</td>
                          <td className="p-3">{payment.purchase.item || "—"}</td>
                          <td className="whitespace-nowrap p-3">Ksh {formatCurrency(payment.amount)}</td>
                          <td className="p-3">{payment.method}</td>
                          <td className="p-3">{payment.reference || "—"}</td>
                          <td className="p-3">{payment.purchase.notes || "—"}</td>
                          <td className="p-3">{payment.purchase.source || "Unassigned"}</td>
                        </tr>
                      ))}
                      {paymentActivity.length === 0 && <tr><td colSpan="8" className="p-6 text-center text-sm text-slate-500">No payments match the current purchase filters.</td></tr>}
                    </tbody>
                  </table>
                </div>
              </section>
            </div>
          </div>
        </div>

        {showUnitCostCalculator && (
          <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-sm">
            <section
              role="dialog"
              aria-modal="true"
              aria-labelledby="unit-cost-calculator-title"
              className="w-full max-w-sm space-y-3 rounded-2xl bg-white p-5 shadow-xl"
            >
              <div className="flex items-center justify-between">
                <h3 id="unit-cost-calculator-title" className="font-bold text-slate-900">Unit cost calculator</h3>
                <button
                  type="button"
                  onClick={() => setShowUnitCostCalculator(false)}
                  className="text-slate-400 hover:text-slate-700"
                  aria-label="Close unit cost calculator"
                >
                  ✕
                </button>
              </div>
              <input
                autoFocus
                aria-label="Cost calculation"
                value={unitCostExpression}
                onChange={(event) => setUnitCostExpression(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    handleUnitCostCalculatorKey("Use");
                  }
                }}
                className="w-full rounded-lg border border-slate-300 p-3 text-right text-lg"
                placeholder="Enter a cost calculation"
              />
              <p role="status" className="min-h-5 text-sm text-slate-600">
                {unitCostExpression
                  ? parseUnitCostExpression(unitCostExpression) === null
                    ? "Enter a valid calculation with a non-negative result."
                    : `Result: Ksh ${formatCurrency(parseUnitCostExpression(unitCostExpression))}`
                  : ""}
              </p>
              <div className="grid grid-cols-4 gap-2">
                {["7", "8", "9", "÷", "4", "5", "6", "×", "1", "2", "3", "−", "0", ".", "=", "+", "C", "⌫", "Cancel", "Use"].map((key) => (
                  <button
                    key={key}
                    type="button"
                    disabled={key === "Use" && parseUnitCostExpression(unitCostExpression) === null}
                    onClick={() => handleUnitCostCalculatorKey(key)}
                    className={`rounded-lg border border-slate-200 px-2 py-2 text-sm font-semibold hover:bg-slate-50 disabled:opacity-40 ${key === "Use" ? "bg-emerald-700 text-white hover:bg-emerald-800" : ""}`}
                  >
                    {key}
                  </button>
                ))}
              </div>
            </section>
          </div>
        )}

        {showSupplierModal && (
          <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-sm z-50 flex items-center justify-center p-4">
            <form onSubmit={handleAddSupplier} className="bg-white rounded-2xl border border-[#d6e1df] shadow-xl max-w-lg w-full p-6 space-y-4">
              <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                <h3 className="font-bold text-slate-900 text-base">
                  🏢 Add New Supplier Record
                </h3>
                <button type="button" onClick={() => setShowSupplierModal(false)} className="text-slate-400 hover:text-slate-600">✕</button>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">Company / Business Name *</label>
                  <input
                    required
                    maxLength="150"
                    placeholder="e.g. Kenya Seed Company"
                    value={supplierForm.name}
                    onChange={(e) => setSupplierForm({ ...supplierForm, name: e.target.value })}
                    className="w-full p-2 border border-slate-300 rounded-lg text-sm"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">Contact Person</label>
                  <input
                    placeholder="e.g. Jane Doe"
                    value={supplierForm.contactPerson}
                    onChange={(e) => setSupplierForm({ ...supplierForm, contactPerson: e.target.value })}
                    className="w-full p-2 border border-slate-300 rounded-lg text-sm"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">KRA PIN</label>
                  <input
                    placeholder="e.g. P051234567A"
                    value={supplierForm.krapin}
                    onChange={(e) => setSupplierForm({ ...supplierForm, krapin: e.target.value })}
                    className="w-full p-2 border border-slate-300 rounded-lg text-sm"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">Phone Number</label>
                  <input
                    type="tel"
                    maxLength="40"
                    placeholder="e.g. +254 700 000 000"
                    value={supplierForm.phone}
                    onChange={(e) => setSupplierForm({ ...supplierForm, phone: e.target.value })}
                    className="w-full p-2 border border-slate-300 rounded-lg text-sm"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">Email Address</label>
                  <input
                    type="email"
                    placeholder="e.g. sales@supplier.co.ke"
                    value={supplierForm.email}
                    onChange={(e) => setSupplierForm({ ...supplierForm, email: e.target.value })}
                    className="w-full p-2 border border-slate-300 rounded-lg text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">ID Number</label>
                  <input
                    maxLength="60"
                    placeholder="Optional business / contact ID"
                    value={supplierForm.idNumber}
                    onChange={(e) => setSupplierForm({ ...supplierForm, idNumber: e.target.value })}
                    className="w-full p-2 border border-slate-300 rounded-lg text-sm"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-slate-600 mb-1">Address</label>
                  <input
                    maxLength="250"
                    placeholder="Optional postal or physical address"
                    value={supplierForm.address}
                    onChange={(e) => setSupplierForm({ ...supplierForm, address: e.target.value })}
                    className="w-full p-2 border border-slate-300 rounded-lg text-sm"
                  />
                </div>
              </div>

              <div className="flex gap-2 pt-2 justify-end">
                <button type="button" onClick={() => setShowSupplierModal(false)} className="px-4 py-2 text-slate-600 hover:bg-slate-100 rounded-xl text-sm font-semibold">Cancel</button>
                <button type="submit" disabled={busy.supplier} className="px-4 py-2 bg-[#14645b] text-white rounded-xl hover:bg-[#10534d] transition text-sm font-semibold disabled:opacity-60">{busy.supplier ? "Saving…" : "Save Supplier"}</button>
              </div>
            </form>
          </div>
        )}
        {(paymentPurchase || paymentGroup) && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-sm">
            <form onSubmit={saveSupplierPayment} className="w-full max-w-md space-y-4 rounded-2xl border border-[#d6e1df] bg-white p-6 shadow-xl">
              <div className="flex items-start justify-between border-b border-slate-100 pb-3">
                <div>
                  <h3 className="font-bold text-slate-900">Record supplier payment</h3>
                  <p className="mt-1 text-xs text-slate-500">
                    {paymentGroup
                      ? `${paymentGroup.supplierName} · ${paymentGroup.due.length} ${paymentGroup.due.length === 1 ? "purchase" : "purchases"} in view`
                      : `${paymentPurchase.supplierName} · ${paymentPurchase.item}`}
                  </p>
                  <p className="mt-1 text-sm font-semibold text-amber-800">
                    Outstanding Ksh {formatCurrency(paymentDueTotal)}
                  </p>
                </div>
                <button type="button" onClick={() => closePayment()} className="text-slate-400 hover:text-slate-700" aria-label="Close payment form">✕</button>
              </div>
              <label className="block text-xs font-semibold text-slate-600">
                Amount paid (Ksh){paymentGroup ? " — full amount clears every purchase listed" : ""}
                <input
                  autoFocus
                  required
                  type="number"
                  min="0.01"
                  max={paymentDueTotal}
                  step="0.01"
                  value={paymentForm.amount}
                  onChange={(e) => setPaymentForm({ ...paymentForm, amount: e.target.value })}
                  className="mt-1 w-full rounded-lg border border-slate-300 p-2 text-sm"
                />
              </label>
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block text-xs font-semibold text-slate-600">
                  Payment method
                  <select value={paymentForm.method} onChange={(e) => setPaymentForm({ ...paymentForm, method: e.target.value })} className="mt-1 w-full rounded-lg border border-slate-300 bg-white p-2 text-sm">
                    <option value="Mpesa">M-Pesa</option>
                    <option value="Cash">Cash</option>
                    <option value="Bank">Bank transfer</option>
                    <option value="Other">Other</option>
                  </select>
                </label>
                <label className="block text-xs font-semibold text-slate-600">
                  Payment date
                  <input type="date" required value={paymentForm.date} onChange={(e) => setPaymentForm({ ...paymentForm, date: e.target.value })} className="mt-1 w-full rounded-lg border border-slate-300 p-2 text-sm" />
                </label>
              </div>
              <label className="block text-xs font-semibold text-slate-600">
                Reference (optional)
                <input value={paymentForm.reference} onChange={(e) => setPaymentForm({ ...paymentForm, reference: e.target.value })} className="mt-1 w-full rounded-lg border border-slate-300 p-2 text-sm" />
              </label>
              <div className="flex justify-end gap-2">
                <button type="button" onClick={() => closePayment()} className="rounded-xl px-4 py-2 text-sm font-semibold text-slate-600 hover:bg-slate-100">Cancel</button>
                <button type="submit" disabled={busy.payment} className="rounded-xl bg-[#14645b] px-4 py-2 text-sm font-semibold text-white hover:bg-[#10534d] disabled:opacity-60">{busy.payment ? "Saving…" : "Save payment"}</button>
              </div>
            </form>
          </div>
        )}
        {Array.isArray(scheduleTargetPurchases) && scheduleTargetPurchases.length > 0 && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-sm"
            onClick={(event) => {
              if (event.target === event.currentTarget && !isSavingSchedule) {
                setScheduleTargetPurchases(null);
              }
            }}
          >
            <form
              role="dialog"
              aria-modal="true"
              aria-labelledby="schedule-payments-title"
              onSubmit={saveScheduledPayments}
              className="w-full max-w-lg space-y-4 rounded-2xl border border-[#d6e1df] bg-white p-6 shadow-xl"
            >
              <div className="flex items-start justify-between border-b border-slate-100 pb-3">
                <div>
                  <h3 id="schedule-payments-title" className="font-bold text-slate-900">
                    {scheduleTargetPurchases.every((purchase) => getPurchasePayOnDate(purchase))
                      ? "Reschedule supplier payments"
                      : "Schedule supplier payments"}
                  </h3>
                  <p className="mt-1 text-xs text-slate-500">
                    {scheduleTargetPurchases.length} {scheduleTargetPurchases.length === 1 ? "purchase" : "purchases"} selected · Total outstanding Ksh{" "}
                    {formatCurrency(
                      scheduleTargetPurchases.reduce(
                        (sum, purchase) => sum + getPurchaseOutstanding(purchase),
                        0
                      )
                    )}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={isSavingSchedule}
                  onClick={() => setScheduleTargetPurchases(null)}
                  className="text-slate-400 hover:text-slate-700 disabled:opacity-40"
                  aria-label="Close schedule modal"
                >
                  ✕
                </button>
              </div>
              <div className="max-h-48 divide-y divide-slate-100 overflow-y-auto rounded-xl border border-slate-200 bg-slate-50 px-3">
                {scheduleTargetPurchases.map((purchase) => {
                  const existingPayOn = getPurchasePayOnDate(purchase);
                  return (
                    <div key={purchase._id} className="flex items-center justify-between gap-3 py-2 text-xs">
                      <div className="min-w-0">
                        <div className="truncate font-semibold text-slate-800">
                          {purchase.supplierName || "Unspecified Supplier"} · {purchase.item}
                        </div>
                        <div className="text-slate-500">
                          Purchased {new Date(purchase.date).toLocaleDateString()}
                          {existingPayOn ? ` · Current Pay on: ${formatScheduleDate(existingPayOn)}` : ""}
                        </div>
                      </div>
                      <span className="shrink-0 font-bold text-amber-900">
                        Ksh {formatCurrency(getPurchaseOutstanding(purchase))}
                      </span>
                    </div>
                  );
                })}
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5 text-xs">
                  <div className="font-semibold text-slate-600">Processed on</div>
                  <div className="mt-1 font-bold text-slate-900">{formatScheduleDate(todayKey)}</div>
                  <div className="mt-0.5 text-[11px] text-slate-500">Recorded as today when initiated</div>
                </div>
                <label className="block text-xs font-semibold text-slate-600">
                  Pay on *
                  <input
                    autoFocus
                    required
                    type="date"
                    value={schedulePayOn}
                    onChange={(event) => setSchedulePayOn(event.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 p-2 text-sm"
                  />
                </label>
              </div>
              {schedulePayOn && normalizeDateKey(schedulePayOn) < todayKey && (
                <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                  Note: A Pay on date earlier than today will mark unpaid purchases as overdue.
                </p>
              )}
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  disabled={isSavingSchedule}
                  onClick={() => setScheduleTargetPurchases(null)}
                  className="rounded-xl px-4 py-2 text-sm font-semibold text-slate-600 hover:bg-slate-100 disabled:opacity-40"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSavingSchedule}
                  className="rounded-xl bg-[#14645b] px-4 py-2 text-sm font-semibold text-white hover:bg-[#10534d] disabled:opacity-50"
                >
                  {isSavingSchedule ? "Saving..." : "Save schedule"}
                </button>
              </div>
            </form>
          </div>
        )}
        {printPurchase && (
          <div className="purchase-print">
            <h1>{businessName}</h1>
            <strong>Purchase {printDue > 0 ? "Invoice" : "Receipt"}</strong>
            <p>Document: {printPurchase.notes || printPurchase.paymentReference || printPurchase._id}</p>
            <p>Date: {new Date(printPurchase.date).toLocaleDateString()} · Supplier: {printPurchase.supplierName || "Unspecified Supplier"}</p>
            {printPurchase.supplierPin && <p>Supplier KRA PIN: {printPurchase.supplierPin}</p>}
            <table>
              <thead>
                <tr><th>Item</th><th>Quantity</th><th>Unit cost</th><th>Category</th><th>Location</th><th>Amount</th></tr>
              </thead>
              <tbody>
                {printLines.map((purchase) => (
                  <tr key={purchase._id}>
                    <td>{purchase.item}</td>
                    <td>{purchase.quantity} {purchase.units || ""}</td>
                    <td>{formatCurrency(getPurchaseUnitCost(purchase))}</td>
                    <td>{purchase.category || "Other"}</td>
                    <td>{purchase.location || "—"}</td>
                    <td>{formatCurrency(purchase.totalCost)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="purchase-print-total">
              Total KSh {formatCurrency(printTotal)} · Paid KSh {formatCurrency(printPaid)} · Due KSh {formatCurrency(printTotal - printPaid)}
            </div>
            <p>Payment method: {getLatestPurchasePayment(printPurchase)?.method || printPurchase.latestPaymentMethod || printPurchase.modeOfPayment || "Not recorded"}{getLatestPurchasePayment(printPurchase)?.channel || printPurchase.paymentChannel ? ` · ${getLatestPurchasePayment(printPurchase)?.channel || printPurchase.paymentChannel}` : ""}{getLatestPurchasePayment(printPurchase)?.reference || printPurchase.paymentReference ? ` · Ref: ${getLatestPurchasePayment(printPurchase)?.reference || printPurchase.paymentReference}` : ""}</p>
            <p>Thank you.</p>
          </div>
        )}
      </div>
    </>
  );
}

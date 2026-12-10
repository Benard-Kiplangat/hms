import React, { useEffect, useRef, useState } from "react";
import { db, getSuppliers, addSupplier } from "../db";
import { useBusinessConfig } from "../config";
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
  modeOfPayment: "Mpesa",
  paymentChannel: "",
  paymentReference: "",
  paymentStatus: "paid",
  purchaseDate: new Date().toISOString().slice(0, 10),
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
  Math.round(Math.max(0, (Number(purchase?.totalCost) || 0) - getPurchasePaidAmount(purchase)) * 100) / 100;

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
  const [activePurchaseTab, setActivePurchaseTab] = useState("history");
  const [purchaseHistory, setPurchaseHistory] = useState([]);
  const [suppliers, setSuppliers] = useState([]);
  const [showSupplierModal, setShowSupplierModal] = useState(false);
  const [supplierForm, setSupplierForm] = useState({ name: "", phone: "", email: "", contactPerson: "", krapin: "", address: "", idNumber: "" });
  const [duesQuery, setDuesQuery] = useState("");
  const [duesSupplierFilter, setDuesSupplierFilter] = useState("all");
  const [duesStatusFilter, setDuesStatusFilter] = useState("unpaid");
  const [duesProcessedOnFilter, setDuesProcessedOnFilter] = useState("");
  const [duesPayOnFilter, setDuesPayOnFilter] = useState("");
  const [selectedDuesIds, setSelectedDuesIds] = useState([]);
  const [scheduleTargetPurchases, setScheduleTargetPurchases] = useState(null);
  const [schedulePayOn, setSchedulePayOn] = useState("");
  const [isSavingSchedule, setIsSavingSchedule] = useState(false);
  const [paymentPurchase, setPaymentPurchase] = useState(null);
  const [paymentForm, setPaymentForm] = useState({ amount: "", method: "Mpesa", reference: "", date: new Date().toISOString().slice(0, 10) });
  const [printPurchase, setPrintPurchase] = useState(null);
  const [printTimestamp, setPrintTimestamp] = useState("");
  const [dateFrom, setDateFrom] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() - 30);
    return d.toISOString().slice(0, 10);
  });
  const [dateTo, setDateTo] = useState(() => new Date().toISOString().slice(0, 10));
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
  const [isBulkMode, setIsBulkMode] = useState(false);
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
      const [datedResult, legacyResult] = await Promise.all([
        db.allDocs({
          include_docs: true,
          startkey: startKey ? `purchase:${startKey}` : "purchase:",
          endkey: endKey ? `purchase:${endKey}\uffff` : "purchase:\uffff",
        }),
        db.allDocs({
          include_docs: true,
          startkey: "purchase:",
          endkey: "purchase:\uffff",
        }),
      ]);
      const datedPurchases = datedResult.rows
        .map((row) => row.doc)
        .filter((doc) => doc?.type === "purchase" && isInRange(doc));
      const legacyPurchases = legacyResult.rows
        .map((row) => row.doc)
        .filter((doc) =>
          doc?.type === "purchase" &&
          !/^purchase:\d{4}-\d{2}-\d{2}:/.test(doc._id || "") &&
          isInRange(doc)
        );
      if (requestId === purchaseLoadId.current) {
        const purchasesById = new Map(
          [...datedPurchases, ...legacyPurchases].map((purchase) => [purchase._id, purchase])
        );
        setPurchaseHistory([...purchasesById.values()].sort(
          (a, b) => new Date(b.date) - new Date(a.date)
        ));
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

  const handleChange = (field, value) => {
    if (field === "item") {
      const matchingProducts = products.filter(
        (product) => String(product.name || "").trim().toLowerCase() === value.trim().toLowerCase()
      );
      const product = matchingProducts.find(
        (candidate) => String(candidate.unit || "").trim().toLowerCase() === form.units.trim().toLowerCase()
      ) || matchingProducts[0];
      setForm((prev) => ({
        ...prev,
        item: value,
        productId: product?._id || "",
        source: product
          ? getProductSources(product).includes(prev.source)
            ? prev.source
            : getProductSources(product)[0] || prev.source
          : prev.source,
        units: product?.unit || prev.units,
      }));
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
          : prev.modeOfPayment === "Credit"
            ? "Mpesa"
            : prev.modeOfPayment,
        paymentChannel: value === "unpaid" ? "" : prev.paymentChannel,
      }));
      return;
    }
    if (field === "modeOfPayment") {
      setForm((prev) => ({
        ...prev,
        modeOfPayment: value,
        paymentChannel: "",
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

  const handleSave = async () => {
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
      form.paymentStatus === "paid" &&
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
    const initialPaidAmount = form.paymentStatus === "paid" ? totalCost : 0;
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
      digitaxSupplierId: supplierObj ? supplierObj.digitaxSupplierId : null,
      quantity,
      units,
      location: form.location,
      unitCost,
      modeOfPayment: form.paymentStatus === "paid" ? form.modeOfPayment : "Credit",
      paymentChannel: form.paymentStatus === "paid" ? form.paymentChannel : "",
      paymentReference: form.paymentStatus === "paid" ? form.paymentReference : "",
      totalCost,
      notes: form.notes.trim(),
      date: purchaseTimestamp,
      paymentStatus: form.paymentStatus,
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

  const handleAddSupplier = async (event) => {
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
      form.paymentStatus === "paid" &&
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
      digitaxSupplierId: supplierObj ? supplierObj.digitaxSupplierId : null,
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
      notes: form.notes.trim(),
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
      entryType: prev.entryType,
      source: prev.source,
    }));
    showToast(`Added "${itemToAdd.item}" to bulk batch`);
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

  const handleSaveBatch = async () => {
    if (batchItems.length === 0) {
      alert("Please add at least one item to the bulk batch before saving.");
      return;
    }

    const batchId = `batch:${Date.now()}:${Math.floor(Math.random() * 1000)}`;
    const records = batchItems.map((item, index) => ({
      _id: `purchase:${item.purchaseDate}:${Date.now()}:${index}:${Math.floor(Math.random() * 1000)}`,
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
      digitaxSupplierId: item.digitaxSupplierId,
      quantity: item.quantity,
      units: item.units,
      location: item.location,
      unitCost: item.unitCost,
      modeOfPayment: item.paymentStatus === "paid" ? item.modeOfPayment : "Credit",
      paymentChannel: item.paymentStatus === "paid" ? item.paymentChannel : "",
      paymentReference: item.paymentStatus === "paid" ? item.paymentReference : "",
      totalCost: item.totalCost,
      notes: item.notes,
      date: new Date(`${item.purchaseDate}T12:00:00`).toISOString(),
      paymentStatus: item.paymentStatus,
      paidAmount: item.paymentStatus === "paid" ? item.totalCost : 0,
      paymentHistory: item.paymentStatus === "paid"
        ? [{
          amount: item.totalCost,
          method: item.modeOfPayment,
          channel: item.paymentChannel,
          reference: item.paymentReference,
          date: new Date(`${item.purchaseDate}T12:00:00`).toISOString(),
        }]
        : [],
      paymentDate: item.paymentStatus === "paid"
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

  const clearPurchaseFilters = () => {
    setHistoryFilters(DEFAULT_HISTORY_FILTERS);
    setDateFrom("");
    setDateTo("");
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
    "Purchase_Date", "Supplier", "Item", "Invoice", "Total_Cost",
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
    setPaymentPurchase(purchase);
    setPaymentForm({
      amount: outstanding.toFixed(2),
      method: "Mpesa",
      reference: "",
      date: new Date().toISOString().slice(0, 10),
    });
  };

  const saveSupplierPayment = async (event) => {
    event.preventDefault();
    if (!paymentPurchase) return;
    const amount = Number(paymentForm.amount);
    const outstanding = getPurchaseOutstanding(paymentPurchase);
    if (!Number.isFinite(amount) || amount <= 0 || amount > outstanding) {
      return alert(`Enter a payment greater than 0 and no more than Ksh ${formatCurrency(outstanding)}.`);
    }
    const paymentDate = new Date(`${paymentForm.date}T12:00:00`).toISOString();
    const paidAmount = Number((getPurchasePaidAmount(paymentPurchase) + amount).toFixed(2));
    const paymentHistory = [
      ...(Array.isArray(paymentPurchase.paymentHistory) ? paymentPurchase.paymentHistory : []),
      {
        amount,
        method: paymentForm.method,
        reference: paymentForm.reference.trim(),
        date: paymentDate,
      },
    ];
    try {
      await db.put({
        ...paymentPurchase,
        paymentHistory,
        paidAmount,
        paymentStatus: paidAmount >= Number(paymentPurchase.totalCost) ? "paid" : "unpaid",
        paymentDate: paidAmount >= Number(paymentPurchase.totalCost) ? paymentDate : null,
        latestPaymentMethod: paymentForm.method,
      });
      setPaymentPurchase(null);
      await loadPurchases(dateFrom, dateTo);
      window.dispatchEvent(new CustomEvent("bosco:db-changed", {
        detail: { types: ["purchase"] },
      }));
      showToast("Supplier payment recorded");
    } catch (error) {
      console.error("Failed to record supplier payment", error);
      alert(error.message || "Failed to record supplier payment.");
    }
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
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 rounded-2xl border border-[#133e42] bg-[#133e42] p-6 text-white shadow-sm">
          <div>
            <h1 className="flex items-center gap-2 text-2xl font-bold text-white">
              🚚 Purchases & Expenses
            </h1>
            <p className="mt-1 text-sm text-teal-50">
              Record inventory purchases and non-stock expenses, attributed to departments, products, or payees.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => { setForm(emptyForm); setShowPurchaseModal(true); }} className="rounded-xl bg-emerald-500 px-4 py-2 text-sm font-semibold text-white transition hover:bg-emerald-600">➕ Add Purchase</button>
            <button type="button" onClick={() => setShowSupplierModal(true)} className="rounded-xl bg-white px-4 py-2 text-sm font-semibold text-[#133e42] transition hover:bg-teal-50">➕ Add Supplier</button>
          </div>
        </div>
        <nav role="tablist" aria-label="Purchase workspace" className="flex overflow-x-auto border-b border-slate-200">
          {[
            { id: "history", label: "Purchase History" },
            { id: "dues", label: "Supplier Dues & Scheduling" },
            { id: "payments", label: "Payments & Reports" },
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
              {showPurchaseModal && (
                <div className="fixed inset-0 z-40 flex items-center justify-center bg-slate-900/50 p-3 backdrop-blur-sm" onClick={(event) => { if (event.target === event.currentTarget) setShowPurchaseModal(false); }}>
                  <div role="dialog" aria-modal="true" aria-labelledby="purchase-form-title" onClick={(event) => event.stopPropagation()} className="max-h-[94vh] w-full max-w-5xl overflow-y-auto rounded-2xl bg-white p-3 shadow-xl">
                    <div className="lg:col-span-2 rounded-2xl border border-[#d6e1df] bg-white p-6 shadow-sm">
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4 pb-3 border-b border-slate-100">
                        <h2 className="text-lg font-bold text-slate-900 flex items-center gap-2">
                          <span id="purchase-form-title">📝 {isBulkMode ? "Log Bulk Purchase / Expense Batch" : "Log Purchase or Expense"}</span>
                        </h2>
                        <div className="flex items-center gap-2">
                          <button type="button" onClick={() => setShowPurchaseModal(false)} className="rounded-lg px-2 py-1 text-xs font-semibold text-slate-500 hover:bg-slate-100 hover:text-slate-800" aria-label="Close purchase form">Close</button>
                          <label className="inline-flex items-center gap-2 cursor-pointer text-xs font-semibold text-slate-700 bg-slate-50 border border-slate-200 px-3 py-1.5 rounded-xl hover:bg-slate-100 transition">
                            <input
                              type="checkbox"
                              checked={isBulkMode}
                              onChange={(e) => setIsBulkMode(e.target.checked)}
                              className="rounded text-emerald-600 focus:ring-emerald-500 w-4 h-4"
                            />
                            <span>📦 Bulk Purchase Mode</span>
                          </label>
                        </div>
                      </div>

                      {isBulkMode && (
                        <div className="mb-4 p-3 bg-emerald-50/60 border border-emerald-200 rounded-xl text-xs text-emerald-900 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                          <div>
                            <span className="font-bold">Bulk Purchase Mode Active:</span> Fill the details for each item and click <strong>&quot;Add Item to Batch&quot;</strong>. Once all items are queued, click <strong>&quot;Save Entire Batch&quot;</strong>.
                          </div>
                          {batchItems.length > 0 && (
                            <span className="bg-emerald-600 text-white font-bold px-2.5 py-1 rounded-full whitespace-nowrap">
                              {batchItems.length} {batchItems.length === 1 ? "item" : "items"} queued
                            </span>
                          )}
                        </div>
                      )}

                      <form
                        onSubmit={(event) => {
                          event.preventDefault();
                          if (isBulkMode) handleAddToBatch();
                          else handleSave();
                        }}
                        className="grid grid-cols-1 md:grid-cols-2 gap-4"
                      >
                        <div>
                          <label className="block text-xs font-semibold text-slate-600 mb-1">Record Type</label>
                          <select
                            value={form.entryType}
                            onChange={(e) => handleChange("entryType", e.target.value)}
                            className="w-full p-2 border border-slate-300 rounded-lg text-sm"
                          >
                            <option value="stock">Inventory purchase — add to stock</option>
                            <option value="expense">General expense — no stock added</option>
                          </select>
                          <p className="mt-1 text-[11px] text-slate-500">
                            Stock purchases update the selected product quantity. General expenses never change inventory.
                          </p>
                        </div>

                        <div>
                          <label className="block text-xs font-semibold text-slate-600 mb-1">
                            {form.entryType === "stock" ? "Item / Inventory Product *" : "Description"}
                          </label>
                          <input
                            required
                            value={form.item}
                            onChange={(e) => handleChange("item", e.target.value)}
                            list="purchase-item-suggestions"
                            autoComplete="off"
                            className="w-full p-2 border border-slate-300 rounded-lg text-sm"
                            placeholder={form.entryType === "stock" ? "Search or select an inventory product" : "Search or enter an expense"}
                          />
                          <datalist id="purchase-item-suggestions">
                            {purchaseItemSuggestions.map((name) => (
                              <option key={name} value={name} />
                            ))}
                          </datalist>
                        </div>

                        <div>
                          <label className="block text-xs font-semibold text-slate-600 mb-1">Category</label>
                          <select
                            value={form.category}
                            onChange={(e) => handleChange("category", e.target.value)}
                            className="w-full p-2 border border-slate-300 rounded-lg text-sm"
                          >
                            {CATEGORIES.map(c => (
                              <option key={c} value={c}>{c}</option>
                            ))}
                          </select>
                        </div>

                        <div>
                          <label className="block text-xs font-semibold text-slate-600 mb-1">Department / Source</label>
                          <select
                            value={form.source}
                            onChange={(e) => handleChange("source", e.target.value)}
                            className="w-full p-2 border border-slate-300 rounded-lg text-sm"
                          >
                            <option value="">Unassigned / General</option>
                            {(form.entryType === "stock" && form.productId
                              ? getProductSources(products.find((product) => product._id === form.productId))
                              : departmentOptions
                            ).map((source) => (
                              <option key={source} value={source}>
                                {source === "others" ? "Others" : source}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div>
                          <label className="block text-xs font-semibold text-slate-600 mb-1">Supplier</label>
                          <div className="flex gap-2">
                            <input
                              value={form.supplierName}
                              onChange={(e) => handleChange("supplierName", e.target.value)}
                              list="purchase-supplier-suggestions"
                              autoComplete="off"
                              placeholder="Search or enter supplier"
                              className="min-w-0 flex-1 p-2 border border-slate-300 rounded-lg text-sm"
                            />
                            <datalist id="purchase-supplier-suggestions">
                              {purchaseSupplierSuggestions.map((name) => (
                                <option key={name} value={name} />
                              ))}
                            </datalist>
                            <button
                              type="button"
                              onClick={() => setShowSupplierModal(true)}
                              className="shrink-0 rounded-lg border border-slate-300 px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                            >
                              Create
                            </button>
                          </div>
                        </div>

                        {form.category === "Wages & Salaries" && (
                          <div>
                            <label className="block text-xs font-semibold text-slate-600 mb-1">Employee / Payee *</label>
                            <input
                              value={form.payee}
                              onChange={(e) => handleChange("payee", e.target.value)}
                              placeholder="Name of employee or payee"
                              className="w-full p-2 border border-slate-300 rounded-lg text-sm"
                            />
                          </div>
                        )}

                        <div>
                          <label className="block text-xs font-semibold text-slate-600 mb-1">Units</label>
                          <input
                            type="text"
                            required={form.entryType === "stock"}
                            value={form.units}
                            onChange={e => handleChange("units", e.target.value)}
                            list="purchase-unit-suggestions"
                            readOnly={
                              form.entryType === "stock" &&
                              !!products.find((product) => product._id === form.productId)?.unit
                            }
                            placeholder="Search or enter a unit"
                            className="w-full p-2 border border-slate-300 rounded-lg text-sm"
                          />
                          <datalist id="purchase-unit-suggestions">
                            {PURCHASE_UNITS.map((unit) => (
                              <option key={unit} value={unit} />
                            ))}
                          </datalist>
                        </div>

                        <div>
                          <label className="block text-xs font-semibold text-slate-600 mb-1">Quantity</label>
                          <input
                            type="number"
                            min="0.001"
                            step="any"
                            required
                            value={form.quantity}
                            onChange={(e) => handleChange("quantity", e.target.value)}
                            className="w-full p-2 border border-slate-300 rounded-lg text-sm"
                          />
                        </div>

                        <div className="flex flex-col gap-1">
                          <label className="text-xs font-semibold text-slate-600">
                            Date of Purchase
                          </label>

                          <input
                            type="date"
                            required
                            className="w-full p-2 border border-slate-300 rounded-lg text-sm"
                            value={form.purchaseDate}
                            onChange={(e) =>
                              handleChange("purchaseDate", e.target.value)
                            }
                          />
                        </div>

                        <div>
                          <label className="block text-xs font-semibold text-slate-600 mb-1">Unit Cost (Ksh)</label>
                          <div className="flex gap-2">
                            <input
                              type="number"
                              min="0"
                              step="any"
                              required
                              inputMode="decimal"
                              value={form.unitCost}
                              onChange={e => handleChange("unitCost", e.target.value)}
                              placeholder="Cost per unit"
                              className="min-w-0 flex-1 p-2 border border-slate-300 rounded-lg text-sm"
                            />
                            <button
                              type="button"
                              onClick={openUnitCostCalculator}
                              className="rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-700 hover:bg-slate-50"
                              aria-label="Open unit cost calculator"
                            >
                              Calculator
                            </button>
                          </div>
                        </div>
                        <div>
                          <label className="block text-xs font-semibold text-slate-600 mb-1">Amount (Ksh)</label>
                          <input
                            type="text"
                            readOnly
                            value={
                              Number.isFinite(Number(form.quantity) * Number(form.unitCost))
                                ? formatCurrency(Number(form.quantity) * Number(form.unitCost))
                                : "0"
                            }
                            className="w-full p-2 border border-slate-300 rounded-lg text-sm bg-slate-50 text-slate-600"
                            aria-label="Calculated total amount"
                          />
                          <p className="mt-1 text-[11px] text-slate-500">Quantity × unit cost</p>
                        </div>
                        <div>
                          <label className="block text-xs font-semibold text-slate-600 mb-1">Status</label>
                          <select
                            value={form.paymentStatus}
                            onChange={(e) => handleChange("paymentStatus", e.target.value)}
                            className="w-full p-2 border border-slate-300 rounded-lg text-sm"
                          >
                            <option value="paid">Cash / payment on delivery</option>
                            <option value="unpaid">Invoiced / on credit</option>
                          </select>
                        </div>
                        {form.paymentStatus === "paid" && (
                          <>
                            <div>
                              <label className="block text-xs font-semibold text-slate-600 mb-1">Mode of Payment</label>
                              <select
                                value={form.modeOfPayment}
                                onChange={(e) => handleChange("modeOfPayment", e.target.value)}
                                className="w-full p-2 border border-slate-300 rounded-lg text-sm"
                              >
                                <option value="Mpesa">M-Pesa</option>
                                <option value="Cash">Cash</option>
                                <option value="Bank">Bank transfer</option>
                                <option value="Virtual">Virtual</option>
                                <option value="Other">Other</option>
                              </select>
                            </div>
                            {PAYMENT_CHANNELS[form.modeOfPayment] && (
                              <div>
                                <label className="block text-xs font-semibold text-slate-600 mb-1">
                                  {form.modeOfPayment === "Bank" ? "Bank" : "M-Pesa type"}
                                </label>
                                <select
                                  required
                                  value={form.paymentChannel}
                                  onChange={(e) => handleChange("paymentChannel", e.target.value)}
                                  className="w-full p-2 border border-slate-300 rounded-lg text-sm bg-white"
                                >
                                  <option value="">Choose {form.modeOfPayment === "Bank" ? "bank" : "M-Pesa type"}</option>
                                  {PAYMENT_CHANNELS[form.modeOfPayment].map((channel) => (
                                    <option key={channel} value={channel}>{channel}</option>
                                  ))}
                                </select>
                              </div>
                            )}
                            <div>
                              <label className="block text-xs font-semibold text-slate-600 mb-1">Payment Reference Number</label>
                              <input
                                value={form.paymentReference ?? ""}
                                onChange={(e) => handleChange("paymentReference", e.target.value)}
                                className="w-full p-2 border border-slate-300 rounded-lg text-sm"
                                placeholder={`${form.modeOfPayment === "Mpesa" ? "Enter Mpesa Code..." : "Enter payment reference..."}`}
                              />
                            </div>
                          </>
                        )}
                        <div>
                          <label className="block text-xs font-semibold text-slate-600 mb-1">Location</label>
                          <select
                            value={form.location}
                            onChange={(e) => handleChange("location", e.target.value)}
                            className="w-full p-2 border border-slate-300 rounded-lg text-sm bg-white"
                          >
                            <option value="">Select location (optional)</option>
                            {PURCHASE_LOCATIONS.map((location) => (
                              <option key={location} value={location}>{location}</option>
                            ))}
                          </select>
                        </div>
                        <div className="">
                          <label className="block text-xs font-semibold text-slate-600 mb-1">Receipt / Invoice Number or Notes</label>
                          <input
                            value={form.notes}
                            onChange={(e) => handleChange("notes", e.target.value)}
                            className="w-full p-2 border border-slate-300 rounded-lg text-sm"
                            placeholder="e.g. Inv #8892 - Delivery via G4S"
                          />
                        </div>
                        {isBulkMode ? (
                          <div className="col-span-1 md:col-span-2 mt-4 pt-4 border-t border-slate-200 space-y-4">
                            <div className="flex flex-wrap items-center justify-between gap-3">
                              <button
                                type="submit"
                                className="px-4 py-2.5 bg-blue-600 text-white rounded-xl hover:bg-blue-700 transition font-semibold text-sm flex items-center gap-2 shadow-xs"
                              >
                                <span>➕</span>
                                <span>Add Item to Batch</span>
                              </button>

                              <div className="flex items-center gap-2">
                                {batchItems.length > 0 && (
                                  <button
                                    type="button"
                                    onClick={handleClearBatch}
                                    className="px-3 py-2 text-slate-500 hover:text-red-600 hover:bg-red-50 rounded-xl transition text-xs font-semibold"
                                  >
                                    Clear Batch ({batchItems.length})
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={handleSaveBatch}
                                  disabled={batchItems.length === 0}
                                  className="px-5 py-2.5 bg-emerald-600 text-white rounded-xl hover:bg-emerald-700 disabled:opacity-50 transition font-semibold text-sm shadow-xs flex items-center gap-2"
                                >
                                  <span>💾</span>
                                  <span>Save Entire Batch ({batchItems.length})</span>
                                </button>
                              </div>
                            </div>

                            {/* Batch Items Queue Table */}
                            {batchItems.length > 0 && (
                              <div className="mt-4 bg-slate-50 border border-slate-200 rounded-xl p-3 space-y-2">
                                <div className="flex items-center justify-between text-xs font-bold text-slate-700 pb-2 border-b border-slate-200">
                                  <span>Items Queued in this Bulk Purchase:</span>
                                  <span className="text-emerald-800 font-bold">
                                    Total: Ksh {formatCurrency(batchItems.reduce((acc, it) => acc + (Number(it.totalCost) || 0), 0))}
                                  </span>
                                </div>
                                <div className="divide-y divide-slate-200/80 max-h-56 overflow-y-auto pr-1">
                                  {batchItems.map((item, idx) => (
                                    <div key={item._tempId} className="py-2 flex items-center justify-between gap-2 text-xs">
                                      <div className="min-w-0 flex-1">
                                        <div className="font-semibold text-slate-800 truncate">
                                          {idx + 1}. {item.item} ({item.quantity} {item.units || "units"})
                                        </div>
                                        <div className="text-[11px] text-slate-500">
                                          {item.supplierName} · {item.source || "Unassigned"} · {item.category} · {item.entryType === "expense" ? "Expense" : "Stock purchase"}
                                        </div>
                                      </div>
                                      <div className="flex items-center gap-3">
                                        <span className="font-bold text-slate-900">
                                          Ksh {formatCurrency(item.totalCost)}
                                        </span>
                                        <button
                                          type="button"
                                          onClick={() => handleRemoveFromBatch(item._tempId)}
                                          className="text-red-500 hover:text-red-700 font-bold p-1 rounded hover:bg-red-50"
                                          title="Remove from batch"
                                        >
                                          ✕
                                        </button>
                                      </div>
                                    </div>
                                  ))}
                                </div>
                              </div>
                            )}
                          </div>
                        ) : (
                          <div className="col-span-1 md:col-span-2 mt-5 flex justify-end">
                            <button type="submit" className="px-5 py-2.5 bg-emerald-600 text-white rounded-xl hover:bg-emerald-700 transition font-semibold text-sm shadow-xs">
                              Save Purchase Record
                            </button>
                          </div>
                        )}
                      </form>
                    </div>

                  </div>
                </div>
              )}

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
                    <div className="text-xs font-semibold uppercase tracking-wide text-slate-600">Purchase lines</div>
                    <div className="mt-1 text-lg font-black text-slate-900">{duesPurchases.length}</div>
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
                        <th className="p-3">Purchase date</th>
                        <th className="p-3">Supplier</th>
                        <th className="p-3">Item / invoice</th>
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
                      {duesPurchases.map((purchase) => {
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
                            <td className="p-3">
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
                              <div className="flex flex-wrap gap-2">
                                {outstanding > 0 && (
                                  <button type="button" onClick={() => openPaymentForm(purchase)} className="rounded-lg bg-[#14645b] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#10534d]">
                                    Record payment
                                  </button>
                                )}
                                {outstanding > 0 && (
                                  <button
                                    type="button"
                                    onClick={() => openScheduleModal([purchase])}
                                    className="rounded-lg border border-[#14645b] px-3 py-1.5 text-xs font-semibold text-[#14645b] hover:bg-[#eaf3ef]"
                                  >
                                    {payOn ? "Reschedule" : "Schedule"}
                                  </button>
                                )}
                                <button type="button" onClick={() => setPrintPurchase(purchase)} className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50">
                                  Print
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                      {duesPurchases.length === 0 && (
                        <tr><td colSpan="12" className="p-6 text-center text-sm text-slate-500">No supplier purchases match these filters.</td></tr>
                      )}
                    </tbody>
                  </table>
                </div>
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
                <div className="flex flex-col gap-3 border-b border-slate-100 pb-3 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <h2 className="text-lg font-bold text-[#133e42]">Payments &amp; Reports</h2>
                    <p className="mt-1 text-xs text-slate-500">Filter purchases to review payment activity and purchase totals.</p>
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
                <div className="payments-report-toolbar flex flex-wrap items-center gap-2 w-full justify-end">
                  <button type="button" onClick={printPaymentsReport} className="rounded-lg border border-[#bdcecf] bg-white px-3 py-1.5 text-xs font-semibold text-[#133e42] hover:bg-[#eaf3ef]">Print report</button>
                  <button type="button" onClick={downloadPaymentCSV} className="rounded-lg border border-[#bdcecf] bg-white px-3 py-1.5 text-xs font-semibold text-[#133e42] hover:bg-[#eaf3ef]">Export payments CSV</button>
                  <button type="button" onClick={downloadPaymentPDF} className="rounded-lg bg-[#14645b] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#10534d]">Export payments PDF</button>
                </div>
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
                <button type="submit" className="px-4 py-2 bg-[#14645b] text-white rounded-xl hover:bg-[#10534d] transition text-sm font-semibold">Save Supplier</button>
              </div>
            </form>
          </div>
        )}
        {paymentPurchase && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-sm">
            <form onSubmit={saveSupplierPayment} className="w-full max-w-md space-y-4 rounded-2xl border border-[#d6e1df] bg-white p-6 shadow-xl">
              <div className="flex items-start justify-between border-b border-slate-100 pb-3">
                <div>
                  <h3 className="font-bold text-slate-900">Record supplier payment</h3>
                  <p className="mt-1 text-xs text-slate-500">{paymentPurchase.supplierName} · {paymentPurchase.item}</p>
                  <p className="mt-1 text-sm font-semibold text-amber-800">
                    Outstanding Ksh {formatCurrency(getPurchaseOutstanding(paymentPurchase))}
                  </p>
                </div>
                <button type="button" onClick={() => setPaymentPurchase(null)} className="text-slate-400 hover:text-slate-700" aria-label="Close payment form">✕</button>
              </div>
              <label className="block text-xs font-semibold text-slate-600">
                Amount paid (Ksh)
                <input
                  autoFocus
                  required
                  type="number"
                  min="0.01"
                  max={getPurchaseOutstanding(paymentPurchase)}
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
                <button type="button" onClick={() => setPaymentPurchase(null)} className="rounded-xl px-4 py-2 text-sm font-semibold text-slate-600 hover:bg-slate-100">Cancel</button>
                <button type="submit" className="rounded-xl bg-[#14645b] px-4 py-2 text-sm font-semibold text-white hover:bg-[#10534d]">Save payment</button>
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

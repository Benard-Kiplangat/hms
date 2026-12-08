import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { db } from "../db";
import {
  queueSyncDoc,
  removeAndQueueSyncDoc,
} from "../utils/syncQueue";
import { applyStockDelta } from "../utils/stockOperations";
import { formatWhole } from "../utils/format";
import WeeklySummary from "../components/WeeklySummary";
import MonthlySummary from "../components/MonthlySummary";
import SaleList from "../components/SaleList";
import EditSaleModal from "../components/EditSaleModal";
import ProductSummary from "../components/ProductSummary";
import UserSummary from "../components/UserSummary";
import { useAuth } from "../context/AuthContext";
import { useBusinessConfig } from "../config";
import ShiftManagement from "../components/ShiftManagement";
import { getKenyanDateKey, getKenyanDayRange } from "../utils/kenyaTime";
import { Capacitor } from "@capacitor/core";
import { generateReceipt } from "../utils/generateReceipt";
import { printBase64Pdf } from "../utils/printPdf";
import { showToast } from "../utils/toast";

async function findSales(selector = {}) {
  const timestampRange = selector.timestamp || {};
  const rangeStart = timestampRange.$gte ? new Date(timestampRange.$gte) : null;
  const rangeEnd = timestampRange.$lt ? new Date(timestampRange.$lt) : null;
  const start = rangeStart ? rangeStart.getTime() : null;
  const end = rangeEnd ? rangeEnd.getTime() : null;
  const startDate = rangeStart && !Number.isNaN(start)
    ? rangeStart.toISOString().slice(0, 10)
    : null;
  const endDate = rangeEnd && !Number.isNaN(end)
    ? rangeEnd.toISOString().slice(0, 10)
    : null;

  const result = await db.allDocs({
    include_docs: true,
    startkey: startDate ? `sale_${startDate}` : "sale_",
    endkey: endDate ? `sale_${endDate}\uffff` : "sale_\uffff",
  });

  return result.rows
    .map((row) => row.doc)
    .filter((sale) => {
      if (sale?.type !== "sale") return false;
      if (start === null && end === null) return true;
      const timestamp = Date.parse(sale.timestamp || "");
      return (start === null || timestamp >= start) && (end === null || timestamp < end);
    });
}

async function findVoidedSales(selector = {}) {
  const timestampRange = selector.timestamp || {};
  const rangeStart = timestampRange.$gte ? new Date(timestampRange.$gte) : null;
  const rangeEnd = timestampRange.$lt ? new Date(timestampRange.$lt) : null;
  const start = rangeStart ? rangeStart.getTime() : null;
  const end = rangeEnd ? rangeEnd.getTime() : null;
  const startDate = rangeStart && !Number.isNaN(start)
    ? rangeStart.toISOString().slice(0, 10)
    : null;
  const endDate = rangeEnd && !Number.isNaN(end)
    ? rangeEnd.toISOString().slice(0, 10)
    : null;

  const result = await db.allDocs({
    include_docs: true,
    startkey: startDate ? `vsale_${startDate}` : "vsale_",
    endkey: endDate ? `vsale_${endDate}\uffff` : "vsale_\uffff",
  });

  return result.rows
    .map((row) => row.doc)
    .filter((sale) => {
      if (sale?.type !== "vsale") return false;
      if (start === null && end === null) return true;
      const timestamp = Date.parse(sale.timestamp || "");
      return (start === null || timestamp >= start) && (end === null || timestamp < end);
    })
    .sort((a, b) => Date.parse(b.voidedAt || b.timestamp) - Date.parse(a.voidedAt || a.timestamp));
}

function getBulkSalePaid(items) {
  const paymentHistory = Array.isArray(items[0]?.paymentHistory)
    ? items[0].paymentHistory
    : [];
  return paymentHistory.reduce(
    (sum, payment) => sum + (Number(payment.amount) || 0),
    0
  );
}

function isUnpaidBulkTicket(items) {
  if (!items.length) return false;
  const total = items.reduce((sum, item) => sum + (Number(item.total) || 0), 0);
  return total > 0 &&
    getBulkSalePaid(items) === 0 &&
    items.some((item) => item.isCreditSale && !item.isCreditPaid);
}

function getDateKeyOffset(dateKey, days = 0, months = 0) {
  const date = new Date(`${dateKey}T00:00:00.000Z`);
  const dayOfMonth = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + months);
  const lastDayOfMonth = new Date(Date.UTC(
    date.getUTCFullYear(),
    date.getUTCMonth() + 1,
    0
  )).getUTCDate();
  date.setUTCDate(Math.min(dayOfMonth, lastDayOfMonth) + days);
  return date.toISOString().slice(0, 10);
}

function getDefaultDateRange(mode, today = getKenyanDateKey()) {
  if (mode === "weekly") {
    return { startDate: getDateKeyOffset(today, -6), endDate: today };
  }
  if (mode === "monthly") {
    return { startDate: getDateKeyOffset(today, 0, -3), endDate: today };
  }
  return { startDate: today, endDate: today };
}

export default function Sales() {
  const [sales, setSales] = useState([]);
  const [voidedSales, setVoidedSales] = useState([]);
  const [startDate, setStartDate] = useState(() => getKenyanDateKey());
  const [endDate, setEndDate] = useState(() => getKenyanDateKey());
  const rangeRequestId = useRef(0);
  const [editingSale, setEditingSale] = useState(null);
  const [summary, setSummary] = useState({
    totalSales: 0,
    totalRevenue: 0,
    totalCreditSales: 0,
    totalDue: 0,
  });
  const [viewMode, setViewMode] = useState("todaySales");
  const [allSales, setAllSales] = useState([]);
  const [salesPeriod, setSalesPeriod] = useState("6");
  const [salesSearch, setSalesSearch] = useState("");
  const [unpaidOnly, setUnpaidOnly] = useState(true);
  const [transferFromId, setTransferFromId] = useState("");
  const [transferToId, setTransferToId] = useState("");
  const [transferItemId, setTransferItemId] = useState("");
  const [transferBusy, setTransferBusy] = useState(false);
  const [transferError, setTransferError] = useState("");
  const [transferMessage, setTransferMessage] = useState("");

  const { currentUser } = useAuth();
  const { config } = useBusinessConfig();
  const isCashier = currentUser?.role === "posCashier";
  const canManageShifts = ["owner", "generalManager"].includes(currentUser?.role);
  const rangeIsValid = Boolean(startDate && endDate && startDate <= endDate);

  const getNextReceiptNumber = async () => {
    const id = "ci:GP";
    for (let attempt = 0; attempt < 3; attempt += 1) {
      let counter;
      try {
        counter = await db.get(id);
      } catch (error) {
        if (error.status !== 404) throw error;
        counter = { _id: id, type: "ric", prefix: "GP", value: 0 };
      }
      const value = Number(counter.value || 0) + 1;
      try {
        const next = { ...counter, value, updatedAt: new Date().toISOString() };
        await db.put(next);
        await db.put({ ...next, _id: `q${id}` });
        localStorage.setItem("GPric", String(value));
        return `GP-${new Date().getFullYear()}-${String(value).padStart(6, "0")}`;
      } catch (error) {
        if (error.status !== 409 || attempt === 2) throw error;
      }
    }
    throw new Error("Could not allocate the next GP invoice number.");
  };

  const handleReprintBulkReceipt = async (entry) => {
    if (currentUser?.role !== "owner" || !entry?.isBulkGroup || !entry.items?.length) return;
    try {
      const first = entry.items[0];
      const { base64, height } = await generateReceipt({
        items: entry.items,
        isCreditSale: true,
        customerName: first.customerName,
        tableName: first.tableName,
        username: first.username,
        timestamp: entry.timestamp || first.timestamp,
        bulkSaleId: entry.bulkSaleId,
        receiptType: "Customer Receipt",
        shopName: config.businessName || "",
        shopAddress: config.address || "",
        shopTel: config.businessTel || "",
        receiptNumber: await getNextReceiptNumber(),
      });
      if (Capacitor.isNativePlatform()) {
        await printBase64Pdf(base64);
      } else {
        const result = await window.electronAPI.printReceipt({ base64, height });
        if (!result?.success) throw new Error(result?.error || "Receipt printing failed.");
      }
      showToast("Bulk sale receipt printed successfully");
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Unable to print receipt.");
    }
  };

  // ─── Summary calculation ─────────────────────────────────────────────────────
  const calculateSummary = (salesList) => {
    let totalSales = 0;
    let totalRevenue = 0;
    let totalDue = 0;

    const normalSales = salesList.filter(
      (sale) => !(sale.isBulkSale && sale.bulkSaleId)
    );
    const bulkGroups = {};
    salesList
      .filter((sale) => sale.isBulkSale && sale.bulkSaleId)
      .forEach((sale) => {
        if (!bulkGroups[sale.bulkSaleId]) bulkGroups[sale.bulkSaleId] = [];
        bulkGroups[sale.bulkSaleId].push(sale);
      });

    normalSales.forEach((sale) => {
      const total = Number(sale.total || 0);
      const quantity = Number(sale.quantity || 0);
      totalSales += quantity;
      if (sale.isCreditSale) {
        const paid = (Array.isArray(sale.paymentHistory) ? sale.paymentHistory : [])
          .reduce((sum, p) => sum + Number(p.amount || 0), 0);
        totalRevenue += paid;
        totalDue += Math.max(0, total - paid);
      } else {
        totalRevenue += total;
      }
    });

    Object.values(bulkGroups).forEach((items) => {
      const firstItem = items[0];
      const bulkTotal = items.reduce((sum, item) => sum + Number(item.total || 0), 0);
      const bulkQuantity = items.reduce((sum, item) => sum + Number(item.quantity || 0), 0);
      totalSales += bulkQuantity;
      if (firstItem.isCreditSale) {
        const paid = (Array.isArray(firstItem.paymentHistory) ? firstItem.paymentHistory : [])
          .reduce((sum, p) => sum + Number(p.amount || 0), 0);
        totalRevenue += paid;
        totalDue += Math.max(0, bulkTotal - paid);
      } else {
        totalRevenue += bulkTotal;
      }
    });

    const nextSummary = { totalSales, totalRevenue, totalCreditSales: totalDue, totalDue };
    setSummary(nextSummary);
    return nextSummary;
  };

  const loadSelectedRangeSales = useCallback(async (rangeStartDate, rangeEndDate) => {
    const requestId = ++rangeRequestId.current;
    if (!rangeStartDate || !rangeEndDate || rangeStartDate > rangeEndDate) {
      setSales([]);
      setVoidedSales([]);
      return [];
    }

    try {
      const { start } = getKenyanDayRange(rangeStartDate);
      const { end } = getKenyanDayRange(rangeEndDate);
      const [rangeSales, rangeVoidedSales] = await Promise.all([
        findSales({ timestamp: { $gte: start, $lt: end } }),
        findVoidedSales({ timestamp: { $gte: start, $lt: end } }),
      ]);
      if (requestId !== rangeRequestId.current) return [];

      rangeSales.sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp));
      calculateSummary(rangeSales);
      setSales(rangeSales);
      setVoidedSales(rangeVoidedSales);
      if (isCashier) {
        setAllSales(rangeSales);
      }

      return rangeSales;
    } catch (error) {
      if (requestId === rangeRequestId.current) {
        console.error("Failed to load sales for the selected date range:", error);
        setSales([]);
        setVoidedSales([]);
      }
      return [];
    }
  }, [isCashier]);

  // ─── Load history (weekly / monthly summaries) ───────────────────────────────
  // Heavier: fetches the full period. Called explicitly — not on every refresh.
  const loadHistory = useCallback(async () => {
    if (isCashier) return; // cashiers never need historical summary
    try {
      const endKey = getKenyanDateKey();
      const [year, month] = endKey.split("-").map(Number);
      const monthStart = salesPeriod === "all"
        ? null
        : new Date(Date.UTC(year, month - 1 - Number(salesPeriod), 1));
      const startKey = monthStart
        ? `${monthStart.getUTCFullYear()}-${String(monthStart.getUTCMonth() + 1).padStart(2, "0")}-01`
        : null;
      const periodStart = startKey ? getKenyanDayRange(startKey).start : null;
      const periodEnd = getKenyanDayRange(endKey).end;
      const salesDocs = await findSales(
        periodStart ? { timestamp: { $gte: periodStart, $lt: periodEnd } } : {}
      );
      setAllSales(salesDocs);
    } catch (error) {
      console.error("Failed to load sales history:", error);
    }
  }, [isCashier, salesPeriod]);

  // Convenience wrapper used by delete / edit / mark-paid handlers that need
  // both today and history refreshed after a write.
  const loadSales = useCallback(async () => {
    await loadSelectedRangeSales(startDate, endDate);
    await loadHistory();
  }, [endDate, loadHistory, loadSelectedRangeSales, startDate]);

  // ─── Initial load ────────────────────────────────────────────────────────────
  useEffect(() => {
    loadSelectedRangeSales(startDate, endDate);
  }, [startDate, endDate, isCashier, currentUser?._id, loadSelectedRangeSales]);

  // History only reloads when the user changes the period or the user identity
  // changes — not on every 10-second tick or db-changed event.
  useEffect(() => {
    loadHistory();
  }, [salesPeriod, isCashier, currentUser?._id]);

  // ─── bosco:db-changed listener (today only) ──────────────────────────────────
  useEffect(() => {
    const handleDataRefresh = () => {
      loadSelectedRangeSales(startDate, endDate);
    };
    window.addEventListener("bosco:db-changed", handleDataRefresh);
    return () => window.removeEventListener("bosco:db-changed", handleDataRefresh);
  }, [startDate, endDate, loadSelectedRangeSales]);

  // ─── Interval poll — today only, every 10 s ──────────────────────────────────
  // Keeps this device in sync when remote writes don't emit a local event.
  useEffect(() => {
    let refreshing = false;
    const refreshDailySales = async () => {
      if (refreshing || document.visibilityState === "hidden") return;
      refreshing = true;
      try {
        await loadSelectedRangeSales(startDate, endDate);
      } finally {
        refreshing = false;
      }
    };
    const intervalId = window.setInterval(refreshDailySales, 10000);
    window.addEventListener("focus", refreshDailySales);
    document.addEventListener("visibilitychange", refreshDailySales);
    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener("focus", refreshDailySales);
      document.removeEventListener("visibilitychange", refreshDailySales);
    };
  }, [startDate, endDate, loadSelectedRangeSales]);


  const handleDeleteSale = async (sale) => {
    if (window.confirm("Are you sure you want to delete this sale?")) {
      await removeAndQueueSyncDoc(db, sale);
      await loadSales();
    }
  };

  const handleDeleteVoidedSale = async (sale) => {
    if (sale?.type !== "vsale") return;
    if (!window.confirm(`Delete the void record for ${sale.quantity} × ${sale.name}?`)) return;
    try {
      await removeAndQueueSyncDoc(db, sale);
      await loadSelectedRangeSales(startDate, endDate);
      showToast("Void record deleted");
    } catch (error) {
      console.error("Failed to delete void record:", error);
      showToast(error instanceof Error ? error.message : "Unable to delete void record.");
    }
  };

  const handleEditSale = async (sale) => {
    const matchedSales =
      sale.isBulkSale && sale.bulkSaleId
        ? allSales.filter(
          (item) =>
            item.isBulkSale && item.bulkSaleId === sale.bulkSaleId
        )
        : [sale];
    const relatedSales = matchedSales.length ? matchedSales : [sale];
    const paymentHistory = Array.isArray(relatedSales[0]?.paymentHistory)
      ? relatedSales[0].paymentHistory
      : Array.isArray(sale.paymentHistory)
        ? sale.paymentHistory
        : [];
    const paid = paymentHistory.reduce(
      (sum, payment) => sum + Number(payment.amount || 0),
      0
    );
    const total = relatedSales.reduce((sum, item) => sum + (Number(item.total) || 0), 0);
    setEditingSale({
      ...sale,
      quantity: Number(sale.quantity) || 0,
      total: Number(sale.total) || 0,
      isCreditSale: !!sale.isCreditSale,
      paymentHistory,
      isCreditPaid: !!sale.isCreditSale && paid >= total,
    });
  };

  const handleEditChange = (field, value) => {
    setEditingSale(prev => {
      if (!prev) return prev;
      const next = { ...prev, [field]: value };
      const quantity = Number(next.quantity) || 0;
      const costPrice = Number(next.costPrice) || 0;
      const total = Number(next.total) || 0;
      next.profit = total - costPrice * quantity;
      if (field === "paymentHistory" || field === "total" || field === "isCreditSale") {
        const paymentHistory = Array.isArray(next.paymentHistory) ? next.paymentHistory : [];
        const paid = paymentHistory.reduce(
          (sum, payment) => sum + (Number(payment.amount) || 0),
          0
        );
        const matchedSales =
          next.isBulkSale && next.bulkSaleId
            ? allSales.filter(
              (sale) =>
                sale.isBulkSale && sale.bulkSaleId === next.bulkSaleId
            )
            : [next];
        const relatedSales = matchedSales.length ? matchedSales : [next];
        const groupTotal = relatedSales.reduce(
          (sum, sale) =>
            sum +
            (sale._id === next._id
              ? Number(next.total) || 0
              : Number(sale.total) || 0),
          0
        );
        next.isCreditPaid = !!next.isCreditSale && paid >= groupTotal;
      }
      return next;
    });
  };

  const handleSaveEdit = async () => {
    if (!editingSale) return;
    if (!editingSale.name) { alert('Product name is required'); return; }

    const now = new Date().toISOString();
    const quantity = Number(editingSale.quantity);
    const total = Number(editingSale.total);
    const costPrice = Number(editingSale.costPrice) || 0;
    if (
      !Number.isFinite(quantity) ||
      quantity < 0 ||
      !Number.isFinite(total) ||
      total < 0 ||
      !Number.isFinite(costPrice) ||
      costPrice < 0
    ) {
      alert("Enter valid non-negative quantity, total, and cost price.");
      return;
    }

    const matchedBulkItems =
      editingSale.isBulkSale && editingSale.bulkSaleId
        ? allSales.filter(
          (sale) =>
            sale.isBulkSale && sale.bulkSaleId === editingSale.bulkSaleId
        )
        : [editingSale];
    const bulkItems = matchedBulkItems.length ? matchedBulkItems : [editingSale];
    const totalAfterEdit = bulkItems.reduce(
      (sum, sale) =>
        sum +
        (sale._id === editingSale._id ? total : Number(sale.total) || 0),
      0
    );
    const rawHistory = Array.isArray(editingSale.paymentHistory)
      ? editingSale.paymentHistory
      : [];
    const invalidPayment = rawHistory.some((payment) => {
      const amount = Number(payment.amount);
      const date = Date.parse(payment.date || "");
      return !Number.isFinite(amount) || amount <= 0 || Number.isNaN(date);
    });
    if (invalidPayment) {
      alert("Each payment needs a valid positive amount and date.");
      return;
    }
    const existingHistory = rawHistory.map((payment) => ({
      ...payment,
      amount: Number(payment.amount),
      date: new Date(payment.date).toISOString(),
      method: String(payment.method || "cash").trim() || "cash",
      note: String(payment.note || ""),
    }));
    const historyPaid = existingHistory.reduce(
      (sum, p) => sum + Number(p.amount || 0),
      0
    );
    const finalBalance = Math.max(0, totalAfterEdit - historyPaid);
    const newHistory = (editingSale.isCreditSale && editingSale.isCreditPaid && finalBalance > 0)
      ? [...existingHistory, {
        amount: finalBalance,
        date: now,
        method: "cash",
        note: "Final payment (Edit)",
        recordedBy: "Staff",
      }]
      : existingHistory;
    const paid = newHistory.reduce(
      (sum, payment) => sum + Number(payment.amount || 0),
      0
    );
    const isCreditPaid = !!editingSale.isCreditSale && paid >= totalAfterEdit;
    try {
      for (const item of bulkItems) {
        const toSave = {
          ...(item._id === editingSale._id ? editingSale : item),
          ...(item._id === editingSale._id
            ? {
              quantity,
              costPrice,
              total,
              profit: total - costPrice * quantity,
            }
            : {}),
          isCreditSale: !!editingSale.isCreditSale,
          isCreditPaid,
          paymentHistory: newHistory,
          updatedAt: now,
        };
        delete toSave.dwnPayment;
        delete toSave.initialDwnPayment;
        delete toSave.bulkDwnPayment;
        delete toSave.initialBulkDwnPayment;
        await db.put(toSave);
        //await queueSyncDoc(db, toSave);
      }
      setEditingSale(null);
      loadSales();
    } catch (err) {
      console.error('Failed to save sale', err);
      alert('Failed to save sale. See console for details.');
    }
  };

  const handleCancelEdit = () => setEditingSale(null);

  const getPaymentInfo = (sale) => {
    let total = 0;
    let paymentHistory = [];

    if (sale.isBulkGroup) {
      const first = sale.items?.[0];

      total = (sale.items || []).reduce(
        (sum, item) => sum + Number(item.total || 0),
        0
      );

      paymentHistory = Array.isArray(first?.paymentHistory)
        ? first.paymentHistory
        : [];
    } else {
      total = Number(sale.total || 0);

      paymentHistory = Array.isArray(sale.paymentHistory)
        ? sale.paymentHistory
        : [];
    }

    const paid = paymentHistory.reduce(
      (sum, payment) => sum + Number(payment.amount || 0),
      0
    );
    const balance = Math.max(0, total - paid);

    return {
      total,
      paid,
      historyPaid: paid,
      balance,
      paymentHistory,
    };
  };

  const handleLoadSales = async () => {
    try {
      loadSales();
    }
    catch (err) {
      console.error('Failed to reload', err);
      alert('Something went wrong. Please try again.');
    }
  };

  const [newTransferTicketId, setNewTransferTicketId] = useState("");

  const handleTransferBulkSale = async () => {
    setTransferError("");
    setTransferMessage("");
    if (!transferFromId || !transferToId) {
      setTransferError("Select both tickets.");
      return;
    }
    if (transferFromId === transferToId) {
      setTransferError("Choose two different tickets.");
      return;
    }

    setTransferBusy(true);
    let updatedCount = 0;
    try {
      const allSaleDocs = await findSales({});
      const sourceSales = allSaleDocs.filter(
        (sale) => sale.isBulkSale && String(sale.bulkSaleId) === transferFromId
      );
      const destinationSales = allSaleDocs.filter(
        (sale) => sale.isBulkSale && String(sale.bulkSaleId) === transferToId
      );

      const isNewTicket = transferToId === "NEW_TICKET";

      const destinationId = isNewTicket
        ? newTransferTicketId
        : transferToId;

      if (!isUnpaidBulkTicket(sourceSales)) {
        setTransferError("The source ticket must be unpaid with no payments recorded.");
        return;
      }

      if (!isNewTicket && !isUnpaidBulkTicket(destinationSales)) {
        setTransferError("The destination ticket must be unpaid with no payments recorded.");
        return;
      }

      const saleToTransfer = sourceSales.length === 1
        ? sourceSales[0]
        : sourceSales.find((sale) => sale._id === transferItemId);
      if (!saleToTransfer) {
        setTransferError("Select one item to transfer from the source ticket.");
        return;
      }

      const fromLabel = bulkTicketOptions.find(
        (ticket) => ticket.bulkSaleId === transferFromId
      )?.tableName || transferFromId;
      const toLabel = isNewTicket
        ? "New ticket"
        : bulkTicketOptions.find(
          (ticket) => ticket.bulkSaleId === transferToId
        )?.tableName || transferToId;
      if (!window.confirm(`Transfer ${saleToTransfer.quantity} × ${saleToTransfer.name} from ${fromLabel} to ${toLabel}?`)) {
        return;
      }

      const updatedSale = {
        ...saleToTransfer,
        bulkSaleId: destinationId,
        updatedAt: new Date().toISOString(),
      };

      await db.put(updatedSale);
      updatedCount += 1;
      //await queueSyncDoc(db, updatedSale);

      setTransferFromId("");
      setTransferToId("");
      setTransferItemId("");
      setNewTransferTicketId("");
      setTransferMessage("Transferred one sale item.");
      showToast("Done processing your transfer.")
    } catch (error) {
      console.error("Failed to transfer bulk sale:", error);
      setTransferError(
        `Transfer failed after updating ${updatedCount} sale item(s). ${error instanceof Error ? error.message : "Please refresh and verify the tickets."}`
      );
    } finally {
      if (updatedCount > 0) {
        window.dispatchEvent(new CustomEvent("bosco:db-changed", {
          detail: { types: ["sale"] },
        }));
      }
      setTransferBusy(false);
    }
  };

  const handleMarkBulkPaid = async (items) => {
    if (!window.confirm(`Mark all ${items.length} items in this bulk credit as paid?`)) return;

    const now = new Date().toISOString();
    const bulkTotal = items.reduce((sum, sale) => sum + (Number(sale.total) || 0), 0);
    const firstItem = items[0];

    const existingHistory = Array.isArray(firstItem?.paymentHistory) ? firstItem.paymentHistory : [];
    const historyPaid = existingHistory.reduce((sum, p) => sum + Number(p.amount || 0), 0);
    const finalBalance = Math.max(0, bulkTotal - historyPaid);

    // Build new history with the final payment entry (only if there's a balance remaining)
    const newHistory = finalBalance > 0
      ? [...existingHistory, { amount: finalBalance, date: now, method: "cash", note: "Final payment (Marked Paid)", recordedBy: "Staff" }]
      : existingHistory;

    try {
      for (const item of items) {
        const sale = {
          ...item,
          isCreditPaid: true,
          paymentHistory: newHistory,
          updatedAt: now,
        }
        delete sale.dwnPayment;
        delete sale.initialDwnPayment;
        delete sale.bulkDwnPayment;
        delete sale.initialBulkDwnPayment;
        await db.put(sale);
        // await queueSyncDoc(db, sale);
      }
      loadSales();
    } catch (err) {
      console.error('Failed to mark bulk as paid', err);
      alert('Something went wrong. Please try again.');
    }
  };

  const handleDeleteSaleWithStockRestore = async (sale) => {
    const confirmed = window.confirm("Delete this sale and update stock?");
    if (!confirmed) return;
    const result = await db.allDocs({
      include_docs: true,
      startkey: "product",
      endkey: "product\uffff",
    });
    const stockDocs = result.rows.map(row => row.doc);
    let stockItem = sale.productId
      ? stockDocs.find((item) => item._id === sale.productId)
      : null;
    if (!stockItem) stockItem = stockDocs.find(item => item.name === sale.name);
    const quantity = Number(sale.quantity) || 0;
    if (stockItem && quantity > 0) {
      await applyStockDelta(stockItem, quantity, {
        source: sale.source,
        referenceType: "saleDeleteRestore",
        referenceId: sale._id,
      });
    } else if (!stockItem) {
      alert("No matching stock item found to update.");
    }
    await removeAndQueueSyncDoc(db, sale);
    await loadSales();
  };

  const bulkBalances = useMemo(() => {
    const groups = new Map();
    allSales.forEach((sale) => {
      if (!sale.isBulkSale || !sale.bulkSaleId) return;
      if (!groups.has(sale.bulkSaleId)) groups.set(sale.bulkSaleId, []);
      groups.get(sale.bulkSaleId).push(sale);
    });

    return new Map([...groups].map(([bulkSaleId, items]) => {
      const total = items.reduce((sum, item) => sum + (Number(item.total) || 0), 0);
      const paymentHistory = Array.isArray(items[0]?.paymentHistory) ? items[0].paymentHistory : [];
      const paid = paymentHistory.reduce((sum, payment) => sum + (Number(payment.amount) || 0), 0);
      return [bulkSaleId, Math.max(0, total - paid)];
    }));
  }, [allSales]);

  const bulkTicketOptions = useMemo(() => {
    const groups = new Map();
    allSales.forEach((sale) => {
      if (!sale.isBulkSale || !sale.bulkSaleId) return;
      const bulkSaleId = String(sale.bulkSaleId);
      const timestamp = sale.timestamp || sale.createdAt || "";
      const current = groups.get(bulkSaleId);
      if (!current) {
        groups.set(bulkSaleId, {
          bulkSaleId,
          tableName: sale.tableName || sale.customerName || "Ticket",
          timestamp,
          items: [sale],
        });
      } else {
        current.items.push(sale);
        if (Date.parse(timestamp) > Date.parse(current.timestamp)) {
          current.timestamp = timestamp;
        }
      }
    });
    return [...groups.values()]
      .filter((ticket) => isUnpaidBulkTicket(ticket.items))
      .sort(
        (a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp)
      );
  }, [allSales]);

  const transferSourceItems = bulkTicketOptions.find(
    (ticket) => ticket.bulkSaleId === transferFromId
  )?.items || [];

  const isUnpaidSale = (sale) => {
    if (!sale.isCreditSale) return false;
    if (sale.isBulkSale && sale.bulkSaleId) {
      return (bulkBalances.get(sale.bulkSaleId) ?? (Number(sale.total) || 0)) > 0;
    }
    const paid = (Array.isArray(sale.paymentHistory) ? sale.paymentHistory : [])
      .reduce((sum, payment) => sum + (Number(payment.amount) || 0), 0);
    return !sale.isCreditPaid && Number(sale.total || 0) > paid;
  };

  const filteredSales = (() => {
    const q = salesSearch.trim().toLowerCase();
    const sourceSales = unpaidOnly ? sales.filter(isUnpaidSale) : sales;
    if (!q) return sourceSales;
    return sourceSales.filter((sale) =>
      sale.name?.toLowerCase().includes(q) ||
      sale.customerName?.toLowerCase().includes(q)
    );
  })();

  const visibleSales = filteredSales.slice(0, 120);
  const visibleSaleRows = (() => {
    const groups = new Map();
    visibleSales.forEach((sale) => {
      const bulkSaleId = sale.isBulkSale && sale.bulkSaleId
        ? String(sale.bulkSaleId)
        : null;
      const key = bulkSaleId ? `bulk-${bulkSaleId}` : `sale-${sale._id}`;
      if (!groups.has(key)) {
        groups.set(key, {
          key,
          name: sale.tableName || sale.customerName || sale.name || "—",
          username: sale.username || "—",
          bulkSaleId,
          total: 0,
          timestamp: sale.timestamp || sale.createdAt,
          items: [],
        });
      }
      const row = groups.get(key);
      row.total += Number(sale.total) || 0;
      row.items.push(sale);
      if (Date.parse(sale.timestamp || sale.createdAt) > Date.parse(row.timestamp)) {
        row.timestamp = sale.timestamp || sale.createdAt;
      }
    });
    return [...groups.values()];
  })();

  const todayUnits = sales.reduce((sum, sale) => sum + Number(sale.quantity || 0), 0);
  const creditSales = sales.filter(sale => sale.isCreditSale);
  const pendingCreditSales = creditSales.filter(sale => !sale.isCreditPaid);

  const normalizeSourceLabel = (source) => {
    const raw = String(source ?? "").trim();
    if (!raw) return "Unknown";

    const value = raw.toLowerCase();
    if (value.includes("choma")) return "Choma Zone";
    if (value.includes("restaurant") && value.includes("kitchen")) return "Restaurant + Kitchen";
    if (value.includes("restaurant")) return "Restaurant";
    if (value.includes("kitchen")) return "Kitchen";
    if (value.includes("shop")) return "Shop";

    return raw
      .replace(/[_-]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  };

  const paymentMethodTotals = (() => {
    const totals = {};
    const processedBulkCredits = new Set();
    const addPayment = (method, amount) => {
      const value = Number(amount || 0);
      if (value <= 0) return;
      const label = String(method || "Cash").trim() || "Cash";
      totals[label] = (totals[label] || 0) + value;
    };

    sales.forEach((sale) => {
      if (sale.isCreditSale) {
        if (sale.isBulkSale && sale.bulkSaleId) {
          if (processedBulkCredits.has(sale.bulkSaleId)) return;
          processedBulkCredits.add(sale.bulkSaleId);
        }

        (Array.isArray(sale.paymentHistory) ? sale.paymentHistory : []).forEach((payment) => {
          addPayment(payment.method || payment.paymentMethod, payment.amount);
        });
      } else {
        addPayment(sale.paymentMethod || sale.paymentMode || sale.paymentType || sale.method, sale.total);
      }
    });

    return Object.entries(totals).sort((a, b) => b[1] - a[1]);
  })();

  const handleViewModeChange = (mode) => {
    setViewMode(mode);
    if (["todaySales", "weekly", "monthly", "productSummary", "userSummary"].includes(mode)) {
      const defaultRange = getDefaultDateRange(mode);
      setStartDate(defaultRange.startDate);
      setEndDate(defaultRange.endDate);
    }
  };

  const analyticsSidebar = (
    <aside className="w-full shrink-0 space-y-3 lg:sticky lg:top-4 lg:w-64">
      <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="mb-3 flex items-center justify-center">
          <p className="text-xs font-semibold tracking-wide text-slate-400">
            {isCashier ? "Sales" : "Sales Analytics"}
          </p>
        </div>

        <div className="space-y-2.5">
          <div className="grid grid-cols-1 gap-1 border-slate-100 pb-1">
            <div className="min-w-0 flex justify-between items-center rounded-lg bg-slate-50 p-2">
              <p className="text-[10px] font-medium uppercase tracking-wide text-slate-400">Revenue</p>
              <p className="truncate text-sm font-bold text-green-600">
                KES {formatWhole(summary.totalRevenue).toLocaleString()}
              </p>
            </div>
            <div className="min-w-0 flex justify-between items-center rounded-lg bg-slate-50 p-2">
              <p className="text-[10px] font-medium uppercase tracking-wide text-slate-400">Due</p>
              <p className="truncate text-sm font-bold text-rose-600">
                KES {formatWhole(summary.totalDue).toLocaleString()}
              </p>
            </div>
            <div className="min-w-0 flex justify-between items-center rounded-lg bg-slate-50 p-2">
              <p className="text-[10px] font-medium uppercase tracking-wide text-slate-400">Total</p>
              <p className="truncate text-sm font-bold text-slate-700">
                KES {formatWhole(summary.totalDue + summary.totalRevenue).toLocaleString()}
              </p>
            </div>
          </div>
          <div className="flex items-center justify-between border-t border-slate-100 pt-3 text-sm">
            <span className="text-slate-500">Pending sales</span>
            <span className="font-semibold text-slate-800">{pendingCreditSales.length}</span>
          </div>
          <div className="flex items-center justify-between text-sm">
            <span className="text-slate-500">Units sold</span>
            <span className="font-semibold text-slate-800">{todayUnits}</span>
          </div>
          <div className="border-t border-slate-100 pt-3">
            <p className="mb-2 text-sm font-semibold text-slate-700">Sales by payment method</p>
            {paymentMethodTotals.length > 0 ? paymentMethodTotals.map(([method, total]) => (
              <div key={method} className="flex items-center justify-between py-1 text-sm">
                <span className="capitalize text-slate-500">{method}</span>
                <span className="font-semibold text-slate-800">
                  Ksh {formatWhole(total).toLocaleString()}
                </span>
              </div>
            )) : (
              <p className="text-sm text-slate-400">No payment data available</p>
            )}
          </div>
          <div className="border-t border-slate-100 pt-3">
            <p className="mb-2 text-sm font-semibold text-slate-700">Voided items</p>
            {voidedSales.length > 0 ? (
              <ul className="max-h-64 space-y-2 overflow-y-auto">
                {voidedSales.map((sale) => (
                  <li key={sale._id} className="rounded-lg bg-rose-50 p-2 text-xs">
                    <div className="flex flex-col items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="font-semibold text-slate-800">
                          {sale.quantity} × {sale.name}
                        </p>
                        <p className="mt-0.5 text-slate-600">
                          By: {sale.voidedBy || "Unknown"} · KES {formatWhole(sale.total)} ·{" "}
                          {sale.tableName || sale.customerName || "Unknown table"}
                        </p>
                        <p className="truncate text-slate-500">
                          Ticket: {sale.bulkSaleId || "No ticket ID"}
                        </p>
                        <p className="text-slate-600">
                          Reason: {sale.voidReason || "Not recorded"}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleDeleteVoidedSale(sale)}
                        className="min-h-8 shrink-0 rounded-md bg-rose-700 px-2.5 py-1 text-xs font-semibold text-white hover:bg-rose-800"
                      >
                        Delete
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-slate-400">No items voided in this date range</p>
            )}
          </div>
        </div>
      </div>
    </aside>
  );

  return (
    <div className="p-4 pb-32 max-w-7xl">
      <div>
        <div className="w-full">
          <div className={`${isCashier ? "hidden" : "block max-w-2xl mb-2 rounded-2xl border border-slate-200 bg-white p-1.5 shadow-sm"}`}>
            <div className="flex gap-1 overflow-x-auto items-center justify-center no-wrap">
              {[
                ["todaySales", "Daily Sales"],
                ...(!isCashier ? [
                  ["weekly", "Weekly"],
                  ["monthly", "Monthly"],
                  ["userSummary", "By User"],
                  ["productSummary", "By Product"],
                ] : []),
                ...(canManageShifts ? [["shifts", "Shifts"]] : []),
              ].map(([mode, label]) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => handleViewModeChange(mode)}
                  className={`whitespace-nowrap rounded-xl px-3.5 py-2 text-sm font-medium transition-all duration-200 ${viewMode === mode
                    ? "bg-slate-900 text-white shadow-sm"
                    : "text-slate-500 hover:bg-slate-100 hover:text-slate-900"
                    }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {["todaySales", "weekly", "monthly", "productSummary", "userSummary"].includes(viewMode) && (
            <div className="mb-3 w-full max-w-7xl rounded-xl border border-slate-200 bg-white p-3 shadow-sm">
              <div className="flex flex-wrap items-end gap-3">
                <label className="text-xs font-medium text-slate-600">
                  Start date
                  <input
                    type="date"
                    value={startDate}
                    max={endDate}
                    onChange={(event) => setStartDate(event.target.value)}
                    className="mt-1 block rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-800"
                  />
                </label>
                <label className="text-xs font-medium text-slate-600">
                  End date
                  <input
                    type="date"
                    value={endDate}
                    min={startDate}
                    onChange={(event) => setEndDate(event.target.value)}
                    className="mt-1 block rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-800"
                  />
                </label>
              </div>
              {!rangeIsValid && (
                <p className="mt-2 text-sm text-rose-700" role="alert">
                  Start date must be on or before end date.
                </p>
              )}
            </div>
          )}

          <div className="flex w-full max-w-7xl flex-col items-start gap-3 lg:flex-row">
            <div className="w-full max-w-2xl min-w-0 flex-1">
          {viewMode === "todaySales" && (
            <div className="w-full max-w-2xl rounded-2xl bg-white shadow-sm sm:p-5">
                <div className="max-w-2xl">
                  <div className="bg-white rounded-t-xl px-4 pt-4 pb-2">
                  <div className="grid grid-cols-3 gap-2 mb-2">
                    <div className="rounded-xl min-w-[135px] border border-slate-200 bg-white px-3 py-2.5 shadow-sm">
                      <p className="text-[11px] font-medium uppercase tracking-wide text-slate-400">Total Revenue</p>
                      <p className="mt-0.5 truncate text-lg font-bold text-green-600">
                        KES {formatWhole(summary.totalRevenue).toLocaleString()}.00
                      </p>
                    </div>
                    <div className="rounded-xl min-w-[135px] border border-slate-200 bg-white px-3 py-2.5 shadow-sm">
                      <p className="text-[11px] font-medium uppercase tracking-wide text-slate-400">Due</p>
                      <p className="mt-0.5 truncate text-lg font-bold text-rose-600">
                        KES {formatWhole(summary.totalDue).toLocaleString()}.00
                      </p>
                    </div>
                    <div className="rounded-xl min-w-[135px] border border-slate-200 bg-white px-3 py-2.5 shadow-sm">
                      <p className="text-[11px] font-medium uppercase tracking-wide text-slate-400">Total</p>
                      <p className="mt-0.5 truncate text-lg font-bold text-slate-600">
                        KES {formatWhole(summary.totalDue + summary.totalRevenue).toLocaleString()}.00
                      </p>
                    </div>
                  </div>
                    <div className="flex flex-wrap gap-2 pb-2">
                      <input
                        type="text"
                        placeholder="Search by product or customer..."
                        className="min-w-[75px] flex-1 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm text-slate-800 shadow-sm outline-none transition placeholder:text-slate-400 focus:border-slate-400 focus:ring-4 focus:ring-slate-100"
                        value={salesSearch}
                        onChange={e => setSalesSearch(e.target.value)}
                      />
                      <label className="flex shrink-0 items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 text-sm font-medium text-slate-700">
                        <input
                          type="checkbox"
                          checked={unpaidOnly}
                          onChange={(event) => setUnpaidOnly(event.target.checked)}
                          className="h-4 w-4 accent-rose-800"
                        />
                        Unpaid only
                      </label>
                      {!isCashier && (
                        <>
                          <select
                            aria-label="Sales history period"
                            value={salesPeriod}
                            onChange={e => setSalesPeriod(e.target.value)}
                            className="rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm font-medium text-slate-700 shadow-sm outline-none focus:border-slate-400 focus:ring-4 focus:ring-slate-100"
                          >
                            <option value="all">All time</option>
                            <option value="3">Past 3 months</option>
                            <option value="6">Past 6 months</option>
                            <option value="12">Past 12 months</option>
                          </select>
                        </>
                      )}
                    </div>
                    <div className="mb-3 rounded-xl border border-slate-200 bg-slate-50 p-3">
                      <div className="mb-2 text-sm font-semibold text-slate-700">Transfer item</div>
                      <div className="flex flex-wrap items-center gap-2">
                        <label className="min-w-[180px] flex-1 text-xs font-medium text-slate-600">
                          From unpaid ticket
                          <select
                            value={transferFromId}
                            onChange={(event) => {
                              const sourceId = event.target.value;
                              const sourceTicket = bulkTicketOptions.find(
                                (ticket) => ticket.bulkSaleId === sourceId
                              );
                              setTransferFromId(sourceId);
                              setTransferItemId(
                                sourceTicket?.items.length === 1
                                  ? sourceTicket.items[0]._id
                                  : ""
                              );
                              setTransferError("");
                              setTransferMessage("");
                            }}
                            className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-sm text-slate-700"
                          >
                            <option value="">Select ticket</option>
                            {bulkTicketOptions.map((ticket) => (
                              <option key={`from-${ticket.bulkSaleId}`} value={ticket.bulkSaleId}>
                                {ticket.tableName} · {ticket.bulkSaleId}
                              </option>
                            ))}
                          </select>
                        </label>
                        {transferSourceItems.length > 1 && (
                          <label className="min-w-[180px] flex-1 text-xs font-medium text-slate-600">
                            Item to transfer
                            <select
                              value={transferItemId}
                              onChange={(event) => {
                                setTransferItemId(event.target.value);
                                setTransferError("");
                                setTransferMessage("");
                              }}
                              className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-sm text-slate-700"
                            >
                              <option value="">Select item</option>
                              {transferSourceItems.map((item) => (
                                <option key={item._id} value={item._id}>
                                  {item.quantity} × {item.name} · KES {formatWhole(item.total)}
                                </option>
                              ))}
                            </select>
                          </label>
                        )}
                        {transferSourceItems.length === 1 && (
                          <p className="mt-4 text-xs text-slate-500">
                            Single-item ticket; transferring this item moves the ticket.
                          </p>
                        )}
                        <label className="min-w-[180px] flex-1 text-xs font-medium text-slate-600">
                          To unpaid ticket
                          <select
                            value={transferToId}
                            onChange={(event) => {
                              const value = event.target.value;

                              if (value === "NEW_TICKET") {
                                setNewTransferTicketId(new Date().toISOString());
                                setTransferToId("NEW_TICKET");
                              } else {
                                setTransferToId(value);
                              }

                              setTransferError("");
                              setTransferMessage("");
                            }}
                            className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-sm text-slate-700"
                          >
                            <option value="">Select ticket</option>
                            <option value="NEW_TICKET">New ticket</option>
                            {bulkTicketOptions.map((ticket) => (
                              <option key={`to-${ticket.bulkSaleId}`} value={ticket.bulkSaleId}>
                                {ticket.tableName} · {ticket.bulkSaleId}
                              </option>
                            ))}
                          </select>
                        </label>
                        <button
                          type="button"
                          onClick={handleTransferBulkSale}
                          disabled={
                            transferBusy ||
                            !transferFromId ||
                            !transferToId ||
                            (transferSourceItems.length > 1 && !transferItemId)
                          }
                          className="mt-4 rounded-lg bg-slate-900 px-3 py-2 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          {transferBusy ? "Transferring..." : "Transfer"}
                        </button>
                      </div>
                      {bulkTicketOptions.length < 2 && (
                        <p className="mt-2 text-xs text-slate-500" role="status">
                          Transfer requires two unpaid tickets with no payments recorded.
                        </p>
                      )}
                      {transferError && <p className="mt-2 text-xs text-rose-700" role="alert">{transferError}</p>}
                      {transferMessage && <p className="mt-2 text-xs text-emerald-700" role="status">{transferMessage}</p>}
                    </div>
                  </div>
                  <div className="px-4 pt-2 pb-4 bg-slate-50 rounded-bl-xl border-t border-slate-100">
                    {salesSearch.trim() && (
                      <div className="text-xs pt-1 text-gray-500 mb-2">
                        {filteredSales.length} result{filteredSales.length !== 1 ? "s" : ""} found
                      </div>
                    )}

                    <style>{`
                      @media print {
                        body * { visibility: hidden !important; }
                        #sales-history-print, #sales-history-print * { visibility: visible !important; }
                        #sales-history-print {
                          position: absolute;
                          inset: 0 auto auto 0;
                          width: 100%;
                          overflow: visible !important;
                          border: 0;
                        }
                        #sales-history-print .sales-history-print-button { display: none !important; }
                        #sales-history-print table { width: 100%; min-width: 0; }
                      }
                    `}</style>
                    <div id="sales-history-print" className="mb-4 overflow-x-auto rounded-lg border border-slate-200 bg-white">
                      <button
                        type="button"
                        onClick={() => window.print()}
                        className="sales-history-print-button m-3 rounded-lg bg-slate-900 px-3 py-2 text-sm font-semibold text-white"
                      >
                        Print table
                      </button>
                      <table className="w-full min-w-[700px] text-left text-sm">
                        <thead className="bg-slate-100 text-xs uppercase tracking-wide text-slate-600">
                          <tr>
                            <th className="px-3 py-2">Name</th>
                            <th className="px-3 py-2">User</th>
                            <th className="px-3 py-2">Bulk sale ID</th>
                            <th className="px-3 py-2">Total amount</th>
                            <th className="px-3 py-2">Date</th>
                            <th className="px-3 py-2">Items with amounts</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {visibleSaleRows.length ? visibleSaleRows.map((row) => (
                            <tr key={row.key} className="align-top text-slate-700">
                              <td className="px-3 py-2 font-medium">{row.name}</td>
                              <td className="px-3 py-2">{row.username}</td>
                              <td className="px-3 py-2">{row.bulkSaleId || "—"}</td>
                              <td className="px-3 py-2">KES {formatWhole(row.total).toLocaleString()}</td>
                              <td className="px-3 py-2">
                                {row.timestamp && !Number.isNaN(Date.parse(row.timestamp))
                                  ? new Date(row.timestamp).toLocaleString()
                                  : "—"}
                              </td>
                              <td className="px-3 py-2">
                                <ul className="space-y-1">
                                  {row.items.map((item) => (
                                    <li key={item._id}>
                                      {Number(item.quantity) || 0} × {item.name || "Item"} — KES {formatWhole(item.total).toLocaleString()}
                                    </li>
                                  ))}
                                </ul>
                              </td>
                            </tr>
                          )) : (
                            <tr>
                              <td colSpan={6} className="px-3 py-4 text-center text-slate-500">
                                No sales to display.
                              </td>
                            </tr>
                          )}
                        </tbody>
                      </table>
                    </div>
                    <SaleList
                      sales={visibleSales}
                      handleEditSale={handleEditSale}
                      handleDeleteSale={handleDeleteSale}
                      handleDeleteSaleWithStockRestore={handleDeleteSaleWithStockRestore}
                      handleMarkBulkPaid={handleMarkBulkPaid}
                      handleLoadSales={handleLoadSales}
                      getPaymentInfo={getPaymentInfo}
                      config={config}
                      onReprintBulkReceipt={handleReprintBulkReceipt}
                      canReprintBulkReceipt={currentUser?.role === "owner"}
                    />
                    <EditSaleModal
                      editingSale={editingSale}
                      handleEditChange={handleEditChange}
                      handleSaveEdit={handleSaveEdit}
                      handleCancelEdit={handleCancelEdit}
                    />
                  </div>
                </div>
              </div>
          )}

        {
          viewMode === "weekly" && (
            <div className="w-full max-w-2xl min-w-0">
              <WeeklySummary allSales={sales} startDate={startDate} endDate={endDate} />
            </div>
          )
        }

        {
          viewMode === "monthly" && (
            <div className="w-full max-w-2xl min-w-0">
              <MonthlySummary allSales={sales} startDate={startDate} endDate={endDate} />
            </div>
          )
        }

        {
          viewMode === "productSummary" && (
            <div className="w-full max-w-2xl min-w-0 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
              <ProductSummary allSales={allSales} rangeSales={sales} />
            </div>
          )
        }

        {
          viewMode === "userSummary" && (
            <div className="w-full max-w-2xl min-w-0 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
              <UserSummary allSales={allSales} rangeSales={sales} />
            </div>
          )
        }
        {viewMode === "shifts" && canManageShifts && (
          <div className="w-full max-w-2xl min-w-0">
            <ShiftManagement />
          </div>
        )}
            </div>
            {analyticsSidebar}
          </div>
        </div>
      </div>
    </div>
  );
}

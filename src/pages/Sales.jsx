import React, { useEffect, useMemo, useState } from "react";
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

export default function Sales() {
  const [sales, setSales] = useState([]);
  const [selectedDate, setSelectedDate] = useState(() => {
    return getKenyanDateKey();
  });
  const [editingSale, setEditingSale] = useState(null);
  const [productSummaries, setProductSummaries] = useState({});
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
  const [searchRange, setSearchRange] = useState("day");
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

  useEffect(() => {
    const handleDataRefresh = () => {
      loadSales(selectedDate);
    };

    window.addEventListener('bosco:db-changed', handleDataRefresh);
    return () => window.removeEventListener('bosco:db-changed', handleDataRefresh);
  }, [selectedDate, salesPeriod, isCashier]);

  const loadSales = async (dateStr, { refreshHistory = true } = {}) => {
    try {
      const usedDate = dateStr || selectedDate;
      const { start, end } = getKenyanDayRange(usedDate);
      let todaySalesDocs = await findSales({ timestamp: { $gte: start, $lt: end } });

      todaySalesDocs.sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp));
      calculateSummary(todaySalesDocs);
      setSales(todaySalesDocs);

      if (isCashier) {
        setAllSales(todaySalesDocs);
      } else if (refreshHistory) {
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
        const salesDocs = await findSales(periodStart
          ? { timestamp: { $gte: periodStart, $lt: periodEnd } }
          : {});
        setAllSales(salesDocs);
      }

      const productSummary = {};
      todaySalesDocs.forEach((sale) => {
        if (!productSummary[sale.name]) {
          productSummary[sale.name] = { quantity: 0, revenue: 0, profit: 0 };
        }
        productSummary[sale.name].quantity += Number(sale.quantity) || 0;
        productSummary[sale.name].revenue += Number(sale.total) || 0;
        productSummary[sale.name].profit +=
          (Number(sale.total) || 0) - (Number(sale.costPrice) || 0) * (Number(sale.quantity) || 0);
      });
      setProductSummaries(productSummary);
    } catch (error) {
      console.error("Failed to load sales:", error);
    }
  };

  useEffect(() => {
    loadSales(selectedDate);
  }, [selectedDate, salesPeriod, isCashier, currentUser?._id]);

  // Daily sales live in the shared database. Remote writes do not always emit
  // a browser event on this device, so refresh today's selected date while the
  // page is visible. Keep the wider history query on its normal load path.
  useEffect(() => {
    let refreshing = false;
    const refreshDailySales = async () => {
      if (refreshing || document.visibilityState === "hidden") return;
      refreshing = true;
      try {
        await loadSales(selectedDate, { refreshHistory: false });
      } finally {
        refreshing = false;
      }
    };
    const intervalId = window.setInterval(refreshDailySales, 5000);
    window.addEventListener("focus", refreshDailySales);
    document.addEventListener("visibilitychange", refreshDailySales);
    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener("focus", refreshDailySales);
      document.removeEventListener("visibilitychange", refreshDailySales);
    };
  }, [selectedDate, salesPeriod, isCashier, currentUser?._id]);

  const calculateSummary = (salesList) => {
    let totalSales = 0;
    let totalRevenue = 0;
    let totalDue = 0;

    // Separate normal sales from bulk-sale items
    const normalSales = salesList.filter(
      (sale) => !(sale.isBulkSale && sale.bulkSaleId)
    );

    const bulkGroups = {};

    salesList
      .filter((sale) => sale.isBulkSale && sale.bulkSaleId)
      .forEach((sale) => {
        if (!bulkGroups[sale.bulkSaleId]) {
          bulkGroups[sale.bulkSaleId] = [];
        }

        bulkGroups[sale.bulkSaleId].push(sale);
      });

    // ---------------------------------------------------------
    // NORMAL SALES
    // ---------------------------------------------------------
    normalSales.forEach((sale) => {
      const total = Number(sale.total || 0);
      const quantity = Number(sale.quantity || 0);

      totalSales += quantity;

      if (sale.isCreditSale) {
        const paymentHistory = Array.isArray(sale.paymentHistory)
          ? sale.paymentHistory
          : [];

        const paid = paymentHistory.reduce(
          (sum, payment) => sum + Number(payment.amount || 0),
          0
        );

        const due = Math.max(0, total - paid);

        totalRevenue += paid;
        totalDue += due;
      } else {
        totalRevenue += total;
      }
    });

    // ---------------------------------------------------------
    // BULK SALES
    // Each bulkSaleId is counted ONCE
    // ---------------------------------------------------------
    Object.values(bulkGroups).forEach((items) => {
      const firstItem = items[0];

      const bulkTotal = items.reduce(
        (sum, item) => sum + Number(item.total || 0),
        0
      );

      const bulkQuantity = items.reduce(
        (sum, item) => sum + Number(item.quantity || 0),
        0
      );

      totalSales += bulkQuantity;

      if (firstItem.isCreditSale) {
        const paymentHistory = Array.isArray(firstItem.paymentHistory)
          ? firstItem.paymentHistory
          : [];

        const paid = paymentHistory.reduce(
          (sum, payment) => sum + Number(payment.amount || 0),
          0
        );

        const due = Math.max(0, bulkTotal - paid);

        totalRevenue += paid;
        totalDue += due;
      } else {
        totalRevenue += bulkTotal;
      }
    });

    const nextSummary = {
      totalSales,
      totalRevenue,
      totalCreditSales: totalDue,
      totalDue,
    };
    setSummary(nextSummary);
    return nextSummary;
  };

  const handleDeleteSale = async (sale) => {
    if (window.confirm("Are you sure you want to delete this sale?")) {
      await removeAndQueueSyncDoc(db, sale);
      await loadSales();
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
        await queueSyncDoc(db, toSave);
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
      if (!isUnpaidBulkTicket(sourceSales) || !isUnpaidBulkTicket(destinationSales)) {
        setTransferError("Both tickets must be unpaid with no payments recorded.");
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
      const toLabel = bulkTicketOptions.find(
        (ticket) => ticket.bulkSaleId === transferToId
      )?.tableName || transferToId;
      if (!window.confirm(`Transfer ${saleToTransfer.quantity} × ${saleToTransfer.name} from ${fromLabel} to ${toLabel}?`)) {
        return;
      }

      const updatedSale = {
        ...saleToTransfer,
        bulkSaleId: transferToId,
        updatedAt: new Date().toISOString(),
      };
      await db.put(updatedSale);
      updatedCount += 1;
      await queueSyncDoc(db, updatedSale);

      setTransferFromId("");
      setTransferToId("");
      setTransferItemId("");
      setTransferMessage("Transferred one sale item.");
    } catch (error) {
      console.error("Failed to transfer bulk sale:", error);
      setTransferError(
        `Transfer failed after updating ${updatedCount} sale item(s). ${error instanceof Error ? error.message : "Please refresh and verify the tickets."}`
      );
    } finally {
      if (updatedCount > 0) {
        window.dispatchEvent(new CustomEvent("bosco:db-changed"));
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
        await queueSyncDoc(db, sale);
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
    const stockItem = stockDocs.find(item => item.name === sale.name);
    const quantity = Number(sale.quantity) || 0;
    if (stockItem && quantity > 0) {
      await applyStockDelta(stockItem, quantity, {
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
    let cutoff = 0;
    const searchDate = isCashier ? selectedDate : getKenyanDateKey();
    const startOfTheDay = new Date(getKenyanDayRange(searchDate).start).getTime();
    if (searchRange === "day") {
      cutoff = startOfTheDay;
    } else if (searchRange === "week") cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
    else if (searchRange === "month") cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;
    return allSales.filter(s =>
      new Date(s.timestamp).getTime() >= cutoff &&
      (!unpaidOnly || isUnpaidSale(s)) &&
      (s.name?.toLowerCase().includes(q) || s.customerName?.toLowerCase().includes(q))
    ).sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));
  })();

  const visibleSales = Boolean(salesSearch) ? filteredSales.slice(0, 70) : filteredSales;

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

  return (
    <div className="p-4 pb-32 max-w-7xl">
      <div>
        <div className="max-w-4xl flex flex-col items-center justify-center">
          <div className={`${ isCashier ? "hidden" : "block max-w-xl mb-2 rounded-2xl border border-slate-200 bg-white p-1.5 shadow-sm"}`}>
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
                  onClick={() => setViewMode(mode)}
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

          {viewMode === "todaySales" && (
          <div className="flex flex-col lg:flex-row gap-3 max-w-7xl">
            <div className="order-2 w-full lg:w-auto rounded-2xl max-w-xl mx-auto shadow-sm sm:p-5 gap-2 bg-white">
              <div className="max-w-xl">
                <div className="bg-white rounded-t-xl px-4 pt-4 pb-2">
                  <div className={`${isCashier ? "hidden" : "" } grid grid-cols-3 gap-2 mb-2`}>
                    <div className="rounded-xl min-w-[135px] border border-slate-200 bg-white px-3 py-2.5 shadow-sm">
                      <p className="text-[11px] font-medium uppercase tracking-wide text-slate-400">Total Revenue</p>
                      <p className="mt-0.5 truncate text-lg font-bold text-green-600">KES {formatWhole(summary.totalRevenue).toLocaleString()}.00</p>
                    </div>

                    <div className="rounded-xl min-w-[135px] border border-slate-200 bg-white px-3 py-2.5 shadow-sm">
                      <p className="text-[11px] font-medium uppercase tracking-wide text-slate-400">Unpaid Orders</p>
                      <p className="mt-0.5 truncate text-lg font-bold text-rose-600">KES {formatWhole(summary.totalDue).toLocaleString()}.00</p>
                    </div>

                    <div className="rounded-xl min-w-[135px] border border-slate-200 bg-white px-3 py-2.5 shadow-sm">
                      <p className="text-[11px] font-medium uppercase tracking-wide text-slate-400">Total</p>
                      <p className="mt-0.5 truncate text-lg font-bold text-slate-600">KES {formatWhole(summary.totalDue + summary.totalRevenue).toLocaleString()}.00</p>
                    </div>
                  </div>

                  <div className="flex flex-wrap gap-2 pb-2">
                    <input
                      className="rounded-lg mx-1 py-1.5 border border-slate-200 bg-white px-3 text-sm font-medium text-slate-800 shadow-sm outline-none transition focus:border-slate-400 focus:ring-2 focus:ring-slate-100"
                      type="date"
                      name="datePick"
                      id="datePick"
                      value={selectedDate}
                      onChange={(e) => { setSelectedDate(e.target.value); loadSales(e.target.value); }}
                    />
                    <input
                      type="text"
                      placeholder="Search by product or customer..."
                      className="min-w-[75px] flex-1 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm text-slate-800 shadow-sm outline-none transition placeholder:text-slate-400 focus:border-slate-400 focus:ring-4 focus:ring-slate-100"
                      value={salesSearch}
                      onChange={e => setSalesSearch(e.target.value)}
                    />
                    {!isCashier && (
                      <>
                    <label className="flex shrink-0 items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 text-sm font-medium text-slate-700">
                      <input
                        type="checkbox"
                        checked={unpaidOnly}
                        onChange={(event) => setUnpaidOnly(event.target.checked)}
                        className="h-4 w-4 accent-rose-800"
                      />
                      Unpaid only
                    </label>
                        <select
                          value={searchRange}
                          onChange={e => setSearchRange(e.target.value)}
                          className="rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-medium text-slate-700 shadow-sm outline-none focus:border-slate-400 focus:ring-4 focus:ring-slate-100"
                        >
                          <option value="week">7 days</option>
                          <option value="month">30 days</option>
                          <option value="all">All time</option>
                        </select>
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
                            setTransferToId(event.target.value);
                            setTransferError("");
                            setTransferMessage("");
                          }}
                          className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-sm text-slate-700"
                        >
                          <option value="">Select ticket</option>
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
                          bulkTicketOptions.length < 2 ||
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
            <aside className={ `${isCashier ? "hidden" : ""} order-1 space-y-3 min-w-[16rem] lg:sticky ml-0.5`}>
                <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
                  <div className="mb-3 flex items-center justify-center">
                    <div>
                      <p className="text-xs font-semibold tracking-wide text-slate-400">
                        {isCashier ? "Today's Sales" : "Today's Sales Analytics"}
                      </p>
                    </div>
                  </div>

                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between border-t border-slate-100 pt-3 text-sm">
                      <span className="text-slate-500">Total pending sales</span>
                      <span className="font-semibold text-slate-800">{pendingCreditSales.length}</span>
                    </div>
                    <div className="flex items-center justify-between text-sm">
                      <span className="text-slate-500">Total units sold </span>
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
                  </div>
                </div>
            </aside>
          </div>
          )}
        </div>

        {
          viewMode === "weekly" && (
            <div className="max-w-4xl">
              <WeeklySummary allSales={allSales} selectedDate={selectedDate} />
            </div>
          )
        }

        {
          viewMode === "monthly" && (
            <div className="max-w-4xl">
              <MonthlySummary allSales={allSales} selectedDate={selectedDate} />
            </div>
          )
        }

        {
          viewMode === "productSummary" && (
            <div className="max-w-4xl mx-auto rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
              <ProductSummary productSummaries={productSummaries} allSales={allSales} />
            </div>
          )
        }

        {
          viewMode === "userSummary" && (
            <div className="max-w-4xl mx-auto rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
              <UserSummary allSales={allSales} selectedDate={selectedDate} />
            </div>
          )
        }
        {viewMode === "shifts" && canManageShifts && (
          <div className="w-full max-w-4xl">
            <ShiftManagement />
          </div>
        )}
      </div>
    </div>
  );
}

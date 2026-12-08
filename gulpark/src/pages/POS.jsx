import React, { useCallback, useMemo, useRef, useState } from "react";
import { db } from "../db";
import { Capacitor } from "@capacitor/core";
import { showToast } from "../utils/toast";
import { getTicketReportingTimestamp } from "../utils/kenyaTime";
import { usePOSData } from "../hooks/usePOSData";
import Cart from "../components/Cart";
import POSProductCard from "../components/POSProductCard";
import { useAuth } from "../context/AuthContext";
import { generateReceipt } from "../utils/generateReceipt";
import { formatWhole } from "../utils/format";
import { useBusinessConfig } from "../config";
import { printBase64Pdf } from '../utils/printPdf';
import { applyStockDelta } from "../utils/stockOperations";
import { createSyncId } from "../utils/syncQueue";
import {
  getProductSources,
  getSourceStock,
  normalizeSource,
  withSourceStock,
} from "../utils/productStock";

import {
  ROLE_DEFINITIONS
} from "../auth/roles";

export default function POS() {
  const {
    products,
    setProducts,
    search,
    setSearch,
    productIndex,
    loadingProducts,
    bumpPopular,
    outstandingCredits,
    voidedItems,
    refreshOutstandingCredits,
  } = usePOSData();
  const { currentUser, printerMappings, logout } = useAuth();
  const isCapacitorNative = Capacitor.isNativePlatform();


  // Cart is an ARRAY: [{ product, qty, sellingPrice }]
  const [cart, setCart] = useState([]);
  const [selectedTable, setSelectedTable] = useState("");
  const [failedReceipts, setFailedReceipts] = useState([]);
  const [retryingReceiptId, setRetryingReceiptId] = useState(null);
  const [reprintingTicketId, setReprintingTicketId] = useState(null);
  const [reprintedTicketIds, setReprintedTicketIds] = useState(() => new Set());
  const reprintedTicketIdsRef = useRef(new Set());
  const [voidTicket, setVoidTicket] = useState(null);
  const [voidItemId, setVoidItemId] = useState("");
  const [voidQuantity, setVoidQuantity] = useState("1");
  const [voidReason, setVoidReason] = useState("");
  const [otherVoidReason, setOtherVoidReason] = useState("");
  const [voidingItem, setVoidingItem] = useState(false);
  const [voidError, setVoidError] = useState("");
  const isCashier = currentUser?.role === "posCashier";
  const currentUserVoidedItems = useMemo(() => {
    const userId = String(currentUser?._id || "").trim();
    const username = String(currentUser?.username || "").trim().toLowerCase();
    if (!userId && !username) return [];
    return voidedItems.filter((sale) => sale.voidedByUserId
      ? String(sale.voidedByUserId) === userId
      : username !== "" && String(sale.voidedBy || "").trim().toLowerCase() === username
    );
  }, [currentUser?._id, currentUser?.username, voidedItems]);

  const { config } = useBusinessConfig();

  const openTickets = useMemo(() => {
    const ticketsByCustomer = new Map();
    const countedBulkPayments = new Map();
    let sales = outstandingCredits.flatMap((entry) =>
      entry.isBulkGroup ? entry.items : [entry]
    );
    if (isCashier) {
      sales = sales.filter((sale) => sale.userId
        ? String(sale.userId) === String(currentUser?._id)
        : String(sale.username || "").trim().toLowerCase() ===
        String(currentUser?.username || "").trim().toLowerCase()
      );
    }

    for (const sale of sales) {
      if (sale.isCreditPaid) continue;

      const tableName = sale.tableName?.trim() || sale.customerName?.trim() || "Table 1";
      const tableKey = tableName.toLocaleLowerCase();
      const ticketKey = sale.bulkSaleId
        ? `bulk:${sale.bulkSaleId}`
        : `table:${tableKey}`;
      let ticket = ticketsByCustomer.get(ticketKey);
      if (!ticket) {
        ticket = {
          id: ticketKey,
          bulkSaleId: sale.bulkSaleId || null,
          tableName,
          items: [],
          total: 0,
          paid: 0,
          latestTimestamp: sale.timestamp || sale.createdAt || "",
        };
        ticketsByCustomer.set(ticketKey, ticket);
      }

      ticket.items.push(sale);
      ticket.total += Number(sale.total) || 0;
      const customerBulkPayments = countedBulkPayments.get(ticketKey) || new Set();
      countedBulkPayments.set(ticketKey, customerBulkPayments);
      const shouldCountHistory =
        !sale.bulkSaleId || !customerBulkPayments.has(sale.bulkSaleId);
      if (sale.bulkSaleId) {
        customerBulkPayments.add(sale.bulkSaleId);
      }
      if (shouldCountHistory) {
        ticket.paid += (sale.paymentHistory || []).reduce(
          (sum, payment) => sum + (Number(payment.amount) || 0),
          0
        );
      }
      if (sale.timestamp > ticket.latestTimestamp) {
        ticket.latestTimestamp = sale.timestamp;
      }
    }

    return [...ticketsByCustomer.values()]
      .map((ticket) => ({
        ...ticket,
        owed: Math.max(0, ticket.total - ticket.paid),
      }))
      .sort((a, b) => b.latestTimestamp.localeCompare(a.latestTimestamp));
  }, [currentUser?._id, currentUser?.username, isCashier, outstandingCredits]);
  const displayedOpenTickets = useMemo(() => {
    const currentUserId = String(currentUser?._id || "").trim();
    const currentUsername = String(currentUser?.username || "").trim().toLowerCase();

    return openTickets.filter((ticket) => ticket.items.some((sale) =>
      sale.userId
        ? String(sale.userId).trim() === currentUserId
        : currentUsername !== "" && String(sale.username || "").trim().toLowerCase() === currentUsername
    ));
  }, [currentUser?._id, currentUser?.username, openTickets]);
  const ticketsToDisplay = isCashier
    ? openTickets
    : ["pos cashier", "owner", "manager"].includes(ROLE_DEFINITIONS.id)
      ? openTickets
      : displayedOpenTickets;
  const selectedTableKey = String(selectedTable)
    .trim()
    .toLocaleLowerCase()
    .replace(/^table\s+/, "");
  const selectedTableTickets = ticketsToDisplay.filter((ticket) =>
    String(ticket.tableName)
      .trim()
      .toLocaleLowerCase()
      .replace(/^table\s+/, "") === selectedTableKey
  );
  const bulkSaleId = selectedTableTickets.flatMap((ticket) => ticket.items)
    .filter((sale) => sale.bulkSaleId)
    .reduce((latestSale, sale) => {
      if (!latestSale) return sale;
      const saleTime = Date.parse(sale.timestamp || sale.createdAt || "");
      const latestSaleTime = Date.parse(latestSale.timestamp || latestSale.createdAt || "");
      return saleTime > latestSaleTime ? sale : latestSale;
    }, null)?.bulkSaleId;
  const tableOptions = useMemo(() => {
    const openTicketTables = openTickets.map((ticket) => ticket.tableName.substring(5, 8).trim());
    const standardTables = Array.from({ length: 90 }, (_, index) => `${index + 1}`);
    return [...new Set([...standardTables, ...openTicketTables])];
  }, [openTickets]);

  // Filter - default restaurant, missing source = others
  const [sourceFilter, setSourceFilter] = useState("all");

  const normalizedProducts = useMemo(() => {
    return products
      .map((p) => ({
        ...p,
        _sources: getProductSources(p),
      }))
  }, [products]);

  const sourceOptions = useMemo(() => {
    const sourceSet = new Set();
    normalizedProducts.forEach((product) => {
      product._sources.forEach((source) => sourceSet.add(source));
    });
    return [
      { value: "all", label: "All" },
      ...[...sourceSet].map((s) => ({ value: s, label: s })),
    ];
  }, [normalizedProducts]);

  const visibleProducts = useMemo(() => {
    const query = search.trim().toLowerCase();
    const sourceFilteredProducts = normalizedProducts.flatMap((product) => {
      const sources = sourceFilter === "all"
        ? product._sources
        : product._sources.filter((source) => source === sourceFilter);
      return sources.map((source) => ({
        ...product,
        _selectedSource: source,
        _sourceStock: getSourceStock(product, source),
      }));
    });

    if (!query) return sourceFilteredProducts;

    return sourceFilteredProducts.filter((product) => {
      const name = (product.name || "").toString().toLowerCase();
      const code = (product.code || product.sku || "").toString().toLowerCase();
      return name.includes(query) || code.includes(query);
    });
  }, [normalizedProducts, search, sourceFilter]);

  // ONE handleAddToCart - array version only. Card calls it with just (product)
  const handleAddToCart = useCallback((product, options = {}) => {
    const qty = options.quantity || 1;
    const price = options.sellingPrice || product.sellingPrice;
    const source = normalizeSource(options.source || product._selectedSource || product.source);
    const key = `${product._id}::${source}`;

    setCart((prev) => {
      const existing = prev.find((item) => item.key === key);
      if (existing) {
        return prev.map((item) =>
          item.key === key
            ? { ...item, qty: item.qty + qty, sellingPrice: price }
            : item
        );
      }
      return [...prev, { product, source, key, qty, sellingPrice: price }];
    });

    showToast(`${product.name} (${source}) added to cart`);
    setSearch("");
  }, []);

  const handleCartUpdateQty = (lineKey, qty) => {
    setCart((prev) =>
      prev.map((item) =>
        item.key === lineKey ? { ...item, qty: Number(qty) } : item
      )
    );
  };

  const handleCartUpdatePrice = (lineKey, sellingPrice) => {
    setCart((prev) =>
      prev.map((item) =>
        item.key === lineKey ? { ...item, sellingPrice } : item
      )
    );
  };

  const handleCartRemoveItem = (lineKey) => {
    setCart((prev) => prev.filter((item) => item.key !== lineKey));
  };

  const handleCartClear = () => {
    setCart([]);
    setSelectedTable("");
  }

  function getShopData(config = {}) {
    return {
      shopName: config.businessName || "",
      shopAddress: config.address || "",
      shopTel: config.businessTel || ""
    };
  }

  async function getNextInvoiceNumber() {
    const prefix = config.businessCode;
    const counterId = `ci:${prefix}`;
    const legacyKey = `${prefix}ric`;

    for (let attempt = 0; attempt < 3; attempt += 1) {
      let counter;
      try {
        counter = await db.get(counterId);
      } catch (error) {
        if (error.status !== 404) console.log(error);
        const legacyValue = Number.parseInt(localStorage.getItem(legacyKey) || "0", 10);
        counter = {
          _id: counterId,
          type: "ric",
          prefix,
          value: Number.isFinite(legacyValue) && legacyValue >= 0 ? legacyValue : 0,
        };
      }

      const next = Number(counter.value) + 1;
      try {
        const count = { ...counter, value: next, updatedAt: new Date().toISOString() }
        await db.put(count);
        const queuedCount = { ...count, _id: `q${count._id}` };
        await db.put(queuedCount);
        localStorage.setItem(legacyKey, String(next));
        return `${prefix}-${new Date().getFullYear()}-${String(next).padStart(6, "0")}`;
      } catch (error) {
        if (error.status !== 409 || attempt === 2) throw error;
      }
    }

    throw new Error(`Could not allocate the next ${prefix} invoice number.`);
  }

  const handleRetryPrint = async (failedReceipt) => {
    if (retryingReceiptId) return;

    setRetryingReceiptId(failedReceipt.id);

    try {
      const printed = await printNewSaleReceipts(failedReceipt.receipt);
      if (!printed) {
        throw new Error("No receipt printer is configured for these sources.");
      }

      setFailedReceipts((current) =>
        current.filter((item) => item.id !== failedReceipt.id)
      );
      showToast("Receipt printed successfully");
    } catch (error) {
      setFailedReceipts((current) =>
        current.map((item) => item.id === failedReceipt.id
          ? {
            ...item,
            error: error instanceof Error ? error.message : String(error),
          }
          : item)
      );
    } finally {
      setRetryingReceiptId(null);
    }
  };

  const printSaleReceipts = async (receipt) => {
    if (receipt.items.length === 0) return false;
    const { base64, height } = await generateReceipt({
      ...receipt,
      receiptType: "Customer Receipt",
      ...getShopData(config),
      receiptNumber: await getNextInvoiceNumber()
    });

    if (!isCapacitorNative) {
      const result = await window.electronAPI.printReceipt({
        base64,
        height
      });
      if (!result?.success) {
        throw new Error(result?.error || "Receipt printing failed.");
      }
      return true;
    }
    await printBase64Pdf(base64);
  };

  const printNewSaleReceipts = async (receipt) => {
    const receiptNumber = await getNextInvoiceNumber("GP");
    const itemsByPrinter = new Map();
    const restaurantFallback = printerMappings.find((mapping) =>
      Array.isArray(mapping.sources) &&
      mapping.sources.some((source) => String(source).trim().toLowerCase() === "dispense")
    );

    for (const item of receipt.items) {
      const source = String(item.source || "").trim().toLowerCase();
      const mapping = printerMappings.find((printerMapping) =>
        Array.isArray(printerMapping.sources) &&
        printerMapping.sources.some(
          (mappedSource) => String(mappedSource).trim().toLowerCase() === source
        )
      );
      const printer = (mapping || restaurantFallback)?.name?.trim();
      if (!printer) continue;
      if (!itemsByPrinter.has(printer)) itemsByPrinter.set(printer, []);
      itemsByPrinter.get(printer).push(item);
    }

    if (itemsByPrinter.size === 0) return false;
    for (const [printer, items] of itemsByPrinter) {
      const { base64, height } = await generateReceipt({
        ...receipt,
        ...getShopData(config),
        items,
        receiptNumber,
        receiptType: "Captain Order",
        printerName: printer,
      });
      let result;
      if (!isCapacitorNative) {
        result = await window.electronAPI.printReceipt({
          base64,
          height,
          printer,
        })
        if (!result?.success) {
          throw new Error(result?.error || `Printing to "${printer}" failed.`);
        }
        continue;
      }
      await printBase64Pdf(base64);
    };
    return true;
  }

  const handleReprintTicket = async (ticket) => {
    if (reprintingTicketId || reprintedTicketIdsRef.current.has(ticket.id)) return;
    const receiptMarker = ticket.items[0];
    if (!receiptMarker) return;
    reprintedTicketIdsRef.current.add(ticket.id);
    setReprintedTicketIds((current) => new Set(current).add(ticket.id));
    setReprintingTicketId(ticket.id);
    try {
      const latestReceiptMarker = await db.get(receiptMarker._id);
      if (latestReceiptMarker.rp) return;
      await db.put({ ...latestReceiptMarker, rp: true });
      const printed = await printSaleReceipts({
        items: ticket.items,
        receiptType: "Customer Receipt",
        timestamp: ticket.latestTimestamp || new Date().toISOString(),
        tableName: ticket.tableName,
        username: currentUser?.username,
      });

      console.log("printed", printed);
      if (printed) {
        showToast("Ticket printed successfully");
      }
      else showToast("No printable items on this ticket.");
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Unable to print ticket.");
    } finally {
      setReprintingTicketId(null);
    }
  };

  const openVoidDialog = (ticket) => {
    setVoidTicket(ticket);
    setVoidItemId(ticket.items[0]?._id || "");
    setVoidQuantity("1");
    setVoidReason("");
    setOtherVoidReason("");
    setVoidError("");
  };

  const handleVoidItem = async () => {
    const listedSale = voidTicket?.items.find((sale) => sale._id === voidItemId);
    const quantity = Number(voidQuantity);
    const reason = voidReason === "Other"
      ? otherVoidReason.trim()
      : voidReason;
    if (!listedSale || !Number.isInteger(quantity) || quantity < 1) {
      setVoidError("Select an item and a valid quantity.");
      return;
    }
    if (!reason) {
      setVoidError(voidReason === "Other" ? "Enter a reason for the void." : "Select a reason for the void.");
      return;
    }

    setVoidingItem(true);
    setVoidError("");
    let stockProduct = null;
    let stockRestored = false;
    let voidRecord = null;
    let voidRecordWritten = false;

    try {
      const currentSale = await db.get(listedSale._id);
      if (
        !currentSale ||
        currentSale.type !== "sale" ||
        currentSale.bulkSaleId !== voidTicket.bulkSaleId
      ) {
        throw new Error("This ticket item has changed. Refresh the ticket and try again.");
      }

      const currentQuantity = Number(currentSale.quantity);
      if (!Number.isInteger(currentQuantity) || quantity > currentQuantity) {
        throw new Error("The selected quantity is no longer available on this ticket.");
      }

      const tableName = currentSale.tableName || voidTicket.tableName;
      const ticketId = currentSale.bulkSaleId || "No ticket ID";
      if (!window.confirm(`Void ${quantity} × ${currentSale.name} from ${tableName} (${ticketId})?\nReason: ${reason}`)) {
        return;
      }

      if (!currentSale.productId) {
        throw new Error("This ticket item has no linked stock product.");
      }
      stockProduct = await db.get(currentSale.productId);
      if (!stockProduct || stockProduct.type !== "product") {
        throw new Error("The linked stock product could not be found.");
      }

      const voidedAt = new Date().toISOString();
      const remainingQuantity = currentQuantity - quantity;
      const voidId = `vsale_${voidedAt}-${Math.floor(Math.random() * 1000000)}`;
      const unitTotal = (Number(currentSale.total) || 0) / currentQuantity;
      const voidTotal = unitTotal * quantity;
      voidRecord = {
        ...currentSale,
        _id: voidId,
        type: "vsale",
        quantity,
        total: voidTotal,
        ...(Number.isFinite(Number(currentSale.profit))
          ? { profit: Number(currentSale.profit) * quantity / currentQuantity }
          : {}),
        originalSaleId: currentSale._id,
        originalTimestamp: currentSale.timestamp,
        voidReason: reason,
        timestamp: voidedAt,
        voidedAt,
        voidedBy: currentUser?.username || "staff",
        voidedByUserId: currentUser?._id || null,
        updatedAt: voidedAt,
      };
      delete voidRecord._rev;
      delete voidRecord._revisions;
      delete voidRecord._conflicts;

      await applyStockDelta(stockProduct, quantity, {
        source: currentSale.source,
        referenceType: "posSaleVoid",
        referenceId: voidId,
        createdAt: voidedAt,
      });
      stockRestored = true;
      await db.put(voidRecord);
      voidRecordWritten = true;

      if (remainingQuantity === 0) {
        await db.remove(currentSale);
      } else {
        const remainingSale = {
          ...currentSale,
          quantity: remainingQuantity,
          total: unitTotal * remainingQuantity,
          ...(Number.isFinite(Number(currentSale.profit))
            ? { profit: Number(currentSale.profit) * remainingQuantity / currentQuantity }
            : {}),
          updatedAt: voidedAt,
        };
        await db.put(remainingSale);
      }

      setProducts((current) => current.map((product) =>
        product._id === stockProduct._id
          ? withSourceStock(
            product,
            currentSale.source,
            getSourceStock(product, currentSale.source) + quantity
          )
          : product
      ));
      setVoidTicket(null);
      window.dispatchEvent(new CustomEvent("bosco:db-changed", {
        detail: {
          types: ["sale", "vsale", "product"],
          docs: [voidRecord, { ...currentSale, _deleted: true }],
        },
      }));
      await refreshOutstandingCredits().catch((error) => {
        console.error("Failed to refresh POS tickets after void:", error);
      });
      showToast("Item voided");
    } catch (error) {
      const rollbackErrors = [];
      if (voidRecordWritten && voidRecord) {
        try {
          const storedVoidRecord = await db.get(voidRecord._id);
          if (storedVoidRecord) await db.remove(storedVoidRecord);
        } catch (rollbackError) {
          rollbackErrors.push(rollbackError);
        }
      }
      if (stockRestored && stockProduct) {
        try {
          await applyStockDelta(stockProduct, -quantity, {
            source: listedSale.source,
            referenceType: "posSaleVoidRollback",
            referenceId: voidRecord?._id || listedSale._id,
          });
        } catch (rollbackError) {
          rollbackErrors.push(rollbackError);
        }
      }
      const message = error instanceof Error ? error.message : String(error);
      const fullMessage = rollbackErrors.length
        ? `${message} Rollback failed: ${rollbackErrors.map((item) => item instanceof Error ? item.message : String(item)).join("; ")}`
        : message;
      setVoidError(fullMessage);
      showToast(fullMessage);
    } finally {
      setVoidingItem(false);
    }
  };

  // Execute Bulk Cart Sale
  const handleCartSale = async (bulkSaleId = new Date().toISOString()) => {
    if (cart.length === 0) return;

    const tableName = (ROLE_DEFINITIONS.id === "pos cashier" ? ROLE_DEFINITIONS.id === "owner" ? "Table 91" : "Table 92" : selectedTable).trim();
    if (!tableName) {
      showToast("Select a table before making the order.");
      return;
    }

    const saleTimestamp = new Date().toISOString();
    const reportingTimestamp = getTicketReportingTimestamp(
      bulkSaleId,
      new Date(saleTimestamp)
    );
    const saleBatchId = `${saleTimestamp}-${createSyncId()}`;
    const newSales = [];

    // Reuse the selected ticket's marker rather than loading every recent sale.
    const existingTicket = selectedTableTickets.find(
      (ticket) => ticket.bulkSaleId === bulkSaleId
    );
    let firstBulkItem = null;
    if (existingTicket?.items[0]) {
      try {
        firstBulkItem = await db.get(existingTicket.items[0]._id);
      } catch (error) {
        if (error.status !== 404) throw error;
      }
    }

    const stockUpdates = new Map();
    for (let i = 0; i < cart.length; i++) {
      const item = cart[i];
      const product = productIndex.get(item.product._id);
      if (!product) continue;
      const total = item.qty * item.sellingPrice;

      const sale = {
        _id: `sale_${saleBatchId}-${i}`,
        type: "sale",
        productId: product._id,
        name: product.name,
        source: item.source,
        quantity: item.qty,
        total,
        userId: currentUser?._id,
        username: currentUser?.username || "staff",
        isCreditSale: true,
        ...(normalizeSource(item.source) === "restaurant"
          ? { paymentMethod: "restaurant" }
          : {}),
        customerName: tableName,
        tableName,
        sellingPrice: item.sellingPrice,
        timestamp: reportingTimestamp,
        actualTimestamp: saleTimestamp,
        paymentHistory: [],
        isBulkSale: true,
        bulkSaleId,
        saleBatchId,
      };

      newSales.push(sale);
      const productUpdates = stockUpdates.get(product._id) || {
        product,
        items: [],
      };
      productUpdates.items.push({ item, sale });
      stockUpdates.set(product._id, productUpdates);

      try {
        bumpPopular(product._id);
      } catch (e) {
        /* ignore */
      }
    }

    await db.putMany(newSales);
    for (const { product, items } of stockUpdates.values()) {
      for (const { item, sale } of items) {
        await applyStockDelta(product, -item.qty, {
          source: item.source,
          referenceType: "posSale",
          referenceId: sale._id,
          createdAt: saleTimestamp,
        });
      }
    }

    if (firstBulkItem?.rp) {
      await db.put({ ...firstBulkItem, rp: false });
      reprintedTicketIdsRef.current.delete(`bulk:${bulkSaleId}`);
      setReprintedTicketIds((current) => {
        const next = new Set(current);
        next.delete(`bulk:${bulkSaleId}`);
        return next;
      });
    }

    const receipt = {
      items: newSales,
      isCreditSale: true,
      customerName: tableName,
      tableName,
      timestamp: saleTimestamp,
      username: currentUser?.username || "staff",
    };

    const printing = printNewSaleReceipts(receipt);
    void refreshOutstandingCredits().catch((error) => {
      console.error("Failed to refresh POS tickets after sale:", error);
    });

    try {
      const printed = await printing;

      if (!printed) showToast("Sale completed. No receipt is configured for these sources.");
    } catch (error) {
      setFailedReceipts((current) => [...current, {
        id: saleBatchId,
        receipt,
        error: error instanceof Error ? error.message : String(error),
      }]);
      showToast("Sale completed, but receipt printing failed. Retry printing.");
    } finally {
      setCart([]);
      setSelectedTable("");
    }

    setProducts((prev) => {
      let next = prev;
      for (const item of cart) {
        const index = next.findIndex((product) => product._id === item.product._id);
        if (index === -1) continue;

        if (next === prev) next = [...prev];
        const remaining = getSourceStock(next[index], item.source) - Number(item.qty);
        next[index] = withSourceStock(next[index], item.source, remaining);
      }
      return next;
    });
  };

  return (
    <div className="p-2 pb-12 flex flex-col lg:flex-row justify-center gap-3">
      {/* Column 1: Search & Product Catalog */}
      <div className="flex-1 max-w-2xl space-y-3">
        {/* Mobile Cart Shortcut */}
        <button
          type="button"
          onClick={() => {
            document
              .getElementById("pos-cart")
              ?.scrollIntoView({ behavior: "smooth", block: "start" });
          }}
          className="lg:hidden fixed bottom-2 right-4 z-50 bg-blue-600 hover:bg-blue-700 text-white min-h-10 px-4 py-2 rounded-full shadow-lg flex items-center gap-2 font-bold"
        >
          Cart
          {cart.length > 0 && (
            <span className="bg-white text-blue-600 min-w-5 h-5 px-1.5 rounded-full flex items-center justify-center text-[11px] font-bold">
              {cart.reduce((total, item) => total + (Number(item.qty) || 0), 0)}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={logout}
          className="fixed bottom-2 right-20 z-50 bg-rose-900 hover:bg-rose-800 text-white min-h-10 px-4 py-2 rounded-full shadow-lg flex items-center font-semibold text-sm"
        >
          Log out
        </button>

        <input
          type="text"
          placeholder="Search products by name..."
          className="w-full p-2.5 bg-white border border-slate-200 rounded-xl shadow-2xs text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent"
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setSourceFilter("all");
          }}
        />

        {/* Source Filter Row */}

        <div className="rounded-2xl border border-slate-200/80 bg-white p-2 shadow-sm">
          <div className="flex gap-2 flex-wrap">
            {sourceOptions.map((opt) => {
              const isActive = sourceFilter === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setSourceFilter(opt.value)}
                  className={[
                    "shrink-0 min-h-4 rounded-lg border px-3 py-2 text-sm font-bold whitespace-nowrap",
                    "focus:outline-none focus-visible:ring-2 focus-visible:ring-rose-500",
                    isActive
                      ? "active:scale-95 bg-rose-900 border-rose-900 text-white shadow"
                      : "bg-white border-slate-200 text-slate-600 hover:border-rose-300 hover:text-rose-700",
                  ].join(" ")}
                >
                  <span className="capitalize">{opt.label || "Others"}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Product Cards List */}
        <div className="grid gap-2 [grid-template-columns:repeat(auto-fill,minmax(120px,1fr))]">
          {loadingProducts ? (
            <div className="col-span-full text-center py-10 bg-white border rounded-xl text-slate-400 text-sm">
              Products loading...
            </div>
          ) : visibleProducts.length === 0 ? (
            <div className="col-span-full text-center py-10 bg-white border rounded-xl text-slate-400 text-sm">
              No products found or still loading.
            </div>
          ) : (
            visibleProducts.sort((a, b) => a.name.localeCompare(b.name)).map((product) => {
              return (
                <POSProductCard
                  key={`${product._id}:${product._selectedSource}`}
                  product={product}
                  onAddToCart={handleAddToCart}
                />
              );
            })
          )}
        </div>
      </div>

      {/* Column 2: Cart Sidebar */}
      <div id="pos-cart" className="w-full lg:w-[21rem] flex flex-col gap-3 flex-shrink-0 pt-3 sm:pt-0">
        <section className="rounded-2xl border border-slate-200 bg-white p-3 shadow-sm">
          <div className="text-sm font-semibold text-slate-600">
            <label htmlFor="pos-table-select" className="mb-1.5 block">
              Table <span className="text-rose-900">* required</span>
            </label>
            <div
              id="pos-table-select"
              role="group"
              aria-label="Select a table"
              className="grid h-48 sm:h-32 grid-cols-5 gap-2 overflow-y-auto rounded-lg border border-slate-200 bg-slate-50 p-2 sm:grid-cols-6"
            >
              {tableOptions.slice(0, 90).map((table) => {
                const matchesTable = (ticket) => String(ticket.tableName)
                  .trim()
                  .toLocaleLowerCase()
                  .replace(/^table\s+/, "") === String(table).trim().toLocaleLowerCase();
                const isOpenTable = openTickets.some(matchesTable);
                const isDisplayTable = ticketsToDisplay.some(matchesTable);
                return (
                  <button
                    key={table}
                    type="button"
                    aria-pressed={selectedTable === table}
                    onClick={() => { (!isOpenTable || isDisplayTable) && setSelectedTable(table) }}
                    className={`min-h-10 rounded-lg border px-2 py-1 text-xs font-semibold ${selectedTable === table || isOpenTable
                      ? isDisplayTable ? "border-orange-600 bg-orange-600 text-white"
                        : "border-rose-900 bg-rose-900 text-white"
                      : "border-slate-200 bg-white text-slate-700 hover:border-rose-300"
                      }`}
                  >
                    {table}
                  </button>
                )
              })}
            </div>
          </div>
          <div className={`mt-2 ${cart.length > 0 ? 'block' : 'hidden'}`}>
            <Cart
              cart={cart}
              tableName={selectedTable}
              bulkSaleId={bulkSaleId}
              onUpdateQty={handleCartUpdateQty}
              onUpdatePrice={handleCartUpdatePrice}
              onRemoveItem={handleCartRemoveItem}
              onClearCart={handleCartClear}
              onMakeSale={handleCartSale}
            />
          </div>
        </section>
        {failedReceipts.map((failedReceipt) => (
          <div
            key={failedReceipt.id}
            role="alert"
            className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800"
          >
            <p>Receipt printing failed: {failedReceipt.error}</p>
            <button
              type="button"
              onClick={() => handleRetryPrint(failedReceipt)}
              disabled={retryingReceiptId !== null}
              className="mt-2 min-h-10 rounded-lg bg-rose-700 px-4 py-2 font-semibold text-white disabled:opacity-60"
            >
              {retryingReceiptId === failedReceipt.id ? "Retrying..." : "Retry printing"}
            </button>
          </div>
        ))}
        {ticketsToDisplay.length === 0 ? (
          <p className="rounded-lg bg-slate-50 p-2.5 text-xs text-slate-500">
            You have no unpaid tickets.
          </p>
        ) : (
          <div className="rounded-lg border border-slate-200 bg-white p-2.5 shadow-sm">
            <div className="mb-1.5 text-sm font-semibold text-slate-600">
              Open Tickets
            </div>
            <ul className="space-y-1.5">
              {ticketsToDisplay.map((ticket) => (
                <li
                  key={ticket.bulkSaleId}
                  onClick={() => setSelectedTable(ticket.tableName)}
                  className={`rounded-lg border p-2 ${selectedTable.trim().toLocaleLowerCase().replace(/^table\s+/, "") === ticket.tableName.trim().toLocaleLowerCase().replace(/^table\s+/, "")
                    ? "border-rose-400 bg-rose-50"
                    : "border-slate-200 bg-slate-50"
                    }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <span className="block truncate text-sm font-bold text-slate-900">
                        {ticket.tableName}{ticket.bulkSaleId ? ` · ${new Date(ticket.latestTimestamp).toLocaleTimeString("en-KE", { timeZone: "Africa/Nairobi", hour: "2-digit", minute: "2-digit" })}` : ""} (Ksh. {formatWhole(ticket.owed)} Unpaid)
                      </span>
                      {
                        <ul>
                          {ticket.items.map((item, key) => (<li className="text-xs text-slate-600" id={key}> {item.quantity} {item.name} </li>))}
                        </ul>
                      }
                    </div>
                    <button
                      type="button"
                      onClick={(event) => {
                        event.stopPropagation();
                        openVoidDialog(ticket);
                      }}
                      className={config.businessName.includes('Gulpark') ? "hidden" : "min-h-10 shrink-0 rounded-md bg-rose-700 px-3 py-2 text-xs font-semibold text-white hover:bg-rose-800"}
                    >
                      void
                    </button>
                    <button
                      type="button"
                      onClick={(event) => {
                        event.stopPropagation();
                        handleReprintTicket(ticket);
                      }}
                      disabled={reprintingTicketId !== null || reprintedTicketIds.has(ticket.id) || Boolean(ticket.items[0]?.rp)}
                      className="min-h-10 shrink-0 rounded-md bg-blue-600 px-3 py-2 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-60"
                    >
                      {reprintingTicketId === ticket.id ? "Printing..." : reprintedTicketIds.has(ticket.id) || ticket.items[0]?.rp ? "Printed" : "Print"}
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        )}
        <div className="rounded-lg border border-slate-200 bg-white p-2.5 shadow-sm">
          <div className="mb-1.5 text-sm font-semibold text-slate-600">
            Your voided Items
          </div>
          {currentUserVoidedItems.length > 0 ? (
            <ul className="space-y-1.5">
              {currentUserVoidedItems.map((sale) => (
                <li key={sale._id} className="rounded-lg border border-rose-100 bg-rose-50 p-2 text-xs">
                  <p className="font-semibold text-slate-800">
                    {sale.quantity} × {sale.name} · KES {formatWhole(sale.total)}
                  </p>
                  <p className="mt-0.5 text-slate-600">
                    {sale.tableName || sale.customerName || "Unknown table"} · {sale.bulkSaleId || "No ticket ID"}
                  </p>
                  <p className="text-slate-500">Reason: {sale.voidReason || "Not recorded"}</p>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-slate-500">You have no recent voided items.</p>
          )}
        </div>
      </div>
      {voidTicket && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/50 p-4">
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="void-ticket-title"
            className="w-full max-w-md rounded-2xl bg-white p-5 shadow-xl"
          >
            <h2 id="void-ticket-title" className="text-lg font-bold text-slate-900">
              Void item · {voidTicket.tableName}
            </h2>
            <p className="mt-1 text-xs text-slate-500">
              Ticket: {voidTicket.bulkSaleId || "No ticket ID"}
            </p>
            <label className="mt-4 block text-sm font-medium text-slate-700">
              Item
              <select
                value={voidItemId}
                onChange={(event) => {
                  setVoidItemId(event.target.value);
                  setVoidQuantity("1");
                  setVoidError("");
                }}
                disabled={voidingItem}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2"
              >
                {voidTicket.items.map((sale) => (
                  <option key={sale._id} value={sale._id}>
                    {sale.name} · {sale.quantity} available
                  </option>
                ))}
              </select>
            </label>
            {Number(voidTicket.items.find((sale) => sale._id === voidItemId)?.quantity) > 1 && (
              <label className="mt-3 block text-sm font-medium text-slate-700">
                Quantity
                <select
                  value={voidQuantity}
                  onChange={(event) => {
                    setVoidQuantity(event.target.value);
                    setVoidError("");
                  }}
                  disabled={voidingItem}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2"
                >
                  {Array.from(
                    { length: Number(voidTicket.items.find((sale) => sale._id === voidItemId)?.quantity) },
                    (_, index) => String(index + 1)
                  ).map((quantity) => (
                    <option key={quantity} value={quantity}>{quantity}</option>
                  ))}
                </select>
              </label>
            )}
            <label className="mt-3 block text-sm font-medium text-slate-700">
              Reason
              <select
                value={voidReason}
                onChange={(event) => {
                  setVoidReason(event.target.value);
                  setVoidError("");
                }}
                disabled={voidingItem}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2"
              >
                <option value="">Select a reason</option>
                <option value="Input by mistake">Input by mistake</option>
                <option value="Customer changed order">Customer changed order</option>
                <option value="Wrong item">Wrong item</option>
                <option value="Item unavailable">Item unavailable</option>
                <option value="Other">Other</option>
              </select>
            </label>
            {voidReason === "Other" && (
              <label className="mt-3 block text-sm font-medium text-slate-700">
                Specify reason
                <input
                  type="text"
                  value={otherVoidReason}
                  onChange={(event) => {
                    setOtherVoidReason(event.target.value);
                    setVoidError("");
                  }}
                  disabled={voidingItem}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2"
                  maxLength={200}
                />
              </label>
            )}
            {voidError && <p className="mt-3 text-sm text-rose-700" role="alert">{voidError}</p>}
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setVoidTicket(null)}
                disabled={voidingItem}
                className="min-h-10 rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleVoidItem}
                disabled={voidingItem}
                className="min-h-10 rounded-lg bg-rose-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
              >
                {voidingItem ? "Voiding..." : "Void"}
              </button>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}

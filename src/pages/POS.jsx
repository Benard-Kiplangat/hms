import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { db } from "../db";
import { queueSyncDoc } from "../utils/syncQueue";
import { Capacitor } from "@capacitor/core";
import { showToast } from "../utils/toast";
import { usePOSData } from "../hooks/usePOSData";
import Cart from "../components/Cart";
import POSProductCard from "../components/POSProductCard";
import { useAuth } from "../context/AuthContext";
import { generateReceipt } from "../utils/generateReceipt";
import { formatWhole } from "../utils/format";
import { useBusinessConfig } from "../config";
import { printBase64Pdf } from '../utils/printPdf';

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
  const isCashier = currentUser?.role === "posCashier";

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
        _source: (p.source || "").toString().trim().toLowerCase(),
      }))
  }, [products]);

  const sourceOptions = useMemo(() => {
    const sourceSet = new Set();
    normalizedProducts.forEach((product) => {
      const source = product._source;
      sourceSet.add(source);
    });
    return [
      { value: "all", label: "All" },
      ...sourceSet.size > 0 ? [...sourceSet].map((s) => ({ value: s, label: s })) : [{ value: "others", label: "Others" }],
    ];
  }, [normalizedProducts]);

  const visibleProducts = useMemo(() => {
    const query = search.trim().toLowerCase();
    const sourceFilteredProducts =
      sourceFilter === "all"
        ? normalizedProducts
        : normalizedProducts.filter((p) => p._source === sourceFilter);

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

    setCart((prev) => {
      const existing = prev.find((item) => item.product._id === product._id);
      if (existing) {
        return prev.map((item) =>
          item.product._id === product._id
            ? { ...item, qty: item.qty + qty, sellingPrice: price }
            : item
        );
      }
      return [...prev, { product, qty, sellingPrice: price }];
    });

    showToast(`${product.name} added to cart`);
    setSearch("");
  }, []);

  const handleCartUpdateQty = (productId, qty) => {
    setCart((prev) =>
      prev.map((item) =>
        item.product._id === productId ? { ...item, qty: Math.max(1, qty) } : item
      )
    );
  };

  const handleCartUpdatePrice = (productId, sellingPrice) => {
    setCart((prev) =>
      prev.map((item) =>
        item.product._id === productId ? { ...item, sellingPrice } : item
      )
    );
  };

  const handleCartRemoveItem = (productId) => {
    setCart((prev) => prev.filter((item) => item.product._id !== productId));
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

  async function getNextInvoiceNumber(prefix) {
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
      receiptNumber: await getNextInvoiceNumber("GP")
    });

    if (!isCapacitorNative) {
      await window.electronAPI.printReceipt({
        base64,
        height
      })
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

  // Execute Bulk Cart Sale
  const handleCartSale = async (bulkSaleId = new Date().toISOString()) => {
    if (cart.length === 0) return;

    const tableName = (ROLE_DEFINITIONS.id === "pos cashier" ? ROLE_DEFINITIONS.id === "owner" ? "Table 91" : "Table 92" : selectedTable).trim();
    if (!tableName) {
      showToast("Select a table before making the order.");
      return;
    }

    const saleTimestamp = new Date().toISOString();
    const saleBatchId = `${saleTimestamp}-${Math.floor(Math.random() * 1000000)}`;
    const newSales = [];

    // Adding lines to an existing bulk order changes its receipt contents, so
    // allow that order's receipt to be printed again after the update.
    const now = new Date();
    const cutoff = new Date(now.getTime() - 12 * 60 * 60 * 1000);
    const startDate = cutoff.toISOString().slice(0, 10);
    const endDate = now.toISOString().slice(0, 10);
    const existingSalesResult = await db.allDocs({
      include_docs: true,
      startkey: `sale_${startDate}`,
      endkey: `sale_${endDate}\uffff`,
    });
    const existingBulkItems = existingSalesResult.rows
      .map((row) => row.doc)
      .filter((sale) => {
        const timestamp = Date.parse(sale?.timestamp || "");
        return sale?.type === "sale" &&
          sale.bulkSaleId === bulkSaleId &&
          Number.isFinite(timestamp) &&
          timestamp >= cutoff.getTime() &&
          timestamp <= now.getTime();
      })
      .sort((left, right) => String(left._id).localeCompare(String(right._id)));
    const firstBulkItem = existingBulkItems[0];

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
        source: String(product.source || "").trim().toLowerCase() || "others",
        quantity: item.qty,
        total,
        userId: currentUser?._id,
        username: currentUser?.username || "staff",
        isCreditSale: true,
        customerName: tableName,
        tableName,
        sellingPrice: item.sellingPrice,
        timestamp: saleTimestamp,
        paymentHistory: [],
        isBulkSale: true,
        bulkSaleId,
      };

      await db.put(sale);
      newSales.push(sale);
      // await queueSyncDoc(db, { ...sale, productData: { ...product } });

      const updatedProduct = { ...product, stock: product.stock - item.qty };
      await db.put(updatedProduct);

      try {
        bumpPopular(product._id);
      } catch (e) {
        /* ignore */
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

    await refreshOutstandingCredits();

    const receipt = {
      items: newSales,
      isCreditSale: true,
      customerName: tableName,
      tableName,
      timestamp: saleTimestamp,
      username: currentUser?.username || "staff",
    };

    try {
      const printed = await printNewSaleReceipts(receipt);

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

    const soldQuantities = new Map(
      cart.map((item) => [item.product._id, Number(item.qty)])
    );
    setProducts((prev) => {
      let next = prev;
      for (const [productId, qty] of soldQuantities) {
        const index = next.findIndex((product) => product._id === productId);
        if (index === -1) continue;

        if (next === prev) next = [...prev];
        next[index] = {
          ...next[index],
          stock: Math.max(0, (Number(next[index].stock) || 0) - qty),
        };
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
                  key={product._id}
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
                  key={ticket.id}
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
                      onClick={() => handleReprintTicket(ticket)}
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
      </div>
    </div>
  );
}

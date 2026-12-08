import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Capacitor } from "@capacitor/core";
import { db } from "../db";
import { queueSyncDoc, removeAndQueueSyncDoc } from "../utils/syncQueue";
import { showToast } from "../utils/toast";
import { usePOSData } from "../hooks/usePOSData";
import MilkCart, { getPaymentMethodLabel } from "../components/MilkCart";
import { useAuth } from "../context/AuthContext";
import { generateReceipt } from "../utils/generateReceipt";
import { formatQty, formatWhole, roundQty } from "../utils/format";
import { useBusinessConfig } from "../config";
import { printBase64Pdf } from "../utils/printPdf";
import { applyStockDelta } from "../utils/stockOperations";
import { getKenyanDateKey, getKenyanDayRange } from "../utils/kenyaTime";
import {
  getProductSources,
  getSourceStock,
  normalizeSource,
  withSourceStock,
  withSourceStocks,
} from "../utils/productStock";

const MILK_SOURCE = "dairy";

function MilkProductCard({ product, cartQty = 0, showStock = false, onAddToCart }) {
  const unitLabel = product.unit ? `/${product.unit}` : "";
  const stock = roundQty(product._sourceStock);
  const isOutOfStock = stock <= 0;

  return (
    <button
      type="button"
      onClick={() => onAddToCart?.(product)}
      className={[
        "group relative flex min-h-[82px] w-full flex-col items-center justify-center gap-1",
        "rounded-xl border bg-white px-2.5 py-2.5 text-center",
        "shadow-sm transition-all duration-150",
        "hover:border-rose-300 hover:shadow-md hover:-translate-y-0.5",
        "active:scale-[0.97] active:shadow-sm",
        "focus:outline-none focus-visible:ring-2 focus-visible:ring-rose-500 focus-visible:ring-offset-1",
        cartQty > 0 ? "border-rose-400 bg-rose-50/70" : "border-slate-200",
      ].join(" ")}
    >
      {cartQty > 0 && (
        <span className="absolute right-1.5 top-1.5 rounded-full bg-rose-900 px-1.5 py-0.5 text-[10px] font-bold text-white tabular-nums">
          {formatQty(cartQty)}
        </span>
      )}

      <span className="text-sm font-semibold leading-tight text-slate-900 line-clamp-2">
        {product.name}
      </span>
    </button>
  );
}

function MilkStockManager({ products, setProducts }) {
  const [form, setForm] = useState(null);
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState(null);
  const milkProducts = useMemo(
    () =>
      products
        .filter((product) => getProductSources(product).includes(MILK_SOURCE))
        .sort((a, b) => (a.name || "").localeCompare(b.name || "")),
    [products]
  );

  const startAdd = () => {
    setForm({
      id: null,
      name: "",
      unit: "piece",
      costPrice: "0",
      sellingPrice: "",
      stock: "0",
    });
  };

  const startEdit = (product) => {
    setForm({
      id: product._id,
      name: product.name || "",
      unit: product.unit || "piece",
      costPrice: String(product.costPrice ?? "0"),
      sellingPrice: String(product.sellingPrice ?? ""),
      stock: String(getSourceStock(product, MILK_SOURCE)),
    });
  };

  const handleSave = async (event) => {
    event.preventDefault();
    if (!form || saving) return;

    const name = form.name.trim();
    const unit = form.unit.trim() || "piece";
    const costPrice = Number(form.costPrice);
    const sellingPrice = Number(form.sellingPrice);
    const stock = Number(form.stock);
    if (
      !name ||
      form.costPrice === "" ||
      form.sellingPrice === "" ||
      form.stock === "" ||
      ![costPrice, sellingPrice, stock].every(
        (value) => Number.isFinite(value) && value >= 0
      )
    ) {
      showToast("Enter a product name and valid non-negative prices and stock.");
      return;
    }

    const duplicate = milkProducts.find(
      (product) =>
        product._id !== form.id &&
        (product.name || "").trim().toLowerCase() === name.toLowerCase() &&
        (product.unit || "piece").trim().toLowerCase() === unit.toLowerCase()
    );
    if (duplicate) {
      showToast("A dairy product with this name and unit already exists.");
      return;
    }

    setSaving(true);
    try {
      const now = new Date().toISOString();
      let savedProduct;
      if (form.id) {
        const current = await db.get(form.id);
        if (
          current.type !== "product" ||
          !getProductSources(current).includes(MILK_SOURCE)
        ) {
          throw new Error("This dairy product is no longer available.");
        }
        savedProduct = {
          ...withSourceStock(
            {
              ...current,
              name,
              unit,
              costPrice,
              sellingPrice,
              updatedAt: now,
            },
            MILK_SOURCE,
            stock
          ),
          updatedAt: now,
        };
        await db.put(savedProduct);
        await queueSyncDoc(db, savedProduct);
        setProducts((currentProducts) =>
          currentProducts.map((product) =>
            product._id === savedProduct._id ? savedProduct : product
          )
        );
        showToast(`Updated dairy product ${savedProduct.name}.`);
      } else {
        savedProduct = withSourceStocks(
          {
            _id: `product_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
            type: "product",
            name,
            unit,
            costPrice,
            sellingPrice,
            lowStockThreshold: 1,
            createdAt: now,
            updatedAt: now,
          },
          [MILK_SOURCE],
          { [MILK_SOURCE]: stock }
        );
        await db.put(savedProduct);
        await queueSyncDoc(db, savedProduct);
        setProducts((currentProducts) => [...currentProducts, savedProduct]);
        showToast(`Added dairy product ${savedProduct.name}.`);
      }

      window.dispatchEvent(
        new CustomEvent("bosco:db-changed", {
          detail: { types: ["product"] },
        })
      );
      setForm(null);
    } catch (error) {
      console.error("Failed to save dairy product:", error);
      showToast(error instanceof Error ? error.message : "Failed to save product.");
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (product) => {
    if (deletingId) return;
    const otherSources = getProductSources(product).filter(
      (source) => source !== MILK_SOURCE
    );
    const action = otherSources.length
      ? "remove this product from dairy and discard its dairy stock"
      : "delete this product";
    if (!window.confirm(`Are you sure you want to ${action}?`)) return;

    setDeletingId(product._id);
    try {
      const current = await db.get(product._id);
      const remainingSources = getProductSources(current).filter(
        (source) => source !== MILK_SOURCE
      );
      if (remainingSources.length > 0) {
        const remainingStock = Object.fromEntries(
          remainingSources.map((source) => [
            source,
            getSourceStock(current, source),
          ])
        );
        const updatedProduct = {
          ...withSourceStocks(current, remainingSources, remainingStock),
          updatedAt: new Date().toISOString(),
        };
        await db.put(updatedProduct);
        await queueSyncDoc(db, updatedProduct);
        setProducts((currentProducts) =>
          currentProducts.map((item) =>
            item._id === updatedProduct._id ? updatedProduct : item
          )
        );
      } else {
        await removeAndQueueSyncDoc(db, current);
        setProducts((currentProducts) =>
          currentProducts.filter((item) => item._id !== current._id)
        );
      }

      if (form?.id === product._id) setForm(null);
      window.dispatchEvent(
        new CustomEvent("bosco:db-changed", {
          detail: { types: ["product"] },
        })
      );
      showToast(`Removed ${product.name} from dairy products.`);
    } catch (error) {
      console.error("Failed to delete dairy product:", error);
      showToast(error instanceof Error ? error.message : "Failed to delete product.");
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-3 shadow-sm space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-bold text-slate-900">Milk Stock Management</h2>
          <p className="text-[11px] text-slate-400">
            {milkProducts.length} dairy product{milkProducts.length === 1 ? "" : "s"}
          </p>
        </div>
        {!form && (
          <button
            type="button"
            onClick={startAdd}
            className="rounded-lg bg-emerald-800 px-2.5 py-1.5 text-xs font-bold text-white hover:bg-emerald-700"
          >
            Add product
          </button>
        )}
      </div>

      {form && (
        <form onSubmit={handleSave} className="space-y-2 rounded-xl bg-slate-50 p-2.5">
          <h3 className="text-xs font-bold text-slate-700">
            {form.id ? "Edit dairy product" : "New dairy product"}
          </h3>
          <div className="grid grid-cols-2 gap-2">
            <label className="col-span-2 text-[10px] font-semibold text-slate-600">
              Product name
              <input
                autoFocus
                required
                value={form.name}
                onChange={(event) =>
                  setForm((current) => ({ ...current, name: event.target.value }))
                }
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs"
              />
            </label>
            <label className="text-[10px] font-semibold text-slate-600">
              Unit
              <input
                value={form.unit}
                onChange={(event) =>
                  setForm((current) => ({ ...current, unit: event.target.value }))
                }
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs"
              />
            </label>
            <label className="text-[10px] font-semibold text-slate-600">
              Dairy stock
              <input
                type="number"
                min="0"
                step="any"
                required
                value={form.stock}
                onChange={(event) =>
                  setForm((current) => ({ ...current, stock: event.target.value }))
                }
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs"
              />
            </label>
            <label className="text-[10px] font-semibold text-slate-600">
              Cost (KES)
              <input
                type="number"
                min="0"
                step="any"
                required
                value={form.costPrice}
                onChange={(event) =>
                  setForm((current) => ({ ...current, costPrice: event.target.value }))
                }
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs"
              />
            </label>
            <label className="text-[10px] font-semibold text-slate-600">
              Selling price (KES)
              <input
                type="number"
                min="0"
                step="any"
                required
                value={form.sellingPrice}
                onChange={(event) =>
                  setForm((current) => ({ ...current, sellingPrice: event.target.value }))
                }
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs"
              />
            </label>
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setForm(null)}
              disabled={saving}
              className="rounded-lg bg-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-700 disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="rounded-lg bg-emerald-800 px-2.5 py-1.5 text-xs font-bold text-white disabled:opacity-50"
            >
              {saving ? "Saving..." : form.id ? "Save changes" : "Add product"}
            </button>
          </div>
        </form>
      )}

      {milkProducts.length === 0 ? (
        <p className="py-2 text-center text-xs text-slate-400">No dairy products yet.</p>
      ) : (
        <ul className="max-h-64 space-y-1.5 overflow-y-auto">
          {milkProducts.map((product) => (
            <li
              key={product._id}
              className="flex items-center justify-between gap-2 rounded-lg border border-slate-100 px-2.5 py-2"
            >
              <div className="min-w-0">
                <p className="truncate text-xs font-semibold text-slate-800">{product.name}</p>
                <p className="text-[10px] text-slate-500">
                  {formatQty(getSourceStock(product, MILK_SOURCE))} {product.unit || "piece"}
                  {" · "}KES {formatWhole(product.sellingPrice)}
                </p>
              </div>
              <div className="flex shrink-0 gap-1">
                <button
                  type="button"
                  onClick={() => startEdit(product)}
                  className="rounded-md bg-amber-100 px-2 py-1 text-[10px] font-bold text-amber-800 hover:bg-amber-200"
                >
                  Edit
                </button>
                <button
                  type="button"
                  onClick={() => handleDelete(product)}
                  disabled={deletingId !== null}
                  className="rounded-md bg-rose-100 px-2 py-1 text-[10px] font-bold text-rose-700 hover:bg-rose-200 disabled:opacity-50"
                >
                  {deletingId === product._id ? "Removing..." : "Delete"}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export default function Milk() {
  const {
    products,
    setProducts,
    search,
    setSearch,
    productIndex,
    loadingProducts,
    bumpPopular,
  } = usePOSData();
  const { currentUser, printerMappings, logout } = useAuth();
  const { config } = useBusinessConfig();
  const isCapacitorNative = Capacitor.isNativePlatform();
  const canViewStock = Boolean(currentUser?.canView?.stock);
  const canDeleteSales = ["owner", "generalManager"].includes(currentUser?.role);
  const canManageProducts = ["owner", "generalManager"].includes(currentUser?.role);

  // Cart items: [{ product, source, key, qty, sellingPrice, amount }]
  const [cart, setCart] = useState([]);
  const [failedReceipts, setFailedReceipts] = useState([]);
  const [retryingReceiptId, setRetryingReceiptId] = useState(null);
  const [reprintingBatchId, setReprintingBatchId] = useState(null);

  // Sales statistics state
  const [startDate, setStartDate] = useState(() => getKenyanDateKey());
  const [endDate, setEndDate] = useState(() => getKenyanDateKey());
  const dateRangeRef = useRef({ startDate, endDate });
  dateRangeRef.current = { startDate, endDate };
  const rangeIsValid = Boolean(startDate && endDate && startDate <= endDate);
  const [milkSales, setMilkSales] = useState([]);
  const [loadingStats, setLoadingStats] = useState(true);

  const loadMilkSales = useCallback(async (rangeStartDate, rangeEndDate) => {
    if (!rangeStartDate || !rangeEndDate || rangeStartDate > rangeEndDate) {
      setMilkSales([]);
      setLoadingStats(false);
      return [];
    }

    try {
      const { start } = getKenyanDayRange(rangeStartDate);
      const { end } = getKenyanDayRange(rangeEndDate);
      const startMs = Date.parse(start);
      const endMs = Date.parse(end);
      const startPrefix = new Date(startMs).toISOString().slice(0, 10);
      const endPrefix = new Date(endMs).toISOString().slice(0, 10);

      const [milkResult, posResult] = await Promise.all([
        db.allDocs({
          include_docs: true,
          startkey: `msale_${startPrefix}`,
          endkey: `msale_${endPrefix}\uffff`,
        }),
        db.allDocs({
          include_docs: true,
          startkey: `sale_${startPrefix}`,
          endkey: `sale_${endPrefix}\uffff`,
        }),
      ]);
      const isInDateRange = (doc) => {
        const idTimestamp = String(doc._id || "").match(/^m?sale_(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?)/)?.[1];
        const timestamp = Date.parse(idTimestamp || doc.timestamp || "");
        return Number.isFinite(timestamp) && timestamp >= startMs && timestamp < endMs;
      };
      const milkDocs = (milkResult.rows || [])
        .map((row) => row.doc)
        .filter((doc) =>
          doc?.type === "msale" &&
          normalizeSource(doc?.source) === MILK_SOURCE &&
          isInDateRange(doc)
        );
      const posDocs = (posResult.rows || [])
        .map((row) => row.doc)
        .filter((doc) =>
          doc?.type === "sale" &&
          String(doc._id || "").startsWith("sale_") &&
          normalizeSource(doc?.source) === MILK_SOURCE &&
          isInDateRange(doc)
        )
        .map((sale) => {
          const paymentMethod = String(sale.paymentMethod || "").trim();
          return {
            ...sale,
            paymentMethod:
              !paymentMethod || paymentMethod.toLowerCase() === "pos"
                ? "cafe"
                : paymentMethod,
          };
        });

      const docs = [...milkDocs, ...posDocs]
        .sort((a, b) => Date.parse(b.timestamp || 0) - Date.parse(a.timestamp || 0));

      setMilkSales(docs);
    } catch (error) {
      console.error("Failed to load milk sales:", error);
    } finally {
      setLoadingStats(false);
    }
  }, []);

  useEffect(() => {
    setLoadingStats(true);
    loadMilkSales(startDate, endDate);
  }, [startDate, endDate, loadMilkSales]);

  useEffect(() => {
    const handleDbChanged = () => loadMilkSales(startDate, endDate);
    window.addEventListener("bosco:db-changed", handleDbChanged);
    return () => window.removeEventListener("bosco:db-changed", handleDbChanged);
  }, [startDate, endDate, loadMilkSales]);

  useEffect(() => {
    let refreshing = false;
    const refreshStats = async () => {
      if (refreshing || document.visibilityState === "hidden") return;
      refreshing = true;
      try {
        await loadMilkSales(startDate, endDate);
      } finally {
        refreshing = false;
      }
    };
    const intervalId = window.setInterval(refreshStats, 15000);
    window.addEventListener("focus", refreshStats);
    document.addEventListener("visibilitychange", refreshStats);
    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener("focus", refreshStats);
      document.removeEventListener("visibilitychange", refreshStats);
    };
  }, [startDate, endDate, loadMilkSales]);

  // Only show products belonging to the "milk" source
  const visibleProducts = useMemo(() => {
    const query = search.trim().toLowerCase();

    return products
      .filter((product) => getProductSources(product).includes(MILK_SOURCE))
      .map((product) => ({
        ...product,
        _selectedSource: MILK_SOURCE,
        _sourceStock: getSourceStock(product, MILK_SOURCE),
      }))
      .filter((product) => {
        if (!query) return true;
        const name = (product.name || "").toString().toLowerCase();
        const code = (product.code || product.sku || "").toString().toLowerCase();
        return name.includes(query) || code.includes(query);
      })
      .sort((a, b) => (a.name || "").localeCompare(b.name || ""));
  }, [products, search]);

  const cartQtyByProductId = useMemo(() => {
    const map = new Map();
    for (const item of cart) {
      const id = item.product?._id;
      if (!id) continue;
      map.set(id, roundQty((map.get(id) || 0) + (Number(item.qty) || 0)));
    }
    return map;
  }, [cart]);

  const handleAddToCart = useCallback((product) => {
    const price = Number(product.sellingPrice) || 0;
    if (price <= 0) {
      showToast(`Set a valid selling price for ${product.name} first.`);
      return;
    }

    const key = `${product._id}::${MILK_SOURCE}`;
    setCart((prev) => {
      const existing = prev.find((item) => item.key === key);
      if (existing) {
        const nextQty = roundQty((Number(existing.qty) || 0) + 1);
        const currentAmount = Number.isFinite(Number(existing.amount))
          ? Number(existing.amount)
          : (Number(existing.qty) || 0) * price;
        return prev.map((item) =>
          item.key === key
            ? {
              ...item,
              qty: nextQty,
              sellingPrice: price,
              amount: currentAmount + price,
            }
            : item
        );
      }
      return [
        ...prev,
        {
          product,
          source: MILK_SOURCE,
          key,
          qty: 1,
          sellingPrice: price,
          amount: price,
        },
      ];
    });

    showToast(`${product.name} added to cart`);
    setSearch("");
  }, [setSearch]);

  // Quantity is the primary input; amount entry is also supported.
  const handleCartUpdateQty = useCallback((lineKey, rawQty) => {
    const nextQty = Number(rawQty);
    if (!Number.isFinite(nextQty) || nextQty <= 0) return;

    setCart((prev) =>
      prev.map((item) => {
        if ((item.key || item.product?._id) !== lineKey) return item;
        const unitPrice = Number(item.sellingPrice) || 0;
        if (unitPrice <= 0) return item;
        const qty = roundQty(nextQty);
        return { ...item, qty, amount: qty * unitPrice };
      })
    );
  }, []);

  const handleCartUpdateAmount = useCallback((lineKey, rawAmount) => {
    const nextAmount = Number(rawAmount);
    if (!Number.isFinite(nextAmount) || nextAmount <= 0) return;

    setCart((prev) =>
      prev.map((item) => {
        if ((item.key || item.product?._id) !== lineKey) return item;
        const unitPrice = Number(item.sellingPrice) || 0;
        if (unitPrice <= 0) return item;
        const qty = roundQty(nextAmount / unitPrice);
        if (qty <= 0) return item;
        return { ...item, qty, amount: qty * unitPrice };
      })
    );
  }, []);

  const handleCartRemoveItem = useCallback((lineKey) => {
    setCart((prev) => prev.filter((item) => (item.key || item.product?._id) !== lineKey));
  }, []);

  const handleCartClear = useCallback(() => {
    setCart([]);
  }, []);

  function getShopData(cfg = {}) {
    return {
      shopName: cfg.businessName || "",
      shopAddress: cfg.address || "",
      shopTel: cfg.businessTel || "",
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
        const count = { ...counter, value: next, updatedAt: new Date().toISOString() };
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

  const getMilkPrinter = () => {
    const mapping = (printerMappings || []).find((printerMapping) =>
      Array.isArray(printerMapping.sources) &&
      printerMapping.sources.some(
        (mappedSource) => String(mappedSource).trim().toLowerCase() === MILK_SOURCE
      )
    );
    return mapping?.name?.trim() || "";
  };

  const printMilkReceipt = async (receipt) => {
    if (!receipt?.items?.length) return false;

    const printer = getMilkPrinter();
    const { base64, height } = await generateReceipt({
      ...receipt,
      ...getShopData(config),
      receiptType: "Customer Receipt",
      receiptNumber: await getNextInvoiceNumber("GP"),
      isPaid: true,
      paymentMethod: receipt.paymentMethodLabel || getPaymentMethodLabel(receipt.paymentMethod),
      ...(printer ? { printerName: printer } : {}),
    });

    if (isCapacitorNative) {
      await printBase64Pdf(base64);
      return true;
    }

    if (typeof window !== "undefined" && typeof window.electronAPI?.printReceipt === "function") {
      const result = await window.electronAPI.printReceipt({
        base64,
        height,
        ...(printer ? { printer } : {}),
      });
      if (result && result.success === false) {
        throw new Error(result.error || "Receipt printing failed.");
      }
      return true;
    }

    return false;
  };

  const handleRetryPrint = async (failedReceipt) => {
    if (retryingReceiptId) return;
    setRetryingReceiptId(failedReceipt.id);

    try {
      const printed = await printMilkReceipt(failedReceipt.receipt);
      if (!printed) {
        throw new Error("No receipt printer is available on this device.");
      }
      setFailedReceipts((current) =>
        current.filter((item) => item.id !== failedReceipt.id)
      );
      showToast("Receipt printed successfully");
    } catch (error) {
      setFailedReceipts((current) =>
        current.map((item) =>
          item.id === failedReceipt.id
            ? { ...item, error: error instanceof Error ? error.message : String(error) }
            : item
        )
      );
    } finally {
      setRetryingReceiptId(null);
    }
  };

  const handleCartSale = async ({
    paymentMethod = "cash",
    customerName = "Walk-in",
    printReceipt = true,
    mpesaReceipt = "",
  } = {}) => {
    if (cart.length === 0) return false;

    const saleTimestamp = new Date().toISOString();
    const saleBatchId = `${saleTimestamp}-${Math.floor(Math.random() * 1000000)}`;
    const soldItemsSnapshot = [...cart];
    const newSales = [];
    const stockUpdates = new Map();
    const paymentLabel = getPaymentMethodLabel(paymentMethod);
    const paymentNote = mpesaReceipt ? `M-PESA ${mpesaReceipt}` : "Paid on sale";
    const resolvedCustomer = String(customerName || "").trim() || "Walk-in";

    try {
      for (let i = 0; i < soldItemsSnapshot.length; i++) {
        const item = soldItemsSnapshot[i];
        const product = productIndex.get(item.product._id) || item.product;
        if (!product?._id) continue;

        const qty = roundQty(item.qty);
        const unitPrice = Number(item.sellingPrice) || 0;
        const itemTotal = Number.isFinite(Number(item.amount))
          ? Number(item.amount)
          : qty * unitPrice;
        const costPrice = Number(product.costPrice) || 0;

        const sale = {
          _id: `msale_${saleBatchId}-${i}`,
          type: "msale",
          source: MILK_SOURCE,
          productId: product._id,
          name: product.name,
          unit: product.unit || "",
          quantity: qty,
          total: itemTotal,
          costPrice,
          profit: itemTotal - costPrice * qty,
          userId: currentUser?._id,
          username: currentUser?.username || "staff",
          isCreditSale: false,
          isCreditPaid: true,
          paymentMethod,
          customerName: resolvedCustomer,
          sellingPrice: unitPrice,
          timestamp: saleTimestamp,
          paymentHistory: [
            {
              amount: itemTotal,
              date: saleTimestamp,
              method: paymentMethod,
              note: paymentNote,
              recordedBy: currentUser?.username || "staff",
            },
          ],
          saleBatchId,
        };

        newSales.push(sale);

        const productUpdates = stockUpdates.get(product._id) || {
          product,
          sales: [],
        };
        productUpdates.sales.push(sale);
        stockUpdates.set(product._id, productUpdates);

        try {
          bumpPopular(product._id);
        } catch {
          /* ignore */
        }
      }

      await Promise.all(
        newSales.map(async (sale) => {
          await db.put(sale);
          await queueSyncDoc(db, sale);
        })
      );
      await Promise.all(
        [...stockUpdates.values()].map(async ({ product, sales }) => {
          for (const sale of sales) {
            await applyStockDelta(product, -sale.quantity, {
              source: MILK_SOURCE,
              referenceType: "milkSale",
              referenceId: sale._id,
              createdAt: saleTimestamp,
            });
          }
        })
      );

      setProducts((prev) => {
        let next = prev;
        for (const item of soldItemsSnapshot) {
          const index = next.findIndex((p) => p._id === item.product._id);
          if (index === -1) continue;
          if (next === prev) next = [...prev];
          const remaining = roundQty(
            getSourceStock(next[index], MILK_SOURCE) - roundQty(item.qty)
          );
          next[index] = withSourceStock(next[index], MILK_SOURCE, remaining);
        }
        return next;
      });

      setCart([]);
      const saleDateKey = getKenyanDateKey(new Date(saleTimestamp));
      setMilkSales((currentSales) => {
        const { startDate: rangeStart, endDate: rangeEnd } = dateRangeRef.current;
        if (saleDateKey < rangeStart || saleDateKey > rangeEnd) return currentSales;
        const salesById = new Map(currentSales.map((sale) => [sale._id, sale]));
        newSales.forEach((sale) => salesById.set(sale._id, sale));
        return [...salesById.values()].sort(
          (left, right) =>
            Date.parse(right.timestamp || 0) - Date.parse(left.timestamp || 0)
        );
      });

      if (printReceipt && newSales.length > 0) {
        const receipt = {
          items: newSales,
          isCreditSale: false,
          isPaid: true,
          paymentMethod,
          paymentMethodLabel: paymentLabel,
          customerName: resolvedCustomer,
          timestamp: saleTimestamp,
          username: currentUser?.username || "staff",
        };
        try {
          const printed = await printMilkReceipt(receipt);
          showToast(printed ? "Sale completed and receipt printed" : "Sale completed");
        } catch (printError) {
          setFailedReceipts((current) => [
            ...current,
            {
              id: saleBatchId,
              receipt,
              error: printError instanceof Error ? printError.message : String(printError),
            },
          ]);
          showToast("Sale completed, but receipt printing failed.");
        }
      } else {
        showToast("Sale completed");
      }

      return true;
    } catch (error) {
      console.error("Milk sale failed:", error);
      showToast(error instanceof Error ? error.message : "Failed to complete sale.");
      return false;
    }
  };

  // Sales statistics computed from milkSales
  const salesStats = useMemo(() => {
    let totalRevenue = 0;
    const byProductMap = new Map();
    const byPaymentMap = new Map();
    const batchesMap = new Map();

    for (const sale of milkSales) {
      const qty = roundQty(sale.quantity);
      const total = Number(sale.total) || 0;
      const method = sale.paymentMethod || sale.paymentHistory?.[0]?.method || "cash";
      const legacyPosBatchId = sale.type === "sale"
        ? String(sale._id || "").match(/^sale_(.+)-\d+$/)?.[1]
        : null;
      const batchId = sale.saleBatchId || legacyPosBatchId || sale._id;

      totalRevenue += total;

      // By product
      const productKey = sale.name || "Unknown";
      const existingProduct = byProductMap.get(productKey) || {
        name: productKey,
        unit: sale.unit || "",
        quantity: 0,
        revenue: 0,
        count: 0,
      };
      existingProduct.quantity = roundQty(existingProduct.quantity + qty);
      existingProduct.revenue += total;
      existingProduct.count += 1;
      byProductMap.set(productKey, existingProduct);

      // By payment method
      const existingPayment = byPaymentMap.get(method) || {
        method,
        label: getPaymentMethodLabel(method),
        total: 0,
        batches: new Set(),
      };
      existingPayment.total += total;
      existingPayment.batches.add(batchId);
      byPaymentMap.set(method, existingPayment);

      // Grouped transactions
      const existingBatch = batchesMap.get(batchId) || {
        id: batchId,
        isPosSale: sale.type === "sale",
        timestamp: sale.timestamp || "",
        customerName: sale.customerName || "Walk-in",
        username: sale.username || "staff",
        paymentMethod: method,
        items: [],
        total: 0,
        quantity: 0,
      };
      existingBatch.items.push(sale);
      existingBatch.total += total;
      existingBatch.quantity = roundQty(existingBatch.quantity + qty);
      batchesMap.set(batchId, existingBatch);
    }

    const byProduct = [...byProductMap.values()].sort((a, b) => b.revenue - a.revenue);
    const byPayment = [...byPaymentMap.values()]
      .map((entry) => ({
        method: entry.method,
        label: entry.label,
        total: entry.total,
        transactions: entry.batches.size,
      }))
      .sort((a, b) => b.total - a.total);
    const transactions = [...batchesMap.values()].sort(
      (a, b) => Date.parse(b.timestamp || 0) - Date.parse(a.timestamp || 0)
    );

    const byCustomerMap = new Map();
    for (const transaction of transactions) {
      const customerName = String(transaction.customerName || "Walk-in").trim() || "Walk-in";
      const customerKey = customerName.toLocaleLowerCase();
      const customer = byCustomerMap.get(customerKey) || {
        name: customerName,
        revenue: 0,
        quantity: 0,
        transactions: 0,
      };
      customer.revenue += transaction.total;
      customer.quantity = roundQty(customer.quantity + transaction.quantity);
      customer.transactions += 1;
      byCustomerMap.set(customerKey, customer);
    }

    const transactionCount = transactions.length;

    return {
      totalRevenue,
      itemCount: milkSales.length,
      transactionCount,
      byProduct,
      byPayment,
      byCustomer: [...byCustomerMap.values()].sort((a, b) => b.revenue - a.revenue),
      transactions,
    };
  }, [milkSales]);

  const handleReprintBatch = async (tx) => {
    if (reprintingBatchId) return;
    setReprintingBatchId(tx.id);
    try {
      const printed = await printMilkReceipt({
        items: tx.items,
        isCreditSale: false,
        isPaid: true,
        paymentMethod: tx.paymentMethod,
        paymentMethodLabel: getPaymentMethodLabel(tx.paymentMethod),
        customerName: tx.customerName,
        timestamp: tx.timestamp,
        username: tx.username,
      });
      showToast(printed ? "Receipt reprinted" : "No receipt printer available on this device.");
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Unable to print receipt.");
    } finally {
      setReprintingBatchId(null);
    }
  };

  const handleDeleteBatchWithStockRestore = async (tx) => {
    if (!canDeleteSales) return;
    if (!window.confirm(`Delete this sale (${tx.items.length} item${tx.items.length === 1 ? "" : "s"}, KES ${formatWhole(tx.total)}) and restore stock?`)) {
      return;
    }

    try {
      for (const sale of tx.items) {
        const product = productIndex.get(sale.productId);
        const qty = roundQty(sale.quantity);
        const source = sale.type === "sale"
          ? normalizeSource(sale.source || product?.source)
          : MILK_SOURCE;
        if (product && qty > 0) {
          await applyStockDelta(product, qty, {
            source,
            referenceType: "saleDeleteRestore",
            referenceId: sale._id,
          });
        }
        await removeAndQueueSyncDoc(db, sale);
      }

      setProducts((prev) => {
        let next = prev;
        for (const sale of tx.items) {
          const index = next.findIndex((p) => p._id === sale.productId);
          if (index === -1) continue;
          if (next === prev) next = [...prev];
          const source = sale.type === "sale"
            ? normalizeSource(sale.source || next[index].source)
            : MILK_SOURCE;
          const restored = roundQty(
            getSourceStock(next[index], source) + roundQty(sale.quantity)
          );
          next[index] = withSourceStock(next[index], source, restored);
        }
        return next;
      });

      await loadMilkSales(startDate, endDate);
      showToast("Sale deleted and stock restored");
    } catch (error) {
      console.error("Failed to delete milk sale:", error);
      showToast(error instanceof Error ? error.message : "Failed to delete sale.");
    }
  };

  const cartItemCount = useMemo(
    () => roundQty(cart.reduce((total, item) => total + (Number(item.qty) || 0), 0)),
    [cart]
  );

  return (
    <div className="p-2 pb-16 flex flex-col lg:flex-row justify-center gap-3 w-full">
      {/* Column 1: Search & Milk Product Catalog */}
      <div className="flex-1 max-w-2xl space-y-3">
        {/* Mobile Cart Shortcut */}
        <button
          type="button"
          onClick={() => {
            document
              .getElementById("milk-cart")
              ?.scrollIntoView({ behavior: "smooth", block: "start" });
          }}
          className="lg:hidden fixed bottom-2 right-4 z-50 bg-blue-600 hover:bg-blue-700 text-white min-h-10 px-4 py-2 rounded-full shadow-lg flex items-center gap-2 font-bold"
        >
          Cart
          {cart.length > 0 && (
            <span className="bg-white text-blue-600 min-w-5 h-5 px-1.5 rounded-full flex items-center justify-center text-[11px] font-bold tabular-nums">
              {formatQty(cartItemCount)}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={logout}
          className="fixed bottom-2 right-24 lg:right-4 z-50 bg-rose-900 hover:bg-rose-800 text-white min-h-10 px-4 py-2 rounded-full shadow-lg flex items-center font-semibold text-sm"
        >
          Log out
        </button>

        <div className="flex items-center gap-2">
          <div className="relative flex-1">
            <input
              type="text"
              placeholder="Search milk products by name or code..."
              className="w-full p-2.5 pr-9 bg-white border border-slate-200 rounded-xl shadow-2xs text-sm focus:outline-none focus:ring-2 focus:ring-rose-500 focus:border-transparent"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && visibleProducts.length === 1) {
                  e.preventDefault();
                  handleAddToCart(visibleProducts[0]);
                }
              }}
            />
            {search && (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => setSearch("")}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 text-base font-bold px-1"
              >
                ×
              </button>
            )}
          </div>
          <span className="shrink-0 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-bold text-rose-900">
            {visibleProducts.length} Dairy items
          </span>
        </div>

        {/* Product Cards List */}
        <div className="grid gap-2 [grid-template-columns:repeat(auto-fill,minmax(130px,1fr))]">
          {loadingProducts ? (
            <div className="col-span-full text-center py-10 bg-white border rounded-xl text-slate-400 text-sm">
              Products loading...
            </div>
          ) : visibleProducts.length === 0 ? (
            <div className="col-span-full text-center py-10 bg-white border rounded-xl text-slate-400 text-sm">
              No milk products found. Assign &quot;dairy&quot; as a product source in Stock Management.
            </div>
          ) : (
            visibleProducts.map((product) => (
              <MilkProductCard
                key={product._id}
                product={product}
                cartQty={cartQtyByProductId.get(product._id) || 0}
                showStock={canViewStock}
                onAddToCart={handleAddToCart}
              />
            ))
          )}
        </div>
      </div>

      {/* Column 2: Cart, Sales Statistics & Stock Management */}
      <div id="milk-cart" className="w-full lg:w-[23rem] flex flex-col gap-3 flex-shrink-0 pt-3 sm:pt-0">
        <MilkCart
          cart={cart}
          onUpdateQty={handleCartUpdateQty}
          onUpdateAmount={handleCartUpdateAmount}
          onRemoveItem={handleCartRemoveItem}
          onClearCart={handleCartClear}
          onMakeSale={handleCartSale}
        />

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

        {/* Sales Statistics Panel */}
        <section className="rounded-2xl border border-slate-200 bg-white p-3 shadow-sm space-y-3">
          <div>
            <div className="mb-2">
              <h2 className="text-sm font-bold text-slate-900">Dairy Sales Stats</h2>
              <p className="text-[11px] text-slate-400">Live summary for selected date range</p>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <label className="min-w-0 text-[10px] font-semibold text-slate-500">
                Start date
                <input
                  type="date"
                  aria-label="Statistics start date"
                  value={startDate}
                  max={endDate}
                  onChange={(event) => setStartDate(event.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50 px-2 py-1.5 text-xs font-semibold text-slate-700 focus:border-rose-500 focus:outline-none"
                />
              </label>
              <label className="min-w-0 text-[10px] font-semibold text-slate-500">
                End date
                <input
                  type="date"
                  aria-label="Statistics end date"
                  value={endDate}
                  min={startDate}
                  onChange={(event) => setEndDate(event.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50 px-2 py-1.5 text-xs font-semibold text-slate-700 focus:border-rose-500 focus:outline-none"
                />
              </label>
            </div>
            {!rangeIsValid && (
              <p className="mt-2 text-xs text-rose-700" role="alert">
                Start date must be on or before end date.
              </p>
            )}
          </div>

          {loadingStats ? (
            <p className="py-4 text-center text-xs text-slate-400">Loading sales stats...</p>
          ) : (
            <>
              {/* KPI Grid */}
              <div className="grid grid-cols-2 gap-2">
                <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-2.5">
                  <p className="text-[10px] font-bold uppercase tracking-wide text-slate-400">
                    Total Revenue
                  </p>
                  <p className="mt-0.5 text-base font-bold text-emerald-700 tabular-nums">
                    KES {formatWhole(salesStats.totalRevenue)}
                  </p>
                </div>
                <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-2.5">
                  <p className="text-[10px] font-bold uppercase tracking-wide text-slate-400">
                    Sales Count
                  </p>
                  <p className="mt-0.5 text-base font-bold text-slate-900 tabular-nums">
                    {salesStats.transactionCount}{" "}
                    <span className="text-xs font-normal text-slate-500">
                      ({salesStats.itemCount} items)
                    </span>
                  </p>
                </div>
              </div>

              {/* Payment Breakdown */}
              <div className="border-t border-slate-100 pt-2.5">
                <h3 className="text-xs font-bold uppercase tracking-wide text-slate-500 mb-1.5">
                  By Payment Method
                </h3>
                {salesStats.byPayment.length === 0 ? (
                  <p className="text-xs text-slate-400">No sales recorded for this date range.</p>
                ) : (
                  <div className="space-y-1">
                    {salesStats.byPayment.map((entry) => (
                      <div
                        key={entry.method}
                        className="flex items-center justify-between text-xs py-0.5"
                      >
                        <span className="text-slate-600 font-medium">
                          {entry.label}{" "}
                          <span className="text-slate-400">({entry.transactions})</span>
                        </span>
                        <span className="font-bold text-slate-800 tabular-nums">
                          KES {formatWhole(entry.total)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Sales by Customer */}
              <div className="border-t border-slate-100 pt-2.5">
                <h3 className="text-xs font-bold uppercase tracking-wide text-slate-500 mb-1.5">
                  Customers with Active Sales ({salesStats.byCustomer.length})
                </h3>
                {salesStats.byCustomer.length === 0 ? (
                  <p className="text-xs text-slate-400">No customers have sales in this date range.</p>
                ) : (
                  <div className="max-h-52 overflow-y-auto space-y-1.5 pr-1">
                    {salesStats.byCustomer.map((customer) => (
                      <div
                        key={customer.name.toLocaleLowerCase()}
                        className="rounded-lg bg-slate-50 px-2.5 py-2"
                      >
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="truncate font-semibold text-slate-800">
                            {customer.name}
                          </span>
                          <span className="shrink-0 font-bold text-slate-900 tabular-nums">
                            KES {formatWhole(customer.revenue)}
                          </span>
                        </div>
                        <div className="mt-0.5 flex justify-between text-[10px] text-slate-500 tabular-nums">
                          <span>{customer.transactions} sale{customer.transactions === 1 ? "" : "s"}</span>
                          <span>Quantity: {formatQty(customer.quantity)}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Sales by Product */}
              <div className="border-t border-slate-100 pt-2.5">
                <h3 className="text-xs font-bold uppercase tracking-wide text-slate-500 mb-1.5">
                  Sales by Product ({salesStats.byProduct.length})
                </h3>
                {salesStats.byProduct.length === 0 ? (
                  <p className="text-xs text-slate-400">No product sales yet.</p>
                ) : (
                  <div className="max-h-52 overflow-y-auto space-y-2 pr-1">
                    {salesStats.byProduct.map((prod) => {
                      const pct =
                        salesStats.totalRevenue > 0
                          ? Math.round((prod.revenue / salesStats.totalRevenue) * 100)
                          : 0;
                      return (
                        <div key={prod.name} className="space-y-1">
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <span className="font-semibold text-slate-800 truncate">
                              {prod.name}
                            </span>
                            <span className="shrink-0 font-bold text-slate-900 tabular-nums">
                              KES {formatWhole(prod.revenue)}
                            </span>
                          </div>
                          <div className="flex items-center justify-between text-[11px] text-slate-500 tabular-nums">
                            <span>
                              Total Quantity Sold/Issued: {formatQty(prod.quantity)}
                              {prod.unit ? ` ${prod.unit}` : ""}
                            </span>
                            <span>{pct}%</span>
                          </div>
                          <div className="h-1.5 w-full rounded-full bg-slate-100 overflow-hidden">
                            <div
                              className="h-full rounded-full bg-rose-800"
                              style={{ width: `${Math.min(100, Math.max(2, pct))}%` }}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Recent Transactions */}
              {salesStats.transactions.length > 0 && (
                <div className="border-t border-slate-100 pt-2.5">
                  <h3 className="text-xs font-bold uppercase tracking-wide text-slate-500 mb-1.5">
                    Recent Sales ({salesStats.transactions.length})
                  </h3>
                  <ul className="max-h-64 overflow-y-auto space-y-1.5 pr-1">
                    {salesStats.transactions.map((tx) => {
                      const timeStr = tx.timestamp
                        ? new Date(tx.timestamp).toLocaleTimeString("en-KE", {
                          timeZone: "Africa/Nairobi",
                          hour: "2-digit",
                          minute: "2-digit",
                          hour12: false,
                        })
                        : "";
                      return (
                        <li
                          key={tx.id}
                          className="rounded-xl border border-slate-200 bg-slate-50 p-2 text-xs"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="min-w-0">
                              <span className="font-bold text-slate-900">
                                {tx.customerName}
                              </span>
                              <span className="mx-1 text-slate-400">·</span>
                              <span className="text-slate-500">{timeStr}</span>
                            </div>
                            <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-bold text-emerald-800">
                              {getPaymentMethodLabel(tx.paymentMethod)}
                            </span>
                          </div>
                          <ul className="mt-1 space-y-0.5 text-[11px] text-slate-600">
                            {tx.items.map((item) => (
                              <li
                                key={item._id}
                                className="flex items-center justify-between gap-2 tabular-nums"
                              >
                                <span className="truncate">
                                  {formatQty(item.quantity)}
                                  {item.unit ? ` ${item.unit}` : ""} × {item.name}
                                </span>
                                <span className="shrink-0 font-semibold text-slate-700">
                                  KES {formatWhole(item.total)}
                                </span>
                              </li>
                            ))}
                          </ul>
                          <div className="mt-1.5 flex items-center justify-between border-t border-slate-200/70 pt-1.5">
                            <span className="font-bold text-slate-900 tabular-nums">
                              Total: KES {formatWhole(tx.total)}
                            </span>
                            <div className="flex items-center gap-2">
                              {tx.isPosSale && (
                                <span className="text-[10px] text-slate-400">
                                  Reprint in POS
                                </span>
                              )}
                              {!tx.isPosSale && (
                                <button
                                  type="button"
                                  onClick={() => handleReprintBatch(tx)}
                                  disabled={reprintingBatchId !== null}
                                  className="rounded-md bg-blue-50 px-2 py-1 text-[11px] font-semibold text-blue-700 hover:bg-blue-100 disabled:opacity-50"
                                >
                                  {reprintingBatchId === tx.id ? "Printing..." : "Print"}
                                </button>
                              )}
                              {canDeleteSales && (
                                <button
                                  type="button"
                                  onClick={() => handleDeleteBatchWithStockRestore(tx)}
                                  className="rounded-md bg-rose-50 px-2 py-1 text-[11px] font-semibold text-rose-700 hover:bg-rose-100"
                                >
                                  Delete
                                </button>
                              )}
                            </div>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}
            </>
          )}
        </section>
          <MilkStockManager products={products} setProducts={setProducts} />
      </div>
    </div>
  );
}

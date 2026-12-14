import { useState, useEffect, useMemo, useRef } from "react";
import { db } from "../db";
import { createSyncId, queueSyncDoc } from "../utils/syncQueue";
import { loadPurchasesInRange } from "../utils/loadPurchases";
import {
  getProductSources,
  getProductStockBySource,
  getTotalProductStock,
  normalizeSource,
  withSourceStock,
} from "../utils/productStock";

export function usePurchaseData() {
  const [products, setProducts] = useState([]);
  const [purchaseHistory, setPurchaseHistory] = useState([]);
  const [search, setSearch] = useState("");
  const [dateFrom, setDateFrom] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() - 7);
    return d.toISOString().slice(0, 10);
  });
  const [dateTo, setDateTo] = useState(() => new Date().toISOString().slice(0, 10));

  const loadProducts = async () => {
    try {
      const res = await db.allDocs({
        include_docs: true,
        startkey: "product",
        endkey: "product\uffff",
      });
      const prods = res.rows
        .map((r) => r.doc)
        .filter((d) => d && d.type === "product");
      setProducts(prods.sort((a, b) => (a.name || "").localeCompare(b.name || "")));
    } catch (e) {
      console.error("Failed to load products", e);
    }
  };

  const localKey = (date) => date.toLocaleDateString("en-CA");
  const rangeRef = useRef({ dateFrom, dateTo });
  rangeRef.current = { dateFrom, dateTo };
  const purchaseLoadId = useRef(0);

  // Loads only what the screen needs: the selected range plus this week and this month (for the metrics).
  const loadPurchases = async (from = rangeRef.current.dateFrom, to = rangeRef.current.dateTo) => {
    const requestId = ++purchaseLoadId.current;
    try {
      const now = new Date();
      const earliest = [from, localKey(new Date(now.getFullYear(), now.getMonth(), 1)), localKey(startOfWeek(now))]
        .filter(Boolean).sort()[0];
      const latest = [to, localKey(now)].filter(Boolean).sort().slice(-1)[0];
      const purchases = await loadPurchasesInRange(db, earliest, latest);
      if (requestId === purchaseLoadId.current) setPurchaseHistory(purchases);
    } catch (e) {
      console.error("Failed to load purchase history", e);
    }
  };

  const loadData = async () => {
    await Promise.all([loadProducts(), loadPurchases()]);
  };

  useEffect(() => {
    loadProducts();
  }, []);

  useEffect(() => {
    loadPurchases(dateFrom, dateTo);
  }, [dateFrom, dateTo]);

  useEffect(() => {
    // Reload only what changed: a sale or stock change no longer re-reads every purchase.
    const handleDataRefresh = (event) => {
      const types = event?.detail?.types;
      const everything = !Array.isArray(types) || types.length === 0;
      if (everything || types.includes("product")) loadProducts();
      if (everything || types.includes("purchase")) loadPurchases();
    };

    window.addEventListener("bosco:db-changed", handleDataRefresh);
    return () => window.removeEventListener("bosco:db-changed", handleDataRefresh);
  }, []);

  const createPurchaseRecord = async ({ productId, name, quantity, costPrice }) => {
    const record = {
      _id: `purchase:${localKey(new Date())}:${Date.now()}:${Math.floor(Math.random() * 1000)}`,
      type: "purchase",
      productId,
      name,
      quantity,
      costPrice,
      totalCost: quantity * costPrice,
      date: new Date().toISOString(),
    };
    await db.put(record);
    //await queueSyncDoc(db, record);
    return record;
  };

  const addStockToProduct = async (productId, quantityToAdd, source) => {
    const qty = Number(quantityToAdd);
    if (!Number.isFinite(qty) || qty === 0) {
      throw new Error("Stock quantity adjustment must be a non-zero number.");
    }
    let prod;
    try {
      prod = await db.get(productId);
    } catch (error) {
      if (error.status === 404 || error.name === "not_found" || error.name === "missing") {
        throw new Error("Product not found");
      }
      throw error;
    }
    if (prod.type !== "product") throw new Error("Selected inventory item is not a product");

    const sourceScoped = Boolean(source || prod.stockBySource);
    const stockSource = normalizeSource(source || prod.source);
    const previousStock = sourceScoped
      ? (getProductStockBySource(prod)[stockSource] || 0)
      : getTotalProductStock(prod);
    const newStock = previousStock + qty;
    const updatedProd = sourceScoped
      ? {
          ...withSourceStock(prod, stockSource, newStock),
          updatedAt: new Date().toISOString(),
        }
      : {
          ...prod,
          stock: newStock,
          updatedAt: new Date().toISOString(),
        };
    const updatedResult = await db.put(updatedProd);
    try {
     /* await queueSyncDoc(db, {
        _id: `stock:${createSyncId()}`,
        type: "productAdd",
        productId: prod._id,
        qty,
        ...(sourceScoped ? { source: stockSource } : {}),
        productData: { ...prod },
        createdAt: new Date().toISOString(),
      });*/
    } catch (error) {
      try {
        const rolledBack = sourceScoped
          ? withSourceStock(updatedProd, stockSource, previousStock)
          : { ...updatedProd, stock: previousStock };
        await db.put({
          ...rolledBack,
          _rev: updatedResult.rev,
          updatedAt: new Date().toISOString(),
        });
      } catch (rollbackError) {
        console.error("Failed to roll back product stock update", rollbackError);
      }
      throw error;
    }
    await loadProducts();
    window.dispatchEvent(new CustomEvent("bosco:db-changed", {
      detail: { types: ["product"] },
    }));
    return { name: prod.name, newStock, addedQty: qty, source: stockSource };
  };

  const bulkImportStock = async (bulkText) => {
    const lines = bulkText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0);

    if (lines.length === 0) {
      throw new Error("Please paste at least one valid line.");
    }

    let processedCount = 0;

    for (const line of lines) {
      const parts = line.split(",").map((p) => p.trim());
      if (parts.length < 4) {
        console.warn("Skipping invalid line:", line);
        continue;
      }
      const name = parts[0];
      const costPrice = parseFloat(parts[1]) || 0;
      const sellingPrice = parseFloat(parts[2]) || 0;
      const qty = Number(parts[3]) || 0;

      const existing = products.find(
        (p) => (p.name || "").toLowerCase() === name.toLowerCase()
      );

      if (existing) {
        const source = normalizeSource(existing.source);
        const previousStock = getProductStockBySource(existing)[source] || 0;
        const updated = withSourceStock(existing, source, previousStock + qty);
        existing.costPrice = costPrice || existing.costPrice;
        existing.sellingPrice = sellingPrice || existing.sellingPrice;
        const productUpdate = { ...updated };
        delete productUpdate.stock;
        delete productUpdate.stockBySource;
        await db.put(updated);
       // await queueSyncDoc(db, productUpdate);
        if (qty !== 0) {
         /* await queueSyncDoc(db, {
            _id: `stock:${createSyncId()}`,
            type: "productAdd",
            productId: existing._id,
            source,
            qty,
            productData: existing,
            createdAt: new Date().toISOString(),
          });*/
        }
        processedCount++;
      } else {
        const source = "others";
        const doc = {
          _id: `product_${Date.now()}:${Math.floor(Math.random() * 1000)}`,
          type: "product",
          name,
          costPrice,
          sellingPrice,
          stock: qty,
          source,
        };
        await db.put(doc);
       // await queueSyncDoc(db, doc);
        processedCount++;
      }
    }

    await loadProducts();
    return processedCount;
  };

  const filteredProducts = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return products;
    return products.filter((p) => p.name && p.name.toLowerCase().includes(query));
  }, [products, search]);

  const sortedPurchases = useMemo(
    () => [...purchaseHistory].sort((a, b) => new Date(b.date) - new Date(a.date)),
    [purchaseHistory]
  );

  // Time calculations
  const startOfWeek = (date) => {
    const d = new Date(date);
    const day = d.getDay();
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() - day);
    return d;
  };

  const isSameDay = (a, b) => {
    return (
      a.getFullYear() === b.getFullYear() &&
      a.getMonth() === b.getMonth() &&
      a.getDate() === b.getDate()
    );
  };

  const metrics = useMemo(() => {
    const now = new Date();
    const weekStart = startOfWeek(now);
    const today = [];
    const thisWeek = [];
    const thisMonth = [];

    sortedPurchases.forEach((purchase) => {
      const purchaseDate = new Date(purchase.date);
      if (isSameDay(purchaseDate, now)) {
        today.push(purchase);
      }
      if (purchaseDate >= weekStart) {
        thisWeek.push(purchase);
      }
      if (
        purchaseDate.getMonth() === now.getMonth() &&
        purchaseDate.getFullYear() === now.getFullYear()
      ) {
        thisMonth.push(purchase);
      }
    });

    const sumCost = (items) => items.reduce((sum, item) => sum + (Number(item.totalCost) || 0), 0);

    return {
      todayCount: today.length,
      todayTotal: sumCost(today),
      weekCount: thisWeek.length,
      weekTotal: sumCost(thisWeek),
      monthCount: thisMonth.length,
      monthTotal: sumCost(thisMonth),
    };
  }, [sortedPurchases]);

  const filteredPurchases = useMemo(() => {
    const rangeStart = new Date(dateFrom + "T00:00:00");
    const rangeEnd = new Date(dateTo + "T23:59:59");
    return sortedPurchases.filter((p) => {
      const d = new Date(p.date);
      return d >= rangeStart && d <= rangeEnd;
    });
  }, [sortedPurchases, dateFrom, dateTo]);

  return {
    products,
    filteredProducts,
    search,
    setSearch,
    dateFrom,
    setDateFrom,
    dateTo,
    setDateTo,
    metrics,
    filteredPurchases,
    addStockToProduct,
    bulkImportStock,
    refreshData: loadData,
  };
}

import { useState, useEffect, useMemo } from "react";
import { db } from "../db";
import { createSyncId, queueSyncDoc } from "../utils/syncQueue";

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

  const loadPurchases = async () => {
    try {
      const res = await db.allDocs({
        include_docs: true,
        startkey: "purchase:",
        endkey: "purchase:\uffff",
      });
      const purchases = res.rows
        .map((r) => r.doc)
        .filter((d) => d && d.type === "purchase");
      setPurchaseHistory(purchases.sort((a, b) => new Date(b.date) - new Date(a.date)));
    } catch (e) {
      console.error("Failed to load purchase history", e);
    }
  };

  const loadData = async () => {
    await Promise.all([loadProducts(), loadPurchases()]);
  };

  useEffect(() => {
    loadData();
  }, []);

  useEffect(() => {
    const handleDataRefresh = () => {
      loadData();
    };

    window.addEventListener("bosco:db-changed", handleDataRefresh);
    return () => window.removeEventListener("bosco:db-changed", handleDataRefresh);
  }, []);

  const createPurchaseRecord = async ({ productId, name, quantity, costPrice }) => {
    const record = {
      _id: `purchase:${Date.now()}:${Math.floor(Math.random() * 1000)}`,
      type: "purchase",
      productId,
      name,
      quantity,
      costPrice,
      totalCost: quantity * costPrice,
      date: new Date().toISOString(),
    };
    await db.put(record);
    await queueSyncDoc(db, record);
    return record;
  };

  const addStockToProduct = async (productId, quantityToAdd) => {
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

    const newStock = (Number(prod.stock) || 0) + qty;
    if (newStock < 0) {
      throw new Error("Stock cannot be reduced below zero.");
    }
    const updatedProd = {
      ...prod,
      stock: newStock,
      updatedAt: new Date().toISOString(),
    };
    const updatedResult = await db.put(updatedProd);
    try {
      await queueSyncDoc(db, {
        _id: `stock:${createSyncId()}`,
        type: "productAdd",
        productId: prod._id,
        qty,
        productData: { ...prod },
        createdAt: new Date().toISOString(),
      });
    } catch (error) {
      try {
        await db.put({
          ...updatedProd,
          _rev: updatedResult.rev,
          stock: Number(prod.stock) || 0,
          updatedAt: new Date().toISOString(),
        });
      } catch (rollbackError) {
        console.error("Failed to roll back product stock update", rollbackError);
      }
      throw error;
    }
    await loadData();
    window.dispatchEvent(new CustomEvent("bosco:db-changed"));
    return { name: prod.name, newStock, addedQty: qty };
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
      const qty = parseInt(parts[3], 10) || 0;

      const existing = products.find(
        (p) => (p.name || "").toLowerCase() === name.toLowerCase()
      );

      if (existing) {
        const previousStock = Number(existing.stock) || 0;
        existing.stock = (Number(existing.stock) || 0) + qty;
        existing.costPrice = costPrice || existing.costPrice;
        existing.sellingPrice = sellingPrice || existing.sellingPrice;
        const productData = { ...existing, stock: previousStock };
        await db.put(existing);
        await queueSyncDoc(db, productData);
        if (qty !== 0) {
          await queueSyncDoc(db, {
            _id: `stock:${createSyncId()}`,
            type: "productAdd",
            productId: existing._id,
            qty,
            productData,
            createdAt: new Date().toISOString(),
          });
        }
        processedCount++;
      } else {
        const doc = {
          _id: `product_${Date.now()}:${Math.floor(Math.random() * 1000)}`,
          type: "product",
          name,
          costPrice,
          sellingPrice,
          stock: qty,
        };
        await db.put(doc);
        await queueSyncDoc(db, doc);
        processedCount++;
      }
    }

    await loadData();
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

import { useState, useEffect, useMemo, useDeferredValue } from "react";
import { db } from "../db";
import {
  createSyncId,
  queueSyncDoc,
  removeAndQueueSyncDoc,
} from "../utils/syncQueue";

const emptyForm = {
  name: "",
  source: "restaurant",
  unit: "piece",
  costPrice: "",
  sellingPrice: "",
  stock: "",
  lowStockThreshold: "1",
  id: null,
};

export function useStockData() {
  const [products, setProducts] = useState([]);
  const [search, setSearch] = useState("");
  const [sourceFilter, setSourceFilter] = useState("all");
  const deferredSearch = useDeferredValue(search);
  const [form, setForm] = useState(emptyForm);
  const [saving, setSaving] = useState(false);
  const [totalCostValue, setTotalCostValue] = useState(0);
  const [totalSaleValue, setTotalSaleValue] = useState(0);

  const loadProducts = async () => {
    try {
      const result = await db.allDocs({
        include_docs: true,
        startkey: "product",
        endkey: "product\uffff",
      });
      const items = result.rows
        .map((row) => row.doc)
        .filter((doc) => doc && doc.type === "product")
        .sort((a, b) => (a.name || "").localeCompare(b.name || ""));
      setProducts(items);

      let cost = 0;
      let sale = 0;
      items.forEach((item) => {
        cost += (Number(item.stock) || 0) * (Number(item.costPrice) || 0);
        sale += (Number(item.stock) || 0) * (Number(item.sellingPrice) || 0);
      });
      setTotalCostValue(cost);
      setTotalSaleValue(sale);
    } catch (e) {
      console.error("Failed to load products in stock hook", e);
    }
  };

  useEffect(() => {
    loadProducts();
  }, []);

  useEffect(() => {
    const handleDataRefresh = () => {
      loadProducts();
    };

    window.addEventListener("bosco:db-changed", handleDataRefresh);
    return () => window.removeEventListener("bosco:db-changed", handleDataRefresh);
  }, []);

  const resetForm = () => {
    setForm(emptyForm);
  };

  const handleFormChange = (e) => {
    const { name, value } = e.target;
    setForm((prev) => ({ ...prev, [name]: value }));
  };

  const handleEdit = (product) => {
    setForm({
      name: product.name || "",
      source: product.source || "others",
      unit: product.unit || "piece",
      costPrice: product.costPrice ?? "",
      sellingPrice: product.sellingPrice ?? "",
      stock: product.stock ?? "",
      lowStockThreshold: product.lowStockThreshold ?? "1",
      id: product._id,
      _rev: product._rev,
    });
  };

  const saveProduct = async () => {
    const name = form.name.trim();
    const source = form.source.trim().toLowerCase() || "restaurant";
    const unit = form.unit.trim() || "piece";
    const costPrice = Number(form.costPrice);
    const sellingPrice = Number(form.sellingPrice);
    const stock = Number(form.stock);
    const lowStockThreshold =
      form.lowStockThreshold === "" ? 1 : Number(form.lowStockThreshold);

    if (
      !name ||
      form.costPrice === "" ||
      form.sellingPrice === "" ||
      form.stock === "" ||
      ![costPrice, sellingPrice, stock, lowStockThreshold].every(
        (value) => Number.isFinite(value) && value >= 0
      )
    ) {
      throw new Error("Enter a product name and valid non-negative prices, stock, and threshold.");
    }

    setSaving(true);
    try {
      const existing = products.find(
        (p) =>
          (p.name || "").trim().toLowerCase() === name.toLowerCase() &&
          (p.source || "others").trim().toLowerCase() === source &&
          (p.unit || "piece").trim().toLowerCase() === unit.toLowerCase()
      );

      let savedDoc;
      if (existing && !form.id) {
        const previousStock = Number(existing.stock) || 0;
        const updatedAt = new Date().toISOString();
        savedDoc = {
          ...existing,
          stock: (Number(existing.stock) || 0) + stock,
          lowStockThreshold,
          createdAt: existing.createdAt || updatedAt,
          updatedAt,
        };
        await db.put(savedDoc);
        await queueSyncDoc(db, { ...savedDoc, stock: previousStock });
        if (stock > 0) {
          await queueSyncDoc(db, {
            _id: `stock:${createSyncId()}`,
            type: "productAdd",
            productId: savedDoc._id,
            qty: stock,
            productData: { ...existing, stock: previousStock },
            createdAt: updatedAt,
          });
        }
      } else if (form.id) {
        const currentProduct = products.find((product) => product._id === form.id);
        const updatedAt = new Date().toISOString();
        const doc = {
          ...currentProduct,
          _id: form.id,
          _rev: form._rev,
          type: "product",
          source,
          unit,
          name,
          costPrice,
          sellingPrice,
          stock,
          lowStockThreshold,
          createdAt: currentProduct?.createdAt || updatedAt,
          updatedAt,
        };
        savedDoc = doc;
        await db.put(doc);
        const stockDelta = stock - (Number(currentProduct?.stock) || 0);
        await queueSyncDoc(
          db,
          stockDelta !== 0
            ? { ...doc, stock: Number(currentProduct?.stock) || 0 }
            : doc,
        );
        if (stockDelta !== 0) {
          await queueSyncDoc(db, {
            _id: `stock:${createSyncId()}`,
            type: "productAdd",
            productId: doc._id,
            qty: stockDelta,
            productData: currentProduct,
            createdAt: updatedAt,
          });
        }
      } else {
        const now = new Date().toISOString();
        const doc = {
          _id: `product_${Date.now()}`,
          type: "product",
          source,
          unit,
          name,
          costPrice,
          sellingPrice,
          stock,
          lowStockThreshold,
          createdAt: now,
          updatedAt: now,
        };
        savedDoc = doc;
        await db.put(doc);
        await queueSyncDoc(db, doc);
      }

      resetForm();
      await loadProducts();
      return savedDoc;
    } finally {
      setSaving(false);
    }
  };

  const deleteProduct = async (product) => {
    await removeAndQueueSyncDoc(db, product);
    await loadProducts();
  };

  const hardReload = async () => {
    if (window.electronAPI?.hardRefresh) {
      await window.electronAPI.hardRefresh();
    } else {
      window.location.reload();
    }
  };

  const filteredProducts = useMemo(() => {
    const query = deferredSearch.trim().toLowerCase();
    return products.filter((product) => {
      const source = (product.source || "").toString().trim().toLowerCase() || "others";
      const matchesSource = sourceFilter === "all" || source === sourceFilter;
      const matchesSearch =
        !query ||
        [product.name, product.source, product.unit].some((value) =>
          (value || "").toString().toLowerCase().includes(query)
        );
      return matchesSource && matchesSearch;
    });
  }, [products, deferredSearch, sourceFilter]);

  const sourceOptions = useMemo(() => {
    const sources = new Set(
      products.map(
        (product) =>
          (product.source || "").toString().trim().toLowerCase() || "others"
      )
    );
    const order = [
      "restaurant",
      "chomazone",
      "butchery",
      "shop",
      "grocery",
      "kitchen",
      "freezer",
      "others",
    ];
    return [...sources].sort((a, b) => {
      const ai = order.indexOf(a);
      const bi = order.indexOf(b);
      if (ai === -1 && bi === -1) return a.localeCompare(b);
      if (ai === -1) return 1;
      if (bi === -1) return -1;
      return ai - bi;
    });
  }, [products]);

  const visibleProducts = useMemo(
    () => filteredProducts.slice(0, 100),
    [filteredProducts]
  );

  const expectedProfit = useMemo(
    () => totalSaleValue - totalCostValue,
    [totalSaleValue, totalCostValue]
  );

  return {
    products,
    filteredProducts,
    visibleProducts,
    search,
    setSearch,
    sourceFilter,
    setSourceFilter,
    sourceOptions,
    form,
    saving,
    totalCostValue,
    totalSaleValue,
    expectedProfit,
    handleFormChange,
    handleEdit,
    resetForm,
    saveProduct,
    deleteProduct,
    hardReload,
    reloadProducts: loadProducts,
  };
}

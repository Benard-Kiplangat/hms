import { useState, useEffect, useMemo, useDeferredValue, useCallback } from "react";
import { db } from "../db";
import {
  createSyncId,
  queueSyncDoc,
  removeAndQueueSyncDoc,
} from "../utils/syncQueue";
import {
  getProductSources,
  getProductStockBySource,
  normalizeSource,
  withSourceStocks,
} from "../utils/productStock";

const emptyForm = {
  name: "",
  sourcesText: "",
  unit: "piece",
  costPrice: "0",
  sellingPrice: "",
  stockBySource: {},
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

  const loadProducts = useCallback(async () => {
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
    } catch (e) {
      console.error("Failed to load products in stock hook", e);
    }
  }, []);

  useEffect(() => {
    loadProducts();
  }, [loadProducts]);

  useEffect(() => {
    const handleDataRefresh = () => {
      loadProducts();
    };

    window.addEventListener("bosco:db-changed", handleDataRefresh);
    return () => window.removeEventListener("bosco:db-changed", handleDataRefresh);
  }, [loadProducts]);

  const resetForm = () => {
    setForm(emptyForm);
  };

  const handleFormChange = (e) => {
    const { name, value } = e.target;
    if (name === "sourcesText") {
      const sources = [...new Set(
        value
          .split(",")
          .map((source) => source.trim())
          .filter(Boolean)
          .map(normalizeSource),
      )];
      setForm((prev) => ({
        ...prev,
        sourcesText: value,
        stockBySource: {
          ...prev.stockBySource,
          ...Object.fromEntries(
            sources
              .filter((source) => prev.stockBySource[source] === undefined)
              .map((source) => [source, "0"]),
          ),
        },
      }));
      return;
    }
    setForm((prev) => ({ ...prev, [name]: value }));
  };

  const handleEdit = (product) => {
    setForm({
      name: product.name || "",
      sourcesText: getProductSources(product).join(", "),
      unit: product.unit || "piece",
      costPrice: product.costPrice ?? "0",
      sellingPrice: product.sellingPrice ?? "",
      stockBySource: Object.fromEntries(
        Object.entries(getProductStockBySource(product)).map(([source, stock]) => [
          source,
          String(stock),
        ]),
      ),
      lowStockThreshold: product.lowStockThreshold ?? "1",
      id: product._id,
      _rev: product._rev,
    });
  };

  const handleSourceStockChange = (source, value) => {
    const sourceKey = normalizeSource(source);
    setForm((prev) => ({
      ...prev,
      stockBySource: { ...prev.stockBySource, [sourceKey]: value },
    }));
  };

  const saveProduct = async () => {
    const name = form.name.trim();
    const sources = [...new Set(
      form.sourcesText
        .split(",")
        .map((source) => source.trim())
        .filter(Boolean)
        .map(normalizeSource),
    )];
    const unit = form.unit.trim() || "piece";
    const costPrice = Number(form.costPrice);
    const sellingPrice = Number(form.sellingPrice);
    const stockBySource = Object.fromEntries(
      sources.map((source) => [source, Number(form.stockBySource[source])]),
    );
    const lowStockThreshold =
      form.lowStockThreshold === "" ? 1 : Number(form.lowStockThreshold);

    if (
      !name ||
      !sources.length ||
      form.costPrice === "" ||
      form.sellingPrice === "" ||
      sources.some((source) => form.stockBySource[source] === undefined || form.stockBySource[source] === "") ||
      ![costPrice, sellingPrice, lowStockThreshold].every(
        (value) => Number.isFinite(value) && value >= 0
      ) ||
      !Object.values(stockBySource).every(Number.isFinite)
    ) {
      throw new Error("Enter a product name and valid prices, source balances, and threshold.");
    }

    setSaving(true);
    try {
      const existing = products.find(
        (p) =>
          (p.name || "").trim().toLowerCase() === name.toLowerCase() &&
          (p.unit || "piece").trim().toLowerCase() === unit.toLowerCase()
      );

      let savedDoc;
      if (existing && !form.id) {
        const previousBySource = getProductStockBySource(existing);
        const nextBySource = { ...previousBySource };
        const stockDeltas = {};
        sources.forEach((source) => {
          const added = stockBySource[source];
          nextBySource[source] = (Number(nextBySource[source]) || 0) + added;
          stockDeltas[source] = added;
        });
        const updatedAt = new Date().toISOString();
        savedDoc = withSourceStocks(
          {
            ...existing,
            sources: [...new Set([...getProductSources(existing), ...sources])],
          },
          [...new Set([...getProductSources(existing), ...sources])],
          nextBySource,
        );
        savedDoc = {
          ...savedDoc,
          lowStockThreshold,
          createdAt: existing.createdAt || updatedAt,
          updatedAt,
        };
        await db.put(savedDoc);
        const productUpdate = { ...savedDoc };
        delete productUpdate.stock;
        delete productUpdate.stockBySource;
        await queueSyncDoc(db, productUpdate);
        for (const [source, quantity] of Object.entries(stockDeltas)) {
          if (quantity <= 0) continue;
        /*  await queueSyncDoc(db, {
            _id: `stock:${createSyncId()}`,
            type: "productAdd",
            productId: savedDoc._id,
            source,
            qty: quantity,
            productData: existing,
            createdAt: updatedAt,
          });*/
        }
      } else if (form.id) {
        const currentProduct = products.find((product) => product._id === form.id);
        const previousSources = getProductSources(currentProduct);
        const previousBySource = getProductStockBySource(currentProduct);
        const removedWithStock = previousSources.find(
          (source) => !sources.includes(source) && previousBySource[source] > 0,
        );
        if (removedWithStock) {
          throw new Error(`Move or remove ${removedWithStock} stock before removing that source.`);
        }
        const updatedAt = new Date().toISOString();
        const doc = withSourceStocks({
          ...currentProduct,
          _id: form.id,
          _rev: form._rev,
          type: "product",
          name,
          unit,
          costPrice,
          sellingPrice,
          lowStockThreshold,
          createdAt: currentProduct?.createdAt || updatedAt,
          updatedAt,
        }, sources, stockBySource);
        savedDoc = doc;
        await db.put(doc);
        const productUpdate = { ...doc };
        delete productUpdate.stock;
        delete productUpdate.stockBySource;
      //  await queueSyncDoc(db, productUpdate);
        for (const source of new Set([...previousSources, ...sources])) {
          const stockDelta = (Number(stockBySource[source]) || 0) -
            (Number(previousBySource[source]) || 0);
          if (stockDelta === 0) continue;
         /* await queueSyncDoc(db, {
            _id: `stock:${createSyncId()}`,
            type: "productAdd",
            productId: doc._id,
            source,
            qty: stockDelta,
            productData: currentProduct,
            createdAt: updatedAt,
          });*/
        }
      } else {
        const now = new Date().toISOString();
        const doc = withSourceStocks({
          _id: `product_${Date.now()}`,
          type: "product",
          name,
          unit,
          costPrice,
          sellingPrice,
          lowStockThreshold,
          createdAt: now,
          updatedAt: now,
        }, sources, stockBySource);
        savedDoc = doc;
        await db.put(doc);
       // await queueSyncDoc(db, doc);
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
      const sources = getProductSources(product);
      const matchesSource = sourceFilter === "all" || sources.includes(sourceFilter);
      const matchesSearch =
        !query ||
        [product.name, ...sources, product.unit].some((value) =>
          (value || "").toString().toLowerCase().includes(query)
        );
      return matchesSource && matchesSearch;
    });
  }, [products, deferredSearch, sourceFilter]);

  const sourceOptions = useMemo(() => {
    const sources = new Set(
      products.flatMap(getProductSources)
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
    handleFormChange,
    handleSourceStockChange,
    handleEdit,
    resetForm,
    saveProduct,
    deleteProduct,
    hardReload,
    reloadProducts: loadProducts,
  };
}

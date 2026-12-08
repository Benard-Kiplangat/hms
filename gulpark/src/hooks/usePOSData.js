import { useState, useEffect, useMemo, useCallback, useRef } from "react";
import { db, usesPouchDb } from "../db";
import {
  getBulkPaymentHistory,
  getPaymentHistoryTotal,
} from "../utils/paymentHistory";

const CREDIT_RECONCILE_INTERVAL_MS = 5 * 60 * 1000;
const CREDIT_INCREMENTAL_OVERLAP_MS = 5000;
const POUCH_CHANGE_BATCH_SIZE = 500;

export function usePOSData() {
  const [products, setProducts] = useState([]);
  const [fullLoaded, setFullLoaded] = useState(false);
  const [loadingProducts, setLoadingProducts] = useState(true);

  const [search, setSearch] = useState("");
  const [customers, setCustomers] = useState([]);
  const [outstandingCredits, setOutstandingCredits] = useState([]);
  const [voidedItems, setVoidedItems] = useState([]);
  const creditSalesById = useRef(new Map());
  const voidedSalesById = useRef(new Map());
  const lastCreditRefreshAt = useRef(0);
  const lastCreditQueryAt = useRef(0);
  const pouchChangesSequence = useRef(null);

  // ==================================================
  // PRODUCTS
  // ==================================================

  const loadFullProducts = useCallback(async () => {
    try {
      setLoadingProducts(true);

      const result = await db.allDocs({
        include_docs: true,
        startkey: "product",
        endkey: "product\uffff",
      });

      const productDocs = result.rows
        .map((row) => row.doc)
        .filter((doc) => doc?.type === "product");

      setProducts(productDocs);
      setFullLoaded(true);
    } catch (e) {
      console.error("Failed to load products:", e);
    } finally {
      setLoadingProducts(false);
    }
  }, []);

  // ==================================================
  // CUSTOMERS
  // ==================================================

  const loadCustomers = useCallback(async () => {
    try {
      const result = await db.allDocs({
        include_docs: true,
        startkey: "customer:",
        endkey: "customer:\uffff",
      });

      const custs = result.rows
        .map((row) => row.doc)
        .filter((doc) => doc?.type === "customer");

      setCustomers(custs);
    } catch (e) {
      console.error("Failed to load customers:", e);
    }
  }, []);

  // ==================================================
  // OUTSTANDING CREDITS
  // ==================================================

  const loadOutstandingCredits = useCallback(async ({
    forceFull = false,
    changedDocs = [],
  } = {}) => {
    try {
      const startedAt = Date.now();
      const doFullRefresh =
        forceFull ||
        !lastCreditRefreshAt.current ||
        startedAt - lastCreditRefreshAt.current >= CREDIT_RECONCILE_INTERVAL_MS;
      const now = new Date(startedAt);
      const cutoff = new Date(startedAt - 12 * 60 * 60 * 1000);
      const startDate = cutoff.toISOString().slice(0, 10);
      const endDate = now.toISOString().slice(0, 10);

      const applyDoc = (map, doc, prefix, type) => {
        if (!doc?._id?.startsWith(prefix)) return false;
        if (doc._deleted || doc.type !== type) {
          return map.delete(doc._id);
        }
        const previous = map.get(doc._id);
        if (
          previous &&
          previous.updatedAt === doc.updatedAt &&
          previous._rev === doc._rev
        ) {
          return false;
        }
        map.set(doc._id, doc);
        return true;
      };
      const mapsEqual = (left, right) =>
        left.size === right.size &&
        [...left].every(([id, doc]) =>
          JSON.stringify(doc) === JSON.stringify(right.get(id))
        );

      let changed = false;
      let fullSequence = null;
      const previousCreditSales = doFullRefresh
        ? new Map(creditSalesById.current)
        : null;
      const previousVoidedSales = doFullRefresh
        ? new Map(voidedSalesById.current)
        : null;
      if (usesPouchDb && doFullRefresh) {
        const info = await db.info();
        fullSequence = info.update_seq;
      }

      if (doFullRefresh) {
        creditSalesById.current.clear();
        voidedSalesById.current.clear();
      } else {
        for (const doc of changedDocs) {
          changed =
            applyDoc(creditSalesById.current, doc, "sale_", "sale") ||
            changed;
          changed =
            applyDoc(voidedSalesById.current, doc, "vsale_", "vsale") ||
            changed;
        }
      }

      if (usesPouchDb && !doFullRefresh) {
        let sequence = pouchChangesSequence.current;
        if (sequence === null) {
          throw new Error("The database change cursor is not initialized.");
        }

        while (true) {
          const result = await db.getLocalChangesSince(
            sequence,
            POUCH_CHANGE_BATCH_SIZE,
          );
          const changes = result.results || [];
          for (const change of changes) {
            const doc = change.doc;
            changed =
              applyDoc(creditSalesById.current, doc, "sale_", "sale") ||
              changed;
            changed =
              applyDoc(voidedSalesById.current, doc, "vsale_", "vsale") ||
              changed;
          }
          sequence = result.last_seq;
          if (changes.length < POUCH_CHANGE_BATCH_SIZE) break;
        }
        pouchChangesSequence.current = sequence;
      } else {
        const updatedSince =
          !doFullRefresh && !usesPouchDb
            ? new Date(
                Math.max(
                  0,
                  lastCreditQueryAt.current -
                    CREDIT_INCREMENTAL_OVERLAP_MS,
                ),
              ).toISOString()
            : null;
        const readDocs = (startkey, endkey) =>
          db.allDocs({
            include_docs: true,
            startkey,
            endkey,
            ...(updatedSince ? { updatedSince } : {}),
          });
        const [salesDocs, voidedSaleDocs] = await Promise.all([
          readDocs(`sale_${startDate}`, `sale_${endDate}\uffff`),
          readDocs(`vsale_${startDate}`, `vsale_${endDate}\uffff`),
        ]);

        for (const row of salesDocs.rows) {
          changed =
            applyDoc(creditSalesById.current, row.doc, "sale_", "sale") ||
            changed;
        }
        for (const row of voidedSaleDocs.rows) {
          changed =
            applyDoc(voidedSalesById.current, row.doc, "vsale_", "vsale") ||
            changed;
        }
      }

      if (doFullRefresh) {
        lastCreditRefreshAt.current = startedAt;
        if (usesPouchDb) pouchChangesSequence.current = fullSequence;
        changed =
          !mapsEqual(previousCreditSales, creditSalesById.current) ||
          !mapsEqual(previousVoidedSales, voidedSalesById.current);
      }
      lastCreditQueryAt.current = startedAt;

      for (const [id, sale] of creditSalesById.current) {
        if (Date.parse(sale.timestamp || "") < cutoff.getTime()) {
          creditSalesById.current.delete(id);
          changed = true;
        }
      }
      for (const [id, sale] of voidedSalesById.current) {
        if (Date.parse(sale.timestamp || "") < cutoff.getTime()) {
          voidedSalesById.current.delete(id);
          changed = true;
        }
      }
      if (!changed) return;

      const sales = [...creditSalesById.current.values()].filter((sale) => {
        const timestamp = Date.parse(sale?.timestamp || "");
        return Number.isFinite(timestamp) &&
          timestamp >= cutoff.getTime() &&
          timestamp <= now.getTime() &&
          sale.isCreditSale;
      });

      const voids = [...voidedSalesById.current.values()]
        .filter((sale) => {
          const timestamp = Date.parse(sale?.timestamp || "");
          return Number.isFinite(timestamp) &&
            timestamp >= cutoff.getTime() &&
            timestamp <= now.getTime();
        })
        .sort((left, right) => Date.parse(right.timestamp) - Date.parse(left.timestamp));
      setVoidedItems(voids);

      // ==================================================
      // Group bulk sales
      // ==================================================

      const entries = [];
      const bulkMap = {};

      sales.forEach((sale) => {
        if (sale.isBulkSale && sale.bulkSaleId) {
          if (!bulkMap[sale.bulkSaleId]) {
            const group = {
              isBulkGroup: true,
              bulkSaleId: sale.bulkSaleId,
              customerName: sale.customerName,
              timestamp: sale.timestamp,
              items: [],
            };

            bulkMap[sale.bulkSaleId] = group;
            entries.push(group);
          }

          bulkMap[sale.bulkSaleId].items.push(sale);
        } else {
          entries.push(sale);
        }
      });

      for (const entry of entries) {
        if (entry.isBulkGroup) {
          entry.paymentHistory = getBulkPaymentHistory(entry.items);
        }
      }

      setOutstandingCredits(entries.filter((entry) => {
        const items = entry.isBulkGroup ? entry.items : [entry];
        const total = items.reduce(
          (sum, item) =>
            sum +
            (Number(item.total) ||
              (Number(item.price) || 0) * (Number(item.quantity) || 0)),
          0
        );
        const paymentHistory = entry.isBulkGroup
          ? entry.paymentHistory
          : Array.isArray(entry.paymentHistory)
            ? entry.paymentHistory
            : [];
        const paid = getPaymentHistoryTotal(paymentHistory);
        const markedPaid = entry.isBulkGroup
          ? items.every((item) => item.isCreditPaid)
          : entry.isCreditPaid;
        return total > paid && !markedPaid;
      }));
    } catch (e) {
      console.error(
        "Failed to load POS tickets and voided items:",
        e
      );
    }
  }, []);

  // ==================================================
  // INITIAL LOAD
  // ==================================================

  useEffect(() => {
    /*
     * These are completely independent operations.
     *
     * Run them concurrently.
     */
    Promise.all([
      loadFullProducts(),
      loadCustomers(),
      loadOutstandingCredits({ forceFull: true }),
    ]).catch((error) => {
      console.error("Initial POS data load failed:", error);
    });
  }, [
    loadFullProducts,
    loadCustomers,
    loadOutstandingCredits,
  ]);


  // ==================================================
  // DATABASE CHANGE LISTENER
  // ==================================================

  useEffect(() => {
    let refreshTimer = null;

    const handleDataRefresh = (event) => {
      const changedDocs = Array.isArray(event.detail?.docs)
        ? event.detail.docs
        : null;
      const changedTypes = new Set(
        Array.isArray(event.detail?.types) ? event.detail.types : [],
      );
      for (const doc of changedDocs || []) {
        if (doc?.type) changedTypes.add(doc.type);
        else if (doc?._id?.startsWith("customer:")) changedTypes.add("customer");
        else if (doc?._id?.startsWith("product")) changedTypes.add("product");
        else if (doc?._id?.startsWith("sale_")) changedTypes.add("sale");
        else if (doc?._id?.startsWith("vsale_")) changedTypes.add("vsale");
      }
      const fullRefresh = event.detail?.fullRefresh === true;

      /*
       * Debounce refreshes.
       *
       * If several database changes happen together,
       * don't reload everything several times.
       */
      clearTimeout(refreshTimer);

      refreshTimer = setTimeout(() => {
        const refreshTasks = [];

        if (fullRefresh || changedTypes.has("customer")) {
          refreshTasks.push(loadCustomers());
        }

        if (
          fullRefresh ||
          changedTypes.has("sale") ||
          changedTypes.has("vsale")
        ) {
          refreshTasks.push(
            loadOutstandingCredits({
              forceFull: fullRefresh,
              changedDocs: changedDocs || [],
            }),
          );
        }

        if (fullRefresh) {
          refreshTasks.push(loadFullProducts());
        } else if (changedTypes.has("product")) {
          const changedProducts = (changedDocs || []).filter(
            (doc) =>
              doc?._id?.startsWith("product_") ||
              doc?.type === "product"
          );

          if (changedProducts.length > 0) {
            setProducts((prev) => {
              const updates = new Map(
                changedProducts.map((product) => [
                  product._id,
                  product,
                ])
              );
              const next = prev
                .filter((product) => !updates.get(product._id)?._deleted)
                .map((product) => updates.get(product._id) || product);
              const existingIds = new Set(
                next.map((product) => product._id)
              );

              for (const product of changedProducts) {
                if (
                  !product._deleted &&
                  !existingIds.has(product._id)
                ) {
                  next.push(product);
                }
              }

              return next;
            });
          } else {
            refreshTasks.push(loadFullProducts());
          }
        }

        Promise.all(refreshTasks).catch((error) => {
          console.error(
            "Failed to refresh POS data:",
            error
          );
        });
      }, 150);
    };

    window.addEventListener(
      "bosco:db-changed",
      handleDataRefresh
    );

    return () => {
      window.removeEventListener(
        "bosco:db-changed",
        handleDataRefresh
      );

      clearTimeout(refreshTimer);
    };
  }, [
    loadFullProducts,
    loadCustomers,
    loadOutstandingCredits,
  ]);

  // The database is shared across devices, but remote writes do not emit this
  // window's custom event. Refresh open tickets while POS is in the foreground
  // so another terminal's new order cannot leave this table list stale.
  useEffect(() => {
    let refreshing = false;
    const refreshTickets = async () => {
      if (refreshing || document.visibilityState === "hidden") return;
      refreshing = true;
      try {
        await loadOutstandingCredits();
      } finally {
        refreshing = false;
      }
    };
    const intervalId = window.setInterval(refreshTickets, 30000);
    window.addEventListener("focus", refreshTickets);
    document.addEventListener("visibilitychange", refreshTickets);
    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener("focus", refreshTickets);
      document.removeEventListener("visibilitychange", refreshTickets);
    };
  }, [loadOutstandingCredits]);

  const refreshOutstandingCredits = useCallback(
    () => loadOutstandingCredits({ forceFull: true }),
    [loadOutstandingCredits],
  );

  // ==================================================
  // PRODUCT INDEX
  // ==================================================

  const productIndex = useMemo(() => {
    return new Map(
      products.map((product) => [
        product._id,
        product,
      ])
    );
  }, [products]);

  // ==================================================
  // SEARCH
  // ==================================================

  const filteredProducts = useMemo(() => {
    const query = search.trim().toLowerCase();

    if (!query) {
      return products;
    }

    return products.filter((product) =>
      (product.name || "")
        .toLowerCase()
        .includes(query)
    );
  }, [products, search]);

  // ==================================================
  // VISIBLE PRODUCTS
  // ==================================================

  const visibleProducts = useMemo(() => {
    return filteredProducts.slice(0, 25);
  }, [filteredProducts]);

  // ==================================================
  // LOW STOCK
  // ==================================================

  const lowStockProducts = useMemo(() => {
    return products.filter(
      (product) =>
        Number(product.stock) <=
        (product.lowStockThreshold ?? 2)
    );
  }, [products]);

  // ==================================================
  // CUSTOMER CREDITS
  // ==================================================

  const customerCredits = useMemo(() => {
    const customerCreditMap = {};

    outstandingCredits.forEach((entry) => {
      const name =
        entry.customerName?.trim() || "Unknown";

      const date =
        entry.timestamp ||
        entry.createdAt ||
        entry.updatedAt ||
        null;

      if (!customerCreditMap[name]) {
        customerCreditMap[name] = {
          name,
          date,
          entries: [],
          total: 0,
          totalPaid: 0,
          totalOwed: 0,
        };
      }

      // ----------------------------------------------
      // Sale total
      // ----------------------------------------------

      let saleTotal = 0;

      if (entry.isBulkGroup) {
        saleTotal = (entry.items || []).reduce(
          (sum, item) => {
            const itemTotal =
              Number(item.total) ||
              (Number(item.price) || 0) *
              (Number(item.quantity) || 0);

            return sum + itemTotal;
          },
          0
        );
      } else {
        saleTotal =
          Number(entry.total) ||
          (Number(entry.price) || 0) *
          (Number(entry.quantity) || 0);
      }

      // ----------------------------------------------
      // Payment history
      // ----------------------------------------------

      const paymentHistory = Array.isArray(
        entry.paymentHistory
      )
        ? entry.paymentHistory
        : [];

      const historyPaid = paymentHistory.reduce(
        (sum, payment) => {
          const amount =
            Number(payment.amount) ||
            Number(payment.paid) ||
            Number(payment.payment) ||
            0;

          return sum + amount;
        },
        0
      );

      // ----------------------------------------------
      // Paid / owed
      // ----------------------------------------------

      const saleTotalPaid = historyPaid;

      const saleOwed = Math.max(
        0,
        saleTotal - saleTotalPaid
      );

      customerCreditMap[name].total += saleTotal;
      customerCreditMap[name].totalPaid +=
        saleTotalPaid;
      customerCreditMap[name].totalOwed += saleOwed;

      // ----------------------------------------------
      // Sale entry
      // ----------------------------------------------

      customerCreditMap[name].entries.push({
        owed: saleOwed,
        total: saleTotal,
        totalPaid: saleTotalPaid,
        historyPaid,
        date,

        detail: entry.isBulkGroup
          ? `${entry.items?.length || 0} Bulk items (${(
            entry.items || []
          )
            .map(
              (item) =>
                `${Number(item.quantity) || 0} ${item.name || "Unknown item"
                }`
            )
            .join(", ")})`
          : `${Number(entry.quantity) || 0} ${entry.name || "Unknown item"
          }`,
      });
    });

    return Object.values(customerCreditMap)
      .map((customer) => ({
        ...customer,
        totalOwed: Math.max(
          0,
          customer.total - customer.totalPaid
        ),
      }))
      .filter(
        (customer) => customer.totalOwed > 0
      )
      .sort(
        (a, b) =>
          b.totalOwed - a.totalOwed
      );
  }, [outstandingCredits]);

  // ==================================================
  // GRAND CREDIT TOTAL
  // ==================================================

  const grandCreditTotal = useMemo(
    () =>
      customerCredits.reduce(
        (sum, customer) =>
          sum + customer.totalOwed,
        0
      ),
    [customerCredits]
  );

  // ==================================================
  // POPULAR PRODUCTS
  // ==================================================

  const bumpPopular = useCallback((productId) => {
    try {
      const raw =
        localStorage.getItem("popularCounts");

      const map = raw ? JSON.parse(raw) : {};

      map[productId] =
        (map[productId] || 0) + 1;

      localStorage.setItem(
        "popularCounts",
        JSON.stringify(map)
      );
    } catch {
      // Ignore localStorage errors.
    }
  }, []);

  // ==================================================
  // RETURN
  // ==================================================

  return {
    products,
    setProducts,

    search,
    setSearch,

    customers,
    outstandingCredits,
    voidedItems,
    refreshOutstandingCredits,

    productIndex,

    visibleProducts,

    lowStockProducts,

    customerCredits,
    loadCustomers,
    grandCreditTotal,

    setOutstandingCredits,

    bumpPopular,

    fullLoaded,
    loadingProducts,

    refreshData: loadFullProducts,
  };
}

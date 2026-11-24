import { useState, useEffect, useMemo, useCallback } from "react";
import { db } from "../db";

export function usePOSData() {
  const [products, setProducts] = useState([]);
  const [fullLoaded, setFullLoaded] = useState(false);
  const [loadingProducts, setLoadingProducts] = useState(true);

  const [search, setSearch] = useState("");
  const [customers, setCustomers] = useState([]);
  const [outstandingCredits, setOutstandingCredits] = useState([]);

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

  const loadOutstandingCredits = useCallback(async () => {

    try {
      const now = new Date();
      const cutoff = new Date(now.getTime() - 12 * 60 * 60 * 1000);
      const startDate = cutoff.toISOString().slice(0, 10);
      const endDate = now.toISOString().slice(0, 10);
      const salesDocs = await db.allDocs({
        include_docs: true,
        startkey: `sale_${startDate}`,
        endkey: `sale_${endDate}\uffff`,
      });

      const sales = salesDocs.rows
        .map((row) => row.doc)
        .filter((sale) => {
          const timestamp = Date.parse(sale?.timestamp || "");
          return sale?.type === "sale" &&
            Number.isFinite(timestamp) &&
            timestamp >= cutoff.getTime() &&
            timestamp <= now.getTime() &&
            sale.isCreditSale &&
            !sale.isCreditPaid;
        });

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
              paymentHistory: Array.isArray(sale.paymentHistory) ? sale.paymentHistory : [],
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

      setOutstandingCredits(entries);
    } catch (e) {
      console.error(
        "Failed to load credit sales:",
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
      loadOutstandingCredits(),
    ]).catch((error) => {
      console.error("Initial POS data load failed:", error);
    });
  }, [
    loadFullProducts,
    loadCustomers,
    loadOutstandingCredits,
  ]);

  //===================================================
  // Fo instant custome load 
  // ==================================================

  useEffect(() => {
    Promise.all([loadCustomers()])
  }, [loadCustomers])

  // ==================================================
  // DATABASE CHANGE LISTENER
  // ==================================================

  useEffect(() => {
    let refreshTimer = null;

    const handleDataRefresh = (event) => {
      const changedDocs = event.detail?.docs;

      /*
       * Debounce refreshes.
       *
       * If several database changes happen together,
       * don't reload everything several times.
       */
      clearTimeout(refreshTimer);

      refreshTimer = setTimeout(() => {
        const refreshTasks = [
          loadCustomers(),
          loadOutstandingCredits(),
        ];

        if (!Array.isArray(changedDocs)) {
          refreshTasks.push(loadFullProducts());
        } else {
          const changedProducts = changedDocs.filter(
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
    const intervalId = window.setInterval(refreshTickets, 4000);
    window.addEventListener("focus", refreshTickets);
    document.addEventListener("visibilitychange", refreshTickets);
    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener("focus", refreshTickets);
      document.removeEventListener("visibilitychange", refreshTickets);
    };
  }, [loadOutstandingCredits]);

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
    refreshOutstandingCredits: loadOutstandingCredits,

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

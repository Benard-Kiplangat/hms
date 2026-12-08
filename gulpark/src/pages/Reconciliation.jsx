import React, { useEffect, useMemo, useState } from "react";
import { useAuth } from "../context/AuthContext";
import { db } from "../db";
import { showToast } from "../utils/toast";
import {
  createSyncId,
  queueSyncDoc,
  removeAndQueueSyncDoc,
} from "../utils/syncQueue";
import {
  applyStockDelta,
  loadStockProducts,
  notifyStockChanged,
} from "../utils/stockOperations";
import { getProductSources, getSourceStock } from "../utils/productStock";

const reasons = [
  "Spoiled",
  "Wasted",
  "Lost",
  "Purchase entry error",
  "Other",
];
const cardClass = "bg-white border border-slate-200 rounded-2xl p-5 shadow-sm";
const inputClass =
  "w-full border border-slate-200 rounded-lg px-2.5 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500";

export default function Reconciliation() {
  const { currentUser } = useAuth();
  const [products, setProducts] = useState([]);
  const [reconciliations, setReconciliations] = useState([]);
  const [counts, setCounts] = useState({});
  const [reasonsByProduct, setReasonsByProduct] = useState({});
  const [notesByProduct, setNotesByProduct] = useState({});
  const [search, setSearch] = useState("");
  const [sourceFilter, setSourceFilter] = useState("all");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const lastReconciliation = reconciliations[0] || null;
  const sourceRows = useMemo(
    () => products.flatMap((product) => getProductSources(product).map((source) => ({
      product,
      source,
      rowId: JSON.stringify([product._id, source]),
      expected: getSourceStock(product, source),
    }))),
    [products],
  );
  const sourceOptions = useMemo(
    () => [...new Set(sourceRows.map((row) => row.source))].sort(),
    [sourceRows],
  );
  const visibleRows = useMemo(() => {
    const query = search.trim().toLowerCase();
    return sourceRows.filter(({ product, source }) =>
      (sourceFilter === "all" || source === sourceFilter) &&
      (!query || [product.name, product.code, product.sku, source]
        .some((value) => String(value || "").toLowerCase().includes(query))),
    );
  }, [sourceRows, search, sourceFilter]);
  const varianceCount = useMemo(
    () => sourceRows.filter(({ rowId, expected }) => {
      const value = counts[rowId];
      return value !== undefined && value !== "" && Number(value) !== expected;
    }).length,
    [sourceRows, counts],
  );

  const loadData = async () => {
    try {
      const [stockProducts, result] = await Promise.all([
        loadStockProducts(),
        db.allDocs({
          include_docs: true,
          startkey: "reconciliation:",
          endkey: "reconciliation:\uffff",
        }),
      ]);
      const records = result.rows
        .map((row) => row.doc)
        .filter((doc) => doc?.type === "reconciliation" && doc.status === "completed")
        .sort(
          (left, right) =>
            Date.parse(right.completedAt || 0) - Date.parse(left.completedAt || 0),
        );
      setProducts(stockProducts);
      setReconciliations(records);
    } catch (error) {
      console.error("Failed to load reconciliation data", error);
      showToast(error.message || "Failed to load reconciliation data");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
    const handleRefresh = () => loadData();
    window.addEventListener("bosco:db-changed", handleRefresh);
    return () => window.removeEventListener("bosco:db-changed", handleRefresh);
  }, []);

  const saveReconciliation = async () => {
    const items = sourceRows.map(({ product, source, rowId, expected }) => {
      const rawCount = counts[rowId];
      const physical = rawCount === undefined || rawCount === "" ? expected : Number(rawCount);
      return {
        productId: product._id,
        name: product.name,
        source,
        unit: product.unit || "piece",
        expected,
        physical,
        difference: physical - expected,
        reason: reasonsByProduct[rowId] || "",
        note: (notesByProduct[rowId] || "").trim(),
        rowId,
      };
    });
    
    if (!items.length) {
      showToast("There are no stock items to reconcile.");
      return;
    }

    setSaving(true);
    const completedAt = new Date().toISOString();
    const reconciliation = {
      _id: `reconciliation:${createSyncId()}`,
      type: "reconciliation",
      status: "completed",
      startedAt: lastReconciliation?.completedAt || null,
      completedAt,
      reconciledBy: currentUser?.username || "staff",
      itemCount: items.length,
      varianceCount: items.filter((item) => item.difference !== 0).length,
      items,
    };

    const appliedAdjustments = [];
    let reconciliationSaved = false;
    try {
      for (const item of items) {
        const current = await db.get(item.productId);
        if (getSourceStock(current, item.source) !== item.expected) {
          throw new Error(
            `${item.name} changed while you were reconciling. Reload the page and check it again.`,
          );
        }
      }
      for (const item of items.filter((entry) => entry.difference !== 0)) {
        const current = await db.get(item.productId);
        await applyStockDelta(current, item.difference, {
          source: item.source,
          referenceType: "reconciliation",
          referenceId: reconciliation._id,
          createdAt: completedAt,
        });
        appliedAdjustments.push({ product: current, source: item.source, quantity: item.difference });
      }
      const savedRecord = await db.put(reconciliation);
      reconciliation._rev = savedRecord.rev;
      reconciliationSaved = true;
      //await queueSyncDoc(db, reconciliation);
      setCounts({});
      setReasonsByProduct({});
      setNotesByProduct({});
      notifyStockChanged();
      showToast(
        reconciliation.varianceCount
          ? `Reconciliation approved. ${reconciliation.varianceCount} stock adjustment(s) recorded.`
          : "Reconciliation approved. All expected counts matched.",
      );
      await loadData();
    } catch (error) {
      console.error("Failed to save stock reconciliation", error);
      let rollbackFailed = false;
      if (reconciliationSaved) {
        try {
          await removeAndQueueSyncDoc(db, reconciliation);
        } catch (rollbackError) {
          rollbackFailed = true;
          console.error("Failed to remove incomplete reconciliation record", rollbackError);
        }
      }
      for (const adjustment of appliedAdjustments.reverse()) {
        try {
          await applyStockDelta(adjustment.product, -adjustment.quantity, {
            ...(adjustment.source ? { source: adjustment.source } : {}),
            referenceType: "reconciliationRollback",
            referenceId: reconciliation._id,
            createdAt: new Date().toISOString(),
          });
        } catch (rollbackError) {
          rollbackFailed = true;
          console.error("Failed to reverse a partial reconciliation adjustment", rollbackError);
        }
      }
      showToast(
        `${error.message || "Failed to save reconciliation"}${rollbackFailed ? " Some stock changes may need manual review." : ""}`,
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="p-3 pb-8 max-w-6xl space-y-3 mx-auto">
      <header className={`${cardClass} !p-4`}>
        <h1 className="text-xl font-bold text-slate-900">Stock reconciliation</h1>
        <p className="text-sm text-slate-500 mt-1">
          System stock is the expected count. Enter physical quantities only for
          items that differ; blank counts are approved at their expected quantity.
        </p>
        <div className="mt-2 flex flex-wrap gap-x-6 gap-y-1 text-sm">
          <span className="text-slate-600">
            Reconciliation period:{" "}
            <strong>
              {lastReconciliation
                ? new Date(lastReconciliation.completedAt).toLocaleString()
                : "First reconciliation"}
            </strong>{" "}
            to now
          </span>
          <span className="text-amber-700 font-semibold">
            {varianceCount} variance{varianceCount === 1 ? "" : "s"} entered
          </span>
        </div>
      </header>

      <section className={`${cardClass} !p-3 sm:!p-4 space-y-2`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-bold text-slate-900">Current stock counts</h2>
          <span className="text-xs text-slate-500">
            {visibleRows.length} source balances shown · {loading ? "Loading…" : "Ready to review"}
          </span>
        </div>
        <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_200px]">
          <input
            type="search"
            className={inputClass}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search products or sources"
            aria-label="Search reconciliation rows"
          />
          <select
            className={inputClass}
            value={sourceFilter}
            onChange={(event) => setSourceFilter(event.target.value)}
            aria-label="Filter by source"
          >
            <option value="all">All sources</option>
            {sourceOptions.map((source) => <option key={source} value={source}>{source}</option>)}
          </select>
        </div>
        {products.length === 0 && !loading ? (
          <p className="text-sm text-slate-500">No stock items found.</p>
        ) : visibleRows.length === 0 ? (
          <p className="py-4 text-center text-sm text-slate-500">No products match this search or source.</p>
        ) : (
          <div className="overflow-x-auto rounded-lg border border-slate-200">
            <table className="w-full min-w-[760px] border-collapse text-left text-sm">
              <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-3 py-2">Product</th>
                  <th className="px-3 py-2">Source</th>
                  <th className="px-3 py-2 text-right">Expected</th>
                  <th className="px-3 py-2">Physical count</th>
                  <th className="px-3 py-2">Difference / reason</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {visibleRows.map(({ product, source, rowId, expected }) => {
                  const rawCount = counts[rowId];
                  const physical = rawCount === undefined || rawCount === "" ? expected : Number(rawCount);
                  const hasVariance = Number.isFinite(physical) && physical !== expected;
                  return (
                    <tr key={rowId} className={hasVariance ? "bg-amber-50/60" : "bg-white"}>
                      <td className="px-3 py-2 font-medium text-slate-800">{product.name}</td>
                      <td className="px-3 py-2 capitalize text-slate-600">{source}</td>
                      <td className="px-3 py-2 text-right tabular-nums text-slate-600">
                        {expected.toLocaleString()} {product.unit || "piece"}
                      </td>
                      <td className="px-3 py-1.5">
                        <label className="sr-only" htmlFor={`count-${rowId}`}>Physical count for {product.name} in {source}</label>
                        <input
                          id={`count-${rowId}`}
                          className={`${inputClass} max-w-40`}
                          type="number"
                          min="0"
                          step="any"
                          inputMode="decimal"
                          placeholder="Expected"
                          value={rawCount ?? ""}
                          onChange={(event) => setCounts((current) => ({ ...current, [rowId]: event.target.value }))}
                        />
                      </td>
                      <td className="px-3 py-1.5">
                        <div className="flex min-w-48 items-center gap-2">
                          {hasVariance ? (
                            <>
                              <span className="shrink-0 text-xs font-semibold text-amber-800">
                                {physical - expected > 0 ? "+" : ""}{(physical - expected).toLocaleString()}
                              </span>
                              <select
                                aria-label={`Reason for ${product.name} in ${source}`}
                                className={`${inputClass} min-w-32`}
                                value={reasonsByProduct[rowId] || ""}
                                onChange={(event) => setReasonsByProduct((current) => ({ ...current, [rowId]: event.target.value }))}
                              >
                                <option value="">Select reason</option>
                                {reasons.map((reason) => <option key={reason} value={reason}>{reason}</option>)}
                              </select>
                              {reasonsByProduct[rowId] === "Other" && (
                                <input
                                  className={`${inputClass} min-w-32`}
                                  aria-label={`Note for ${product.name} in ${source}`}
                                  value={notesByProduct[rowId] || ""}
                                  onChange={(event) => setNotesByProduct((current) => ({ ...current, [rowId]: event.target.value }))}
                                  placeholder="Add note"
                                />
                              )}
                            </>
                          ) : <span className="text-xs font-medium text-emerald-700">Match</span>}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <p className="text-xs text-slate-500">Filters change the view. Blank counts use expected stock; approval covers all sources.</p>
        <button
          type="button"
          onClick={saveReconciliation}
          disabled={saving || loading || products.length === 0}
          className="px-4 py-2 rounded-lg text-sm font-semibold bg-blue-600 text-white disabled:opacity-50"
        >
          {saving ? "Approving…" : "Approve all source counts"}
        </button>
      </section>
      <section className={`${cardClass} space-y-3`}>
        <h2 className="text-lg font-bold text-slate-900">Recent reconciliations</h2>
        {reconciliations.length === 0 ? (
          <p className="text-sm text-slate-500">No reconciliation has been approved yet.</p>
        ) : (
          reconciliations.slice(0, 10).map((record) => {
            const variances = record.items.filter((item) => item.difference !== 0);
            return (
              <details key={record._id} className="rounded-xl border border-slate-200 p-3">
                <summary className="cursor-pointer flex flex-wrap justify-between gap-2 text-sm">
                  <span className="font-semibold text-slate-800">
                    {new Date(record.completedAt).toLocaleString()} · {record.reconciledBy}
                  </span>
                  <span className="text-slate-500">
                    {record.itemCount} entries · {variances.length} variance(s)
                  </span>
                </summary>
                {variances.length > 0 ? (
                  <div className="mt-3 space-y-2">
                    {variances.map((item) => (
                      <div key={`${item.productId}:${item.source || "all"}`} className="text-xs text-slate-600">
                        <strong>{item.name}</strong>: expected{" "}
                        {item.expected.toLocaleString()}, counted{" "}
                        {item.physical.toLocaleString()} {item.unit}{item.source ? ` in ${item.source}` : ""} {item.reason}
                        {item.note ? ` ${item.note}` : ""}
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="mt-3 text-xs text-slate-500">All items matched expected stock.</p>
                )}
              </details>
            );
          })
        )}
      </section>
    </div>
  );
}

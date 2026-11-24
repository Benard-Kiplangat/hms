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

const reasons = [
  "Spoiled",
  "Wasted",
  "Lost",
  "Purchase entry error",
  "Other",
];
const cardClass = "bg-white border border-slate-200 rounded-2xl p-5 shadow-sm";
const inputClass =
  "w-full border border-slate-200 rounded-xl p-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500";

export default function Reconciliation() {
  const { currentUser } = useAuth();
  const [products, setProducts] = useState([]);
  const [reconciliations, setReconciliations] = useState([]);
  const [counts, setCounts] = useState({});
  const [reasonsByProduct, setReasonsByProduct] = useState({});
  const [notesByProduct, setNotesByProduct] = useState({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const lastReconciliation = reconciliations[0] || null;
  const varianceCount = useMemo(
    () =>
      products.filter((product) => {
        const value = counts[product._id];
        return value !== undefined && value !== "" && Number(value) !== Number(product.stock || 0);
      }).length,
    [products, counts],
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
    const items = products.map((product) => {
      const expected = Number(product.stock) || 0;
      const rawCount = counts[product._id];
      const physical = rawCount === undefined || rawCount === "" ? expected : Number(rawCount);
      return {
        productId: product._id,
        name: product.name,
        unit: product.unit || "piece",
        expected,
        physical,
        difference: physical - expected,
        reason: reasonsByProduct[product._id] || "",
        note: (notesByProduct[product._id] || "").trim(),
      };
    });

    const invalid = items.find(
      (item) =>
        !Number.isFinite(item.physical) ||
        item.physical < 0 ||
        (item.difference !== 0 &&
          (!item.reason || (item.reason === "Other" && !item.note))),
    );
    if (invalid) {
      showToast(
        !Number.isFinite(invalid.physical) || invalid.physical < 0
          ? `Enter a valid non-negative count for ${invalid.name}.`
          : `Select a reason${invalid.reason === "Other" ? " and add a note" : ""} for ${invalid.name}.`,
      );
      return;
    }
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
        if (Number(current.stock) !== item.expected) {
          throw new Error(
            `${item.name} changed while you were reconciling. Reload the page and check it again.`,
          );
        }
      }
      for (const item of items.filter((entry) => entry.difference !== 0)) {
        const current = await db.get(item.productId);
        await applyStockDelta(current, item.difference, {
          referenceType: "reconciliation",
          referenceId: reconciliation._id,
          createdAt: completedAt,
        });
        appliedAdjustments.push({ product: current, difference: item.difference });
      }
      const savedRecord = await db.put(reconciliation);
      reconciliation._rev = savedRecord.rev;
      reconciliationSaved = true;
      await queueSyncDoc(db, reconciliation);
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
          await applyStockDelta(adjustment.product, -adjustment.difference, {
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
    <div className="p-4 pb-12 max-w-6xl space-y-4 mx-auto">
      <header className={cardClass}>
        <h1 className="text-2xl font-bold text-slate-900">Stock reconciliation</h1>
        <p className="text-sm text-slate-500 mt-1">
          System stock is the expected count. Enter physical quantities only for
          items that differ; blank counts are approved at their expected quantity.
        </p>
        <div className="mt-4 flex flex-wrap gap-x-6 gap-y-2 text-sm">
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

      <section className={`${cardClass} space-y-4`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-bold text-slate-900">Current stock counts</h2>
          <span className="text-xs text-slate-500">
            {products.length} items · {loading ? "Loading…" : "Ready to review"}
          </span>
        </div>
        {products.length === 0 && !loading ? (
          <p className="text-sm text-slate-500">No stock items found.</p>
        ) : (
          <div className="space-y-3">
            {products.map((product) => {
              const expected = Number(product.stock) || 0;
              const rawCount = counts[product._id];
              const physical =
                rawCount === undefined || rawCount === "" ? expected : Number(rawCount);
              const hasVariance = Number.isFinite(physical) && physical !== expected;
              return (
                <article
                  key={product._id}
                  className={`rounded-xl border p-3 ${hasVariance ? "border-amber-300 bg-amber-50/50" : "border-slate-100"}`}
                >
                  <div className="grid gap-2 sm:grid-cols-[1fr_150px_180px] sm:items-center">
                    <div>
                      <div className="font-semibold text-slate-800">{product.name}</div>
                      <div className="text-xs text-slate-500">
                        Expected: {expected.toLocaleString()} {product.unit || "piece"}
                        {product.source ? ` · ${product.source}` : ""}
                      </div>
                    </div>
                    <label className="text-xs font-medium text-slate-600">
                      Physical count
                      <input
                        className={`${inputClass} mt-1`}
                        type="number"
                        min="0"
                        step="any"
                        inputMode="decimal"
                        placeholder="Same as expected"
                        aria-label={`Physical count for ${product.name}`}
                        value={rawCount ?? ""}
                        onChange={(event) =>
                          setCounts((current) => ({
                            ...current,
                            [product._id]: event.target.value,
                          }))
                        }
                      />
                    </label>
                    <div className="text-sm">
                      {hasVariance ? (
                        <span className="font-semibold text-amber-800">
                          Difference: {(physical - expected).toLocaleString()}{" "}
                          {product.unit || "piece"}
                        </span>
                      ) : (
                        <span className="font-medium text-emerald-700">
                          ✓ Approve expected count
                        </span>
                      )}
                    </div>
                  </div>
                  {hasVariance && (
                    <div className="grid gap-2 mt-3 sm:grid-cols-2">
                      <label className="text-xs font-medium text-slate-600">
                        Reason
                        <select
                          className={`${inputClass} mt-1`}
                          value={reasonsByProduct[product._id] || ""}
                          onChange={(event) =>
                            setReasonsByProduct((current) => ({
                              ...current,
                              [product._id]: event.target.value,
                            }))
                          }
                        >
                          <option value="">Select a reason</option>
                          {reasons.map((reason) => (
                            <option key={reason} value={reason}>
                              {reason}
                            </option>
                          ))}
                        </select>
                      </label>
                      {reasonsByProduct[product._id] === "Other" && (
                        <label className="text-xs font-medium text-slate-600">
                          Note
                          <input
                            className={`${inputClass} mt-1`}
                            value={notesByProduct[product._id] || ""}
                            onChange={(event) =>
                              setNotesByProduct((current) => ({
                                ...current,
                                [product._id]: event.target.value,
                              }))
                            }
                            placeholder="Explain the difference"
                          />
                        </label>
                      )}
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
        <button
          type="button"
          onClick={saveReconciliation}
          disabled={saving || loading || products.length === 0}
          className="px-4 py-2.5 rounded-xl text-sm font-semibold bg-blue-600 text-white disabled:opacity-50"
        >
          {saving ? "Approving…" : "Approve all expected counts"}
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
                    {record.itemCount} items · {variances.length} variance(s)
                  </span>
                </summary>
                {variances.length > 0 ? (
                  <div className="mt-3 space-y-2">
                    {variances.map((item) => (
                      <div key={item.productId} className="text-xs text-slate-600">
                        <strong>{item.name}</strong>: expected{" "}
                        {item.expected.toLocaleString()}, counted{" "}
                        {item.physical.toLocaleString()} {item.unit} · {item.reason}
                        {item.note ? ` — ${item.note}` : ""}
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

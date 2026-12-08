import { db } from "../db";
import { createSyncId, queueSyncDoc } from "./syncQueue";
import {
  getSourceStock,
  getTotalProductStock,
  normalizeSource,
  withSourceStock,
} from "./productStock";

export async function loadStockProducts() {
  const result = await db.allDocs({
    include_docs: true,
    startkey: "product",
    endkey: "product\uffff",
  });
  return result.rows
    .map((row) => row.doc)
    .filter((doc) => doc?.type === "product")
    .sort((left, right) => (left.name || "").localeCompare(right.name || ""));
}

export async function applyStockDelta(product, quantity, details = {}) {
  const delta = Number(quantity);
  if (!Number.isFinite(delta) || delta === 0) {
    throw new Error("Stock movement must be a non-zero number.");
  }

  const current = await db.get(product._id);
  if (current.type !== "product") {
    throw new Error(`${product.name || "Selected item"} is not a stock product.`);
  }
  const source = normalizeSource(details.source || current.source);
  const sourceScoped = Boolean(details.source || current.stockBySource);
  const previousStock = sourceScoped
    ? getSourceStock(current, source)
    : getTotalProductStock(current);
  const newStock = previousStock + delta;

  const updated = sourceScoped
    ? {
        ...withSourceStock(current, source, newStock),
        updatedAt: new Date().toISOString(),
      }
    : {
        ...current,
        stock: newStock,
        updatedAt: new Date().toISOString(),
      };
  const result = await db.put(updated);

  try {
    /*await queueSyncDoc(db, {
      _id: `stock:${createSyncId()}`,
      type: "productAdd",
      productId: current._id,
      qty: delta,
      ...(sourceScoped ? { source } : {}),
      productData: { ...current },
      createdAt: details.createdAt || new Date().toISOString(),
      referenceType: details.referenceType || "stockMovement",
      referenceId: details.referenceId || "",
    });*/
  } catch (error) {
    try {
      const rolledBack = sourceScoped
        ? withSourceStock(updated, source, previousStock)
        : { ...updated, stock: previousStock };
      await db.put({
        ...rolledBack,
        _rev: result.rev,
        updatedAt: new Date().toISOString(),
      });
    } catch (rollbackError) {
      console.error("Failed to roll back stock movement", rollbackError);
      throw new Error(
        `${error.message || "Stock movement sync failed"} Stock rollback also failed: ${rollbackError.message || rollbackError}`,
      );
    }
    throw error;
  }

  return { ...updated, _rev: result.rev };
}

export function notifyStockChanged() {
  window.dispatchEvent(new CustomEvent("bosco:db-changed", {
    detail: { types: ["product"] },
  }));
}

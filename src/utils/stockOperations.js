import { db } from "../db";
import { createSyncId, queueSyncDoc } from "./syncQueue";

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
  const previousStock = Number(current.stock) || 0;
  const newStock = previousStock + delta;
  if (newStock < 0) {
    throw new Error(
      `${current.name} has insufficient stock. Available: ${previousStock} ${current.unit || "units"}.`,
    );
  }

  const updated = {
    ...current,
    stock: newStock,
    updatedAt: new Date().toISOString(),
  };
  const result = await db.put(updated);

  try {
    await queueSyncDoc(db, {
      _id: `stock:${createSyncId()}`,
      type: "productAdd",
      productId: current._id,
      qty: delta,
      productData: { ...current },
      createdAt: details.createdAt || new Date().toISOString(),
      referenceType: details.referenceType || "stockMovement",
      referenceId: details.referenceId || "",
    });
  } catch (error) {
    try {
      await db.put({
        ...updated,
        _rev: result.rev,
        stock: previousStock,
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
  window.dispatchEvent(new CustomEvent("bosco:db-changed"));
}

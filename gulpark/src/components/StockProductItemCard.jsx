import React, { useState } from "react";
import { formatWhole } from "../utils/format";
import { showToast } from "../utils/toast";
import { usePurchaseData } from "../hooks/usePurchaseData";
import {
  getProductSources,
  getSourceStock,
  getTotalProductStock,
} from "../utils/productStock";

export default function StockProductItemCard({
  product,
  canManageProducts = false,
  onEdit,
  onDelete,
}) {
  const { addStockToProduct } = usePurchaseData();
  const [showConfirm, setShowConfirm] = useState(false);
  const sources = getProductSources(product);
  const [selectedSource, setSelectedSource] = useState(sources[0] || "others");

  const cost = Number(product.costPrice) || 0;
  const sell = Number(product.sellingPrice) || 0;
  const stock = getTotalProductStock(product);
  const selectedSourceStock = getSourceStock(product, selectedSource);
  const unit = product.unit || "piece";
  const threshold = product.lowStockThreshold != null ? Number(product.lowStockThreshold) : 1;
  const isLowStock = stock <= threshold;
  const isOutOfStock = stock <= 0;
  const [quantity, setQuantity] = useState(1);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleAddStock = async (productId, quantity) => {
    try {
      const res = await addStockToProduct(productId, quantity, selectedSource);
      showToast(`Added ${res.addedQty} ${unit} to ${res.name} (${selectedSource}) — Stock: ${res.newStock} ${unit}`);
    } catch (e) {
      console.error("Failed to add stock", e);
      showToast("Failed to add stock. Please try again.");
    }
  };

  const handleAdd = async () => {
    const qty = Number(quantity) || 1;
    setIsSubmitting(true);
    try {
      await handleAddStock(product._id, qty);
      setQuantity(1);
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <div className="border border-slate-200 rounded-xl p-3 bg-white shadow-2xs hover:border-slate-300 transition-colors flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
      <div className="space-y-1">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="font-bold text-slate-900 text-sm leading-snug">
            {product.name} ({product.sellingPrice ? `KES ${formatWhole(product.sellingPrice)}` : "0"})
          </span>
          <span
            className={`text-[11px] font-bold px-2 py-0.5 rounded-full ${isOutOfStock
              ? "bg-rose-100 text-rose-700"
              : isLowStock
                ? "bg-amber-100 text-amber-800"
                : "bg-slate-100 text-slate-700"
              }`}
          >
            {isOutOfStock
              ? "Out of Stock"
              : isLowStock
                ? `Low Stock (${stock} ${unit} left)`
                : `${stock} ${unit}`}
          </span>
          {product.source && (
            <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-blue-50 text-blue-700 capitalize">
              {sources.join(", ")}
            </span>
          )}
        </div>
        <div className="text-xs text-slate-500">
          {sources.map((source) => (
            <span key={source} className="mr-3 capitalize">
              {source}: <strong>{getSourceStock(product, source).toFixed(2)} {unit}</strong>
            </span>
          ))}
        </div>
      </div>
      <div className="flex justify-between items-center gap-2.5">
        <div className="flex flex-wrap items-center gap-1.5 sm:shrink-0">
          <select
            aria-label={`Source for ${product.name} stock adjustment`}
            value={selectedSource}
            onChange={(event) => setSelectedSource(event.target.value)}
            className="max-w-28 border border-slate-300 p-1.5 rounded-lg text-xs bg-white"
          >
            {sources.map((source) => (
              <option key={source} value={source}>{source}</option>
            ))}
          </select>
          <input
            type="number"
            min="1"
            value={quantity}
            onChange={(e) => setQuantity(e.target.value)}
            className="w-14 border border-slate-300 p-1.5 rounded-lg text-sm text-right focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
          <button
            onClick={handleAdd}
            disabled={isSubmitting}
            className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold shadow-2xs transition-colors disabled:opacity-50 whitespace-nowrap"
          >
            {isSubmitting ? "Adding..." : "Add"}
          </button>
        </div>
        {canManageProducts && !showConfirm && (
          <div className="flex items-center gap-1.5">
            <button
              onClick={() => onEdit?.(product)}
              className="bg-amber-500 hover:bg-amber-600 text-white text-xs font-bold px-3 py-1.5 rounded-lg transition-colors"
            >
              Edit
            </button>
            <button
              onClick={() => setShowConfirm(true)}
              className="bg-rose-500 hover:bg-rose-600 text-white text-xs font-bold px-3 py-1.5 rounded-lg transition-colors"
            >
              Delete
            </button>
          </div>
        )}
        {canManageProducts && showConfirm && (
          <div className="flex items-center gap-1.5 bg-rose-50 border border-rose-200 p-1 rounded-lg">
            <span className="text-[11px] font-bold text-rose-700">Delete?</span>
            <button
              onClick={() => {
                onDelete?.(product);
                setShowConfirm(false);
              }}
              className="text-[11px] font-bold bg-rose-600 text-white px-2 py-0.5 rounded hover:bg-rose-700"
            >
              Yes
            </button>
            <button
              onClick={() => setShowConfirm(false)}
              className="text-[11px] text-slate-600 px-1 hover:text-slate-800"
            >
              No
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

import React, { useState } from "react";
import { formatWhole } from "../utils/format";
import { showToast } from "../utils/toast";
import { usePurchaseData } from "../hooks/usePurchaseData";

export default function StockProductItemCard({ product, onEdit, onDelete }) {
const { addStockToProduct } = usePurchaseData();
  const [showConfirm, setShowConfirm] = useState(false);

  const cost = Number(product.costPrice) || 0;
  const sell = Number(product.sellingPrice) || 0;
  const margin = sell - cost;
  const stock = Number(product.stock) || 0;
  const unit = product.unit || "piece";
  const threshold = product.lowStockThreshold != null ? Number(product.lowStockThreshold) : 1;
  const isLowStock = stock <= threshold;
  const isOutOfStock = stock <= 0;
  const [quantity, setQuantity] = useState(1);
  const [isSubmitting, setIsSubmitting] = useState(false);
  
  const handleAddStock = async (productId, quantity) => {
    try {
      const res = await addStockToProduct(productId, quantity);
      showToast(`Added ${res.addedQty} ${unit} to ${res.name} — Stock: ${res.newStock} ${unit}`);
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
    <div className="border border-slate-200 rounded-xl p-3.5 bg-white shadow-2xs hover:border-slate-300 transition-colors flex sm:flex-col flex-row items-start justify-between gap-3">
      <div className="space-y-1">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="font-bold text-slate-900 text-sm leading-snug">
            {product.name}
          </span>
          <span
            className={`text-[11px] font-bold px-2 py-0.5 rounded-full ${
              isOutOfStock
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
              {product.source}
            </span>
          )}
        </div>

        <div className="text-xs text-slate-500 font-medium flex items-center gap-2 flex-wrap">
          <span>
            Buy: <strong className="text-slate-800">KES {formatWhole(cost)}</strong>
          </span>
          <span>•</span>
          <span>
            Sell: <strong className="text-slate-800">KES {formatWhole(sell)}</strong>
          </span>
          <span>•</span>
          <span className="text-emerald-600 font-bold">
            Profit: KES {formatWhole(margin)}
          </span>
          {product.lowStockThreshold != null && (
            <span className="text-amber-700 text-[11px] bg-amber-50 px-1.5 py-0.5 rounded border border-amber-200">
              Alert threshold: {product.lowStockThreshold}
            </span>
          )}
        </div>
      </div>

      <div className="flex items-center gap-2 self-end">
        {!showConfirm ? (
          <>
          <div className="flex items-center gap-2 self-end sm:self-auto">
        <input
          type="number"
          min="1"
          value={quantity}
          onChange={(e) => setQuantity(e.target.value)}
          className="w-16 border border-slate-300 p-1.5 rounded-lg text-sm text-right focus:outline-none focus:ring-2 focus:ring-blue-500"
        />
        <button
          onClick={handleAdd}
          disabled={isSubmitting}
          className="px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold shadow-2xs transition-colors disabled:opacity-50 whitespace-nowrap"
        >
          {isSubmitting ? "Adding..." : "Add"}
        </button>
      </div>
            <button
              onClick={() => onEdit(product)}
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
          </>
        ) : (
          <div className="flex items-center gap-1.5 bg-rose-50 border border-rose-200 p-1 rounded-lg">
            <span className="text-[11px] font-bold text-rose-700">Delete?</span>
            <button
              onClick={() => {
                onDelete(product);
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

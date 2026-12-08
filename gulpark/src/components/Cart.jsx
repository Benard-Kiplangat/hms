import React, { useMemo, useRef, useState } from "react";
import { useAuth } from "../context/AuthContext";
import { formatWhole } from "../utils/format";
import { useBusinessConfig } from "../config";

export default function Cart({ cart = [], bulkSaleId, tableName = "", onUpdateQty, onRemoveItem, onClearCart, onMakeSale }) {
  const { currentUser } = useAuth();
  const { config } = useBusinessConfig();
  const [isCheckingOut, setIsCheckingOut] = useState(false);
  const isCheckingOutRef = useRef(false);
  const [activeQtyItem, setActiveQtyItem] = useState(null);
  const [qtyDraft, setQtyDraft] = useState("");

  // FIX: guard against undefined qty / price so total never becomes NaN
  const cartTotal = useMemo(() => {
    return cart.reduce(
      (sum, item) => sum + (Number(item.qty) || 0) * (Number(item.sellingPrice) || 0),
      0
    );
  }, [cart]);

  const totalQty = useMemo(() => {
    return cart.reduce((sum, item) => sum + (Number(item.qty) || 0), 0);
  }, [cart]);

  const handleSale = async () => {
    if (cart.length === 0 || !tableName.trim() || isCheckingOutRef.current) return;
    isCheckingOutRef.current = true;
    setIsCheckingOut(true);
    try {
      await onMakeSale?.(bulkSaleId);
    } finally {
      isCheckingOutRef.current = false;
      setIsCheckingOut(false);
    }
  };

  const openQtyEditor = (item, qty) => {
    setActiveQtyItem(item);
    setQtyDraft(String(qty));
  };

  const closeQtyEditor = () => setActiveQtyItem(null);

  const saveQty = (event) => {
    event.preventDefault();
    const qty = Number(qtyDraft);
    if (Number.isFinite(qty) && qty > 0 && activeQtyItem) {
      onUpdateQty?.(activeQtyItem.key || activeQtyItem.product?._id, qty);
    }
    closeQtyEditor();
  };

  return (
    <div className="flex flex-col bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden">
      {/* Header */}
      <div className="flex items-center justify-between px-3 py-2.5 bg-slate-900 text-white">
        <div>
          <h2 className="text-base font-bold leading-none">
            Orders {cart.length > 0 && `(${cart.length})`}
          </h2>
        </div>
        {cart.length > 0 && (
          <button
            type="button"
            onClick={onClearCart}
            className="text-xs font-semibold text-slate-300 hover:text-white bg-white/10 hover:bg-white/20 px-2.5 py-1.5 rounded-full transition-colors"
          >
            Clear all
          </button>
        )}
      </div>

      {/* Items */}
      <div className="flex-1 overflow-y-auto max-h-[42vh] lg:max-h-[48vh]">
          <ul className="divide-y divide-slate-100">
            {cart.map((item) => {
              const product = item.product || {};
              const qty = Number(item.qty) || 0;
              const price = Number(item.sellingPrice) || 0;
              const lineTotal = qty * price;

              return (
                <li key={item.key || product._id} className="px-3 py-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <p className="max-w-full text-slate-900 font-bold tabular-nums overflow-hidden font-semibold leading-snug text-slate-900">
                      <button
                        type="button"
                        aria-label={`Change quantity for ${product.name}`}
                        onClick={() => openQtyEditor(item, qty)}
                        className="h-9 px-1 font-bold text-rose-900 bg-white"
                      >
                        {qty}  <span className="tabular-nums font-semibold text-sm text-slate-900">x</span>
                      </button>{product.name} <span className="font-normal text-slate-500">({item.source || "others"})</span> @ {formatWhole(price)}
                    </p>
                    <p className="shrink-0 text-sm font-bold text-slate-900 tabular-nums">
                      {formatWhole(lineTotal)}
                      <button
                        type="button"
                        onClick={() => onRemoveItem?.(item.key || product._id)}
                        className="min-h-9 px-1.5 ml-1.5 text-lg font-bold hover:border-rose-700 text-rose-900 hover:text-rose-700 hover:underline"
                      >
                        x
                      </button>
                    </p>
                  </div>
                </li>
              );
            })}
          </ul>
      </div>

      {/* Footer */}
      {cart.length > 0 && (
        <div className="border-t border-slate-100 px-3 py-3 bg-slate-50 space-y-2">
          <div className={`rounded-lg px-2.5 py-1.5 text-xs font-semibold ${
            tableName ? "bg-rose-50 text-rose-800" : "bg-rose-50 text-rose-700"
          }`}>
            {tableName ? `Table: ${tableName}` : "Select a table before placing this order."}
          </div>
          <div className="flex items-center justify-between">
            <span className="text-sm text-slate-600">Total</span>
            <span className="text-lg font-bold text-slate-900 tabular-nums">
              KES {formatWhole(cartTotal)}
            </span>
          </div>

          <button
            type="button"
            onClick={handleSale}
            disabled={isCheckingOut || !tableName.trim()}
            className="w-full min-h-12 py-3 rounded-xl bg-rose-900 hover:bg-rose-700 active:scale-[0.98] disabled:opacity-60 disabled:cursor-not-allowed text-white text-sm font-bold shadow-sm transition-all"
          >
            {isCheckingOut ? "Processing..." : !tableName.trim() ? "Select a Table to Continue" : `Make Order & Print • KES ${formatWhole(cartTotal)}`}
          </button>

          {currentUser?.username && (
            <p className="text-center text-xs text-slate-400">
              Served By: <span className="font-bold"> {currentUser.username} </span>
            </p>
          )}
        </div>
      )}

      {activeQtyItem && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4"
          onMouseDown={(event) => event.target === event.currentTarget && closeQtyEditor()}
        >
          <form
            role="dialog"
            aria-modal="true"
            aria-labelledby="quantity-modal-title"
            onSubmit={saveQty}
            className="w-full max-w-xs rounded-2xl bg-white p-5 shadow-xl"
          >
            <h2 id="quantity-modal-title" className="mb-3 text-base font-bold text-slate-900">
              Change quantity
            </h2>
            <label htmlFor="cart-quantity" className="mb-1 block text-sm text-slate-600">
              {activeQtyItem.product?.name}
              {activeQtyItem.source ? ` · ${activeQtyItem.source}` : ""}
            </label>
            
            <div className="flex items-center gap-2">
              <button
                type="button"
                aria-label="Decrease quantity"
                onClick={() => setQtyDraft(String(Math.max(0.001, (Number(qtyDraft) || 1) - 1)))}
                className="flex h-11 w-16 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-slate-50 text-xl font-bold text-slate-700 shadow-sm transition hover:border-rose-300 hover:bg-rose-50 hover:text-rose-900 active:scale-95"
              >
                −
              </button>
              <input
                id="cart-quantity"
                type="number"
                min="0.001"
                step="any"
                autoFocus
                value={qtyDraft}
                onChange={(event) => setQtyDraft(event.target.value)}
                onKeyDown={(event) => event.key === "Escape" && closeQtyEditor()}
                className="min-w-0 flex-1 rounded-lg border border-slate-300 px-3 py-2 text-center text-lg font-semibold outline-none focus:border-rose-500 focus:ring-2 focus:ring-rose-100"
              />
              <button
                type="button"
                aria-label="Increase quantity"
                onClick={() => setQtyDraft(String((Number(qtyDraft) || 0) + 1))}
                className="flex h-11 w-16 shrink-0 items-center justify-center rounded-xl border border-rose-200 bg-rose-50 text-xl font-bold text-rose-700 shadow-sm transition hover:border-rose-400 hover:bg-rose-100 active:scale-95"
              >
                +
              </button>
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <button type="button" onClick={closeQtyEditor} className="rounded-lg px-3 py-2 text-sm font-semibold text-slate-600 hover:bg-slate-100">
                Cancel
              </button>
              <button type="submit" disabled={!Number.isFinite(Number(qtyDraft)) || Number(qtyDraft) <= 0} className="rounded-lg bg-rose-900 px-4 py-2 text-sm font-bold text-white hover:bg-rose-700 disabled:opacity-50">
                Update
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}

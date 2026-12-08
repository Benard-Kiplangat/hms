
import React, { useEffect, useMemo, useRef, useState } from "react";
import { useAuth } from "../context/AuthContext";
import useMpesaStk from "../hooks/useMpesaStk";
import { formatQty, formatWhole, roundQty } from "../utils/format";

export const BUTCHERY_PAYMENT_OPTIONS = [
  { value: "cash", label: "Cash" },
  { value: "mpesaTill", label: "M-Pesa Till" },
  { value: "mpesaAgent", label: "M-Pesa Agent" },
  { value: "KCBPaybill", label: "KCB Paybill" },
  { value: "EquityPaybil", label: "Equity Paybill" },
  { value: "card", label: "Bank Card" },
  { value: "bankTransfer", label: "Bank transfer" },
  { value: "complimentary", label: "Complimentary" },
];

export function getPaymentMethodLabel(method) {
  const match = BUTCHERY_PAYMENT_OPTIONS.find((opt) => opt.value === method);
  return match ? match.label : String(method || "Cash");
}

const QUICK_AMOUNTS = [100, 200, 250, 500, 1000, 2000];

const STATUS_LABELS = {
  idle: "Ready",
  sending: "Sending prompt...",
  pending: "Waiting for customer to enter their PIN...",
  success: "Payment received",
  timeout: "No confirmation yet. Tap Check status, or resend.",
};

export default function ButcheryCart({
  cart = [],
  onUpdateAmount,
  onRemoveItem,
  onClearCart,
  onMakeSale,
}) {
  const { currentUser } = useAuth();

  const [isCheckingOut, setIsCheckingOut] = useState(false);
  const [amountDrafts, setAmountDrafts] = useState({});
  const [paymentMethod, setPaymentMethod] = useState("cash");
  const [customerName, setCustomerName] = useState("");
  const [cashTendered, setCashTendered] = useState("");
  const [printReceipt, setPrintReceipt] = useState(true);

  const [mpesaModalOpen, setMpesaModalOpen] = useState(false);
  const [mpesaPhone, setMpesaPhone] = useState("");
  const [mpesaRecordError, setMpesaRecordError] = useState("");
  const mpesaRecordedRef = useRef(false);

  const {
    status: mpesaStatus,
    message: mpesaMessage,
    receipt: mpesaReceipt,
    refreshing: mpesaRefreshing,
    start: startStk,
    refresh: refreshStk,
    reset: resetStk,
  } = useMpesaStk();

  const getItemKey = (item) =>
    item.key || item.product?._id;

  const getAmount = (item) => {
    const key = getItemKey(item);
    return amountDrafts[key] ?? "";
  };

  const getItemCalculation = (item) => {
    const amountText = getAmount(item);
    const amount = Number(amountText);
    const price = Number(item.sellingPrice) || 0;

    const valid =
      amountText.trim() !== "" &&
      Number.isFinite(amount) &&
      amount > 0 &&
      price > 0;

    const qty = valid ? roundQty(amount / price) : 0;

    return {
      amount: valid ? amount : 0,
      qty,
      valid: valid && qty > 0,
    };
  };

  const allAmountsValid = useMemo(() => {
    return cart.length > 0 && cart.every((item) => {
      const key = getItemKey(item);
      const amountText = amountDrafts[key] !== undefined
        ? amountDrafts[key]
        : item.amount != null ? String(item.amount) : "";

      const amount = Number(amountText);
      const price = Number(item.sellingPrice) || 0;

      return (
        amountText.trim() !== "" &&
        Number.isFinite(amount) &&
        amount > 0 &&
        price > 0 &&
        roundQty(amount / price) > 0
      );
    });
  }, [cart, amountDrafts]);

  const cartTotal = useMemo(() => {
    return cart.reduce((sum, item) => {
      const key = getItemKey(item);
      const amountText = amountDrafts[key] ?? "";
      const amount = Number(amountText);

      return sum + (
        amountText.trim() !== "" &&
          Number.isFinite(amount) &&
          amount > 0
          ? amount
          : 0
      );
    }, 0);
  }, [cart, amountDrafts]);

  const totalQty = useMemo(() => {
    return roundQty(
      cart.reduce((sum, item) => {
        return sum + getItemCalculation(item).qty;
      }, 0)
    );
  }, [cart, amountDrafts]);

  const cashChange = useMemo(() => {
    const tendered = Number(cashTendered);
    if (!cashTendered || !Number.isFinite(tendered)) return null;
    return tendered - cartTotal;
  }, [cashTendered, cartTotal]);

  const updateDraftAmount = (item, value) => {
    const key = getItemKey(item);

    setAmountDrafts((prev) => ({
      ...prev,
      [key]: value,
    }));

    // Update the parent cart immediately.
    if (value.trim() !== "" && Number(value) > 0) {
      const amount = Number(value);
      const price = Number(item.sellingPrice) || 0;

      if (price > 0) {
        onUpdateAmount?.(key, amount);
      }
    }
  };

  const selectQuickAmount = (item, amount) => {
    updateDraftAmount(item, String(amount));
  };

  const submitSale = async (overrides = {}) => {
    if (
      cart.length === 0 ||
      isCheckingOut ||
      !allAmountsValid
    ) {
      return false;
    }

    setIsCheckingOut(true);

    try {
      const ok = await onMakeSale?.({
        paymentMethod: overrides.paymentMethod || paymentMethod,
        customerName: customerName.trim() || "Walk-in",
        printReceipt,
        mpesaReceipt: overrides.mpesaReceipt || "",
      });

      if (ok !== false) {
        setCustomerName("");
        setCashTendered("");
        setAmountDrafts({});
      }

      return ok !== false;
    } finally {
      setIsCheckingOut(false);
    }
  };

  const openMpesaModal = () => {
    if (cart.length === 0 || !allAmountsValid || cartTotal <= 0) return;

    mpesaRecordedRef.current = false;
    setMpesaRecordError("");
    resetStk();
    setMpesaModalOpen(true);
  };

  const closeMpesaModal = () => {
    resetStk();
    setMpesaModalOpen(false);
  };

  const handleSendMpesaPrompt = () => {
    if (cartTotal <= 0 || !allAmountsValid) return;

    mpesaRecordedRef.current = false;
    setMpesaRecordError("");

    startStk({
      phone: mpesaPhone,
      amount: Math.ceil(cartTotal),
      reference: `BUTCHERY-${Date.now().toString().slice(-6)}`,
    });
  };

  useEffect(() => {
    if (
      mpesaStatus !== "success" ||
      !mpesaModalOpen ||
      mpesaRecordedRef.current
    ) return;

    mpesaRecordedRef.current = true;

    (async () => {
      const saved = await submitSale({
        paymentMethod: "mpesaTill",
        mpesaReceipt,
      });

      if (saved) {
        setPaymentMethod("mpesaTill");
        setTimeout(closeMpesaModal, 1400);
      } else {
        setMpesaRecordError(
          "Payment received, but the sale could not be saved. Complete it manually."
        );
      }
    })();

    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mpesaStatus]);

  const mpesaStatusText =
    mpesaStatus === "failed"
      ? mpesaMessage || "Payment failed."
      : mpesaStatus === "success"
        ? `Payment received${mpesaReceipt ? ` (${mpesaReceipt})` : ""}${mpesaRecordError ? "" : " - recorded"
        }`
        : STATUS_LABELS[mpesaStatus];

  const statusStyle =
    mpesaStatus === "success"
      ? "bg-green-50 text-green-800"
      : mpesaStatus === "failed"
        ? "bg-rose-50 text-rose-800"
        : mpesaStatus === "pending" || mpesaStatus === "sending"
          ? "bg-amber-50 text-amber-800"
          : "bg-slate-50 text-slate-700";

  const stkBusy =
    mpesaStatus === "sending" || mpesaStatus === "pending";

  return (
    <div className="flex flex-col bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden">

      {/* Header */}
      <div className="flex items-center justify-between px-3 py-2.5 bg-slate-900 text-white">
        <div>
          <h2 className="text-base font-bold leading-none">
            Butchery Cart {cart.length > 0 && `(${cart.length})`}
          </h2>

          {cart.length > 0 && (
            <p className="mt-1 text-[11px] text-slate-300 tabular-nums">
              Total qty: {formatQty(totalQty)}
            </p>
          )}
        </div>

        {cart.length > 0 && (
          <button
            type="button"
            onClick={() => {
              setCashTendered("");
              setCustomerName("");
              setAmountDrafts({});
              onClearCart?.();
            }}
            className="text-xs font-semibold text-slate-300 hover:text-white bg-white/10 hover:bg-white/20 px-2.5 py-1.5 rounded-full transition-colors"
          >
            Clear all
          </button>
        )}
      </div>

      {/* Cart Items */}
      {cart.length === 0 ? (
        <div className="px-4 py-6 text-center text-xs text-slate-400">
          Tap a butchery product to add it.
        </div>
      ) : (
        <div className="flex-1 overflow-y-auto max-h-[38vh] lg:max-h-[42vh]">
          <ul className="divide-y divide-slate-100">

            {cart.map((item) => {
              const product = item.product || {};
              const calculation = getItemCalculation(item);
              const qty = calculation.qty;
              const price = Number(item.sellingPrice) || 0;
              const unitLabel = product.unit
                ? ` ${product.unit}`
                : "";

              const amountText = getAmount(item);
              const hasAmount = amountText.trim() !== "";

              return (
                <li
                  key={getItemKey(item)}
                  className="px-3 py-2.5"
                >
                  {/* Product Details */}
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-bold text-slate-900 leading-snug truncate">
                        {product.name}
                      </p>
                    </div>

                    <button
                      type="button"
                      aria-label={`Remove ${product.name}`}
                      onClick={() => {
                        onRemoveItem?.(getItemKey(item));

                        setAmountDrafts((prev) => {
                          const next = { ...prev };
                          delete next[getItemKey(item)];
                          return next;
                        });
                      }}
                      className="min-h-9 px-1.5 text-lg font-bold text-slate-400 hover:text-rose-700"
                    >
                      ×
                    </button>
                  </div>

                  {/* Inline Amount Input */}
                  <div className="">
                    <div className="flex items-center justify-between mb-1">
                      <label
                        htmlFor={`butchery-amount-${getItemKey(item)}`}
                        className="text-xs font-semibold text-slate-600"
                      >
                        Amount (KES) <span className="text-rose-600">*</span>
                      </label>
                    </div>

                    <div className="flex items-center gap-2">
                      <div className="relative flex-1">
                        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs font-semibold text-slate-400">
                          KES
                        </span>

                        <input
                          id={`butchery-amount-${getItemKey(item)}`}
                          type="number"
                          min="1"
                          step="any"
                          required
                          placeholder="Enter amount"
                          value={amountText}
                          onChange={(event) =>
                            updateDraftAmount(item, event.target.value)
                          }
                          className="w-full rounded-lg border border-slate-200 bg-white pl-11 pr-3 py-2 text-sm font-bold text-slate-900 outline-none focus:border-rose-500 focus:ring-2 focus:ring-rose-100 placeholder:font-normal placeholder:text-slate-400"
                        />
                      </div>

                      <div className="min-w-[76px] text-right">
                        {calculation.valid ? (
                          <>

                            <p className="text-sm font-bold text-emerald-700 tabular-nums">
                              {formatQty(qty)}L
                            </p>
                          </>
                        ) : (
                          <p className="text-[10px] text-rose-500">
                            Required
                          </p>
                        )}
                      </div>
                    </div>

                    {/* Quick Amount Buttons */}
                    <div className="flex flex-wrap gap-1.5 mt-2">
                      {QUICK_AMOUNTS.map((preset) => (
                        <button
                          key={preset}
                          type="button"
                          onClick={() =>
                            selectQuickAmount(item, preset)
                          }
                          className={`rounded-md border px-2.5 py-1 text-[11px] font-semibold transition-colors ${Number(amountText) === preset
                              ? "border-rose-300 bg-rose-50 text-rose-900"
                              : "border-slate-200 bg-slate-50 text-slate-600 hover:border-rose-300 hover:bg-rose-50"
                            }`}
                        >
                          {preset}
                        </button>
                      ))}
                    </div>
                  </div>
                </li>
              );
            })}

          </ul>
        </div>
      )}

      {/* Checkout Footer */}
      {cart.length > 0 && (
        <div className="border-t border-slate-100 px-3 py-3 bg-slate-50 space-y-2.5">

          <div className="flex items-center justify-between">
            <span className="text-sm font-medium text-slate-600">
              Total Amount
            </span>

            <span className="text-lg font-bold text-slate-900 tabular-nums">
              KES {formatWhole(cartTotal)}
            </span>
          </div>

          {!allAmountsValid && (
            <p className="text-[11px] text-rose-600">
              Enter a valid amount for every item before completing the sale.
            </p>
          )}

          <div className="grid grid-cols-1 gap-2">

            <div>
              <label
                htmlFor="butchery-payment-method"
                className="mb-1 block text-[11px] font-semibold uppercase tracking-wide text-slate-500"
              >
                Payment Method
              </label>

              <div className="flex gap-1.5">
                <select
                  id="butchery-payment-method"
                  value={paymentMethod}
                  onChange={(e) => setPaymentMethod(e.target.value)}
                  className="flex-1 rounded-xl border border-slate-200 bg-white px-2.5 py-2 text-sm font-semibold text-slate-800 focus:border-rose-500 focus:outline-none focus:ring-2 focus:ring-rose-100"
                >
                  {BUTCHERY_PAYMENT_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>

                <button
                  type="button"
                  onClick={openMpesaModal}
                  disabled={
                    isCheckingOut ||
                    cartTotal <= 0 ||
                    !allAmountsValid
                  }
                  className="shrink-0 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-bold text-emerald-700 hover:bg-emerald-100 disabled:opacity-50"
                >
                  M-Pesa Prompt
                </button>
              </div>
            </div>

            {paymentMethod === "cash" && (
              <div className="flex items-center gap-2">
                <input
                  type="number"
                  min="0"
                  step="any"
                  placeholder="Cash received (optional)"
                  value={cashTendered}
                  onChange={(e) => setCashTendered(e.target.value)}
                  className="min-w-0 flex-1 rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 focus:border-rose-500 focus:outline-none"
                />

                {cashChange !== null && (
                  <span
                    className={`shrink-0 rounded-lg px-2 py-1 text-xs font-bold tabular-nums ${cashChange >= 0
                        ? "bg-emerald-100 text-emerald-800"
                        : "bg-rose-100 text-rose-800"
                      }`}
                  >
                    {cashChange >= 0
                      ? `Change: KES ${formatWhole(cashChange)}`
                      : `Short: KES ${formatWhole(Math.abs(cashChange))}`}
                  </span>
                )}
              </div>
            )}

            <div className="flex items-center gap-2">
              <input
                type="text"
                placeholder="Customer name (default: Walk-in)"
                value={customerName}
                onChange={(e) => setCustomerName(e.target.value)}
                className="min-w-0 flex-1 rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 focus:border-rose-500 focus:outline-none"
              />

              <label className="flex shrink-0 items-center gap-1.5 text-xs font-medium text-slate-600 cursor-pointer">
                <input
                  type="checkbox"
                  checked={printReceipt}
                  onChange={(e) => setPrintReceipt(e.target.checked)}
                  className="h-3.5 w-3.5 accent-rose-900"
                />
                Print
              </label>
            </div>

          </div>

          <button
            type="button"
            onClick={() => submitSale()}
            disabled={
              isCheckingOut ||
              cartTotal <= 0 ||
              !allAmountsValid
            }
            className="w-full min-h-12 py-3 rounded-xl bg-rose-900 hover:bg-rose-700 active:scale-[0.98] disabled:opacity-60 disabled:cursor-not-allowed text-white text-sm font-bold shadow-sm transition-all"
          >
            {isCheckingOut
              ? "Processing..."
              : `Mark Paid (${getPaymentMethodLabel(paymentMethod)}) • KES ${formatWhole(cartTotal)}`}
          </button>

          {currentUser?.username && (
            <p className="text-center text-xs text-slate-400">
              Served By: <span className="font-bold">{currentUser.username}</span>
            </p>
          )}

        </div>
      )}

      {/* M-Pesa STK Prompt Modal */}
      {mpesaModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          onClick={() => {
            if (mpesaStatus !== "sending") closeMpesaModal();
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="butchery-mpesa-title"
            className="w-full max-w-sm rounded-xl bg-white p-5 shadow-xl"
            onClick={(event) => event.stopPropagation()}
          >
            <div className={`mb-4 rounded-lg px-3 py-2 text-sm font-semibold ${statusStyle}`}>
              Status: {mpesaRecordError || mpesaStatusText}
            </div>

            <h2 id="butchery-mpesa-title" className="text-lg font-semibold text-gray-800">
              M-Pesa STK Prompt
            </h2>

            <p className="mt-1 text-sm text-gray-500">
              Customer: {customerName.trim() || "Walk-in"}
            </p>

            <label
              htmlFor="butchery-mpesa-phone"
              className="mt-4 block text-sm font-medium text-gray-700"
            >
              Phone number
            </label>

            <input
              id="butchery-mpesa-phone"
              type="tel"
              placeholder="07XX XXX XXX"
              value={mpesaPhone}
              disabled={stkBusy || mpesaStatus === "success"}
              onChange={(event) => setMpesaPhone(event.target.value)}
              className="mt-1 w-full rounded-lg border px-3 py-2 text-sm disabled:bg-gray-100"
            />

            <div className="mt-4 flex items-center justify-between rounded-lg bg-gray-50 px-3 py-2">
              <span className="text-sm text-gray-600">
                Bill amount
              </span>

              <span className="font-semibold text-gray-800">
                KES {formatWhole(Math.ceil(cartTotal))}
              </span>
            </div>

            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={closeMpesaModal}
                disabled={mpesaStatus === "sending"}
                className="rounded-lg border px-3 py-2 text-sm text-gray-700 disabled:opacity-50"
              >
                {mpesaStatus === "success" ? "Close" : "Cancel"}
              </button>

              {mpesaStatus !== "success" && (
                <>
                  {(mpesaStatus === "pending" || mpesaStatus === "timeout") && (
                    <button
                      type="button"
                      onClick={refreshStk}
                      disabled={mpesaRefreshing}
                      className="rounded-lg border border-emerald-600 px-3 py-2 text-sm font-semibold text-emerald-700 disabled:opacity-50"
                    >
                      {mpesaRefreshing ? "Checking..." : "Check status"}
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={handleSendMpesaPrompt}
                    disabled={stkBusy || !mpesaPhone.trim()}
                    className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                  >
                    {mpesaStatus === "sending"
                      ? "Sending..."
                      : mpesaStatus === "pending" || mpesaStatus === "timeout"
                        ? "Resend"
                        : "Send prompt"}
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      )}

    </div>
  );
}

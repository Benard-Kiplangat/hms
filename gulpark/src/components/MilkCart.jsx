import React, { useEffect, useMemo, useRef, useState } from "react";
import { useAuth } from "../context/AuthContext";
import useMpesaStk from "../hooks/useMpesaStk";
import { formatQty, formatWhole, roundQty } from "../utils/format";
import { useCustomerData } from "../hooks/useCustomerData";

export const MILK_PAYMENT_OPTIONS = [
  { value: "cash", label: "Cash" },
  { value: "mpesaTill", label: "M-Pesa Till" },
  { value: "KCBPaybill", label: "KCB Paybill" },
  { value: "EquityPaybil", label: "Equity Paybill" },
  { value: "card", label: "Bank Card" },
  { value: "bankTransfer", label: "Bank transfer" },
  { value: "complimentary", label: "Complimentary" },
];

export function getPaymentMethodLabel(method) {
  const normalizedMethod = String(method || "").trim().toLowerCase();
  if (normalizedMethod === "restaurant") return "Restaurant";
  if (normalizedMethod === "cafe" || normalizedMethod === "pos") return "Cafe";

  const match = MILK_PAYMENT_OPTIONS.find((opt) => opt.value === method);
  return match ? match.label : String(method || "Cash");
}

const STATUS_LABELS = {
  idle: "Ready",
  sending: "Sending prompt...",
  pending: "Waiting for customer to enter their PIN...",
  success: "Payment received",
  timeout: "No confirmation yet. Tap Check status, or resend.",
};

export default function MilkCart({
  cart = [],
  onUpdateQty,
  onUpdateAmount,
  onRemoveItem,
  onClearCart,
  onMakeSale,
}) {
  const { currentUser } = useAuth();
  const { customers } = useCustomerData();

  const [isCheckingOut, setIsCheckingOut] = useState(false);
  const [qtyDrafts, setQtyDrafts] = useState({});
  const [amountDrafts, setAmountDrafts] = useState({});
  const [paymentMethod, setPaymentMethod] = useState("cash");
  const [customerName, setCustomerName] = useState("");
  const [customerSuggestionsOpen, setCustomerSuggestionsOpen] = useState(false);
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

  const getItemKey = (item) => item.key || item.product?._id;

  const getQtyText = (item) => {
    const key = getItemKey(item);
    if (qtyDrafts[key] !== undefined) return qtyDrafts[key];
    return Number(item.qty) > 0 ? String(item.qty) : "";
  };

  const getAmountText = (item) => {
    const key = getItemKey(item);
    if (amountDrafts[key] !== undefined) return amountDrafts[key];

    const qtyText = getQtyText(item);
    const qty = Number(qtyText);
    const price = Number(item.sellingPrice) || 0;
    return qtyText.trim() !== "" && Number.isFinite(qty) && qty > 0 && price > 0
      ? String(roundQty(qty) * price)
      : "";
  };

  const getItemCalculation = (item) => {
    const qtyText = getQtyText(item);
    const qty = Number(qtyText);
    const price = Number(item.sellingPrice) || 0;
    const valid =
      qtyText.trim() !== "" &&
      Number.isFinite(qty) &&
      qty > 0 &&
      price > 0;

    const roundedQty = valid ? roundQty(qty) : 0;
    const amount = valid ? roundedQty * price : 0;

    return {
      qty: roundedQty,
      amount,
      valid: valid && roundedQty > 0 && amount > 0,
    };
  };

  const allQuantitiesValid = useMemo(
    () =>
      cart.length > 0 &&
      cart.every((item) => getItemCalculation(item).valid),
    [cart, qtyDrafts, amountDrafts]
  );

  const cartTotal = useMemo(
    () =>
      cart.reduce((sum, item) => sum + getItemCalculation(item).amount, 0),
    [cart, qtyDrafts, amountDrafts]
  );

  const totalQty = useMemo(
    () =>
      roundQty(
        cart.reduce((sum, item) => sum + getItemCalculation(item).qty, 0)
      ),
    [cart, qtyDrafts, amountDrafts]
  );

  const cashChange = useMemo(() => {
    const tendered = Number(cashTendered);
    if (!cashTendered || !Number.isFinite(tendered)) return null;
    return tendered - cartTotal;
  }, [cashTendered, cartTotal]);

  const updateDraftQty = (item, value) => {
    const key = getItemKey(item);
    setQtyDrafts((prev) => ({ ...prev, [key]: value }));

    const qty = Number(value);
    const price = Number(item.sellingPrice) || 0;
    if (value.trim() !== "" && Number.isFinite(qty) && qty > 0 && price > 0) {
      const roundedQty = roundQty(qty);
      const amount = roundedQty * price;
      setAmountDrafts((prev) => ({ ...prev, [key]: String(amount) }));
      onUpdateQty?.(key, roundedQty);
    } else {
      setAmountDrafts((prev) => ({ ...prev, [key]: "" }));
    }
  };

  const updateDraftAmount = (item, value) => {
    const key = getItemKey(item);
    setAmountDrafts((prev) => ({ ...prev, [key]: value }));

    const amount = Number(value);
    const price = Number(item.sellingPrice) || 0;
    if (value.trim() !== "" && Number.isFinite(amount) && amount > 0 && price > 0) {
      const qty = roundQty(amount / price);
      setQtyDrafts((prev) => ({ ...prev, [key]: String(qty) }));
      onUpdateAmount?.(key, amount);
    } else {
      setQtyDrafts((prev) => ({ ...prev, [key]: "" }));
    }
  };

  const selectQuickQuantity = (item, qty) => {
    updateDraftQty(item, String(qty));
  };

  const clearDrafts = () => {
    setQtyDrafts({});
    setAmountDrafts({});
  };

  const submitSale = async (overrides = {}) => {
    if (cart.length === 0 || isCheckingOut || !allQuantitiesValid) return false;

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
        setCustomerSuggestionsOpen(false);
        setCashTendered("");
        clearDrafts();
      }
      return ok !== false;
    } finally {
      setIsCheckingOut(false);
    }
  };

  const openMpesaModal = () => {
    if (cart.length === 0 || !allQuantitiesValid || cartTotal <= 0) return;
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
    if (cartTotal <= 0 || !allQuantitiesValid) return;
    mpesaRecordedRef.current = false;
    setMpesaRecordError("");
    startStk({
      phone: mpesaPhone,
      amount: Math.ceil(cartTotal),
      reference: `MILK-${Date.now().toString().slice(-6)}`,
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
        ? `Payment received${mpesaReceipt ? ` (${mpesaReceipt})` : ""}${mpesaRecordError ? "" : " - recorded"}`
        : STATUS_LABELS[mpesaStatus];

  const statusStyle =
    mpesaStatus === "success"
      ? "bg-green-50 text-green-800"
      : mpesaStatus === "failed"
        ? "bg-rose-50 text-rose-800"
        : mpesaStatus === "pending" || mpesaStatus === "sending"
          ? "bg-amber-50 text-amber-800"
          : "bg-slate-50 text-slate-700";

  const stkBusy = mpesaStatus === "sending" || mpesaStatus === "pending";
  const matchingCustomers = useMemo(() => {
    const query = customerName.trim().toLocaleLowerCase();
    return customers
      .filter((customer) =>
        !query ||
        String(customer.name || "").toLocaleLowerCase().includes(query) ||
        String(customer.phone || "").toLocaleLowerCase().includes(query)
      )
      .slice(0, 5);
  }, [customerName, customers]);

  return (
    <div className="flex flex-col bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden">
      <div className="flex items-center justify-between px-3 py-2.5 bg-slate-900 text-white">
        <div>
          <h2 className="text-base font-bold leading-none">
            Milk Cart {cart.length > 0 && `(${cart.length})`}
          </h2>
          {cart.length > 0 && (
            <p className="mt-1 text-[11px] text-slate-300 tabular-nums">
              Total quantity: {formatQty(totalQty)}
            </p>
          )}
        </div>

        {cart.length > 0 && (
          <button
            type="button"
            onClick={() => {
              setCashTendered("");
              setCustomerName("");
              clearDrafts();
              onClearCart?.();
            }}
            className="text-xs font-semibold text-slate-300 hover:text-white bg-white/10 hover:bg-white/20 px-2.5 py-1.5 rounded-full transition-colors"
          >
            Clear all
          </button>
        )}
      </div>

      {cart.length === 0 ? (
        <div className="px-4 py-6 text-center text-xs text-slate-400">
          Tap a milk product to add it.
        </div>
      ) : (
        <div className="flex-1 overflow-y-auto max-h-[38vh] lg:max-h-[42vh]">
          <ul className="divide-y divide-slate-100">
            {cart.map((item) => {
              const product = item.product || {};
              const calculation = getItemCalculation(item);
              const key = getItemKey(item);
              const qtyText = getQtyText(item);
              const amountText = getAmountText(item);
              const unit = product.unit || "L";

              return (
                <li key={key} className="px-3 py-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-bold text-slate-900 leading-snug truncate">
                        {product.name}
                      </p>
                      <p className="text-[11px] text-slate-500">
                        KES {formatWhole(item.sellingPrice)} per {unit}
                      </p>
                    </div>
                    <button
                      type="button"
                      aria-label={`Remove ${product.name}`}
                      onClick={() => {
                        onRemoveItem?.(key);
                        setQtyDrafts((prev) => {
                          const next = { ...prev };
                          delete next[key];
                          return next;
                        });
                        setAmountDrafts((prev) => {
                          const next = { ...prev };
                          delete next[key];
                          return next;
                        });
                      }}
                      className="min-h-9 px-1.5 text-lg font-bold text-slate-400 hover:text-rose-700"
                    >
                      ×
                    </button>
                  </div>

                  <div className="mt-2">
                    <label
                      htmlFor={`milk-qty-${key}`}
                      className="mb-1 block text-xs font-semibold text-slate-600"
                    >
                      Quantity ({unit}) <span className="text-rose-600">*</span>
                    </label>
                    <div className="flex items-center gap-2">
                      <input
                        id={`milk-qty-${key}`}
                        type="number"
                        min="0.01"
                        step="0.01"
                        required
                        placeholder={`Enter ${unit}`}
                        value={qtyText}
                        onChange={(event) => updateDraftQty(item, event.target.value)}
                        className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-bold text-slate-900 outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-100 placeholder:font-normal placeholder:text-slate-400"
                      />
                      <div className="min-w-[105px] text-right">
                        {calculation.valid ? (
                          <>
                            <p className="text-sm font-bold text-emerald-700 tabular-nums">
                              KES {formatWhole(calculation.amount)}
                            </p>
                            <p className="text-[10px] text-slate-400">
                              {formatQty(calculation.qty)} {unit}
                            </p>
                          </>
                        ) : (
                          <p className="text-[10px] text-rose-500">Required</p>
                        )}
                      </div>
                    </div>

                    <div className="mt-2">
                      <label
                        htmlFor={`milk-amount-${key}`}
                        className="mb-1 block text-[11px] font-medium text-slate-500"
                      >
                        Or enter amount (KES)
                      </label>
                      <input
                        id={`milk-amount-${key}`}
                        type="number"
                        min="1"
                        step="any"
                        placeholder="Enter amount instead"
                        value={amountText}
                        onChange={(event) => updateDraftAmount(item, event.target.value)}
                        className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-800 outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-100 placeholder:font-normal placeholder:text-slate-400"
                      />
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {cart.length > 0 && (
        <div className="border-t border-slate-100 px-3 py-3 bg-slate-50 space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-sm font-medium text-slate-600">
              Total quantity
            </span>
            <span className="text-sm font-bold text-slate-900 tabular-nums">
              {formatQty(totalQty)}
            </span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-sm font-medium text-slate-600">
              Total Amount
            </span>
            <span className="text-lg font-bold text-slate-900 tabular-nums">
              KES {formatWhole(cartTotal)}
            </span>
          </div>

          {!allQuantitiesValid && (
            <p className="text-[11px] text-rose-600">
              Enter a valid quantity or amount for every item before completing the sale.
            </p>
          )}

          <div className="grid grid-cols-1 gap-2">
            <div>
              <label
                htmlFor="milk-payment-method"
                className="mb-1 block text-[11px] font-semibold uppercase tracking-wide text-slate-500"
              >
                Payment Method
              </label>
              <div className="flex gap-1.5">
                <select
                  id="milk-payment-method"
                  value={paymentMethod}
                  onChange={(e) => setPaymentMethod(e.target.value)}
                  className="flex-1 rounded-xl border border-slate-200 bg-white px-2.5 py-2 text-sm font-semibold text-slate-800 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-100"
                >
                  {MILK_PAYMENT_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={openMpesaModal}
                  disabled={isCheckingOut || cartTotal <= 0 || !allQuantitiesValid}
                  className="shrink-0 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-bold text-emerald-700 hover:bg-emerald-100 disabled:opacity-50"
                >
                  M-Pesa Prompt
                </button>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <div className="relative min-w-0 flex-1">
                <input
                  type="text"
                  placeholder="Customer name (default: Walk-in)"
                  value={customerName}
                  autoComplete="off"
                  role="combobox"
                  aria-label="Customer name"
                  aria-expanded={customerSuggestionsOpen}
                  aria-controls="milk-customer-suggestions"
                  onFocus={() => setCustomerSuggestionsOpen(true)}
                  onBlur={() => setCustomerSuggestionsOpen(false)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && customerSuggestionsOpen && matchingCustomers.length > 0) {
                      event.preventDefault();
                      setCustomerName(matchingCustomers[0].name || "");
                      setCustomerSuggestionsOpen(false);
                    }
                  }}
                  onChange={(event) => {
                    setCustomerName(event.target.value);
                    setCustomerSuggestionsOpen(true);
                  }}
                  className="w-full min-w-0 rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 focus:border-emerald-500 focus:outline-none"
                />
                {customerSuggestionsOpen && (
                  <div
                    id="milk-customer-suggestions"
                    role="listbox"
                    className="absolute bottom-full z-30 mb-1 max-h-52 w-full overflow-y-auto rounded-xl border border-slate-200 bg-white p-1 shadow-lg"
                  >
                    {matchingCustomers.length > 0 ? (
                      matchingCustomers.map((customer) => (
                        <button
                          key={customer._id}
                          type="button"
                          role="option"
                          aria-selected={customerName === customer.name}
                          onMouseDown={(event) => event.preventDefault()}
                          onClick={() => {
                            setCustomerName(customer.name || "");
                            setCustomerSuggestionsOpen(false);
                          }}
                          className="flex w-full flex-col items-start rounded-lg px-2.5 py-2 text-left hover:bg-emerald-50"
                        >
                          <span className="text-xs font-semibold text-slate-800">
                            {customer.name}
                          </span>
                          {customer.phone && (
                            <span className="text-[10px] text-slate-500">{customer.phone}</span>
                          )}
                        </button>
                      ))
                    ) : (
                      <p className="px-2.5 py-2 text-[11px] text-slate-500">
                        New customer name will be used for this sale.
                      </p>
                    )}
                  </div>
                )}
              </div>
              <label className="flex shrink-0 items-center gap-1.5 text-xs font-medium text-slate-600 cursor-pointer">
                <input
                  type="checkbox"
                  checked={printReceipt}
                  onChange={(e) => setPrintReceipt(e.target.checked)}
                  className="h-3.5 w-3.5 accent-emerald-900"
                />
                Print
              </label>
            </div>
          </div>

          <button
            type="button"
            onClick={() => submitSale()}
            disabled={isCheckingOut || cartTotal <= 0 || !allQuantitiesValid}
            className="w-full min-h-12 py-3 rounded-xl bg-emerald-800 hover:bg-emerald-700 active:scale-[0.98] disabled:opacity-60 disabled:cursor-not-allowed text-white text-sm font-bold shadow-sm transition-all"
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
            aria-labelledby="milk-mpesa-title"
            className="w-full max-w-sm rounded-xl bg-white p-5 shadow-xl"
            onClick={(event) => event.stopPropagation()}
          >
            <div className={`mb-4 rounded-lg px-3 py-2 text-sm font-semibold ${statusStyle}`}>
              Status: {mpesaRecordError || mpesaStatusText}
            </div>
            <h2 id="milk-mpesa-title" className="text-lg font-semibold text-gray-800">
              M-Pesa STK Prompt
            </h2>
            <p className="mt-1 text-sm text-gray-500">
              Customer: {customerName.trim() || "Walk-in"}
            </p>

            <label htmlFor="milk-mpesa-phone" className="mt-4 block text-sm font-medium text-gray-700">
              Phone number
            </label>
            <input
              id="milk-mpesa-phone"
              type="tel"
              placeholder="07XX XXX XXX"
              value={mpesaPhone}
              disabled={stkBusy || mpesaStatus === "success"}
              onChange={(event) => setMpesaPhone(event.target.value)}
              className="mt-1 w-full rounded-lg border px-3 py-2 text-sm disabled:bg-gray-100"
            />

            <div className="mt-4 flex items-center justify-between rounded-lg bg-gray-50 px-3 py-2">
              <span className="text-sm text-gray-600">Bill amount</span>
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

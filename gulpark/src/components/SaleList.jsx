import React, { useEffect, useMemo, useRef, useState } from "react";
import { formatWhole } from "../utils/format";
import { db } from "../db";
import { queueSyncDoc } from "../utils/syncQueue";
import { useAuth } from "../context/AuthContext";
import useMpesaStk from "../hooks/useMpesaStk";
import {
  getBulkPaymentHistory,
  getPaymentHistoryTotal,
} from "../utils/paymentHistory";

function groupSales(sales) {
  const ordered = [...sales];
  const result = [];
  const bulkMap = {};

  ordered.forEach((sale) => {
    if (sale.isBulkSale && sale.bulkSaleId) {
      if (!bulkMap[sale.bulkSaleId]) {
        const group = {
          isBulkGroup: true,
          bulkSaleId: sale.bulkSaleId,
          timestamp: sale.timestamp,
          items: [],
        };
        bulkMap[sale.bulkSaleId] = group;
        result.push(group);
      }
      bulkMap[sale.bulkSaleId].items.push(sale);
    } else {
      result.push(sale);
    }
  });

  return result;
}

const timef = (date) =>
  new Date(date).toLocaleTimeString("en-KE", {
    timeZone: "Africa/Nairobi",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });

const STATUS_LABELS = {
  idle: "Ready",
  sending: "Sending prompt...",
  pending: "Waiting for customer to enter their PIN...",
  success: "Payment received",
  timeout: "No confirmation yet. Tap Check status, or resend.",
};

export default function SaleList({
  sales = [],
  handleEditSale,
  handleDeleteSale,
  handleDeleteSaleWithStockRestore,
  handleLoadSales,
  onReprintBulkReceipt,
  canReprintBulkReceipt = false,
}) {
  const [isMarking, setIsMarking] = useState(false);
  const [mpesaPrompt, setMpesaPrompt] = useState(null); // { entry, customerName, amount }
  const [mpesaPromptPhone, setMpesaPromptPhone] = useState("");
  const [recordError, setRecordError] = useState("");
  const recordedRef = useRef(false);

  const {
    status: mpesaStatus,
    message: mpesaMessage,
    receipt: mpesaReceipt,
    refreshing: mpesaRefreshing,
    start: startStk,
    refresh: refreshStk,
    reset: resetStk,
  } = useMpesaStk();

  const creditSales = useMemo(() => sales.filter((s) => s.isCreditSale), [sales]);
  const regularSales = useMemo(() => sales.filter((s) => !s.isCreditSale), [sales]);
  const groupedCreditSales = useMemo(() => groupSales(creditSales), [creditSales]);

  const { currentUser } = useAuth();
  const isOwner = currentUser?.role === "owner";
  const isCashier = currentUser?.role === "posCashier";
  const canManagePayments = isCashier || isOwner;
  const canEditSales = isCashier || isOwner;
  const canDeleteSales = isOwner;

  const getPaymentInfo = (sale) => {
    let bulkTotal;
    let paymentHistory = Array.isArray(sale.paymentHistory) ? sale.paymentHistory : [];

    if (sale.isBulkGroup) {
      paymentHistory = getBulkPaymentHistory(sale.items);
      bulkTotal = sale.items.reduce((sum, item) => sum + (Number(item.total) || 0), 0);
    }

    const total = Number(bulkTotal || sale.total || 0);
    const historyPaid = getPaymentHistoryTotal(paymentHistory);

    return {
      total,
      paid: historyPaid,
      historyPaid,
      balance: Math.max(0, total - historyPaid),
      paymentHistory,
    };
  };

  const handleAddPayment = async (
    sale,
    amount,
    method = "Cash",
    note = "",
    skipConfirm = false
  ) => {
    if (!canManagePayments) {
      alert("Only cashiers and owners can record payments.");
      return false;
    }
    if (isMarking) return false;
    const paymentAmount = Number(amount);

    if (!Number.isFinite(paymentAmount) || paymentAmount <= 0) {
      alert("Please enter a valid payment amount.");
      return false;
    }

    const paymentInfo = getPaymentInfo(sale);

    if (paymentAmount > paymentInfo.balance) {
      alert(
        `Payment cannot exceed the outstanding balance of KES ${paymentInfo.balance.toLocaleString()}.`
      );
      return false;
    }

    if (
      !skipConfirm &&
      !window.confirm(`Confirm adding a payment of KES ${paymentAmount.toLocaleString()}?`)
    ) {
      return false;
    }

    setIsMarking(true);
    const now = new Date().toISOString();

    const paymentEntry = {
      amount: paymentAmount,
      date: now,
      recordedBy: "staff",
      method,
      note: note || "Additional payment",
    };

    try {
      if (sale.isBulkGroup) {
        const existingHistory = getBulkPaymentHistory(sale.items);
        const newHistory = [...existingHistory, paymentEntry];
        const newHistoryPaid = getPaymentHistoryTotal(newHistory);
        const isPaid = newHistoryPaid >= paymentInfo.total;

        for (const item of sale.items) {
          const itemDoc = {
            ...item,
            paymentHistory: newHistory,
            isCreditPaid: isPaid,
            updatedAt: now,
          };
          await db.put(itemDoc);
          //  await queueSyncDoc(db, itemDoc);
        }
      } else {
        const existingHistory = Array.isArray(sale.paymentHistory)
          ? sale.paymentHistory
          : [];
        const newHistory = [...existingHistory, paymentEntry];
        const newHistoryPaid = newHistory.reduce((sum, p) => sum + Number(p.amount || 0), 0);
        const isPaid = newHistoryPaid >= paymentInfo.total;

        const itemSaleDoc = {
          ...sale,
          paymentHistory: newHistory,
          isCreditPaid: isPaid,
          updatedAt: now,
        };
        await db.put(itemSaleDoc);
        //await queueSyncDoc(db, itemSaleDoc);
      }

      await handleLoadSales();
      return true;
    } catch (error) {
      console.error("Failed to record payment:", error);
      alert("Failed to record payment.");
      return false;
    } finally {
      setIsMarking(false);
    }
  };

  const handleEditPayment = async (sale, index) => {
    if (!canManagePayments) {
      alert("Only cashiers and owners can edit payments.");
      return false;
    }
    if (isMarking) return false;

    const paymentInfo = getPaymentInfo(sale);
    const history = [...paymentInfo.paymentHistory];
    const existing = history[index];
    if (!existing) return false;

    const input = window.prompt(
      "Enter the corrected payment amount:",
      String(Number(existing.amount || 0))
    );
    if (input === null) return false;

    const amount = Number(input);
    if (!Number.isFinite(amount) || amount <= 0) {
      alert("Please enter a valid payment amount.");
      return false;
    }

    const otherPaid = history.reduce(
      (sum, item, itemIndex) =>
        sum + (itemIndex === index ? 0 : Number(item.amount || 0)),
      0
    );
    if (otherPaid + amount > paymentInfo.total) {
      alert("Payment total cannot exceed the sale total.");
      return false;
    }

    setIsMarking(true);
    const now = new Date().toISOString();
    history[index] = { ...existing, amount, updatedAt: now };
    const isPaid = getPaymentHistoryTotal(history) >= paymentInfo.total;

    try {
      if (sale.isBulkGroup) {
        for (const item of sale.items) {
          await db.put({
            ...item,
            paymentHistory: history,
            isCreditPaid: isPaid,
            updatedAt: now,
          });
        }
      } else {
        await db.put({
          ...sale,
          paymentHistory: history,
          isCreditPaid: isPaid,
          updatedAt: now,
        });
      }
      await handleLoadSales();
      return true;
    } catch (error) {
      console.error("Failed to edit payment:", error);
      alert("Failed to edit payment.");
      return false;
    } finally {
      setIsMarking(false);
    }
  };

  const handleDeletePayment = async (sale, index) => {
    if (!canManagePayments) {
      alert("Only cashiers and owners can delete payments.");
      return false;
    }
    if (isMarking) return false;

    const paymentInfo = getPaymentInfo(sale);
    const history = [...paymentInfo.paymentHistory];
    if (!history[index]) return false;
    if (!window.confirm("Delete this recorded payment?")) return false;

    setIsMarking(true);
    const now = new Date().toISOString();
    history.splice(index, 1);
    const isPaid =
      history.length > 0 &&
      getPaymentHistoryTotal(history) >= paymentInfo.total;

    try {
      if (sale.isBulkGroup) {
        for (const item of sale.items) {
          await db.put({
            ...item,
            paymentHistory: history,
            isCreditPaid: isPaid,
            updatedAt: now,
          });
        }
      } else {
        await db.put({
          ...sale,
          paymentHistory: history,
          isCreditPaid: isPaid,
          updatedAt: now,
        });
      }
      await handleLoadSales();
      return true;
    } catch (error) {
      console.error("Failed to delete payment:", error);
      alert("Failed to delete payment.");
      return false;
    } finally {
      setIsMarking(false);
    }
  };

  // ---------- M-PESA prompt ----------
  const openMpesaPrompt = (entry, payment) => {
    if (!canManagePayments) return;
    const first = entry.isBulkGroup ? entry.items[0] : entry;
    recordedRef.current = false;
    setRecordError("");
    resetStk();
    setMpesaPrompt({
      entry,
      customerName: first?.customerName || first?.tableName || "Customer",
      amount: payment.balance,
    });
  };

  const closeMpesaPrompt = () => {
    resetStk();
    setMpesaPrompt(null);
  };

  const handleMpesaPrompt = () => {
    if (!canManagePayments) {
      alert("Only cashiers and owners can send payment prompts.");
      return;
    }
    if (!mpesaPrompt) return;
    recordedRef.current = false;
    setRecordError("");
    startStk({
      phone: mpesaPromptPhone,
      amount: mpesaPrompt.amount,
      reference: `SALE-${Date.now()}`,
    });
  };

  // When the payment is confirmed, record it on the sale (once)
  useEffect(() => {
    if (mpesaStatus !== "success" || !mpesaPrompt || recordedRef.current) return;
    recordedRef.current = true;

    (async () => {
      const saved = await handleAddPayment(
        mpesaPrompt.entry,
        mpesaPrompt.amount,
        "M-Pesa Till",
        mpesaReceipt ? `M-PESA ${mpesaReceipt}` : "M-PESA prompt",
        true
      );
      if (saved) {
        setTimeout(closeMpesaPrompt, 1500);
      } else {
        setRecordError("Payment received but could not be saved. Add it manually.");
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mpesaStatus]);

  const mpesaStatusText =
    mpesaStatus === "failed"
      ? mpesaMessage || "Payment failed."
      : mpesaStatus === "success"
        ? `Payment received${mpesaReceipt ? ` (${mpesaReceipt})` : ""}${recordError ? "" : " - recorded"
        }`
        : STATUS_LABELS[mpesaStatus];

  const statusStyle =
    mpesaStatus === "success"
      ? "bg-green-50 text-green-800"
      : mpesaStatus === "failed"
        ? "bg-rose-50 text-rose-800"
        : mpesaStatus === "pending" || mpesaStatus === "sending"
          ? "bg-amber-50 text-amber-800"
          : "bg-gray-50 text-gray-700";

  const stkBusy = mpesaStatus === "sending" || mpesaStatus === "pending";

  return (
    <div className="flex flex-col gap-2 mt-1">
      <div className="space-y-2 mb-4">
        {sales.length === 0 && <div className="text-sm text-gray-600">No sales.</div>}
        {groupedCreditSales.map((entry, idx) => {
          if (entry.isBulkGroup) {
            const bulkTotal = entry.items.reduce(
              (sum, item) => sum + (Number(item.total) || 0),
              0
            );
            const payment = getPaymentInfo(entry);
            const isPaid = payment.balance <= 0;
            return (
              <details
                key={`credit-bulk-${entry.bulkSaleId}`}
                className={`overflow-hidden rounded-xl border shadow-sm ${isPaid ? "border-green-200 bg-white" : "border-rose-200 bg-white"
                  }`}
              >
                <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 hover:bg-gray-50">
                  <div className="min-w-0">
                    <div className="truncate font-semibold text-gray-800">
                      Table {entry.items[0]?.tableName || entry.items[0]?.customerName || ""}{" "}
                      {"served by"} {entry.items[0]?.username} {timef(entry.timestamp)}
                      {isPaid && (
                        <span className="ml-2 rounded-full bg-green-100 px-2 py-0.5 text-xs font-bold text-green-700">
                          PAID
                        </span>
                      )}
                    </div>
                    <div className="mt-0.5 text-xs text-gray-500">
                      {entry.items.length} {entry.items.length === 1 ? "item" : "items"}
                      <span className="mx-1.5">·</span>
                      Total KES {formatWhole(bulkTotal)}
                      <span className="mx-1.5">·</span>
                      Time: {timef(entry.timestamp)}
                    </div>
                    <div className="mt-0.5 break-all font-mono text-[10px] text-slate-400">
                      {entry.bulkSaleId}
                    </div>
                  </div>
                  <div className="flex flex-shrink-0 items-center gap-2">
                    {canReprintBulkReceipt && currentUser?.role === "owner" && (
                      <button
                        type="button"
                        disabled={isMarking}
                        onClick={(event) => {
                          event.preventDefault();
                          event.stopPropagation();
                          onReprintBulkReceipt?.(entry);
                        }}
                        className="rounded-sm bg-blue-100 px-2.5 py-1 text-xs font-semibold text-blue-700 hover:bg-blue-200 disabled:opacity-50"
                      >
                        Print
                      </button>
                    )}
                    {canManagePayments && payment.balance > 0 && (
                      <button
                        type="button"
                        disabled={isMarking}
                        onClick={(event) => {
                          event.preventDefault();
                          event.stopPropagation();
                          openMpesaPrompt(entry, payment);
                        }}
                        className="rounded-sm px-2.5 py-1 text-xs font-semibold bg-green-100 text-green-700"
                      >
                        Prompt
                      </button>
                    )}
                    {canManagePayments && !isPaid && (
                      <div
                        className="flex items-center gap-1"
                        onClick={(event) => event.stopPropagation()}
                      >
                        <select
                          aria-label="Payment method for marking paid"
                          id={`mark-paid-method-${entry.bulkSaleId}`}
                          defaultValue="Cash"
                          onChange={(event) => event.stopPropagation()}
                          className="rounded border bg-white px-1.5 py-1 text-xs"
                        >
                          <option value="Cash">Cash</option>
                          <option value="KCB Paybill">KCB Paybill</option>
                          <option value="Equity Paybill">Equity Paybill</option>
                          <option value="M-Pesa Till">M-Pesa Till</option>
                          <option value="M-Pesa Agent">M-Pesa Agent</option>
                          <option value="Card">Card</option>
                          <option value="Complimentary">Complimentary</option>
                          <option value="Bank Transfer">Bank transfer</option>
                        </select>
                        <button
                          type="button"
                          onClick={(event) => {
                            event.preventDefault();
                            event.stopPropagation();
                            const method =
                              document.getElementById(
                                `mark-paid-method-${entry.bulkSaleId}`
                              )?.value || "Cash";
                            handleAddPayment(entry, payment.balance, method, "Marked paid");
                          }}
                          className="rounded-lg bg-green-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-green-700"
                        >
                          {isMarking ? "Saving..." : "Mark paid"}
                        </button>
                      </div>
                    )}
                    <span aria-hidden="true" className="text-gray-400">
                      ⌄
                    </span>
                  </div>
                </summary>
                <div className="border-t border-gray-100 px-4 pb-3 pt-2">
                  {entry.items.map((s, i) => (
                    <div
                      key={s._id || i}
                      className="flex flex-wrap items-center justify-between gap-3 py-1 text-sm text-gray-700"
                    >
                      <span>
                        {s.quantity} {s.name}
                      </span>
                      <div className="flex items-center gap-3">
                        <span className="whitespace-nowrap">KES {formatWhole(s.total)}</span>
                        {canEditSales && (
                          <button
                            type="button"
                            onClick={() => handleEditSale?.(s)}
                            className="text-green-700 hover:underline"
                          >
                            Edit
                          </button>
                        )}
                        {canDeleteSales && (
                          <>
                            <button
                              type="button"
                              onClick={() => handleDeleteSale?.(s)}
                              className="text-red-700 hover:underline"
                            >
                              Delete
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteSaleWithStockRestore?.(s)}
                              className="text-sm text-blue-700 hover:underline"
                            >
                              Delete & restock
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  ))}

                  {/* Payment History Breakdown */}
                  <div className="border-t mt-2 pt-2 pb-2">
                    <div className="space-y-1">
                      {payment.paymentHistory.map((hEntry, index) => (
                        <div
                          key={`${entry.bulkSaleId}-payment-${index}`}
                          className="text-xs flex items-center justify-between gap-2"
                        >
                          <span>
                            {hEntry.note || "Additional Payment"} at {timef(hEntry.date)} {new Date(hEntry.date).toLocaleDateString()}{" "}
                            {hEntry.method ? `(${hEntry.method})` : ""}
                          </span>
                          <span className="font-semibold text-green-600">
                            KES {Number(hEntry.amount || 0).toLocaleString()}
                          </span>
                        </div>
                      ))}
                      {!payment.paymentHistory.length && (
                        <p className="text-xs text-gray-500">No payments recorded.</p>
                      )}
                    </div>

                    {canManagePayments && payment.balance > 0 && (
                      <div className="border-t py-1 mt-2 pt-2">
                        <div className="flex justify-center gap-2">
                          <input
                            type="number"
                            min="1"
                            max={payment.balance}
                            placeholder={`Add payment (max KES ${payment.balance})`}
                            className="border rounded p-1 flex-1 text-sm"
                            id={`payment-${entry.bulkSaleId}`}
                          />
                          <select
                            aria-label="Payment method"
                            id={`payment-method-${entry.bulkSaleId}`}
                            defaultValue="Cash"
                            className="border rounded p-1 text-sm"
                          >
                            <option value="Cash">Cash</option>
                            <option value="KCB Paybill">KCB Paybill</option>
                            <option value="Equity Paybill">Equity Paybill</option>
                            <option value="M-Pesa Till">M-Pesa Till</option>
                            <option value="M-Pesa Agent">M-Pesa Agent</option>
                            <option value="Card">Card</option>
                            <option value="Bank Transfer">Bank transfer</option>
                            <option value="Complimentary">Complimentary</option>
                          </select>
                          <button
                            type="button"
                            disabled={isMarking}
                            onClick={async () => {
                              const input = document.getElementById(
                                `payment-${entry.bulkSaleId}`
                              );
                              const amount = Number(input?.value || 0);
                              const method =
                                document.getElementById(
                                  `payment-method-${entry.bulkSaleId}`
                                )?.value || "Cash";
                              const saved = await handleAddPayment(
                                entry,
                                amount,
                                method,
                                "Additional payment"
                              );
                              if (saved && input) input.value = "";
                            }}
                            className="bg-green-600 hover:bg-green-700 disabled:cursor-not-allowed disabled:opacity-50 text-white px-3 py-1 rounded font-semibold text-xs whitespace-nowrap"
                          >
                            {isMarking ? "Saving..." : "Add"}
                          </button>
                        </div>
                      </div>
                    )}

                    <div className="flex justify-between gap-3 mt-2 pt-2 border-t text-sm">
                      <div>
                        <div className="text-xs text-gray-500">Total</div>
                        <div className="font-semibold">KES {payment.total}</div>
                      </div>

                      <div>
                        <div className="text-xs text-gray-500">Paid</div>
                        <div className="font-semibold text-green-600">KES {payment.paid}</div>
                      </div>

                      <div>
                        <div className="text-xs text-gray-500">Balance</div>
                        <div
                          className={`font-semibold ${payment.balance > 0 ? "text-red-600" : "text-green-600"
                            }`}
                        >
                          KES {payment.balance}
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </details>
            );
          }

          const sale = entry;
          const payment = getPaymentInfo(sale);
          return (
            <div
              key={`credit-${idx}`}
              className={`max-w-xl rounded-xl border px-4 py-3 shadow-sm ${payment.balance <= 0 ? "border-green-200 bg-white" : "border-rose-200 bg-white"
                }`}
            >
              <div className="col-span-3">
                {(sale.tableName || sale.customerName) && (
                  <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-gray-500">
                    {sale.tableName ? `Table: ${sale.tableName}` : `Customer: ${sale.customerName}`}
                  </div>
                )}
                <div className="flex items-center justify-between gap-2">
                  <div className="font-semibold text-gray-800">
                    {sale.quantity} × {sale.name}
                  </div>
                  {canManagePayments && payment.balance > 0 && (
                    <button
                      type="button"
                      disabled={isMarking}
                      onClick={() => openMpesaPrompt(sale, payment)}
                      className="rounded-sm px-2.5 py-1 text-xs font-semibold bg-green-100 text-green-700"
                    >
                      Prompt
                    </button>
                  )}
                </div>

                {/* Payment Breakdown */}
                <div className="border-t mt-2 pt-2">
                  <div className="flex justify-between gap-3 text-sm">
                    <div>
                      <div className="text-xs text-gray-500">Total</div>
                      <div className="font-semibold">KES {payment.total}</div>
                    </div>

                    <div>
                      <div className="text-xs text-gray-500">Paid</div>
                      <div className="font-semibold text-green-600">KES {payment.paid}</div>
                    </div>

                    <div>
                      <div className="text-xs text-gray-500">Balance</div>
                      <div
                        className={`font-semibold ${payment.balance > 0 ? "text-red-600" : "text-green-600"
                          }`}
                      >
                        KES {payment.balance}
                      </div>
                    </div>
                  </div>

                  <div className="mt-2 border-t pt-2">
                    <div className="text-sm font-semibold mb-1">Payment History</div>
                    <div className="space-y-1">
                      {payment.paymentHistory.map((hEntry, index) => (
                        <div
                          key={`${sale._id}-payment-${index}`}
                          className="text-xs flex items-center justify-between gap-2"
                        >
                          <span>
                            {hEntry.note || "Additional Payment"} on {new Date(hEntry.date).toLocaleDateTimeString()}{" "}:
                            {hEntry.method ? `(${hEntry.method})` : ""}
                          </span>
                          <span className="flex items-center gap-2">
                            <span className="font-semibold text-green-600">
                              KES {Number(hEntry.amount || 0).toLocaleString()}
                            </span>
                            {canManagePayments && (
                              <>
                                <button
                                  type="button"
                                  disabled={isMarking}
                                  onClick={() => handleEditPayment(sale, index)}
                                  className="text-blue-700 hover:underline"
                                >
                                  Edit
                                </button>
                                <button
                                  type="button"
                                  disabled={isMarking}
                                  onClick={() => handleDeletePayment(sale, index)}
                                  className="text-red-700 hover:underline"
                                >
                                  Delete
                                </button>
                              </>
                            )}
                          </span>
                        </div>
                      ))}
                      {!payment.paymentHistory.length && (
                        <p className="text-xs text-gray-500">No payments recorded.</p>
                      )}
                    </div>
                  </div>

                  {canManagePayments && payment.balance > 0 && (
                    <div className="my-2 border-t pt-2">
                      <div className="mb-2 flex justify-end">
                        <select
                          aria-label="Payment method for marking paid"
                          id={`mark-paid-method-${sale._id}`}
                          defaultValue="Cash"
                          className="mr-2 rounded border bg-white px-2 py-1 text-xs"
                        >
                          <option value="Cash">Cash</option>
                          <option value="M-Pesa Till">M-Pesa Till</option>
                          <option value="M-Pesa Agent">M-Pesa Agent</option>
                          <option value="KCB Paybill">KCB Paybill</option>
                          <option value="Equity Paybill">Equity Paybill</option>
                          <option value="Card">Bank Card</option>
                          <option value="Bank Transfer">Bank transfer</option>
                          <option value="Complimentary">Complimentary</option>
                        </select>
                        <button
                          type="button"
                          disabled={isMarking}
                          onClick={() => {
                            const method =
                              document.getElementById(`mark-paid-method-${sale._id}`)?.value ||
                              "Cash";
                            handleAddPayment(sale, payment.balance, method, "Marked paid");
                          }}
                          className="rounded-lg bg-green-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-green-700 disabled:opacity-50"
                        >
                          {isMarking ? "Saving..." : "Mark paid"}
                        </button>
                      </div>
                      <div className="flex justify-center gap-2">
                        <input
                          type="number"
                          min="1"
                          max={payment.balance}
                          placeholder={`Add payment (max KES ${payment.balance})`}
                          className="border rounded p-1 flex-1 text-sm"
                          id={`payment-${sale._id}`}
                        />
                        <select
                          aria-label="Payment method"
                          id={`payment-method-${sale._id}`}
                          defaultValue="Cash"
                          className="border rounded p-1 text-sm"
                        >
                          <option value="Cash">Cash</option>
                          <option value="M-Pesa Till">M-Pesa Till</option>
                          <option value="M-Pesa Agent">M-Pesa Agent</option>
                          <option value="KCB Paybill">KCB Paybill</option>
                          <option value="Equity Paybill">Equity Paybill</option>
                          <option value="Card">Bank Card</option>
                          <option value="Bank Transfer">Bank transfer</option>
                          <option value="Complimentary">Complimentary</option>
                        </select>
                        <button
                          type="button"
                          disabled={isMarking}
                          onClick={async () => {
                            const input = document.getElementById(`payment-${sale._id}`);
                            const amount = Number(input?.value || 0);
                            const method =
                              document.getElementById(`payment-method-${sale._id}`)?.value ||
                              "Cash";
                            const saved = await handleAddPayment(
                              sale,
                              amount,
                              method,
                              "Additional payment"
                            );
                            if (saved && input) input.value = "";
                          }}
                          className="bg-green-600 hover:bg-green-700 disabled:cursor-not-allowed disabled:opacity-50 h-8 text-white px-3 py-1 rounded text-xs font-semibold whitespace-nowrap"
                        >
                          {isMarking ? "Saving..." : "Add"}
                        </button>
                      </div>
                    </div>
                  )}

                  <div className="text-xs text-gray-500 my-2">
                    Payment status:{" "}
                    <span className="font-medium">
                      {payment.balance <= 0 ? (
                        <span className="rounded-full bg-green-100 px-2 py-0.5 text-xs font-bold text-green-700">
                          PAID
                        </span>
                      ) : payment.paid > 0 ? (
                        <span className="rounded-full bg-rose-100 px-2 py-0.5 text-xs font-bold text-rose-800">
                          PENDING
                        </span>
                      ) : (
                        <span className="rounded-full bg-gray-100 px-2 py-0.5 text-xs font-bold text-gray-600">
                          UNPAID
                        </span>
                      )}
                    </span>
                  </div>
                </div>
                <hr />
                <div className="mt-1 flex gap-2">
                  {canEditSales && (
                    <button
                      onClick={() => handleEditSale?.(sale)}
                      className="text-green-700 text-sm"
                    >
                      Edit
                    </button>
                  )}
                  {canDeleteSales && (
                    <>
                      <button
                        type="button"
                        onClick={() => handleDeleteSale?.(sale)}
                        className="text-red-700 text-sm hover:underline"
                      >
                        Delete
                      </button>
                      <button
                        onClick={() => handleDeleteSaleWithStockRestore?.(sale)}
                        className="text-blue-600 text-sm"
                      >
                        Delete & Update Stock
                      </button>
                    </>
                  )}
                </div>
              </div>
            </div>
          );
        })}
        {regularSales.length > 0 && (
          <section className="space-y-2 border-t border-gray-200 pt-4">
            <h3 className="text-sm font-semibold text-gray-700">Other sales</h3>
            {regularSales.map((sale) => (
              <article
                key={sale._id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-gray-200 bg-white px-4 py-3"
              >
                <div>
                  <div className="font-semibold text-gray-800">
                    {sale.quantity} × {sale.name}
                  </div>
                  <div className="text-xs text-gray-500">
                    {sale.customerName || sale.tableName || sale.username || ""}
                    {sale.timestamp &&
                      ` · ${new Date(sale.timestamp).toLocaleString("en-KE", {
                        timeZone: "Africa/Nairobi",
                      })}`}
                  </div>
                  <div className="text-sm font-medium text-gray-700">
                    KES {formatWhole(sale.total)}
                  </div>
                </div>
                <div className="flex gap-3">
                  {canEditSales && (
                    <button
                      type="button"
                      onClick={() => handleEditSale?.(sale)}
                      className="text-sm text-green-700 hover:underline"
                    >
                      Edit
                    </button>
                  )}
                  {canDeleteSales && (
                    <>
                      <button
                        type="button"
                        onClick={() => handleDeleteSale?.(sale)}
                        className="text-sm text-red-700 hover:underline"
                      >
                        Delete
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteSaleWithStockRestore?.(sale)}
                        className="text-sm text-blue-700 hover:underline"
                      >
                        Delete & restock
                      </button>
                    </>
                  )}
                </div>
              </article>
            ))}
          </section>
        )}
      </div>

      {mpesaPrompt && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          onClick={() => {
            if (mpesaStatus !== "sending") closeMpesaPrompt();
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="mpesa-prompt-title"
            className="w-full max-w-sm rounded-xl bg-white p-5 shadow-xl"
            onClick={(event) => event.stopPropagation()}
          >
            <div className={`mb-4 rounded-lg px-3 py-2 text-sm font-semibold ${statusStyle}`}>
              Status: {recordError || mpesaStatusText}
            </div>
            <h2 id="mpesa-prompt-title" className="text-lg font-semibold text-gray-800">
              M-Pesa prompt
            </h2>
            <p className="mt-1 text-sm text-gray-500">Customer: {mpesaPrompt.customerName}</p>
            <label
              htmlFor="mpesa-prompt-phone"
              className="mt-4 block text-sm font-medium text-gray-700"
            >
              Phone number
            </label>
            <input
              id="mpesa-prompt-phone"
              type="tel"
              placeholder="07XX XXX XXX"
              value={mpesaPromptPhone}
              disabled={stkBusy || mpesaStatus === "success"}
              onChange={(event) => setMpesaPromptPhone(event.target.value)}
              className="mt-1 w-full rounded-lg border px-3 py-2 text-sm disabled:bg-gray-100"
            />
            <div className="mt-4 flex items-center justify-between rounded-lg bg-gray-50 px-3 py-2">
              <span className="text-sm text-gray-600">Bill amount</span>
              <span className="font-semibold text-gray-800">
                KES {formatWhole(mpesaPrompt.amount)}
              </span>
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={closeMpesaPrompt}
                disabled={mpesaStatus === "sending"}
                className="rounded-lg border px-3 py-2 text-sm text-gray-700 disabled:opacity-50"
              >
                {mpesaStatus === "success" ? "Close" : "Cancel"}
              </button>
              {(mpesaStatus === "pending" || mpesaStatus === "timeout") && (
                <button
                  type="button"
                  onClick={refreshStk}
                  disabled={mpesaRefreshing}
                  className="rounded-lg border border-amber-300 px-3 py-2 text-sm text-amber-800 disabled:opacity-50"
                >
                  {mpesaRefreshing ? "Checking..." : "Check status"}
                </button>
              )}
              {mpesaStatus !== "success" && (
                <button
                  type="button"
                  onClick={handleMpesaPrompt}
                  disabled={stkBusy || !mpesaPromptPhone.trim()}
                  className="rounded-lg bg-green-600 px-3 py-2 text-sm font-semibold text-white hover:bg-green-700 disabled:bg-slate-300 disabled:cursor-not-allowed"
                >
                  {mpesaStatus === "sending"
                    ? "Sending..."
                    : mpesaStatus === "failed" || mpesaStatus === "timeout"
                      ? "Retry"
                      : "Send prompt"}
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

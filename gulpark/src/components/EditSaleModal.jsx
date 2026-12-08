import React from "react";
import { useAuth } from "../context/AuthContext";
import { formatWhole } from "../utils/format";

function getDateInputValue(value) {
  const date = new Date(value || "");
  if (Number.isNaN(date.getTime())) return "";
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function getPaymentTimestamp(value) {
  if (!value) return "";
  const date = new Date(`${value}T12:00:00`);
  return Number.isNaN(date.getTime()) ? "" : date.toISOString();
}

export default function EditSaleModal({ editingSale, handleEditChange, handleSaveEdit, handleCancelEdit }) {
  const { canViewProfit } = useAuth();
  if (!editingSale) return null;
  const paymentHistory = Array.isArray(editingSale.paymentHistory)
    ? editingSale.paymentHistory
    : [];
  const updatePayment = (index, field, value) => {
    const updatedHistory = paymentHistory.map((payment, paymentIndex) =>
      paymentIndex === index
        ? { ...payment, [field]: value }
        : payment
    );
    handleEditChange("paymentHistory", updatedHistory);
  };
  const addPayment = () => {
    handleEditChange("paymentHistory", [
      ...paymentHistory,
      {
        amount: 0,
        date: new Date().toISOString(),
        method: "cash",
        note: "",
        recordedBy: "staff",
      },
    ]);
  };
  const removePayment = (index) => {
    handleEditChange(
      "paymentHistory",
      paymentHistory.filter((_, paymentIndex) => paymentIndex !== index)
    );
  };

  return (
    <div className="fixed inset-0 bg-black bg-opacity-40 flex items-center justify-center z-50">
      <div className="bg-white p-4 rounded w-full max-w-lg max-h-[90vh] overflow-y-auto">
        <h2 className="text-lg font-semibold mb-3">Edit Sale</h2>

        <div className="space-y-2">
          <label>
            <span className="font-bold">{editingSale.name}</span>
          </label>
          <div className="rounded border bg-slate-50 p-3">
            <div className="flex items-center justify-between gap-2">
              <div className="text-sm font-medium">Payment history</div>
              <button
                type="button"
                onClick={addPayment}
                className="rounded border border-green-300 px-2 py-1 text-xs font-medium text-green-700 hover:bg-green-50"
              >
                Add payment
              </button>
            </div>
            {paymentHistory.length ? (
              <ul className="mt-2 space-y-2">
                {paymentHistory.map((payment, index) => (
                  <li key={index} className="grid grid-cols-2 gap-2 rounded border bg-white p-2">
                    <label className="text-xs">
                      Amount
                      <input
                        type="number"
                        min="0.01"
                        step="0.01"
                        value={payment.amount ?? ""}
                        onChange={(event) => updatePayment(index, "amount", Number(event.target.value))}
                        className="mt-1 w-full rounded border px-2 py-1 text-sm"
                      />
                    </label>
                    <label className="text-xs">
                      Date
                      <input
                        type="date"
                        disabled
                        value={getDateInputValue(payment.date)}
                        onChange={(event) => updatePayment(
                          index,
                          "date",
                          getPaymentTimestamp(event.target.value)
                        )}
                        className="mt-1 w-full rounded border px-2 py-1 text-sm"
                      />
                    </label>
                    <label className="text-xs">
                      Method
                      <input
                        type="text"
                        value={payment.method || ""}
                        onChange={(event) => updatePayment(index, "method", event.target.value)}
                        className="mt-1 w-full rounded border px-2 py-1 text-sm"
                      />
                    </label>
                    <label className="text-xs">
                      Note
                      <input
                        type="text"
                        value={payment.note || ""}
                        onChange={(event) => updatePayment(index, "note", event.target.value)}
                        className="mt-1 w-full rounded border px-2 py-1 text-sm"
                      />
                    </label>
                    <button
                      type="button"
                      onClick={() => removePayment(index)}
                      className="col-span-2 justify-self-end text-xs font-medium text-red-700 hover:underline"
                    >
                      Remove payment
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-1 text-xs text-gray-500">No payments recorded.</p>
            )}
            <p className="mt-2 text-xs text-gray-600">
              Paid: KES {formatWhole(paymentHistory.reduce(
                (sum, payment) => sum + (Number(payment.amount) || 0),
                0
              ))}
            </p>
          </div>

          <div className="flex justify-end gap-2 mt-3">
            <button onClick={handleCancelEdit} className="px-3 py-1 rounded bg-gray-200">Cancel</button>
            <button onClick={handleSaveEdit} className="px-3 py-1 rounded bg-blue-600 text-white">Save</button>
          </div>
        </div>
      </div>
    </div>
  );
}

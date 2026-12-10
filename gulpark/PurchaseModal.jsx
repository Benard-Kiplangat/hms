// ───── 1. Paste OUTSIDE your component (near PAYMENT_CHANNELS) ─────
// "paid" / "unpaid" and "Mpesa" / "Bank" keep your existing stored values.
// mode: a string locks Mode to that value; null lets the user choose.
const STATUS_RULES = {
  unpaid:     { label: "Invoiced",      mode: "Credit" },
  paid:       { label: "Cash/PoD",      mode: null },
  production: { label: "Production",    mode: "Stock Record" },
  reverted:   { label: "Reverted Item", mode: "Stock Record" },
  counting:   { label: "Counting",      mode: "Stock Record" },
};

const PAID_MODES = [
  ["Cash", "Cash"],
  ["Virtual", "Virtual"],
  ["Mpesa", "M-Pesa Payment"],
  ["Bank", "Bank Transfer"],
  ["Loan", "Loan"],
  ["Fund Transfer", "Fund Transfer"],
];

const FIELD = "mt-1 w-full rounded-lg border border-slate-300 bg-white p-2 text-sm font-normal text-slate-900 read-only:bg-slate-50 disabled:bg-slate-50";
const LABEL = "block text-xs font-semibold text-slate-600";
const BTN = "rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50";

// ───── 2. Replace your whole {showPurchaseModal && (...)} block with this ─────
{showPurchaseModal && (() => {
  const rule = STATUS_RULES[form.paymentStatus] ?? STATUS_RULES.unpaid;
  const isPaid = form.paymentStatus === "paid";
  const mode = rule.mode ?? form.modeOfPayment;
  const total = (Number(form.quantity) || 0) * (Number(form.unitCost) || 0);
  const product = products.find((p) => p._id === form.productId);
  const units = [...new Set([...PURCHASE_UNITS, ...products.map((p) => p.unit).filter(Boolean)])];

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-slate-900/50 p-3 backdrop-blur-sm" onClick={(e) => { if (e.target === e.currentTarget) setShowPurchaseModal(false); }}>
      <div role="dialog" aria-modal="true" aria-labelledby="purchase-form-title" className="max-h-[94vh] w-full max-w-4xl overflow-y-auto rounded-2xl bg-white p-6 shadow-xl">
        <h2 id="purchase-form-title" className="mb-4 text-lg font-bold text-slate-900">Record purchase</h2>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (batchItems.length > 0) handleSaveBatch();
            else handleSave();
          }}
          className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3"
        >
          <label className={LABEL}>Date
            <input type="date" required readOnly={!!form.purchaseDate} value={form.purchaseDate} onChange={(e) => handleChange("purchaseDate", e.target.value)} className={FIELD} />
          </label>

          <label className={LABEL}>Item
            <input required value={form.item} onChange={(e) => handleChange("item", e.target.value)} list="purchase-item-suggestions" autoComplete="off" placeholder="Search or enter item" className={FIELD} />
          </label>

          <label className={LABEL}>Supplier
            <input required value={form.supplierName} onChange={(e) => handleChange("supplierName", e.target.value)} list="purchase-supplier-suggestions" autoComplete="off" placeholder="Select Supplier" className={FIELD} />
          </label>

          <button type="button" onClick={() => setShowSupplierModal(true)} className={`${BTN} self-end`}>Create supplier</button>

          <label className={LABEL}>Quantity
            <input type="number" min="0.000001" step="any" required value={form.quantity} onChange={(e) => handleChange("quantity", e.target.value)} className={FIELD} />
          </label>

          <label className={LABEL}>Unit
            <input required value={form.units} onChange={(e) => handleChange("units", e.target.value)} list="purchase-unit-suggestions" autoComplete="off" readOnly={form.entryType === "stock" && !!product?.unit} placeholder="Select Unit" className={FIELD} />
          </label>

          <label className={LABEL}>Unit cost
            <input type="number" min="0" step="any" required inputMode="none" aria-haspopup="dialog" value={form.unitCost} onClick={openUnitCostCalculator} onChange={(e) => handleChange("unitCost", e.target.value)} className={FIELD} />
            <span className="mt-1 block text-[11px] font-normal text-slate-500">Total: Ksh {formatCurrency(total)}</span>
          </label>

          <label className={LABEL}>Status
            <select
              value={form.paymentStatus}
              onChange={(e) => {
                const status = e.target.value;
                setForm((prev) => ({
                  ...prev,
                  paymentStatus: status,
                  modeOfPayment: STATUS_RULES[status].mode ?? "",
                  paymentChannel: "",
                  paymentReference: "",
                  paymentDate: "",
                  paidAmount: "",
                }));
              }}
              className={FIELD}
            >
              {Object.entries(STATUS_RULES).map(([value, { label }]) => (
                <option key={value} value={value}>{label}</option>
              ))}
            </select>
          </label>

          <label className={LABEL}>Mode
            <select required disabled={!!rule.mode} value={mode} onChange={(e) => { handleChange("modeOfPayment", e.target.value); handleChange("paymentChannel", ""); }} className={FIELD}>
              {rule.mode ? (
                <option value={rule.mode}>{rule.mode}</option>
              ) : (
                <>
                  <option value="">Choose payment method</option>
                  {PAID_MODES.map(([value, label]) => (
                    <option key={value} value={value}>{label}</option>
                  ))}
                </>
              )}
            </select>
          </label>

          {isPaid && PAYMENT_CHANNELS[mode] && (
            <label className={LABEL}>{mode === "Bank" ? "Bank" : "M-Pesa type"}
              <select required value={form.paymentChannel} onChange={(e) => handleChange("paymentChannel", e.target.value)} className={FIELD}>
                <option value="">Choose type</option>
                {PAYMENT_CHANNELS[mode].map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
            </label>
          )}

          <label className={LABEL}>Location
            <select value={form.location} onChange={(e) => handleChange("location", e.target.value)} className={FIELD}>
              <option value="">Select location</option>
              {PURCHASE_LOCATIONS.map((l) => (
                <option key={l} value={l}>{l}</option>
              ))}
            </select>
          </label>

          <label className={LABEL}>Receipt / invoice
            <input readOnly value={form.invoiceNumber ?? ""} placeholder="Invoice number assigned on save" className={FIELD} />
          </label>

          <label className={LABEL}>Payment date
            <input type="date" readOnly={!isPaid} value={isPaid ? form.paymentDate || form.purchaseDate : ""} onChange={(e) => handleChange("paymentDate", e.target.value)} className={FIELD} />
          </label>

          <label className={LABEL}>Paid amount
            <input type="number" min="0" step="any" readOnly={!isPaid} value={isPaid ? form.paidAmount ?? "" : ""} placeholder={isPaid ? `${total} (full)` : ""} onChange={(e) => handleChange("paidAmount", e.target.value)} className={FIELD} />
          </label>

          <label className={LABEL}>Remarks
            <input value={form.notes} onChange={(e) => handleChange("notes", e.target.value)} className={FIELD} />
          </label>

          {/* Your existing fields that the reference form doesn't have */}
          <details className="col-span-full rounded-lg border border-slate-200 p-3">
            <summary className="cursor-pointer text-xs font-semibold text-slate-600">More details</summary>
            <div className="mt-3 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <label className={LABEL}>Record type
                <select value={form.entryType} onChange={(e) => handleChange("entryType", e.target.value)} className={FIELD}>
                  <option value="stock">Inventory purchase (adds stock)</option>
                  <option value="expense">General expense (no stock)</option>
                </select>
              </label>
              <label className={LABEL}>Category
                <select value={form.category} onChange={(e) => handleChange("category", e.target.value)} className={FIELD}>
                  {CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
                </select>
              </label>
              <label className={LABEL}>Department / source
                <select value={form.source} onChange={(e) => handleChange("source", e.target.value)} className={FIELD}>
                  <option value="">Unassigned / General</option>
                  {(form.entryType === "stock" && form.productId ? getProductSources(product) : departmentOptions).map((s) => (
                    <option key={s} value={s}>{s === "others" ? "Others" : s}</option>
                  ))}
                </select>
              </label>
              {form.category === "Wages & Salaries" && (
                <label className={LABEL}>Employee / payee *
                  <input required value={form.payee} onChange={(e) => handleChange("payee", e.target.value)} className={FIELD} />
                </label>
              )}
              {isPaid && (
                <label className={LABEL}>Payment reference
                  <input value={form.paymentReference ?? ""} onChange={(e) => handleChange("paymentReference", e.target.value)} placeholder={mode === "Mpesa" ? "M-Pesa code" : "Reference"} className={FIELD} />
                </label>
              )}
            </div>
          </details>

          <datalist id="purchase-item-suggestions">
            {purchaseItemSuggestions.map((n) => <option key={n} value={n} />)}
          </datalist>
          <datalist id="purchase-supplier-suggestions">
            {purchaseSupplierSuggestions.map((n) => <option key={n} value={n} />)}
          </datalist>
          <datalist id="purchase-unit-suggestions">
            {units.map((u) => <option key={u} value={u} />)}
          </datalist>

          <footer className="col-span-full space-y-3 border-t border-slate-200 pt-4">
            {batchItems.length > 0 && (
              <ul className="max-h-48 divide-y divide-slate-200 overflow-y-auto text-xs">
                {batchItems.map((it) => (
                  <li key={it._tempId} className="flex justify-between gap-2 py-2">
                    <span>{it.item} ({it.quantity} {it.units})</span>
                    <span className="flex gap-3 font-bold">
                      Ksh {formatCurrency(it.totalCost)}
                      <button type="button" onClick={() => handleRemoveFromBatch(it._tempId)} className="text-red-500" aria-label={`Remove ${it.item}`}>✕</button>
                    </span>
                  </li>
                ))}
              </ul>
            )}
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" onClick={() => setShowPurchaseModal(false)} className={BTN}>Cancel</button>
              <button
                type="button"
                onClick={(e) => {
                  if (!e.currentTarget.form.reportValidity()) return;
                  setIsBulkMode(true);
                  handleAddToBatch();
                }}
                className={BTN}
              >
                Add item to invoice
              </button>
              <button type="submit" formNoValidate={batchItems.length > 0} className="rounded-lg bg-emerald-600 px-5 py-2 text-sm font-semibold text-white hover:bg-emerald-700">
                Save purchase
              </button>
            </div>
          </footer>
        </form>
      </div>
    </div>
  );
})()}

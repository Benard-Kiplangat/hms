import React from "react";

export default function StockFormCard({
  form,
  saving,
  sourceOptions,
  onChange,
  onSubmit,
  onCancel,
}) {

  return (
    <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm space-y-4">
      <h2 className="text-base font-bold text-slate-900 flex items-center justify-between border-b border-slate-100 pb-2">
        <span>{form.id ? "✏️ Edit Product" : "➕ Register Product"}</span>
      </h2>

      <div className="grid grid-cols-2 gap-3">
        <div className="sm:col-span-2 lg:col-span-2">
          <label className="block text-xs font-bold text-slate-700 mb-1">
            Product Name <span className="text-rose-500">*</span>
          </label>
          <input
            name="name"
            placeholder="e.g. Afia 500 ml"
            value={form.name}
            onChange={onChange}
            className="w-full border border-slate-200 rounded-xl p-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
        </div>

        <div>
          <label htmlFor="product-source" className="block text-xs font-bold text-slate-700 mb-1">
            Product Type / Source <span className="text-rose-500">*</span>
          </label>
          <input
            id="product-source"
            name="source"
            type="text"
            list="product-source-options"
            placeholder="Choose or enter a new type"
            value={form.source}
            onChange={onChange}
            className="w-full border border-slate-200 rounded-xl p-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
          <datalist id="product-source-options">
            {sourceOptions.map((source) => (
              <option key={source} value={source} />
            ))}
          </datalist>
        </div>

        <div>
          <label className="block text-xs font-bold text-slate-700 mb-1">
            Unit <span className="text-rose-500">*</span>
          </label>
          <input
            name="unit"
            placeholder="piece"
            value={form.unit}
            onChange={onChange}
            className="w-full border border-slate-200 rounded-xl p-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
        </div>

        <div>
          <label className="block text-xs font-bold text-slate-700 mb-1">
            Cost Price (KES) <span className="text-rose-500">*</span>
          </label>
          <input
            name="costPrice"
            type="number"
            min="0"
            placeholder="e.g. 1500"
            value={form.costPrice}
            onChange={onChange}
            className="w-full border border-slate-200 rounded-xl p-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
        </div>

        <div>
          <label className="block text-xs font-bold text-slate-700 mb-1">
            Selling Price (KES) <span className="text-rose-500">*</span>
          </label>
          <input
            name="sellingPrice"
            type="number"
            min="0"
            placeholder="e.g. 2200"
            value={form.sellingPrice}
            onChange={onChange}
            className="w-full border border-slate-200 rounded-xl p-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
        </div>

        <div>
          <label className="block text-xs font-bold text-slate-700 mb-1">
            Stock Quantity <span className="text-rose-500">*</span>
          </label>
          <input
            name="stock"
            type="number"
            min="0"
            placeholder="e.g. 10"
            value={form.stock}
            onChange={onChange}
            className="w-full border border-slate-200 rounded-xl p-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
        </div>

        <div>
          <label className="block text-xs font-bold text-slate-700 mb-1">
            Low Stock Threshold
          </label>
          <input
            name="lowStockThreshold"
            type="number"
            min="0"
            placeholder="1"
            value={form.lowStockThreshold}
            onChange={onChange}
            className="w-full border border-slate-200 rounded-xl p-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
        </div>
      </div>

      <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
        {form.id && (
          <button
            type="button"
            onClick={onCancel}
            className="bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold px-4 py-2 rounded-xl transition-colors"
          >
            Cancel
          </button>
        )}
        <button
          onClick={onSubmit}
          disabled={saving}
          className="bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-bold px-5 py-2 rounded-xl transition-colors shadow-2xs"
        >
          {saving ? "Saving..." : form.id ? "Update Product" : "Add Product"}
        </button>
      </div>
    </div>
  );
}

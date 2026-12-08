import React from "react";

export default function StockFormCard({
  form,
  saving,
  sourceOptions,
  onChange,
  onSourceStockChange,
  onSubmit,
  onCancel,
}) {
  const selectedSources = [...new Set(
    (form.sourcesText || "")
      .split(",")
      .map((source) => source.trim().toLowerCase())
      .filter(Boolean),
  )];

  return (
    <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-sm space-y-3">
      <h2 className="text-sm font-bold text-slate-900 flex items-center justify-between border-b border-slate-100 pb-2">
        <span>{form.id ? "✏️ Edit Product" : "➕ Register Product"}</span>
      </h2>

      <div className="grid grid-cols-2 gap-2.5">
        <div>
          <label className="block text-[11px] font-bold text-slate-700 mb-1">
            Product Name <span className="text-rose-500">*</span>
          </label>
          <input
            name="name"
            placeholder="e.g. Afia 500 ml"
            value={form.name}
            onChange={onChange}
            className="w-full border border-slate-200 rounded-lg px-2.5 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
        </div>

        <div>
          <label htmlFor="product-source" className="block text-[11px] font-bold text-slate-700 mb-1">
            Sources / Departments <span className="text-rose-500">*</span>
          </label>
          <input
            id="product-source"
            name="sourcesText"
            type="text"
            list="product-source-options"
            placeholder="Type to select or add a source"
            value={form.sourcesText}
            onChange={onChange}
            className="w-full border border-slate-200 rounded-lg px-2.5 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
          <p className="mt-1 text-[11px] text-slate-500">
            Pick a suggestion or type a new source. Separate multiple sources with commas.
          </p>
          <datalist id="product-source-options">
            {sourceOptions.map((source) => (
              <option key={source} value={source} />
            ))}
          </datalist>
        </div>

        <div>
          <label className="block text-[11px] font-bold text-slate-700 mb-1">
            Unit <span className="text-rose-500">*</span>
          </label>
          <input
            name="unit"
            placeholder="piece"
            value={form.unit}
            onChange={onChange}
            className="w-full border border-slate-200 rounded-lg px-2.5 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
        </div>

        <div>
          <label className="block text-[11px] font-bold text-slate-700 mb-1">
            Cost Price (KES) <span className="text-rose-500">*</span>
          </label>
          <input
            name="costPrice"
            type="number"
            min="0"
            placeholder="e.g. 1500"
            value={form.costPrice}
            onChange={onChange}
            className="w-full border border-slate-200 rounded-lg px-2.5 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
        </div>

        <div>
          <label className="block text-[11px] font-bold text-slate-700 mb-1">
            Selling Price (KES) <span className="text-rose-500">*</span>
          </label>
          <input
            name="sellingPrice"
            type="number"
            min="0"
            placeholder="e.g. 2200"
            value={form.sellingPrice}
            onChange={onChange}
            className="w-full border border-slate-200 rounded-lg px-2.5 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
        </div>

        <div>
          <label className="block text-[11px] font-bold text-slate-700 mb-1">
            Low Stock Threshold
          </label>
          <input
            name="lowStockThreshold"
            type="number"
            min="0"
            placeholder="1"
            value={form.lowStockThreshold}
            onChange={onChange}
            className="w-full border border-slate-200 rounded-lg px-2.5 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
        </div>

        <div className="col-span-2">
          <span className="block text-[11px] font-bold text-slate-700 mb-1">
            Stock by source <span className="text-rose-500">*</span>
          </span>
          {selectedSources.length ? (
            <div className="grid grid-cols-2 gap-2">
              {selectedSources.map((source) => (
                <label key={source} className="text-xs font-semibold text-slate-600 capitalize">
                  {source}
                  <input
                    type="number"
                    step="any"
                    aria-label={`Stock quantity for ${source}`}
                    placeholder="0"
                    value={form.stockBySource?.[source] ?? ""}
                    onChange={(event) => onSourceStockChange(source, event.target.value)}
                    className="mt-1 w-full border border-slate-200 rounded-lg px-2.5 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </label>
              ))}
            </div>
          ) : (
            <p className="text-xs text-rose-600">Enter at least one source.</p>
          )}
        </div>

      </div>

      <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
        {form.id && (
          <button
            type="button"
            onClick={onCancel}
            className="bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold px-3 py-1.5 rounded-lg transition-colors"
          >
            Cancel
          </button>
        )}
        <button
          onClick={onSubmit}
          disabled={saving}
          className="bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-bold px-4 py-1.5 rounded-lg transition-colors shadow-2xs"
        >
          {saving ? "Saving..." : form.id ? "Update Product" : "Add Product"}
        </button>
      </div>
    </div>
  );
}

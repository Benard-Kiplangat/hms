import React from "react";
import SyncButton from "../components/SyncButton";
import { showToast } from "../utils/toast";
import { useStockData } from "../hooks/useStockData";
import StockFormCard from "../components/StockFormCard";
import StockProductItemCard from "../components/StockProductItemCard";
import { useAuth } from "../context/AuthContext";

export default function Stock() {
  const { currentUser } = useAuth();
  const canManageProducts = ["owner", "generalManager"].includes(currentUser?.role);
  const {
    products,
    filteredProducts,
    visibleProducts,
    search,
    setSearch,
    sourceFilter,
    setSourceFilter,
    sourceOptions,
    form,
    saving,
    handleFormChange,
    handleSourceStockChange,
    handleEdit,
    resetForm,
    saveProduct,
    deleteProduct,
  } = useStockData();

  const handleSaveSubmit = async () => {
    if (form.id && !canManageProducts) {
      showToast("Only owners and general managers can edit products.");
      return;
    }

    try {
      const saved = await saveProduct();
      showToast(
        form.id
          ? `Updated product ${saved.name}`
          : `Added product ${saved.name}`
      );
    } catch (e) {
      showToast(e.message || "Failed to save product");
    }
  };

  const handleDeleteConfirm = async (product) => {
    if (!canManageProducts) return;

    try {
      await deleteProduct(product);
      showToast(`Deleted product ${product.name}`);
    } catch (e) {
      console.error("Failed to delete product", e);
      showToast("Failed to delete product");
    }
  };

  return (
    <div className="p-4 pb-12 max-w-6xl space-y-4 mx-auto">
      {/* Header */}
      <div className="flex flex-col justify-between gap-4 bg-white p-5 rounded-2xl border border-slate-200 shadow-sm">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 flex items-center gap-2">
          Inventory Management
          </h1>
          <p className="text-xs text-slate-500 mt-1">
            Track product stock, sources, units, prices, and low-stock thresholds.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <SyncButton />
        </div>
      </div>
      {/* Main Content */}
      <div className="grid gap-2">
        <div className="w-full max-w-5xl pb-12 space-y-4">
          {/* Product Registration / Edit Form */}
          <StockFormCard
            form={form}
            saving={saving}
            sourceOptions={sourceOptions}
            onChange={handleFormChange}
            onSourceStockChange={handleSourceStockChange}
            onSubmit={handleSaveSubmit}
            onCancel={resetForm}
          />

          {/* Inventory Catalog List */}
          <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm space-y-4">
            <div className="flex flex-col justify-between gap-3">
              <h2 className="text-base font-bold text-slate-900 flex justify-between items-center gap-2">
                <span>📦 Product Catalog</span>
                <span className="bg-slate-100 text-slate-700 text-xs px-2.5 py-0.5 rounded-full font-bold">
                  {products.length.toLocaleString()} items
                </span>
              </h2>

              <div className="flex flex-col sm:flex-row gap-2 w-full">
                <input
                  type="text"
                  placeholder="🔍 Search products, source, or unit..."
                  className="flex-1 min-w-0 border border-slate-200 rounded-xl p-2.5 text-xs focus:outline-none focus:ring-2 focus:ring-blue-500"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
                <select
                  aria-label="Filter products by source"
                  className="w-full sm:w-48 border border-slate-200 rounded-xl p-2.5 text-xs bg-white focus:outline-none focus:ring-2 focus:ring-blue-500"
                  value={sourceFilter}
                  onChange={(e) => setSourceFilter(e.target.value)}
                >
                  <option value="all">All sources</option>
                  {sourceOptions.map((source) => (
                    <option key={source} value={source}>
                      {source === "others" ? "Others (no source)" : source}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="text-xs text-slate-400 font-medium">
              Showing {visibleProducts.length} of {filteredProducts.length} matching item(s)
            </div>

            <div className="space-y-3">
              {visibleProducts.length === 0 ? (
                <div className="text-sm text-slate-400 text-center py-10">
                  {search
                    ? `No products found matching "${search}"`
                    : sourceFilter !== "all"
                    ? `No products found for ${sourceFilter === "others" ? "other" : sourceFilter}`
                    : "No products found"}
                </div>
              ) : (
                visibleProducts.map((product) => (
                  <StockProductItemCard
                    key={product._id}
                    product={product}
                    canManageProducts={canManageProducts}
                    onEdit={canManageProducts ? handleEdit : undefined}
                    onDelete={handleDeleteConfirm}
                  />
                ))
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

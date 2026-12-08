import React, { useEffect, useMemo, useState } from "react";
import { useAuth } from "../context/AuthContext";
import { db } from "../db";
import { showToast } from "../utils/toast";
import {
  createSyncId,
  queueSyncDoc,
  removeAndQueueSyncDoc,
} from "../utils/syncQueue";
import {
  applyStockDelta,
  loadStockProducts,
  notifyStockChanged,
} from "../utils/stockOperations";
import {
  getProductSources,
} from "../utils/productStock";

const cardClass = "bg-white border border-slate-200 rounded-2xl p-5 shadow-sm";
const inputClass =
  "w-full border border-slate-200 rounded-xl p-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500";

function emptyIngredient() {
  return { productId: "", source: "", quantity: "" };
}

export default function Production() {
  const { currentUser } = useAuth();
  const [products, setProducts] = useState([]);
  const [issues, setIssues] = useState([]);
  const [mode, setMode] = useState("issue");
  const [recipeProductId, setRecipeProductId] = useState("");
  const [recipeLines, setRecipeLines] = useState([emptyIngredient()]);
  const [recipeEnabled, setRecipeEnabled] = useState(false);
  const [issueProductId, setIssueProductId] = useState("");
  const [issueSource, setIssueSource] = useState("");
  const [issueQuantity, setIssueQuantity] = useState("");
  const [savingRecipe, setSavingRecipe] = useState(false);
  const [issuing, setIssuing] = useState(false);
  const [loading, setLoading] = useState(true);

  const recipeProducts = useMemo(
    () => products.filter((product) => product.hasRecipe && product.recipe?.length),
    [products],
  );
  const selectedRecipeProduct = products.find(
    (product) => product._id === recipeProductId,
  );
  const selectedIssueProduct = recipeProducts.find(
    (product) => product._id === issueProductId,
  );
  const issueProductSources = selectedIssueProduct
    ? getProductSources(selectedIssueProduct)
    : [];
  const ingredientOptions = products.filter(
    (product) => product._id !== recipeProductId,
  );

  const loadData = async () => {
    try {
      const [stockProducts, issueResult] = await Promise.all([
        loadStockProducts(),
        db.allDocs({
          include_docs: true,
          startkey: "production:",
          endkey: "production:\uffff",
        }),
      ]);
      const productionIssues = issueResult.rows
        .map((row) => row.doc)
        .filter((doc) => doc?.type === "productionIssue")
        .sort(
          (left, right) =>
            Date.parse(right.createdAt || 0) - Date.parse(left.createdAt || 0),
        );
      setProducts(stockProducts);
      setIssues(productionIssues);
      setRecipeProductId((current) =>
        current && stockProducts.some((product) => product._id === current)
          ? current
          : "",
      );
      setIssueProductId((current) =>
        current && stockProducts.some((product) => product._id === current)
          ? current
          : "",
      );
    } catch (error) {
      console.error("Failed to load production data", error);
      showToast(error.message || "Failed to load production data");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
    const handleRefresh = () => loadData();
    window.addEventListener("bosco:db-changed", handleRefresh);
    return () => window.removeEventListener("bosco:db-changed", handleRefresh);
  }, []);

  useEffect(() => {
    if (!selectedRecipeProduct) {
      setRecipeLines([emptyIngredient()]);
      setRecipeEnabled(false);
      return;
    }
    setRecipeEnabled(Boolean(selectedRecipeProduct.hasRecipe));
    setRecipeLines(
      selectedRecipeProduct.recipe?.length
        ? selectedRecipeProduct.recipe.map((line) => ({
            productId: line.productId || "",
            quantity: line.quantity ?? "",
          }))
        : [emptyIngredient()],
    );
  }, [recipeProductId]);

  useEffect(() => {
    if (!issueProductSources.includes(issueSource)) {
      setIssueSource(issueProductSources[0] || "");
    }
  }, [issueProductId, issueProductSources.join("|"), issueSource]);

  const handleRecipeLineChange = (index, field, value) => {
    setRecipeLines((current) =>
      current.map((line, lineIndex) =>
        lineIndex === index
          ? {
              ...line,
              [field]: value,
              ...(field === "productId"
                ? {
                    source:
                      getProductSources(products.find((product) => product._id === value))[0] || "",
                  }
                : {}),
            }
          : line,
      ),
    );
  };

  const saveRecipe = async (event) => {
    event.preventDefault();
    if (!selectedRecipeProduct) {
      showToast("Select a finished product first.");
      return;
    }

    const recipe = recipeLines.map((line) => {
      const ingredient = products.find((product) => product._id === line.productId);
      return {
        productId: line.productId,
        name: ingredient?.name || "",
        unit: ingredient?.unit || "piece",
        source: line.source || getProductSources(ingredient)[0] || "others",
        quantity: Number(line.quantity),
      };
    });
    const ingredientIds = recipe.map((line) => line.productId);
    if (
      (recipeEnabled &&
        recipe.some(
          (line) =>
            !line.productId ||
            !Number.isFinite(line.quantity) ||
            line.quantity <= 0,
        )) ||
      (recipeEnabled &&
        new Set(ingredientIds).size !== ingredientIds.length)
    ) {
      showToast("Choose a different stock item for each recipe line and enter a quantity greater than zero.");
      return;
    }

    setSavingRecipe(true);
    try {
      const current = await db.get(selectedRecipeProduct._id);
      const updated = {
        ...current,
        hasRecipe: recipeEnabled && recipe.length > 0,
        recipe: recipeEnabled ? recipe : current.recipe || [],
        updatedAt: new Date().toISOString(),
      };
      await db.put(updated);
    //  await queueSyncDoc(db, updated);
      notifyStockChanged();
      showToast(`Recipe saved for ${updated.name}`);
      await loadData();
    } catch (error) {
      console.error("Failed to save production recipe", error);
      showToast(error.message || "Failed to save recipe");
    } finally {
      setSavingRecipe(false);
    }
  };

  const recordIssue = async (event) => {
    event.preventDefault();
    const quantity = Number(issueQuantity);
    if (!selectedIssueProduct || !Number.isFinite(quantity) || quantity <= 0) {
      showToast("Select a recipe product and enter an issue quantity greater than zero.");
      return;
    }

    const recipeSnapshot = selectedIssueProduct.recipe.map((line) => {
      const ingredient = products.find((product) => product._id === line.productId);
      return {
        ...line,
        name: ingredient?.name || line.name || "Unknown stock item",
        unit: ingredient?.unit || line.unit || "piece",
        quantity: Number(line.quantity),
      };
    });
    const invalidRecipeLine = recipeSnapshot.find(
      (line) =>
        !line.productId ||
        line.productId === selectedIssueProduct._id ||
        !products.some((product) => product._id === line.productId) ||
        !Number.isFinite(line.quantity) ||
        line.quantity <= 0,
    );
    if (invalidRecipeLine) {
      showToast("This recipe has an invalid stock item or quantity. Edit and save the recipe before issuing.");
      return;
    }
    setIssuing(true);
    const issueId = `production:${createSyncId()}`;
    const createdAt = new Date().toISOString();
    const issue = {
      _id: issueId,
      type: "productionIssue",
      productId: selectedIssueProduct._id,
      productName: selectedIssueProduct.name,
      productUnit: selectedIssueProduct.unit || "piece",
      quantity,
      recipe: recipeSnapshot.map(({ stock, ...line }) => line),
      movements: recipeSnapshot.map((line) => ({
        productId: line.productId,
        name: line.name,
        unit: line.unit,
        source: line.source,
        quantity: -(line.quantity * quantity),
      })),
      issuedBy: currentUser?.username || "staff",
      createdAt,
    };

    const appliedMovements = [];
    let issueSaved = false;
    try {
      for (const movement of issue.movements) {
        const ingredient = products.find(
          (product) => product._id === movement.productId,
        );
        await applyStockDelta(ingredient, movement.quantity, {
          source: movement.source,
          referenceType: "productionIssue",
          referenceId: issueId,
          createdAt,
        });
        appliedMovements.push({
          product: ingredient,
          source: movement.source,
          quantity: movement.quantity,
        });
      }
      await applyStockDelta(selectedIssueProduct, quantity, {
        source: issueSource,
        referenceType: "productionIssue",
        referenceId: issueId,
        createdAt,
      });
      appliedMovements.push({
        product: selectedIssueProduct,
        source: issueSource,
        quantity,
      });
      const savedIssue = await db.put(issue);
      issue._rev = savedIssue.rev;
      issueSaved = true;
    //  await queueSyncDoc(db, issue);
      setIssueQuantity("");
      notifyStockChanged();
      showToast(`Issued ${quantity} ${issue.productUnit} of ${issue.productName}`);
      await loadData();
    } catch (error) {
      console.error("Failed to record production issue", error);
      let rollbackFailed = false;
      if (issueSaved) {
        try {
          await removeAndQueueSyncDoc(db, issue);
        } catch (rollbackError) {
          rollbackFailed = true;
          console.error("Failed to remove incomplete production issue record", rollbackError);
        }
      }
      for (const movement of appliedMovements.reverse()) {
        try {
          await applyStockDelta(movement.product, -movement.quantity, {
            source: movement.source,
            referenceType: "productionRollback",
            referenceId: issueId,
            createdAt: new Date().toISOString(),
          });
        } catch (rollbackError) {
          rollbackFailed = true;
          console.error("Failed to reverse a partial production issue", rollbackError);
        }
      }
      showToast(
        `${error.message || "Failed to record production issue"}${rollbackFailed ? " Some stock changes may need manual review." : ""}`,
      );
    } finally {
      setIssuing(false);
    }
  };

  return (
    <div className="p-4 pb-12 max-w-6xl space-y-4 mx-auto">
      <header className={cardClass}>
        <h1 className="text-2xl font-bold text-slate-900">Kitchen production</h1>
        <p className="text-sm text-slate-500 mt-1">
          Maintain per-unit recipes and issue finished products to the restaurant.
          Each issue deducts its recipe ingredients and adds finished stock.
        </p>
        <div className="flex flex-wrap gap-2 mt-4">
          <button
            type="button"
            onClick={() => setMode("issue")}
            className={`px-4 py-2 rounded-xl text-sm font-semibold ${mode === "issue" ? "bg-blue-600 text-white" : "bg-slate-100 text-slate-700"}`}
          >
            Record issue
          </button>
          <button
            type="button"
            onClick={() => setMode("recipe")}
            className={`px-4 py-2 rounded-xl text-sm font-semibold ${mode === "recipe" ? "bg-blue-600 text-white" : "bg-slate-100 text-slate-700"}`}
          >
            Manage recipes
          </button>
        </div>
      </header>

      {mode === "recipe" ? (
        <form className={`${cardClass} space-y-4`} onSubmit={saveRecipe}>
          <div>
            <h2 className="text-lg font-bold text-slate-900">Recipe per finished unit</h2>
            <p className="text-xs text-slate-500 mt-1">
              Recipe quantities use each stock item’s unit. Turn off the recipe to
              stop deductions while keeping its ingredients saved for later.
            </p>
          </div>
          <label className="block text-sm font-medium text-slate-700">
            Finished product
            <select
              className={`${inputClass} mt-1`}
              value={recipeProductId}
              onChange={(event) => setRecipeProductId(event.target.value)}
            >
              <option value="">Select a product</option>
              {products.map((product) => (
                <option key={product._id} value={product._id}>
                  {product.name} · {product.source || "others"}
                </option>
              ))}
            </select>
          </label>

          {selectedRecipeProduct && (
            <div className="space-y-3">
              <label className="flex items-center gap-2 text-sm font-medium text-slate-700">
                <input
                  type="checkbox"
                  checked={recipeEnabled}
                  onChange={(event) => setRecipeEnabled(event.target.checked)}
                  className="h-4 w-4 rounded border-slate-300 text-blue-600"
                />
                Has recipe — deduct these ingredients on each issue
              </label>
              {recipeLines.map((line, index) => (
                <div key={index} className="grid gap-2 sm:grid-cols-[1fr_150px_150px_auto]">
                  <select
                    className={inputClass}
                    aria-label={`Ingredient ${index + 1}`}
                    value={line.productId}
                    disabled={!recipeEnabled}
                    onChange={(event) =>
                      handleRecipeLineChange(index, "productId", event.target.value)
                    }
                  >
                    <option value="">Select stock item</option>
                    {ingredientOptions.map((product) => (
                      <option key={product._id} value={product._id}>
                        {product.name} · {product.unit || "piece"} · sources{" "}
                        {getProductSources(product).join(", ")} · stock{" "}
                        {Number(product.stock || 0).toLocaleString()}
                      </option>
                    ))}
                  </select>
                  <select
                    className={inputClass}
                    aria-label={`Source for ingredient ${index + 1}`}
                    value={line.source}
                    disabled={!recipeEnabled || !line.productId}
                    onChange={(event) =>
                      handleRecipeLineChange(index, "source", event.target.value)
                    }
                  >
                    {(getProductSources(products.find((product) => product._id === line.productId))).map((source) => (
                      <option key={source} value={source}>{source}</option>
                    ))}
                    {!line.productId && <option value="">Select a product first</option>}
                  </select>
                  <input
                    className={inputClass}
                    type="number"
                    min="0.001"
                    step="any"
                    inputMode="decimal"
                    placeholder="Quantity per unit"
                    aria-label={`Quantity per unit for ingredient ${index + 1}`}
                    value={line.quantity}
                    disabled={!recipeEnabled}
                    onChange={(event) =>
                      handleRecipeLineChange(index, "quantity", event.target.value)
                    }
                  />
                  <button
                    type="button"
                    disabled={!recipeEnabled}
                    onClick={() =>
                      setRecipeLines((current) =>
                        current.filter((_, lineIndex) => lineIndex !== index),
                      )
                    }
                    className="px-3 py-2 rounded-xl text-sm font-semibold text-rose-700 bg-rose-50 disabled:opacity-40"
                  >
                    Remove
                  </button>
                </div>
              ))}
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={!recipeEnabled}
                  onClick={() => setRecipeLines((current) => [...current, emptyIngredient()])}
                  className="px-4 py-2 rounded-xl text-sm font-semibold bg-slate-100 text-slate-700 disabled:opacity-40"
                >
                  Add ingredient
                </button>
                <button
                  type="submit"
                  disabled={savingRecipe || loading}
                  className="px-4 py-2 rounded-xl text-sm font-semibold bg-blue-600 text-white disabled:opacity-50"
                >
                  {savingRecipe ? "Saving…" : "Save recipe"}
                </button>
                {selectedRecipeProduct.hasRecipe && (
                  <span className="self-center text-xs text-emerald-700 font-semibold">
                    Recipe enabled
                  </span>
                )}
              </div>
            </div>
          )}
        </form>
      ) : (
        <form className={`${cardClass} space-y-4`} onSubmit={recordIssue}>
          <div>
            <h2 className="text-lg font-bold text-slate-900">Issue finished stock</h2>
            <p className="text-xs text-slate-500 mt-1">
              The saved recipe is applied once for every unit issued. Ingredient
              Ingredient balances may go below zero when stock runs short.
            </p>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block text-sm font-medium text-slate-700">
              Finished product
              <select
                className={`${inputClass} mt-1`}
                value={issueProductId}
                onChange={(event) => setIssueProductId(event.target.value)}
              >
                <option value="">Select a recipe product</option>
                {recipeProducts.map((product) => (
                  <option key={product._id} value={product._id}>
                    {product.name} · {product.source || "others"}
                  </option>
                ))}
              </select>
            </label>
            <label className="block text-sm font-medium text-slate-700">
              Source to receive finished stock
              <select
                className={`${inputClass} mt-1`}
                value={issueSource}
                onChange={(event) => setIssueSource(event.target.value)}
                disabled={!selectedIssueProduct}
              >
                {issueProductSources.map((source) => (
                  <option key={source} value={source}>{source}</option>
                ))}
              </select>
            </label>
            <label className="block text-sm font-medium text-slate-700">
              Quantity issued
              <input
                className={`${inputClass} mt-1`}
                type="number"
                min="0.001"
                step="any"
                inputMode="decimal"
                value={issueQuantity}
                onChange={(event) => setIssueQuantity(event.target.value)}
                placeholder="e.g. 12"
              />
            </label>
          </div>

          {selectedIssueProduct && (
            <div className="rounded-xl bg-slate-50 p-4">
              <h3 className="text-sm font-bold text-slate-800">
                Ingredients deducted per unit
              </h3>
              <ul className="mt-2 space-y-1 text-sm text-slate-600">
                {selectedIssueProduct.recipe.map((line) => {
                  const ingredient = products.find(
                    (product) => product._id === line.productId,
                  );
                  return (
                    <li key={line.productId} className="flex justify-between gap-3">
                      <span>{ingredient?.name || line.name || "Missing stock item"}</span>
                      <span>
                        {Number(line.quantity).toLocaleString()}{" "}
                        {ingredient?.unit || line.unit || "piece"}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          <button
            type="submit"
            disabled={issuing || loading || !recipeProducts.length}
            className="px-4 py-2.5 rounded-xl text-sm font-semibold bg-blue-600 text-white disabled:opacity-50"
          >
            {issuing ? "Recording issue…" : "Record issue"}
          </button>
          {!recipeProducts.length && (
            <p className="text-sm text-amber-700">
              Save a recipe before recording an issue.
            </p>
          )}
        </form>
      )}

      <section className={`${cardClass} space-y-3`}>
        <h2 className="text-lg font-bold text-slate-900">Recent issues</h2>
        {issues.length === 0 ? (
          <p className="text-sm text-slate-500">No production issues recorded yet.</p>
        ) : (
          <div className="space-y-2">
            {issues.slice(0, 30).map((issue) => (
              <article
                key={issue._id}
                className="flex flex-col sm:flex-row sm:items-center justify-between gap-1 border-b border-slate-100 pb-2 text-sm"
              >
                <div className="font-semibold text-slate-800">
                  {Number(issue.quantity).toLocaleString()} {issue.productUnit}{" "}
                  {issue.productName}
                </div>
                <div className="text-xs text-slate-500">
                  {new Date(issue.createdAt).toLocaleString()} · {issue.issuedBy}
                </div>
              </article>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

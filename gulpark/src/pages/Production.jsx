import React, { useEffect, useMemo, useRef, useState } from "react";
import { useAuth } from "../context/AuthContext";
import { db } from "../db";
import { showToast } from "../utils/toast";
import {
  queueSyncDoc,
} from "../utils/syncQueue";
import {
  applyStockDelta,
  loadStockProducts,
  notifyStockChanged,
} from "../utils/stockOperations";
import {
  getProductSources,
  getSourceStock,
} from "../utils/productStock";
import { DEPARTMENT_KEYS, getDepartmentName } from "../utils/departments";

const cardClass = "bg-white border border-slate-200 rounded-2xl p-5 shadow-sm";
const inputClass =
  "w-full border border-slate-200 rounded-xl p-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500";

const issueModes = {
  add: {
    label: "Add stock",
    help: "Adds stock to the receiving department. Nothing is deducted.",
  },
  recipe: {
    label: "Produce from recipe",
    help: "Deducts the recipe ingredients and adds the finished item to the receiving department. Balances may go below zero.",
  },
  transfer: {
    label: "Transfer",
    help: "Moves the item itself: the quantity leaves one department and arrives in another. Balances may go below zero.",
  },
};

const formatNumber = (value) =>
  Number(value || 0).toLocaleString(undefined, { maximumFractionDigits: 3 });

const typeStyles = {
  add: "bg-emerald-100 text-emerald-800",
  recipe: "bg-sky-100 text-sky-800",
  transfer: "bg-amber-100 text-amber-800",
};
const emptyFilters = {
  search: "",
  productId: "",
  type: "",
  department: "",
  from: null, // null means today, so it stays right after midnight
  to: null,
  minQuantity: "",
  maxQuantity: "",
};

// Local calendar date as YYYY-MM-DD, so date filters compare as plain strings.
const localDate = (value = new Date()) => {
  const date = new Date(value);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
};
const createId = (prefix) =>
  `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
// Older records have no `date`, so fall back to when they were saved.
const issueDate = (issue) => issue.date || localDate(issue.createdAt);
const departmentLabel = (source) => (source ? getDepartmentName(source) : "—");
const filterClass = "mt-1 w-full rounded-lg border border-slate-300 p-2 text-sm";
const outlineButton =
  "text-xs font-semibold px-3 py-1.5 rounded-lg border border-[#bdcecf] bg-white text-[#133e42] hover:bg-[#eaf3ef] disabled:opacity-50";

// Records saved before issue types existed were all recipe issues.
const issueType = (issue) => issue.mode || "recipe";

function issueFrom(issue) {
  if (issueType(issue) === "add") return "—";
  const sources = (issue.movements || [])
    .filter((movement) => movement.quantity < 0)
    .map((movement) => movement.source)
    .filter(Boolean);
  return [...new Set(sources)].map(departmentLabel).join(", ") || "—";
}

// Quote every cell and stop spreadsheet apps running text as a formula.
function csvCell(value) {
  let text = String(value ?? "");
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

const movementKey = (movement) => `${movement.productId}|${movement.source}`;

// The stock change needed to turn one set of movements into another.
function netMovements(oldMovements, newMovements) {
  const totals = new Map();
  const add = (movement, sign) => {
    const entry = totals.get(movementKey(movement)) || { ...movement, quantity: 0 };
    entry.quantity += sign * movement.quantity;
    totals.set(movementKey(movement), entry);
  };
  oldMovements.forEach((movement) => add(movement, -1));
  newMovements.forEach((movement) => add(movement, 1));
  return [...totals.values()]
    .map((movement) => ({ ...movement, quantity: Math.round(movement.quantity * 1e6) / 1e6 }))
    .filter((movement) => movement.quantity !== 0);
}

function emptyIngredient() {
  return { productId: "", source: "", quantity: "" };
}

// Names that start with the typed text come first, then names where a later
// word starts with it (so "ro" finds "Roti" and also "Spring roll").
function matchProducts(products, query) {
  const text = query.trim().toLowerCase();
  if (!text) return products;
  const first = [];
  const later = [];
  products.forEach((product) => {
    const name = String(product.name || "").toLowerCase();
    if (name.startsWith(text)) first.push(product);
    else if (name.includes(` ${text}`)) later.push(product);
  });
  return [...first, ...later];
}

function ProductPicker({ id, products, value, onChange, placeholder, hint, disabled, className, ariaLabel }) {
  // `query` is null until the person types, so the chosen name stays visible.
  const [query, setQuery] = useState(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const listRef = useRef(null);
  const selected = products.find((product) => product._id === value);
  const matches = matchProducts(products, query || "");
  const expanded = open && !disabled;

  useEffect(() => {
    listRef.current?.children[active]?.scrollIntoView?.({ block: "nearest" });
  }, [active, expanded]);

  const close = () => {
    setOpen(false);
    setQuery(null);
    setActive(0);
  };
  // Start on the current choice, so Enter never swaps it for another product.
  const show = () => {
    if (!open) setActive(Math.max(0, matches.findIndex((product) => product._id === value)));
    setOpen(true);
  };
  const choose = (product) => {
    onChange(product._id);
    close();
  };
  const handleKeyDown = (event) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!expanded) return show();
      const step = event.key === "ArrowDown" ? 1 : -1;
      setActive((current) => Math.max(0, Math.min(matches.length - 1, current + step)));
    } else if (event.key === "Enter" && expanded) {
      event.preventDefault(); // pick the product without submitting the form
      if (matches[active]) choose(matches[active]);
    } else if (event.key === "Escape") {
      close();
    }
  };

  return (
    <div className="relative">
      <input
        id={id}
        type="text"
        role="combobox"
        aria-label={ariaLabel}
        aria-expanded={expanded}
        aria-controls={`${id}-list`}
        aria-activedescendant={expanded && matches[active] ? `${id}-${active}` : undefined}
        autoComplete="off"
        className={className}
        placeholder={placeholder}
        disabled={disabled}
        value={query ?? selected?.name ?? ""}
        onFocus={(event) => {
          event.target.select();
          show();
        }}
        onClick={show}
        onBlur={close}
        onKeyDown={handleKeyDown}
        onChange={(event) => {
          setQuery(event.target.value);
          setActive(0);
          setOpen(true);
          if (!event.target.value && value) onChange("");
        }}
      />
      {expanded && (
        <ul
          id={`${id}-list`}
          role="listbox"
          ref={listRef}
          className="absolute left-0 right-0 z-20 mt-1 max-h-60 overflow-y-auto rounded-xl border border-slate-200 bg-white py-1 shadow-lg"
        >
          {matches.map((product, index) => (
            <li
              key={product._id}
              id={`${id}-${index}`}
              role="option"
              aria-selected={product._id === value}
              // Keeps focus in the input so the list does not close before the click.
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => choose(product)}
              onMouseEnter={() => setActive(index)}
              className={`cursor-pointer px-3 py-2 text-sm font-normal ${index === active ? "bg-[#eaf3ef]" : ""}`}
            >
              <span className="block text-slate-800">{product.name}</span>
              {hint && <span className="block text-xs text-slate-500">{hint(product)}</span>}
            </li>
          ))}
          {!matches.length && (
            <li className="px-3 py-2 text-sm font-normal text-slate-500">No product matches.</li>
          )}
        </ul>
      )}
    </div>
  );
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
  const [issueMode, setIssueMode] = useState("add");
  const [fromSource, setFromSource] = useState("");
  const [issueNotes, setIssueNotes] = useState("");
  const [issueDateInput, setIssueDateInput] = useState(() => localDate());
  const [expandedIssueId, setExpandedIssueId] = useState("");
  const [historyLimit, setHistoryLimit] = useState(30);
  const [filters, setFilters] = useState(emptyFilters);
  const [editing, setEditing] = useState(null); // the record as it was when Edit was pressed
  const [deletingId, setDeletingId] = useState("");
  const [legacyDestination, setLegacyDestination] = useState("");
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
  const selectedIssueProduct = products.find(
    (product) => product._id === issueProductId,
  );
  const issueProductSources = selectedIssueProduct
    ? getProductSources(selectedIssueProduct)
    : [];
  // An edit keeps the recipe used at the time, even if it has changed since.
  const keepsOriginalRecipe = Boolean(
    editing &&
    editing.productId === issueProductId &&
    issueType(editing) === "recipe" &&
    editing.recipe?.length,
  );
  const activeRecipe = keepsOriginalRecipe ? editing.recipe : selectedIssueProduct?.recipe || [];
  const canProduce =
    keepsOriginalRecipe ||
    recipeProducts.some((product) => product._id === issueProductId);
  const allDepartments = [
    ...new Set([
      ...DEPARTMENT_KEYS,
      ...products.flatMap((product) => getProductSources(product)),
    ]),
  ];
  const departmentOptions = selectedIssueProduct
    ? [...new Set([...issueProductSources, ...allDepartments])]
    : [];
  const destinationOptions =
    issueMode === "transfer"
      ? departmentOptions.filter((source) => source !== fromSource)
      : departmentOptions;

  const loadData = async () => {
    try {
      const [stockProducts, issueResult] = await Promise.all([
        loadStockProducts(),
        db.allDocs({
          include_docs: true,
          startkey: "production",
          endkey: "production\uffff",
        }),
      ]);
      const productionIssues = issueResult.rows
        .map((row) => row.doc)
        .filter((doc) => doc?.type === "productionIssue" && !doc.deletedAt)
        .sort(
          (left, right) =>
            issueDate(right).localeCompare(issueDate(left)) ||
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
    // Also refresh when another screen or a sync changes the database.
    const changes =
      typeof db.changes === "function"
        ? db
          .changes({ since: "now", live: true, include_docs: false })
          .on("change", handleRefresh)
          .on("error", (error) => console.error("Database changes error:", error))
        : null;
    return () => {
      changes?.cancel?.();
      window.removeEventListener("bosco:db-changed", handleRefresh);
    };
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
          source:
            line.source ||
            getProductSources(products.find((product) => product._id === line.productId))[0] ||
            "",
          quantity: line.quantity ?? "",
        }))
        : [emptyIngredient()],
    );
  }, [recipeProductId]);

  useEffect(() => {
    if (!issueProductSources.includes(fromSource)) {
      setFromSource(issueProductSources[0] || "");
    }
  }, [issueProductId, issueProductSources.join("|"), fromSource]);

  useEffect(() => {
    if (!destinationOptions.includes(issueSource)) {
      setIssueSource(destinationOptions[0] || "");
    }
  }, [issueProductId, destinationOptions.join("|"), issueSource]);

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

  const handleIssueProductChange = (productId) => {
    setIssueProductId(productId);
    setIssueMode(
      recipeProducts.some((product) => product._id === productId)
        ? "recipe"
        : "add",
    );
  };

  // One list drives both the on-screen preview and what gets saved.
  const buildMovements = (quantity) => {
    if (!selectedIssueProduct) return [];
    const item = {
      productId: selectedIssueProduct._id,
      name: selectedIssueProduct.name,
      unit: selectedIssueProduct.unit || "piece",
    };
    const incoming = { ...item, source: issueSource, quantity };

    if (issueMode === "transfer") {
      return [{ ...item, source: fromSource, quantity: -quantity }, incoming];
    }
    if (issueMode === "recipe") {
      const deductions = activeRecipe.map((line) => {
        const ingredient = products.find((product) => product._id === line.productId);
        return {
          productId: line.productId,
          name: ingredient?.name || line.name || "Missing stock item",
          unit: ingredient?.unit || line.unit || "piece",
          source: line.source || getProductSources(ingredient)[0] || "others",
          quantity: -(Number(line.quantity) * quantity),
        };
      });
      return [...deductions, incoming];
    }
    return [incoming];
  };

  // applyStockDelta reads the latest product itself, so two movements on the
  // same item are safe. It also creates the department if the item is new there.
  const moveStock = async (movement, details) => {
    for (let attempt = 0; ; attempt += 1) {
      try {
        const updated = await applyStockDelta(
          { _id: movement.productId, name: movement.name },
          movement.quantity,
          { source: movement.source, ...details },
        );
        return getSourceStock(updated, movement.source);
      } catch (error) {
        // 409 means someone else saved first. Nothing was written, so retry.
        if (error.status !== 409 || attempt >= 4) throw error;
      }
    }
  };

  // Applies every change or none, and returns the resulting balances.
  const applyAll = async (movements, referenceType, referenceId) => {
    const applied = [];
    const balances = new Map();
    try {
      for (const movement of movements) {
        const balance = await moveStock(movement, {
          referenceType,
          referenceId,
          createdAt: new Date().toISOString(),
        });
        balances.set(movementKey(movement), balance);
        applied.push(movement);
      }
      return balances;
    } catch (error) {
      for (const movement of applied.reverse()) {
        try {
          await moveStock(
            { ...movement, quantity: -movement.quantity },
            {
              referenceType: "productionRollback",
              referenceId,
              createdAt: new Date().toISOString(),
            },
          );
        } catch (rollbackError) {
          console.error("Failed to reverse a partial stock change", rollbackError);
          error.message = `${error.message} Some stock changes may need manual review.`;
        }
      }
      throw error;
    }
  };

  // Saves the record first: if someone else changed it, this fails before any
  // stock moves, so the same record can never be reversed twice.
  const changeRecord = async (original, updated, movements, referenceType) => {
    const current = await db.get(original._id);
    if (current._rev !== original._rev || current.deletedAt) {
      throw new Error("This record was changed elsewhere. Open it again from History.");
    }
    const saved = await db.put({ ...updated, _rev: current._rev });
    try {
      const balances = await applyAll(movements, referenceType, original._id);
      return { balances, rev: saved.rev };
    } catch (error) {
      try {
        await db.put({ ...current, _rev: saved.rev });
      } catch (restoreError) {
        console.error("Failed to restore the record", restoreError);
        error.message = `${error.message} The record also needs manual review.`;
      }
      throw error;
    }
  };

  const resetIssueForm = () => {
    setEditing(null);
    setIssueProductId("");
    setIssueMode("add");
    setIssueQuantity("");
    setIssueNotes("");
    setIssueDateInput(localDate());
  };

  const saveEdit = async (issue) => {
    const original = editing;
    const { _id, createdAt, issuedBy } = original;
    const { mode: type, productId, quantity, fromSource: from, destination, date, notes } = original;
    const updated = {
      ...original,
      ...issue,
      _id,
      createdAt,
      issuedBy,
      editedBy: currentUser?.username || "staff",
      editedAt: new Date().toISOString(),
      edits: [
        ...(original.edits || []),
        {
          at: new Date().toISOString(),
          by: currentUser?.username || "staff",
          before: { mode: type, productId, quantity, fromSource: from, destination, date, notes, movements: original.movements },
        },
      ],
    };
    const { balances, rev } = await changeRecord(
      original,
      updated,
      netMovements(original.movements, updated.movements),
      "productionEdit",
    );
    updated.movements = updated.movements.map((movement) => {
      const balanceAfter = balances.get(movementKey(movement)) ?? balanceOf(movement.productId, movement.source);
      return { ...movement, balanceAfter, balanceBefore: balanceAfter - movement.quantity };
    });
    try {
      await db.put({ ...updated, _rev: rev });
    } catch (error) {
      // Stock and record are already correct; only the shown balances are missing.
      console.error("Could not save balances on the edited record", error);
    }
  };

  const recordIssue = async (event) => {
    event.preventDefault();
    if (issuing) return;
    const quantity = Number(issueQuantity);
    if (!selectedIssueProduct || !Number.isFinite(quantity) || quantity <= 0) {
      showToast("Select a product and enter a quantity greater than zero.");
      return;
    }
    if (!issueDateInput) {
      showToast("Select the issue date.");
      return;
    }
    if (!issueSource) {
      showToast("Select the department receiving the stock.");
      return;
    }
    if (issueMode === "transfer" && (!fromSource || fromSource === issueSource)) {
      showToast("A transfer needs two different departments.");
      return;
    }
    if (issueMode === "recipe" && !canProduce) {
      showToast("This product has no enabled recipe.");
      return;
    }

    const movements = buildMovements(quantity).map((movement) => ({
      id: createId("movement"),
      ...movement,
    }));
    const invalidMovement = movements.find(
      (movement) =>
        !products.some((product) => product._id === movement.productId) ||
        !Number.isFinite(movement.quantity) ||
        movement.quantity === 0,
    );
    if (invalidMovement) {
      showToast("This recipe has an invalid stock item or quantity. Edit and save the recipe before issuing.");
      return;
    }
    const selfDeduction = movements.some(
      (movement) =>
        movement.quantity < 0 &&
        movement.productId === selectedIssueProduct._id &&
        movement.source === issueSource,
    );
    if (selfDeduction) {
      showToast(`This recipe takes the item from ${departmentLabel(issueSource)}. Choose a different receiving department.`);
      return;
    }

    setIssuing(true);
    const issueId = createId("production");
    const createdAt = new Date().toISOString();
    const issue = {
      _id: issueId,
      type: "productionIssue",
      mode: issueMode,
      productId: selectedIssueProduct._id,
      productName: selectedIssueProduct.name,
      productUnit: selectedIssueProduct.unit || "piece",
      quantity,
      fromSource: issueMode === "transfer" ? fromSource : "",
      destination: issueSource,
      notes: issueNotes.trim(),
      date: issueDateInput,
      recipe: issueMode === "recipe" ? activeRecipe : [],
      movements,
      issuedBy: currentUser?.username || "staff",
      createdAt,
    };

    try {
      if (editing) {
        await saveEdit(issue);
        showToast("Record updated and stock adjusted.");
        resetIssueForm();
        setMode("history");
      } else {
        const balances = await applyAll(movements, "productionIssue", issueId);
        movements.forEach((movement) => {
          movement.balanceAfter = balances.get(movementKey(movement));
          movement.balanceBefore = movement.balanceAfter - movement.quantity;
        });
        try {
          await db.put(issue);
        } catch (error) {
          await applyAll(netMovements(movements, []), "productionRollback", issueId);
          throw error;
        }
        //  await queueSyncDoc(db, issue);
        setIssueQuantity("");
        setIssueNotes("");
        setIssueDateInput(localDate());
        showToast(`${issueModes[issueMode].label}: ${formatNumber(quantity)} ${issue.productUnit} of ${issue.productName} to ${departmentLabel(issueSource)}`);
      }
      notifyStockChanged();
      await loadData();
    } catch (error) {
      console.error("Failed to save production issue", error);
      showToast(error.message || "Failed to save production issue");
    } finally {
      setIssuing(false);
    }
  };

  // Records saved before issue types existed did not store where the finished
  // stock went, so the person has to say before it can be taken back.
  const reversalOf = (issue) => {
    const movements = issue.mode
      ? issue.movements
      : [
        ...(issue.movements || []),
        {
          productId: issue.productId,
          name: issue.productName,
          unit: issue.productUnit,
          source: legacyDestination,
          quantity: Number(issue.quantity),
        },
      ];
    return netMovements(movements || [], []);
  };

  const deleteIssue = async (issue) => {
    if (issuing) return;
    if (!issue.mode && !legacyDestination) {
      showToast("Choose the department that received the finished stock.");
      return;
    }
    setIssuing(true);
    try {
      await changeRecord(
        issue,
        {
          ...issue,
          deletedAt: new Date().toISOString(),
          deletedBy: currentUser?.username || "staff",
        },
        reversalOf(issue),
        "productionDelete",
      );
      if (editing?._id === issue._id) resetIssueForm();
      setDeletingId("");
      showToast("Record deleted and stock reversed.");
      notifyStockChanged();
      await loadData();
    } catch (error) {
      console.error("Failed to delete production issue", error);
      showToast(error.message || "Failed to delete record");
    } finally {
      setIssuing(false);
    }
  };

  const typedQuantity = Number(issueQuantity) > 0 ? Number(issueQuantity) : 0;
  const previewMovements = editing
    ? netMovements(editing.movements || [], buildMovements(typedQuantity || editing.quantity))
    : buildMovements(typedQuantity || 1);
  const transferBlocked =
    issueMode === "transfer" && selectedIssueProduct && departmentOptions.length < 2;
  const balanceOf = (productId, source) =>
    getSourceStock(products.find((product) => product._id === productId), source);

  const today = localDate();
  const fromDay = filters.from ?? today;
  const toDay = filters.to ?? today;
  const historySearch = filters.search.trim().toLowerCase();
  const filteredIssues = issues.filter((issue) => {
    const day = issueDate(issue);
    const movements = issue.movements || [];
    const departments = [issue.destination, ...movements.map((movement) => movement.source)];
    const quantity = Number(issue.quantity) || 0;
    return (
      (!historySearch ||
        [
          issue.productName,
          issue.notes,
          issue.issuedBy,
          issue._id,
          ...movements.map((movement) => movement.name),
        ].some((value) => String(value || "").toLowerCase().includes(historySearch))) &&
      // Matches the item whether it was issued or used as an ingredient.
      (!filters.productId ||
        issue.productId === filters.productId ||
        movements.some((movement) => movement.productId === filters.productId)) &&
      (!filters.type || issueType(issue) === filters.type) &&
      (!filters.department || departments.includes(filters.department)) &&
      (!fromDay || day >= fromDay) &&
      (!toDay || day <= toDay) &&
      (!filters.minQuantity || quantity >= Number(filters.minQuantity)) &&
      (!filters.maxQuantity || quantity <= Number(filters.maxQuantity))
    );
  });
  const repeatIssue = (issue) => {
    if (!products.some((product) => product._id === issue.productId)) {
      showToast("That product no longer exists.");
      return;
    }
    setEditing(null);
    setIssueProductId(issue.productId);
    setIssueMode(issueType(issue));
    setFromSource(issue.fromSource || "");
    setIssueSource(issue.destination || "");
    setIssueQuantity(String(issue.quantity));
    setIssueNotes("");
    setIssueDateInput(localDate());
    setMode("issue");
  };
  const editIssue = (issue) => {
    if (!products.some((product) => product._id === issue.productId)) {
      showToast("That product no longer exists, so the record cannot be edited.");
      return;
    }
    repeatIssue(issue);
    setEditing(issue);
    setIssueNotes(issue.notes || "");
    setIssueDateInput(issueDate(issue));
  };
  const setFilter = (field, value) => {
    setFilters((current) => ({ ...current, [field]: value }));
    setHistoryLimit(30);
  };
  const exportCsv = () => {
    const rows = [
      ["Date", "Type", "Product", "Quantity", "Unit", "From", "To", "Issued by", "Notes", "Reference"],
      ...filteredIssues.map((issue) => [
        issueDate(issue),
        issueModes[issueType(issue)]?.label || issueType(issue),
        issue.productName,
        issue.quantity,
        issue.productUnit,
        issueFrom(issue),
        departmentLabel(issue.destination),
        issue.issuedBy,
        issue.notes || "",
        issue._id,
      ]),
    ];
    const csv = rows.map((row) => row.map(csvCell).join(",")).join("\r\n");
    const url = URL.createObjectURL(
      new Blob(["\uFEFF", csv], { type: "text/csv;charset=utf-8" }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = `issue-history-${fromDay || "start"}-to-${toDay || today}.csv`;
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 60000);
  };

  return (
    <div className="p-4 pb-12 max-w-6xl space-y-4 mx-auto">
      <header className={cardClass}>
        <h1 className="text-2xl font-bold text-slate-900">Kitchen production</h1>
        <p className="text-sm text-slate-500 mt-1">
          Maintain per-unit recipes, then produce, transfer or add stock to any
          department.
        </p>
        <div role="tablist" aria-label="Production sections" className="mt-4 h-12 overflow-y-hidden flex gap-1 overflow-x-auto border-b border-slate-200">
          {[
            ["issue", "Record issue"],
            ["recipe", "Manage recipes"],
            ["history", `History (${issues.length})`],
          ].map(([value, label]) => (
            <button
              key={value}
              type="button"
              role="tab"
              aria-selected={mode === value}
              onClick={() => setMode(value)}
              className={`-mb-px whitespace-nowrap border-b-2 px-4 py-2 text-sm font-semibold focus:outline-none focus-visible:ring-2 focus-visible:ring-[#14645b] ${mode === value ? "border-[#14645b] text-[#133e42]" : "border-transparent text-slate-500 hover:text-[#133e42]"}`}
            >
              {label}
            </button>
          ))}
        </div>
      </header>

      {mode === "recipe" && (
        <form className={`${cardClass} space-y-4`} onSubmit={saveRecipe}>
          <div>
            <h2 className="text-lg font-bold text-slate-900">Recipe per finished unit</h2>
            <p className="text-xs text-slate-500 mt-1">
              Recipe quantities use each stock item’s unit. Turn off the recipe to
              stop deductions while keeping its ingredients saved for later.
            </p>
          </div>
          <div className="block text-sm font-medium text-slate-700">
            <label htmlFor="recipe-product">Finished product</label>
            <ProductPicker
              id="recipe-product"
              className={`${inputClass} mt-1`}
              placeholder="Type to search products"
              products={products}
              value={recipeProductId}
              onChange={setRecipeProductId}
              hint={(product) => `${departmentLabel(product.source || "others")}${product.hasRecipe ? " · has recipe" : ""}`}
            />
          </div>

          {selectedRecipeProduct && (
            <div className="space-y-3">
              <label className="flex items-center gap-2 text-sm font-medium text-slate-700">
                <input
                  type="checkbox"
                  checked={recipeEnabled}
                  onChange={(event) => setRecipeEnabled(event.target.checked)}
                  className="h-4 w-4 rounded border-slate-300 text-blue-600"
                />
                Has recipe — deduct these ingredients when producing
              </label>
              {recipeLines.map((line, index) => (
                <div key={index} className="grid gap-2 sm:grid-cols-[1fr_150px_150px_auto]">
                  <ProductPicker
                    id={`ingredient-${index}`}
                    ariaLabel={`Ingredient ${index + 1}`}
                    className={inputClass}
                    placeholder="Type to search stock items"
                    products={products}
                    value={line.productId}
                    disabled={!recipeEnabled}
                    onChange={(productId) => handleRecipeLineChange(index, "productId", productId)}
                    hint={(product) =>
                      `${product._id === recipeProductId ? "This item · " : ""}${product.unit || "piece"} · ${getProductSources(product).map(departmentLabel).join(", ")} · stock ${formatNumber(product.stock)}`
                    }
                  />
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
                      <option key={source} value={source}>{departmentLabel(source)}</option>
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
      )}

      {mode === "issue" && (
        <form className={`${cardClass} space-y-4`} onSubmit={recordIssue}>
          <div>
            <h2 className="text-lg font-bold text-slate-900">
              {editing ? `Edit record: ${editing.productName}` : "Issue stock"}
            </h2>
            <p className="text-xs text-slate-500 mt-1">{issueModes[issueMode].help}</p>
          </div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <div className="block text-sm font-medium text-slate-700">
              <label htmlFor="issue-product">Product</label>
              <ProductPicker
                id="issue-product"
                className={`${inputClass} mt-1`}
                placeholder="Type to search products"
                products={products}
                value={issueProductId}
                onChange={handleIssueProductChange}
                hint={(product) => `${product.unit || "piece"} · stock ${formatNumber(product.stock)}`}
              />
            </div>
            <label className="block text-sm font-medium text-slate-700">
              Issue type
              <select
                className={`${inputClass} mt-1`}
                value={issueMode}
                onChange={(event) => setIssueMode(event.target.value)}
              >
                {Object.entries(issueModes).map(([value, { label }]) => (
                  <option key={value} value={value} disabled={value === "recipe" && !canProduce}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            {issueMode === "transfer" && (
              <label className="block text-sm font-medium text-slate-700">
                From
                <select
                  className={`${inputClass} mt-1`}
                  value={fromSource}
                  onChange={(event) => setFromSource(event.target.value)}
                  disabled={!selectedIssueProduct}
                >
                  {issueProductSources.map((source) => (
                    <option key={source} value={source}>
                      {departmentLabel(source)} · stock {formatNumber(balanceOf(issueProductId, source))}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label className="block text-sm font-medium text-slate-700">
              To
              <select
                className={`${inputClass} mt-1`}
                value={issueSource}
                onChange={(event) => setIssueSource(event.target.value)}
                disabled={!selectedIssueProduct}
              >
                {destinationOptions.map((source) => (
                  <option key={source} value={source}>
                    {departmentLabel(source)} · stock {formatNumber(balanceOf(issueProductId, source))}
                  </option>
                ))}
              </select>
            </label>
            <label className="block text-sm font-medium text-slate-700">
              Quantity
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
            <label className="block text-sm font-medium text-slate-700">
              Date
              <input
                className={`${inputClass} mt-1`}
                type="date"
                value={issueDateInput}
                onChange={(event) => setIssueDateInput(event.target.value)}
              />
            </label>
            <label className="block text-sm font-medium text-slate-700 sm:col-span-2 lg:col-span-3">
              Notes
              <textarea
                className={`${inputClass} mt-1`}
                rows={2}
                value={issueNotes}
                onChange={(event) => setIssueNotes(event.target.value)}
                placeholder="Optional: reason, who received it, batch details"
              />
            </label>
          </div>

          {transferBlocked && (
            <p className="text-sm text-amber-700">
              A transfer needs a second department, and none exists yet.
            </p>
          )}

          {selectedIssueProduct && !transferBlocked && (
            <div className="rounded-xl bg-slate-50 p-4">
              <h3 className="text-sm font-bold text-slate-800">
                {editing ? "Stock adjustments from this edit" : `Stock changes${typedQuantity ? "" : " per unit"}`}
              </h3>
              {editing && !previewMovements.length && (
                <p className="mt-2 text-sm text-slate-600">Stock will not change.</p>
              )}
              <ul className="mt-2 space-y-1 text-sm">
                {previewMovements.map((movement, index) => (
                  <li key={index} className="flex justify-between gap-3">
                    <span className="text-slate-600">
                      {movement.name} ({departmentLabel(movement.source)})
                      {(typedQuantity > 0 || editing) && (
                        <span className="block text-xs text-slate-400">
                          Balance {formatNumber(balanceOf(movement.productId, movement.source))} →{" "}
                          {formatNumber(balanceOf(movement.productId, movement.source) + movement.quantity)}
                        </span>
                      )}
                    </span>
                    <span className={movement.quantity < 0 ? "text-rose-700" : "text-emerald-700"}>
                      {movement.quantity > 0 ? "+" : ""}
                      {formatNumber(movement.quantity)} {movement.unit}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <button
            type="submit"
            disabled={issuing || loading || !selectedIssueProduct || transferBlocked}
            className="px-4 py-2.5 rounded-xl text-sm font-semibold bg-blue-600 text-white disabled:opacity-50"
          >
            {issuing ? "Saving…" : editing ? "Save changes" : "Record issue"}
          </button>
          {editing && (
            <button
              type="button"
              disabled={issuing}
              onClick={() => {
                resetIssueForm();
                setMode("history");
              }}
              className={`${outlineButton} ml-2`}
            >
              Cancel edit
            </button>
          )}
        </form>
      )}

      {mode === "history" && (
        <section className="space-y-4 rounded-2xl border border-[#d6e1df] bg-white p-6 shadow-sm">
          <div className="flex flex-col gap-3 border-b border-slate-100 pb-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="text-lg font-bold text-[#133e42]">Issue history</h2>
              <p className="text-xs text-slate-500">
                Stock produced, transferred and added, with every balance change.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" onClick={() => setFilters((current) => ({ ...current, from: "", to: "" }))} className={outlineButton}>
                All dates
              </button>
              <button type="button" onClick={exportCsv} disabled={!filteredIssues.length} className={outlineButton}>
                Export CSV
              </button>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <label className="text-xs font-semibold text-slate-600">
              Search
              <input
                className={filterClass}
                value={filters.search}
                onChange={(event) => setFilter("search", event.target.value)}
                placeholder="Product, notes or user"
              />
            </label>
            <div className="text-xs font-semibold text-slate-600">
              <label htmlFor="history-product">Item</label>
              <ProductPicker
                id="history-product"
                className={filterClass}
                placeholder="All items (type to search)"
                products={products}
                value={filters.productId}
                onChange={(productId) => setFilter("productId", productId)}
              />
            </div>
            <label className="text-xs font-semibold text-slate-600">
              Type
              <select className={`${filterClass} bg-white`} value={filters.type} onChange={(event) => setFilter("type", event.target.value)}>
                <option value="">All types</option>
                {Object.entries(issueModes).map(([value, { label }]) => (
                  <option key={value} value={value}>{label}</option>
                ))}
              </select>
            </label>
            <label className="text-xs font-semibold text-slate-600">
              Department
              <select className={`${filterClass} bg-white`} value={filters.department} onChange={(event) => setFilter("department", event.target.value)}>
                <option value="">All departments</option>
                {allDepartments.map((source) => (
                  <option key={source} value={source}>{departmentLabel(source)}</option>
                ))}
              </select>
            </label>
            <label className="text-xs font-semibold text-slate-600">
              From date
              <input type="date" className={filterClass} value={fromDay} onChange={(event) => setFilter("from", event.target.value)} />
            </label>
            <label className="text-xs font-semibold text-slate-600">
              To date
              <input type="date" className={filterClass} value={toDay} onChange={(event) => setFilter("to", event.target.value)} />
            </label>
            {[["minQuantity", "Minimum quantity"], ["maxQuantity", "Maximum quantity"]].map(([field, label]) => (
              <label key={field} className="text-xs font-semibold text-slate-600">
                {label}
                <input type="number" min="0" step="any" className={filterClass} value={filters[field]} onChange={(event) => setFilter(field, event.target.value)} />
              </label>
            ))}
            <button
              type="button"
              onClick={() => {
                setFilters(emptyFilters);
                setHistoryLimit(30);
              }}
              className="self-end rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50"
            >
              Reset to today
            </button>
          </div>

          <p className="text-xs text-slate-500">
            Showing {filteredIssues.length} of {issues.length} records
          </p>

          <div className="overflow-x-auto rounded-xl border border-slate-200">
            <table className="w-full min-w-[1100px] text-left text-sm">
              <thead className="bg-[#eaf3ef] text-xs uppercase text-slate-600">
                <tr>
                  {["Date", "Type", "Product", "Quantity", "From", "To", "Issued by", "Notes", "Action"].map((heading) => (
                    <th key={heading} className="p-3">{heading}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredIssues.length === 0 && (
                  <tr>
                    <td colSpan={9} className="p-6 text-center text-sm text-slate-500">
                      {issues.length ? "No issues match these filters. Choose All dates to see earlier records." : "No issues recorded yet."}
                    </td>
                  </tr>
                )}
                {filteredIssues.slice(0, historyLimit).map((issue) => {
                  const type = issueType(issue);
                  const expanded = expandedIssueId === issue._id;
                  return (
                    <React.Fragment key={issue._id}>
                      <tr className="hover:bg-slate-50">
                        <td className="p-3 whitespace-nowrap">
                          {issueDate(issue)}
                          <span className="block text-xs text-slate-400">
                            Saved {new Date(issue.createdAt).toLocaleString()}
                          </span>
                        </td>
                        <td className="p-3">
                          <span className={`inline-block whitespace-nowrap rounded-full px-2 py-1 text-xs font-semibold ${typeStyles[type] || ""}`}>
                            {issueModes[type]?.label || type}
                          </span>
                        </td>
                        <td className="p-3 font-semibold text-slate-800">{issue.productName}</td>
                        <td className="p-3 whitespace-nowrap">{formatNumber(issue.quantity)} {issue.productUnit}</td>
                        <td className="p-3">{issueFrom(issue)}</td>
                        <td className="p-3">{departmentLabel(issue.destination)}</td>
                        <td className="p-3">{issue.issuedBy}</td>
                        <td className="p-3 max-w-[220px] truncate" title={issue.notes}>{issue.notes || "—"}</td>
                        <td className="p-3">
                          <button type="button" aria-expanded={expanded} onClick={() => setExpandedIssueId(expanded ? "" : issue._id)} className={outlineButton}>
                            {expanded ? "Hide" : "Details"}
                          </button>
                          <button type="button" onClick={() => repeatIssue(issue)} className={`${outlineButton} ml-2`}>
                            Repeat
                          </button>
                          <button
                            type="button"
                            onClick={() => editIssue(issue)}
                            disabled={!issue.mode || issuing}
                            title={issue.mode ? undefined : "Older record: delete it and record it again"}
                            className={`${outlineButton} ml-2`}
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setDeletingId(issue._id);
                              setLegacyDestination("");
                            }}
                            disabled={issuing}
                            className="ml-2 rounded-lg border border-red-200 bg-white px-3 py-1.5 text-xs font-semibold text-red-700 hover:bg-red-50 disabled:opacity-50"
                          >
                            Delete
                          </button>
                        </td>
                      </tr>
                      {deletingId === issue._id && (
                        <tr className="bg-red-50">
                          <td colSpan={9} className="p-3 space-y-2">
                            <p className="font-semibold text-red-800">
                              Delete this record and reverse its stock changes?
                            </p>
                            {!issue.mode && (
                              <label className="block text-xs font-semibold text-slate-600">
                                Department that received the finished stock
                                <select className={`${filterClass} block max-w-xs bg-white`} value={legacyDestination} onChange={(event) => setLegacyDestination(event.target.value)}>
                                  <option value="">Select department</option>
                                  {allDepartments.map((source) => (
                                    <option key={source} value={source}>{departmentLabel(source)}</option>
                                  ))}
                                </select>
                              </label>
                            )}
                            {(issue.mode || legacyDestination) && (
                              <ul>
                                {reversalOf(issue).map((movement) => (
                                  <li key={movementKey(movement)}>
                                    {movement.name} ({departmentLabel(movement.source)}): {movement.quantity > 0 ? "+" : ""}
                                    {formatNumber(movement.quantity)} {movement.unit}
                                  </li>
                                ))}
                              </ul>
                            )}
                            <div className="flex gap-2">
                              <button type="button" onClick={() => deleteIssue(issue)} disabled={issuing} className="rounded-lg bg-red-700 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50">
                                {issuing ? "Deleting…" : "Delete and reverse stock"}
                              </button>
                              <button type="button" onClick={() => setDeletingId("")} className={outlineButton}>
                                Cancel
                              </button>
                            </div>
                          </td>
                        </tr>
                      )}
                      {expanded && (
                        <tr className="bg-slate-50">
                          <td colSpan={9} className="p-3 space-y-2">
                            <table className="w-full max-w-2xl text-sm">
                              <thead className="text-xs uppercase text-slate-500">
                                <tr>
                                  {["Item", "Department", "Change", "Before", "After"].map((heading) => (
                                    <th key={heading} className="py-1 pr-3 text-left">{heading}</th>
                                  ))}
                                </tr>
                              </thead>
                              <tbody>
                                {(issue.movements || []).map((movement, index) => (
                                  <tr key={index}>
                                    <td className="py-1 pr-3">{movement.name}</td>
                                    <td className="py-1 pr-3">{departmentLabel(movement.source)}</td>
                                    <td className={`py-1 pr-3 ${movement.quantity < 0 ? "text-rose-700" : "text-emerald-700"}`}>
                                      {movement.quantity > 0 ? "+" : ""}
                                      {formatNumber(movement.quantity)} {movement.unit}
                                    </td>
                                    <td className="py-1 pr-3">{movement.balanceBefore === undefined ? "—" : formatNumber(movement.balanceBefore)}</td>
                                    <td className="py-1 pr-3">{movement.balanceAfter === undefined ? "—" : formatNumber(movement.balanceAfter)}</td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                            {issue.notes && <p className="whitespace-pre-wrap text-slate-600">{issue.notes}</p>}
                            {issue.editedAt && (
                              <p className="text-xs text-slate-500">
                                Edited by {issue.editedBy} on {new Date(issue.editedAt).toLocaleString()}
                              </p>
                            )}
                            <p className="text-xs text-slate-400">Reference: {issue._id}</p>
                            {!issue.mode && (
                              <p className="text-xs text-slate-400">
                                Older record: only the ingredient deductions were stored.
                              </p>
                            )}
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
          {filteredIssues.length > historyLimit && (
            <button type="button" onClick={() => setHistoryLimit((current) => current + 30)} className={outlineButton}>
              Show more
            </button>
          )}
        </section>
      )}
    </div>
  );
}

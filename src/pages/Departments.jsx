
import React, { useEffect, useMemo, useState } from "react";
import PouchDB from "pouchdb-browser";

// --------------------------------------------------
// DATABASE
// --------------------------------------------------

const db = new PouchDB("freezer_stock_db");

const DEPARTMENTS = [
  { key: "freezer", name: "Deep Freezer" },
  { key: "butchery", name: "Butchery" },
  { key: "kitchen", name: "Kitchen" },
];

const DEPARTMENT_KEYS = DEPARTMENTS.map((d) => d.key);

const getDepartmentName = (key) => {
  if (key === "customer") return "Customer";
  return DEPARTMENTS.find((d) => d.key === key)?.name || key;
};

const todayLocal = () => {
  const date = new Date();
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");

  return `${year}-${month}-${day}`;
};

const createId = (prefix) =>
  `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

const formatNumber = (value) =>
  Number(value || 0).toLocaleString("en-KE", {
    maximumFractionDigits: 3,
  });

const emptyStock = () => ({
  freezer: 0,
  butchery: 0,
  kitchen: 0,
});

// --------------------------------------------------
// MAIN COMPONENT
// --------------------------------------------------

export default function FreezerStock() {
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const [activeDepartment, setActiveDepartment] = useState("freezer");

  const [defaultItemId, setDefaultItemId] = useState(
    () => localStorage.getItem("freezer_default_item") || ""
  );

  const [search, setSearch] = useState("");
  const [notice, setNotice] = useState(null);

  // Expandable sections
  const [showMovementForm, setShowMovementForm] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [showAddItem, setShowAddItem] = useState(false);

  // New item form
  const [newItemName, setNewItemName] = useState("");

  // Movement form
  const [movementForm, setMovementForm] = useState({
    itemId: "",
    action: "add",
    quantity: "",
    from: "freezer",
    to: "freezer",
    date: todayLocal(),
    note: "",
  });

  // Sell form
  const [sellDialog, setSellDialog] = useState(null);
  const [sellItemId, setSellItemId] = useState("");
  const [sellQuantity, setSellQuantity] = useState("");

  // History filters
  const [historyFilters, setHistoryFilters] = useState({
    itemId: "",
    department: "",
    action: "",
    fromDate: "",
    toDate: "",
  });

  // --------------------------------------------------
  // NOTIFICATIONS
  // --------------------------------------------------

  const notify = (message, type = "success") => {
    setNotice({ message, type });

    window.clearTimeout(notify.timeout);
    notify.timeout = window.setTimeout(() => {
      setNotice(null);
    }, 3500);
  };

  // --------------------------------------------------
  // LOAD ITEMS
  // --------------------------------------------------

  const loadItems = async () => {
    try {
      const result = await db.allDocs({
        include_docs: true,
      });

      const loadedItems = result.rows
        .map((row) => row.doc)
        .filter((doc) => doc && doc.type === "freezer_item")
        .map((item) => ({
          ...item,
          stock: {
            ...emptyStock(),
            ...(item.stock || {}),
          },
          movements: Array.isArray(item.movements)
            ? item.movements
            : [],
        }))
        .sort((a, b) => a.name.localeCompare(b.name));

      setItems(loadedItems);
    } catch (error) {
      console.error("Failed to load freezer items:", error);
      notify("Could not load stock items.", "error");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadItems();

    const changes = db
      .changes({
        since: "now",
        live: true,
        include_docs: false,
      })
      .on("change", () => {
        loadItems();
      })
      .on("error", (error) => {
        console.error("PouchDB changes error:", error);
      });

    return () => {
      changes.cancel();
    };
  }, []);

  // Set the first available item as the default dashboard item.
  useEffect(() => {
    if (!items.length) {
      if (defaultItemId) {
        setDefaultItemId("");
        localStorage.removeItem("freezer_default_item");
      }
      return;
    }

    const savedItemExists = items.some(
      (item) => item._id === defaultItemId
    );

    if (!savedItemExists) {
      const firstItemId = items[0]._id;

      setDefaultItemId(firstItemId);
      localStorage.setItem("freezer_default_item", firstItemId);
    }
  }, [items, defaultItemId]);

  const defaultItem = items.find(
    (item) => item._id === defaultItemId
  );

  const selectDefaultItem = (id) => {
    setDefaultItemId(id);
    localStorage.setItem("freezer_default_item", id);
  };

  // --------------------------------------------------
  // ADD ITEM
  // --------------------------------------------------

  const handleAddItem = async (event) => {
    event.preventDefault();

    const name = newItemName.trim();

    if (!name) {
      notify("Enter an item name.", "error");
      return;
    }

    const duplicate = items.some(
      (item) => item.name.toLowerCase() === name.toLowerCase()
    );

    if (duplicate) {
      notify("An item with this name already exists.", "error");
      return;
    }

    setBusy(true);

    try {
      const item = {
        _id: createId("item"),
        type: "freezer_item",
        name,
        stock: emptyStock(),
        movements: [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      await db.put(item);

      setNewItemName("");
      setShowAddItem(false);

      await loadItems();

      notify("Item added successfully.");
    } catch (error) {
      console.error("Add item error:", error);
      notify("Could not add item.", "error");
    } finally {
      setBusy(false);
    }
  };

  // --------------------------------------------------
  // SAVE MOVEMENT
  // --------------------------------------------------

  const saveMovement = async ({
    itemId,
    quantity,
    action,
    from,
    to,
    date,
    note = "",
  }) => {
    const qty = Number(quantity);

    if (!itemId) {
      throw new Error("Select an item.");
    }

    if (!Number.isFinite(qty) || qty <= 0) {
      throw new Error("Enter a valid quantity greater than zero.");
    }

    if (!date) {
      throw new Error("Select a movement date.");
    }

    if (!["add", "issue", "sell"].includes(action)) {
      throw new Error("Invalid movement type.");
    }

    if (!DEPARTMENT_KEYS.includes(to) && to !== "customer") {
      throw new Error("Select a valid destination.");
    }

    if (
      action !== "add" &&
      !DEPARTMENT_KEYS.includes(from)
    ) {
      throw new Error("Select a valid source department.");
    }

    if (action === "add" && !DEPARTMENT_KEYS.includes(to)) {
      throw new Error("Select the department receiving stock.");
    }

    if (action === "issue" && from === to) {
      throw new Error("Source and destination must be different.");
    }

    // Retry revision conflicts so the latest document is updated.
    let saved = false;
    let lastError = null;

    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        const item = await db.get(itemId);

        if (item.type !== "freezer_item") {
          throw new Error("The selected item does not exist.");
        }

        const stock = {
          ...emptyStock(),
          ...(item.stock || {}),
        };

        if (action !== "add") {
          const available = Number(stock[from] || 0);

          if (qty > available) {
            throw new Error(
              `Insufficient stock. Only ${formatNumber(
                available
              )} available in ${getDepartmentName(from)}.`
            );
          }

          stock[from] = available - qty;
        }

        if (action === "add" || action === "issue") {
          stock[to] = Number(stock[to] || 0) + qty;
        }

        // Prevent accidental negative balances.
        for (const key of DEPARTMENT_KEYS) {
          if (stock[key] < 0) {
            throw new Error("Stock cannot be negative.");
          }
        }

        const movement = {
          id: createId("movement"),
          itemId: item._id,
          itemName: item.name,
          action,
          quantity: qty,
          from: action === "add" ? null : from,
          to,
          date,
          note: String(note || "").trim(),
          createdAt: new Date().toISOString(),
        };

        const updatedItem = {
          ...item,
          stock,
          movements: [
            ...(Array.isArray(item.movements) ? item.movements : []),
            movement,
          ],
          updatedAt: new Date().toISOString(),
        };

        await db.put(updatedItem);

        saved = true;
        break;
      } catch (error) {
        lastError = error;

        if (error.status === 409 && attempt < 4) {
          continue;
        }

        throw error;
      }
    }

    if (!saved) {
      throw lastError || new Error("Could not save movement.");
    }

    await loadItems();
  };

  // --------------------------------------------------
  // MOVEMENT FORM
  // --------------------------------------------------

  const handleMovementSubmit = async (event) => {
    event.preventDefault();

    if (busy) return;

    setBusy(true);

    try {
      const isAdd = movementForm.action === "add";

      await saveMovement({
        itemId: movementForm.itemId,
        quantity: movementForm.quantity,
        action: movementForm.action,
        from: isAdd ? null : movementForm.from,
        to: movementForm.to,
        date: movementForm.date,
        note: movementForm.note,
      });

      notify("Stock movement recorded successfully.");

      setMovementForm({
        itemId: "",
        action: "add",
        quantity: "",
        from: "freezer",
        to: "freezer",
        date: todayLocal(),
        note: "",
      });

      setShowMovementForm(false);
    } catch (error) {
      console.error("Movement error:", error);
      notify(error.message || "Could not record movement.", "error");
    } finally {
      setBusy(false);
    }
  };

  // --------------------------------------------------
  // SELL STOCK
  // --------------------------------------------------

  const openSell = (item, department) => {
    setSellDialog({ department });
    setSellItemId(item._id);
    setSellQuantity("");
  };

  const availableSellItems = useMemo(() => {
    if (!sellDialog) return [];

    return items.filter(
      (item) =>
        Number(item.stock?.[sellDialog.department] || 0) > 0
    );
  }, [items, sellDialog]);

  const handleSell = async (event) => {
    event.preventDefault();

    if (!sellDialog || busy) return;

    setBusy(true);

    try {
      await saveMovement({
        itemId: sellItemId,
        quantity: sellQuantity,
        action: "sell",
        from: sellDialog.department,
        to: "customer",
        date: todayLocal(),
        note: "",
      });

      notify("Sale recorded successfully.");

      setSellDialog(null);
      setSellItemId("");
      setSellQuantity("");
    } catch (error) {
      console.error("Sale error:", error);
      notify(error.message || "Could not record sale.", "error");
    } finally {
      setBusy(false);
    }
  };

  // --------------------------------------------------
  // SEARCH AND FILTER ITEMS
  // --------------------------------------------------

  const filteredItems = useMemo(() => {
    const query = search.trim().toLowerCase();

    return items.filter((item) =>
      item.name.toLowerCase().includes(query)
    );
  }, [items, search]);

  // --------------------------------------------------
  // MOVEMENT HISTORY
  // --------------------------------------------------

  const allMovements = useMemo(() => {
    return items
      .flatMap((item) =>
        (item.movements || []).map((movement) => ({
          ...movement,
          itemName: item.name,
          itemId: item._id,
        }))
      )
      .sort((a, b) => {
        const dateA = new Date(
          `${a.date || "2000-01-01"}T00:00:00`
        ).getTime();

        const dateB = new Date(
          `${b.date || "2000-01-01"}T00:00:00`
        ).getTime();

        return dateB - dateA;
      });
  }, [items]);

  const filteredMovements = useMemo(() => {
    return allMovements.filter((movement) => {
      const filters = historyFilters;

      if (
        filters.itemId &&
        movement.itemId !== filters.itemId
      ) {
        return false;
      }

      if (filters.action && movement.action !== filters.action) {
        return false;
      }

      if (filters.fromDate && movement.date < filters.fromDate) {
        return false;
      }

      if (filters.toDate && movement.date > filters.toDate) {
        return false;
      }

      if (filters.department) {
        const matches =
          movement.from === filters.department ||
          movement.to === filters.department;

        if (!matches) return false;
      }

      return true;
    });
  }, [allMovements, historyFilters]);

  const resetHistoryFilters = () => {
    setHistoryFilters({
      itemId: "",
      department: "",
      action: "",
      fromDate: "",
      toDate: "",
    });
  };

  // --------------------------------------------------
  // TOTAL STOCK
  // --------------------------------------------------

  const totalStock = useMemo(() => {
    return items.reduce(
      (total, item) =>
        total +
        DEPARTMENT_KEYS.reduce(
          (sum, key) => sum + Number(item.stock?.[key] || 0),
          0
        ),
      0
    );
  }, [items]);

  // --------------------------------------------------
  // RENDER
  // --------------------------------------------------

  return (
    <div className="fs-page">
      <style>{styles}</style>

      {/* NOTIFICATION */}
      {notice && (
        <div
          className={`fs-notice ${
            notice.type === "error" ? "error" : "success"
          }`}
        >
          <span>
            {notice.type === "error" ? "⚠" : "✓"}
          </span>
          {notice.message}
        </div>
      )}

      {/* HEADER */}
      <div className="fs-header">
        <div>
          <div className="fs-eyebrow">INVENTORY MANAGEMENT</div>
          <h1>Freezer & Department Stock</h1>
          <p>
            Manage stock across your freezer, butchery and kitchen.
          </p>
        </div>

        <button
          type="button"
          className="fs-primary-button"
          onClick={() => setShowAddItem((value) => !value)}
        >
          <span>＋</span> Add Item
        </button>
      </div>

      {/* ADD ITEM FORM */}
      {showAddItem && (
        <section className="fs-panel fs-add-panel">
          <div className="fs-panel-heading">
            <div>
              <h3>Add New Item</h3>
              <p>Create an item shared across all departments.</p>
            </div>

            <button
              type="button"
              className="fs-close-button"
              onClick={() => setShowAddItem(false)}
            >
              ×
            </button>
          </div>

          <form onSubmit={handleAddItem} className="fs-inline-form">
            <div className="fs-field fs-grow">
              <label>Item name</label>
              <input
                type="text"
                value={newItemName}
                onChange={(e) => setNewItemName(e.target.value)}
                placeholder="e.g. Beef, Chicken, Fish"
                required
              />
            </div>

            <button
              type="submit"
              className="fs-primary-button"
              disabled={busy}
            >
              {busy ? "Saving..." : "Save Item"}
            </button>
          </form>
        </section>
      )}

      {/* DEFAULT ITEM DASHBOARD */}
      <section className="fs-dashboard">
        <div className="fs-dashboard-heading">
          <div>
            <h3>Stock Overview</h3>
            <p>
              Department balances for your selected dashboard item.
            </p>
          </div>

          <div className="fs-default-select">
            <label>Dashboard item</label>
            <select
              value={defaultItemId}
              onChange={(e) => selectDefaultItem(e.target.value)}
              disabled={!items.length}
            >
              {!items.length && <option value="">No items yet</option>}

              {items.map((item) => (
                <option key={item._id} value={item._id}>
                  {item.name}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="flex gap-1.5 w-full">
          {DEPARTMENTS.map((department) => (
            <div
              className={`w-full fs-summary-card ${department.key}`}
              key={department.key}
              onClick={() => setActiveDepartment(department.key)}
            >
              <div className="fs-summary-top">
                <span className="fs-summary-icon">
                  {department.key === "freezer"
                    ? "❄"
                    : department.key === "butchery"
                    ? "🥩"
                    : "🍲"}
                </span>
                <span className="fs-summary-label">
                  {department.name}
                </span>
              </div>

              <div className="fs-summary-value">
                {formatNumber(
                  defaultItem?.stock?.[department.key] || 0
                )}
              </div>

              <div className="fs-summary-item">
                {defaultItem
                  ? defaultItem.name
                  : "Select a dashboard item"}
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* INVENTORY PANEL */}
      <section className="fs-panel">
        <div className="fs-panel-heading fs-inventory-heading">
          <div>
            <h3>{getDepartmentName(activeDepartment)} Inventory</h3>
            <p>
              {filteredItems.length} item
              {filteredItems.length === 1 ? "" : "s"} in the inventory
            </p>
          </div>

          <div className="fs-search">
            <span>⌕</span>
            <input
              type="search"
              placeholder="Search items..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
        </div>

        {loading ? (
          <div className="fs-empty">
            <div className="fs-loader" />
            Loading inventory...
          </div>
        ) : items.length === 0 ? (
          <div className="fs-empty">
            <div className="fs-empty-icon">📦</div>
            <h3>No items yet</h3>
            <p>Add your first item to start managing stock.</p>
            <button
              type="button"
              className="fs-primary-button"
              onClick={() => setShowAddItem(true)}
            >
              Add First Item
            </button>
          </div>
        ) : filteredItems.length === 0 ? (
          <div className="fs-empty">
            No items match your search.
          </div>
        ) : (
          <div className="fs-table-wrap">
            <table className="fs-table">
              <thead>
                <tr>
                  <th>Item</th>
                  <th>Deep Freezer</th>
                  <th>Butchery</th>
                  <th>Kitchen</th>
                  <th>Current Balance</th>
                  <th>Action</th>
                </tr>
              </thead>

              <tbody>
                {filteredItems.map((item) => {
                  const balance = Number(
                    item.stock?.[activeDepartment] || 0
                  );

                  const itemTotal = DEPARTMENT_KEYS.reduce(
                    (sum, key) =>
                      sum + Number(item.stock?.[key] || 0),
                    0
                  );

                  return (
                    <tr key={item._id}>
                      <td>
                        <div className="fs-item-name">
                          <span className="fs-item-dot" />
                          <strong>{item.name}</strong>
                        </div>
                      </td>

                      {DEPARTMENT_KEYS.map((key) => (
                        <td key={key}>
                          <span
                            className={
                              key === activeDepartment
                                ? "fs-active-balance"
                                : "fs-normal-balance"
                            }
                          >
                            {formatNumber(item.stock?.[key] || 0)}
                          </span>
                        </td>
                      ))}

                      <td>
                        <strong>{formatNumber(balance)}</strong>
                        <span className="fs-unit-note">
                          {" "}
                          in {getDepartmentName(activeDepartment)}
                        </span>
                      </td>

                      <td>
                        {activeDepartment === "butchery" ||
                        activeDepartment === "kitchen" ? (
                          <button
                            type="button"
                            className="fs-sell-button"
                            disabled={balance <= 0}
                            onClick={() =>
                              openSell(item, activeDepartment)
                            }
                          >
                            Sell
                          </button>
                        ) : (
                          <span className="fs-total-note">
                            Total: {formatNumber(itemTotal)}
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        <div className="fs-inventory-footer">
          <span>
            Overall stock across all departments
          </span>
          <strong>{formatNumber(totalStock)}</strong>
        </div>
      </section>

      {/* RECORD MOVEMENT - COLLAPSIBLE */}
      <section className="fs-panel fs-collapsible">
        <button
          type="button"
          className="fs-expand-heading"
          onClick={() =>
            setShowMovementForm((value) => !value)
          }
          aria-expanded={showMovementForm}
        >
          <div className="fs-expand-title">
            <span className="fs-expand-icon">↔</span>
            <div>
              <h3>Record Stock Movement</h3>
              <p>Add stock or transfer stock between departments.</p>
            </div>
          </div>

          <span className={`fs-chevron ${showMovementForm ? "open" : ""}`}>
            ▾
          </span>
        </button>

        {showMovementForm && (
          <form
            onSubmit={handleMovementSubmit}
            className="fs-movement-form"
          >
            <div className="fs-form-grid">
              <div className="fs-field">
                <label>Movement type</label>
                <select
                  value={movementForm.action}
                  onChange={(e) =>
                    setMovementForm((old) => ({
                      ...old,
                      action: e.target.value,
                    }))
                  }
                >
                  <option value="add">Add New Stock</option>
                  <option value="issue">Transfer Between Departments</option>
                </select>
              </div>

              <div className="fs-field">
                <label>Item</label>
                <select
                  value={movementForm.itemId}
                  onChange={(e) =>
                    setMovementForm((old) => ({
                      ...old,
                      itemId: e.target.value,
                    }))
                  }
                  required
                >
                  <option value="">Select item</option>
                  {items.map((item) => (
                    <option key={item._id} value={item._id}>
                      {item.name}
                    </option>
                  ))}
                </select>
              </div>

              {movementForm.action === "issue" && (
                <div className="fs-field">
                  <label>From department</label>
                  <select
                    value={movementForm.from}
                    onChange={(e) =>
                      setMovementForm((old) => ({
                        ...old,
                        from: e.target.value,
                      }))
                    }
                  >
                    {DEPARTMENTS.map((department) => (
                      <option
                        key={department.key}
                        value={department.key}
                      >
                        {department.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="fs-field">
                <label>
                  {movementForm.action === "add"
                    ? "Receiving department"
                    : "To department"}
                </label>
                <select
                  value={movementForm.to}
                  onChange={(e) =>
                    setMovementForm((old) => ({
                      ...old,
                      to: e.target.value,
                    }))
                  }
                >
                  {DEPARTMENTS.map((department) => (
                    <option
                      key={department.key}
                      value={department.key}
                    >
                      {department.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="fs-field">
                <label>Quantity</label>
                <input
                  type="number"
                  min="0.001"
                  step="any"
                  value={movementForm.quantity}
                  onChange={(e) =>
                    setMovementForm((old) => ({
                      ...old,
                      quantity: e.target.value,
                    }))
                  }
                  placeholder="Enter quantity"
                  required
                />
              </div>

              <div className="fs-field">
                <label>Date</label>
                <input
                  type="date"
                  value={movementForm.date}
                  onChange={(e) =>
                    setMovementForm((old) => ({
                      ...old,
                      date: e.target.value,
                    }))
                  }
                  required
                />
              </div>

              <div className="fs-field fs-full-width">
                <label>Note (optional)</label>
                <input
                  type="text"
                  value={movementForm.note}
                  onChange={(e) =>
                    setMovementForm((old) => ({
                      ...old,
                      note: e.target.value,
                    }))
                  }
                  placeholder="Add a description..."
                />
              </div>
            </div>

            {movementForm.action === "issue" && (
              <div className="fs-info">
                Stock will be deducted from{" "}
                <strong>
                  {getDepartmentName(movementForm.from)}
                </strong>{" "}
                and added to{" "}
                <strong>{getDepartmentName(movementForm.to)}</strong>.
              </div>
            )}

            <div className="fs-form-actions">
              <button
                type="button"
                className="fs-secondary-button"
                onClick={() => setShowMovementForm(false)}
              >
                Cancel
              </button>

              <button
                type="submit"
                className="fs-primary-button"
                disabled={busy || !items.length}
              >
                {busy ? "Saving..." : "Save Movement"}
              </button>
            </div>
          </form>
        )}
      </section>

      {/* MOVEMENT HISTORY - COLLAPSIBLE */}
      <section className="fs-panel fs-collapsible">
        <button
          type="button"
          className="fs-expand-heading"
          onClick={() => setShowHistory((value) => !value)}
          aria-expanded={showHistory}
        >
          <div className="fs-expand-title">
            <span className="fs-expand-icon">▤</span>
            <div>
              <h3>Movement History</h3>
              <p>
                View stock additions, transfers and sales.
              </p>
            </div>
            <span className="fs-history-count">
              {allMovements.length}
            </span>
          </div>

          <span className={`fs-chevron ${showHistory ? "open" : ""}`}>
            ▾
          </span>
        </button>

        {showHistory && (
          <div className="fs-history-content">
            <div className="fs-history-filters">
              <div className="fs-field">
                <label>Item</label>
                <select
                  value={historyFilters.itemId}
                  onChange={(e) =>
                    setHistoryFilters((old) => ({
                      ...old,
                      itemId: e.target.value,
                    }))
                  }
                >
                  <option value="">All items</option>
                  {items.map((item) => (
                    <option key={item._id} value={item._id}>
                      {item.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="fs-field">
                <label>Department</label>
                <select
                  value={historyFilters.department}
                  onChange={(e) =>
                    setHistoryFilters((old) => ({
                      ...old,
                      department: e.target.value,
                    }))
                  }
                >
                  <option value="">All departments</option>
                  {DEPARTMENTS.map((department) => (
                    <option
                      key={department.key}
                      value={department.key}
                    >
                      {department.name}
                    </option>
                  ))}
                  <option value="customer">Customer</option>
                </select>
              </div>

              <div className="fs-field">
                <label>Action</label>
                <select
                  value={historyFilters.action}
                  onChange={(e) =>
                    setHistoryFilters((old) => ({
                      ...old,
                      action: e.target.value,
                    }))
                  }
                >
                  <option value="">All actions</option>
                  <option value="add">Stock Added</option>
                  <option value="issue">Transfer</option>
                  <option value="sell">Sale</option>
                </select>
              </div>

              <div className="fs-field">
                <label>From date</label>
                <input
                  type="date"
                  value={historyFilters.fromDate}
                  onChange={(e) =>
                    setHistoryFilters((old) => ({
                      ...old,
                      fromDate: e.target.value,
                    }))
                  }
                />
              </div>

              <div className="fs-field">
                <label>To date</label>
                <input
                  type="date"
                  value={historyFilters.toDate}
                  onChange={(e) =>
                    setHistoryFilters((old) => ({
                      ...old,
                      toDate: e.target.value,
                    }))
                  }
                />
              </div>

              <button
                type="button"
                className="fs-clear-button"
                onClick={resetHistoryFilters}
              >
                Clear filters
              </button>
            </div>

            <div className="fs-history-result">
              Showing {filteredMovements.length} of{" "}
              {allMovements.length} movements
            </div>

            {filteredMovements.length === 0 ? (
              <div className="fs-empty fs-history-empty">
                No movements found.
              </div>
            ) : (
              <div className="fs-table-wrap">
                <table className="fs-table fs-history-table">
                  <thead>
                    <tr>
                      <th>Date</th>
                      <th>Item</th>
                      <th>Action</th>
                      <th>From</th>
                      <th>To</th>
                      <th>Quantity</th>
                      <th>Note</th>
                    </tr>
                  </thead>

                  <tbody>
                    {filteredMovements.map((movement) => (
                      <tr key={movement.id}>
                        <td>{movement.date}</td>

                        <td>
                          <strong>{movement.itemName}</strong>
                        </td>

                        <td>
                          <span
                            className={`fs-action-badge ${movement.action}`}
                          >
                            {movement.action === "add"
                              ? "Stock Added"
                              : movement.action === "issue"
                              ? "Transfer"
                              : "Sale"}
                          </span>
                        </td>

                        <td>
                          {movement.from
                            ? getDepartmentName(movement.from)
                            : "External"}
                        </td>

                        <td>{getDepartmentName(movement.to)}</td>

                        <td>
                          <strong>
                            {formatNumber(movement.quantity)}
                          </strong>
                        </td>

                        <td>{movement.note || "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </section>

      {/* SELL DIALOG */}
      {sellDialog && (
        <div
          className="fs-modal-overlay"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) {
              setSellDialog(null);
            }
          }}
        >
          <div className="fs-modal">
            <div className="fs-modal-header">
              <div>
                <h3>Sell Stock</h3>
                <p>
                  {getDepartmentName(sellDialog.department)}
                </p>
              </div>

              <button
                type="button"
                className="fs-close-button"
                onClick={() => setSellDialog(null)}
              >
                ×
              </button>
            </div>

            <form onSubmit={handleSell}>
              <div className="fs-field">
                <label>Item</label>
                <select
                  value={sellItemId}
                  onChange={(e) => setSellItemId(e.target.value)}
                  required
                >
                  <option value="">Select item</option>

                  {availableSellItems.map((item) => (
                    <option key={item._id} value={item._id}>
                      {item.name} —{" "}
                      {formatNumber(
                        item.stock?.[sellDialog.department] || 0
                      )}{" "}
                      available
                    </option>
                  ))}
                </select>
              </div>

              <div className="fs-field">
                <label>Quantity</label>
                <input
                  type="number"
                  min="0.001"
                  step="any"
                  value={sellQuantity}
                  onChange={(e) => setSellQuantity(e.target.value)}
                  placeholder="Enter quantity to sell"
                  required
                />
              </div>

              {sellItemId && (
                <div className="fs-sale-available">
                  Available stock:{" "}
                  <strong>
                    {formatNumber(
                      items.find((item) => item._id === sellItemId)
                        ?.stock?.[sellDialog.department] || 0
                    )}
                  </strong>
                </div>
              )}

              <div className="fs-form-actions">
                <button
                  type="button"
                  className="fs-secondary-button"
                  onClick={() => setSellDialog(null)}
                >
                  Cancel
                </button>

                <button
                  type="submit"
                  className="fs-primary-button"
                  disabled={busy || !availableSellItems.length}
                >
                  {busy ? "Processing..." : "Sell"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <div className="fs-bottom-note">
        <span>●</span> Stock balances update immediately after each
        successful movement.
      </div>
    </div>
  );
}

// --------------------------------------------------
// STYLES
// --------------------------------------------------

const styles = `
.fs-page {
  width: 100%;
  min-height: 100%;
  padding: 24px;
  color: #1f2937;
  background: #f7f9fb;
  font-family: inherit;
  box-sizing: border-box;
}

.fs-page *,
.fs-page *::before,
.fs-page *::after {
  box-sizing: border-box;
}

.fs-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 20px;
  margin-bottom: 24px;
}

.fs-header h1 {
  margin: 4px 0 6px;
  font-size: 25px;
  font-weight: 750;
  letter-spacing: -0.6px;
  color: #172b24;
}

.fs-header p,
.fs-dashboard-heading p,
.fs-panel-heading p,
.fs-expand-heading p {
  margin: 0;
  color: #87928d;
  font-size: 13px;
}

.fs-eyebrow {
  color: #059669;
  font-size: 10px;
  font-weight: 800;
  letter-spacing: 1.5px;
}

.fs-primary-button,
.fs-secondary-button,
.fs-sell-button,
.fs-clear-button {
  min-height: 39px;
  padding: 9px 16px;
  border-radius: 8px;
  font: inherit;
  font-size: 13px;
  font-weight: 650;
  cursor: pointer;
  transition: 0.18s ease;
}

.fs-primary-button {
  border: 1px solid #059669;
  color: white;
  background: #059669;
  box-shadow: 0 2px 5px rgba(5, 150, 105, 0.12);
}

.fs-primary-button:hover {
  background: #047857;
  border-color: #047857;
}

.fs-primary-button:disabled,
.fs-sell-button:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.fs-primary-button span {
  margin-right: 5px;
  font-size: 17px;
  vertical-align: -1px;
}

.fs-secondary-button {
  border: 1px solid #dce4df;
  color: #52615a;
  background: white;
}

.fs-secondary-button:hover {
  background: #f5f8f6;
}

.fs-panel,
.fs-dashboard {
  background: #fff;
  border: 1px solid #e9eeeb;
  border-radius: 12px;
  box-shadow: 0 2px 8px rgba(22, 45, 34, 0.035);
  margin-bottom: 18px;
}

.fs-dashboard {
  padding: 20px;
}

.fs-dashboard-heading,
.fs-panel-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 18px;
}

.fs-dashboard-heading {
  margin-bottom: 17px;
}

.fs-dashboard-heading h3,
.fs-panel-heading h3,
.fs-expand-heading h3 {
  margin: 0 0 5px;
  font-size: 15px;
  color: #263a31;
  font-weight: 750;
}

.fs-default-select {
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 190px;
}

.fs-default-select label,
.fs-field label {
  display: block;
  color: #68766f;
  font-size: 11px;
  font-weight: 700;
  margin-bottom: 6px;
}

.fs-default-select select {
  width: 100%;
  min-height: 36px;
  padding: 7px 10px;
  border: 1px solid #dce5df;
  border-radius: 7px;
  background: white;
  color: #263a31;
  font: inherit;
  font-size: 12px;
}

.fs-summary-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 13px;
}

.fs-summary-card {
  padding: 15px 17px;
  border: 1px solid #e8efea;
  border-radius: 10px;
  background: #fbfdfb;
  min-width: 0;
}

.fs-summary-card.freezer {
  background: #f5faff;
  border-color: #e0edf9;
}

.fs-summary-card.butchery {
  background: #fff9f7;
  border-color: #f5e7e2;
}

.fs-summary-card.kitchen {
  background: #f5fbf7;
  border-color: #e1eee5;
}

.fs-summary-top {
  display: flex;
  align-items: center;
  gap: 9px;
  color: #68766f;
  font-size: 12px;
  font-weight: 650;
}

.fs-summary-icon {
  width: 28px;
  height: 28px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 8px;
  background: rgba(255,255,255,0.85);
  font-size: 15px;
}

.fs-summary-value {
  margin-top: 12px;
  color: #1c3328;
  font-size: 27px;
  line-height: 1.2;
  font-weight: 800;
  letter-spacing: -0.7px;
  overflow-wrap: anywhere;
}

.fs-summary-item {
  margin-top: 4px;
  color: #87928d;
  font-size: 11px;
}

.fs-tabs {
  display: flex;
  gap: 5px;
  padding: 5px;
  margin-bottom: 14px;
  width: fit-content;
  max-width: 100%;
  overflow-x: auto;
  background: #edf2ef;
  border-radius: 9px;
}

.fs-tabs button {
  flex: 0 0 auto;
  padding: 9px 17px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: #68766f;
  font: inherit;
  font-size: 12px;
  font-weight: 650;
  cursor: pointer;
  white-space: nowrap;
}

.fs-tabs button.active {
  color: #047857;
  background: white;
  box-shadow: 0 1px 4px rgba(0,0,0,0.07);
}

.fs-panel {
  padding: 19px;
}

.fs-panel-heading {
  margin-bottom: 17px;
}

.fs-search {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 230px;
  max-width: 100%;
  padding: 0 10px;
  border: 1px solid #e0e7e2;
  border-radius: 8px;
  background: #fff;
  color: #84918a;
}

.fs-search span {
  font-size: 20px;
}

.fs-search input {
  width: 100%;
  min-width: 0;
  height: 36px;
  border: 0;
  outline: none;
  color: #263a31;
  background: transparent;
  font: inherit;
  font-size: 12px;
}

.fs-table-wrap {
  width: 100%;
  overflow-x: auto;
}

.fs-table {
  width: 100%;
  border-collapse: collapse;
  text-align: left;
  white-space: nowrap;
}

.fs-table th {
  padding: 11px 12px;
  background: #f7f9f8;
  border-top: 1px solid #edf1ee;
  border-bottom: 1px solid #edf1ee;
  color: #7b8981;
  font-size: 10px;
  font-weight: 750;
  text-transform: uppercase;
  letter-spacing: 0.45px;
}

.fs-table td {
  padding: 13px 12px;
  border-bottom: 1px solid #f0f3f1;
  color: #46564d;
  font-size: 12px;
}

.fs-table tbody tr:last-child td {
  border-bottom: 0;
}

.fs-table tbody tr:hover {
  background: #fbfdfb;
}

.fs-item-name {
  display: flex;
  align-items: center;
  gap: 9px;
  color: #263a31;
}

.fs-item-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #10b981;
}

.fs-active-balance {
  color: #047857;
  font-weight: 800;
}

.fs-normal-balance {
  color: #64736b;
}

.fs-unit-note,
.fs-total-note {
  color: #94a099;
  font-size: 10px;
}

.fs-sell-button {
  min-height: 30px;
  padding: 5px 13px;
  border: 1px solid #b8e5d2;
  color: #047857;
  background: #effaf4;
  font-size: 11px;
}

.fs-sell-button:hover:not(:disabled) {
  background: #dff5e9;
}

.fs-inventory-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding-top: 14px;
  margin-top: 5px;
  border-top: 1px solid #edf1ee;
  color: #7c8982;
  font-size: 11px;
}

.fs-inventory-footer strong {
  color: #263a31;
  font-size: 14px;
}

.fs-empty {
  min-height: 150px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 7px;
  color: #8a9690;
  font-size: 12px;
  text-align: center;
}

.fs-empty h3 {
  margin: 3px 0 0;
  color: #34483d;
  font-size: 15px;
}

.fs-empty p {
  margin: 0 0 8px;
}

.fs-empty-icon {
  font-size: 30px;
}

.fs-loader {
  width: 22px;
  height: 22px;
  border: 2px solid #dceee4;
  border-top-color: #059669;
  border-radius: 50%;
  animation: fs-spin 0.8s linear infinite;
}

@keyframes fs-spin {
  to { transform: rotate(360deg); }
}

/* Expandable sections */

.fs-collapsible {
  padding: 0;
  overflow: hidden;
}

.fs-expand-heading {
  width: 100%;
  min-height: 76px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 15px;
  padding: 15px 19px;
  border: 0;
  background: white;
  text-align: left;
  cursor: pointer;
}

.fs-expand-heading:hover {
  background: #fcfdfc;
}

.fs-expand-title {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
}

.fs-expand-icon {
  width: 36px;
  height: 36px;
  flex: 0 0 36px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 9px;
  background: #eaf8f0;
  color: #059669;
  font-size: 19px;
  font-weight: 700;
}

.fs-expand-heading h3 {
  font-size: 14px;
}

.fs-expand-heading p {
  font-size: 11px;
}

.fs-chevron {
  flex: 0 0 auto;
  color: #829087;
  font-size: 19px;
  transition: transform 0.2s ease;
}

.fs-chevron.open {
  transform: rotate(180deg);
}

.fs-movement-form,
.fs-history-content {
  padding: 18px 19px 20px;
  border-top: 1px solid #edf1ee;
}

.fs-form-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 15px;
}

.fs-field {
  min-width: 0;
}

.fs-field input,
.fs-field select {
  width: 100%;
  height: 39px;
  padding: 8px 10px;
  border: 1px solid #dfe7e1;
  border-radius: 7px;
  outline: none;
  background: white;
  color: #34483d;
  font: inherit;
  font-size: 12px;
  transition: border-color 0.15s ease;
}

.fs-field input:focus,
.fs-field select:focus,
.fs-default-select select:focus {
  border-color: #10a878;
  box-shadow: 0 0 0 3px rgba(16, 185, 129, 0.08);
}

.fs-field input::placeholder {
  color: #a2ada6;
}

.fs-full-width {
  grid-column: 1 / -1;
}

.fs-info {
  margin-top: 15px;
  padding: 11px 13px;
  border: 1px solid #dcefe4;
  border-radius: 7px;
  background: #f3faf6;
  color: #63776b;
  font-size: 11px;
}

.fs-info strong {
  color: #047857;
}

.fs-form-actions {
  display: flex;
  justify-content: flex-end;
  gap: 9px;
  margin-top: 18px;
}

.fs-inline-form {
  display: flex;
  align-items: flex-end;
  gap: 12px;
}

.fs-grow {
  flex: 1;
}

.fs-add-panel {
  padding: 18px 19px;
}

.fs-add-panel .fs-panel-heading {
  margin-bottom: 15px;
}

.fs-close-button {
  width: 30px;
  height: 30px;
  display: flex;
  align-items: center;
  justify-content: center;
  border: 0;
  border-radius: 7px;
  background: #f1f4f2;
  color: #65746b;
  font-size: 21px;
  cursor: pointer;
}

/* History */

.fs-history-count {
  min-width: 23px;
  height: 23px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 20px;
  background: #edf7f1;
  color: #047857;
  font-size: 10px;
  font-weight: 750;
}

.fs-history-filters {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr)) auto;
  align-items: end;
  gap: 10px;
}

.fs-clear-button {
  min-height: 39px;
  padding: 8px 11px;
  border: 1px solid #e0e7e2;
  background: white;
  color: #65746b;
  font-size: 11px;
  white-space: nowrap;
}

.fs-clear-button:hover {
  background: #f5f8f6;
}

.fs-history-result {
  margin: 15px 0 10px;
  color: #87928d;
  font-size: 11px;
}

.fs-history-table th,
.fs-history-table td {
  padding-left: 10px;
  padding-right: 10px;
}

.fs-action-badge {
  display: inline-block;
  padding: 5px 8px;
  border-radius: 5px;
  font-size: 10px;
  font-weight: 700;
}

.fs-action-badge.add {
  color: #047857;
  background: #eaf8f0;
}

.fs-action-badge.issue {
  color: #9a6700;
  background: #fff7df;
}

.fs-action-badge.sell {
  color: #2563a6;
  background: #edf5ff;
}

.fs-history-empty {
  min-height: 100px;
}

/* Sell modal */

.fs-modal-overlay {
  position: fixed;
  z-index: 9999;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 18px;
  background: rgba(18, 32, 25, 0.45);
}

.fs-modal {
  width: 100%;
  max-width: 420px;
  padding: 21px;
  border: 1px solid #e9eeeb;
  border-radius: 13px;
  background: white;
  box-shadow: 0 15px 50px rgba(0,0,0,0.16);
}

.fs-modal-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 15px;
  margin-bottom: 20px;
}

.fs-modal-header h3 {
  margin: 0 0 5px;
  color: #263a31;
  font-size: 17px;
}

.fs-modal-header p {
  margin: 0;
  color: #87928d;
  font-size: 12px;
}

.fs-modal .fs-field {
  margin-bottom: 15px;
}

.fs-sale-available {
  padding: 10px 12px;
  border-radius: 7px;
  background: #f2faf5;
  color: #63776b;
  font-size: 12px;
}

.fs-sale-available strong {
  color: #047857;
}

.fs-bottom-note {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 5px 2px 15px;
  color: #89958e;
  font-size: 11px;
}

.fs-bottom-note span {
  color: #10b981;
  font-size: 10px;
}

.fs-notice {
  position: fixed;
  z-index: 10000;
  top: 18px;
  right: 18px;
  display: flex;
  align-items: center;
  gap: 9px;
  max-width: calc(100vw - 36px);
  padding: 12px 16px;
  border: 1px solid #ccebd9;
  border-radius: 9px;
  background: #f0fbf4;
  color: #176b43;
  box-shadow: 0 5px 20px rgba(0,0,0,0.1);
  font-size: 12px;
  font-weight: 600;
}

.fs-notice.error {
  border-color: #f3d2d2;
  background: #fff4f4;
  color: #b42318;
}

@media (max-width: 900px) {
  .fs-form-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .fs-history-filters {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}

@media (max-width: 650px) {
  .fs-page {
    padding: 13px;
  }

  .fs-header {
    align-items: flex-start;
    flex-direction: column;
    gap: 13px;
  }

  .fs-header h1 {
    font-size: 21px;
  }

  .fs-header .fs-primary-button {
    width: 100%;
  }

  .fs-dashboard {
    padding: 14px;
  }

  .fs-dashboard-heading {
    align-items: stretch;
    flex-direction: column;
  }

  .fs-default-select {
    width: 100%;
  }

  .fs-summary-grid {
    grid-template-columns: 1fr;
    gap: 8px;
  }

  .fs-summary-card {
    padding: 12px 14px;
  }

  .fs-summary-value {
    margin-top: 7px;
    font-size: 23px;
  }

  .fs-tabs {
    width: 100%;
  }

  .fs-tabs button {
    padding: 9px 12px;
  }

  .fs-panel {
    padding: 14px;
  }

  .fs-panel-heading {
    align-items: flex-start;
    flex-direction: column;
  }

  .fs-search {
    width: 100%;
  }

  .fs-expand-heading {
    padding: 13px;
  }

  .fs-movement-form,
  .fs-history-content {
    padding: 14px;
  }

  .fs-form-grid {
    grid-template-columns: 1fr;
    gap: 12px;
  }

  .fs-full-width {
    grid-column: auto;
  }

  .fs-history-filters {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .fs-inline-form {
    align-items: stretch;
    flex-direction: column;
  }

  .fs-inline-form .fs-primary-button {
    width: 100%;
  }

  .fs-form-actions {
    flex-wrap: wrap;
  }

  .fs-form-actions button {
    flex: 1;
  }

  .fs-inventory-footer {
    gap: 10px;
  }
}

@media (max-width: 380px) {
  .fs-history-filters {
    grid-template-columns: 1fr;
  }
}
`;

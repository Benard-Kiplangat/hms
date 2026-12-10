
import React, { useEffect, useMemo, useState } from "react";
import { db } from "../db";
import { useAuth } from "../context/AuthContext";
import { DEPARTMENT_KEYS, getDepartmentName } from "../utils/departments";

// --------------------------------------------------
// DATABASE
// --------------------------------------------------

const todayLocal = () => {
  const date = new Date();
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");

  return `${year}-${month}-${day}`;
};

const createId = (prefix) =>
  `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

const normalizeDepartment = (department) => {
  const value = String(department || "").trim().toLowerCase();
  if (value === "deep freezer") return "freezer";
  return value;
};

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
  const { currentUser } = useAuth();
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const [activeDepartment, setActiveDepartment] = useState("freezer");

  const [search, setSearch] = useState("");
  const [notice, setNotice] = useState(null);

  // Expandable sections
  const [activeTab, setActiveTab] = useState("inventory");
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

  const [movementRequestForm, setMovementRequestForm] = useState({
    itemId: "",
    quantity: "",
    from: "butchery",
    to: "freezer",
    date: todayLocal(),
    note: "",
  });

  const [loadedItems, setLoadedItems ] = useState([]);
  const [movementRequests, setMovementRequests] = useState([]);
  const [approvingRequestId, setApprovingRequestId] = useState("");
  const [selectedMovementRequestIds, setSelectedMovementRequestIds] = useState([]);
  const [bulkApproving, setBulkApproving] = useState(false);

  // History filters
  const [historyFilters, setHistoryFilters] = useState({
    itemId: "",
    department: "",
    action: "",
    fromDate: "",
    toDate: "",
    status: "",
    search: "",
    minQuantity: "",
    maxQuantity: "",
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
      startkey: "product",
      endkey: "product\uffff",
    });

      const loadedItems = result.rows
        .map((row) => row.doc)
        .filter((doc) => doc?.type === "product")
        .map((item) => {
          const sourceStocks = item.stockBySource ||
            (item.stock && typeof item.stock === "object" ? item.stock : {});
          const stockBySource = Object.fromEntries(
            Object.entries(sourceStocks).map(([source, quantity]) => [
              String(source).trim().toLowerCase(),
              Number(quantity) || 0,
            ])
          );
          DEPARTMENT_KEYS.forEach((key) => {
            if (!(key in stockBySource)) stockBySource[key] = 0;
          });
          // Older single-source products store their balance in `stock`.
          if (!Object.keys(sourceStocks).length && item.source) {
            stockBySource[String(item.source).trim().toLowerCase()] = Number(item.stock) || 0;
          }
          return {
            ...item,
            stockBySource,
            _stockBySource: stockBySource,
            movements: Array.isArray(item.movements) ? item.movements : [],
          };
        })
        .sort((a, b) => (a.name || "").localeCompare(b.name || ""));
      setLoadedItems(loadedItems);
    } catch (error) {
      console.error("Failed to load freezer items:", error);
      notify("Could not load stock items.", "error");
    } finally {
      setLoading(false);
    }
  };

  const loadMovementRequests = async () => {
    try {
      const result = await db.allDocs({
        include_docs: true,
        startkey: "departmentMovement_",
        endkey: "departmentMovement_\uffff",
      });
      setMovementRequests(
        result.rows
          .map((row) => row.doc)
          .filter((doc) => doc?.type === "departmentMovementRequest")
          .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
      );
    } catch (error) {
      console.error("Failed to load department movement requests:", error);
      notify("Could not load department movement requests.", "error");
    }
  };

  useEffect(() => {
    loadItems();
    loadMovementRequests();

    const changes =
      typeof db.changes === "function"
        ? db
            .changes({
              since: "now",
              live: true,
              include_docs: false,
            })
            .on("change", () => {
              loadItems();
              loadMovementRequests();
            })
            .on("error", (error) => {
              console.error("PouchDB changes error:", error);
            })
        : null;

    const reloadData = () => {
      loadItems();
      loadMovementRequests();
    };
    window.addEventListener("bosco:db-changed", reloadData);

    return () => {
      changes?.cancel?.();
      window.removeEventListener("bosco:db-changed", reloadData);
    };
  }, []);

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

    const duplicate = loadedItems.some(
      (item) => (item.name || "").trim().toLowerCase() === name.toLowerCase()
    );

    if (duplicate) {
      notify("An item with this name already exists.", "error");
      return;
    }

    setBusy(true);

    try {
      const item = {
        _id: createId("product"),
        type: "product",
        name,
        sources: [activeDepartment],
        stockBySource: emptyStock(),
        stock: 0,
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
    const fromKey = from ? String(from).trim().toLowerCase() : null;
    const toKey = to ? String(to).trim().toLowerCase() : "";

    if (!itemId) {
      throw new Error("Select an item.");
    }

    if (!Number.isFinite(qty) || qty <= 0) {
      throw new Error("Enter a valid quantity greater than zero.");
    }

    if (!date) {
      throw new Error("Select a movement date.");
    }

    if (!["add", "issue"].includes(action)) {
      throw new Error("Invalid movement type.");
    }

    const sourceKeys = new Set([
      ...DEPARTMENT_KEYS,
      ...loadedItems.flatMap((item) => [
        ...Object.keys(item._stockBySource || {}),
        ...(Array.isArray(item.sources) ? item.sources : []),
        item.source,
      ].filter(Boolean).map((source) => String(source).trim().toLowerCase())),
    ]);
    if (!sourceKeys.has(toKey)) {
      throw new Error("Select a valid destination.");
    }

    if (
      action !== "add" &&
      !sourceKeys.has(fromKey)
    ) {
      throw new Error("Select a valid source department.");
    }

    if (action === "add" && !sourceKeys.has(toKey)) {
      throw new Error("Select the department receiving stock.");
    }

    if (action === "issue" && fromKey === toKey) {
      throw new Error("Source and destination must be different.");
    }

    // Retry revision conflicts so the latest document is updated.
    let saved = false;
    let lastError = null;

    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        const item = await db.get(itemId);

        if (item.type !== "product") {
          throw new Error("The selected item does not exist.");
        }

        const rawStock =
          item.stockBySource ||
          (item.stock && typeof item.stock === "object" ? item.stock : {});
        const stock = {
          ...emptyStock(),
          ...Object.fromEntries(
            Object.entries(rawStock).map(([source, value]) => [
              String(source).trim().toLowerCase(),
              Number(value) || 0,
            ])
          ),
        };
        if (!item.stockBySource && typeof item.stock === "number" && item.source) {
          stock[String(item.source).trim().toLowerCase()] = item.stock;
        }

        if (action !== "add") {
          stock[fromKey] = Number(stock[fromKey] || 0) - qty;
        }

        if (action === "add" || action === "issue") {
          stock[toKey] = Number(stock[toKey] || 0) + qty;
        }

        const movement = {
          id: createId("movement"),
          itemId: item._id,
          itemName: item.name,
          action,
          quantity: qty,
          from: action === "add" ? null : fromKey,
          to: toKey,
          date,
          note: String(note || "").trim(),
          createdAt: new Date().toISOString(),
        };

        const updatedItem = {
          ...item,
          stockBySource: stock,
          sources: [...new Set([
            ...(Array.isArray(item.sources) ? item.sources : []),
            fromKey,
            toKey,
          ].map((source) => String(source || "").trim().toLowerCase()).filter(Boolean))],
          stock: Object.values(stock).reduce((sum, value) => sum + Number(value || 0), 0),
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
    window.dispatchEvent(new CustomEvent("bosco:db-changed", {
      detail: { types: ["product"] },
    }));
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

    } catch (error) {
      console.error("Movement error:", error);
      notify(error.message || "Could not record movement.", "error");
    } finally {
      setBusy(false);
    }
  };

  const openMove = (item, department) => {
    const destination = sourceOptions.find((source) => source.value !== department)?.value || "";
    setMovementForm((current) => ({
      ...current,
      itemId: item._id,
      action: "issue",
      quantity: "",
      from: department,
      to: destination,
      date: todayLocal(),
      note: "",
    }));
    setActiveTab("movement");
  };

  const isMovementApprover = (request) => {
    if (["owner", "generalManager"].includes(currentUser?.role)) return true;
    const assignedDepartment = normalizeDepartment(
      currentUser?.department || currentUser?.assignedDepartment || currentUser?.source
    );
    const roleDepartment = currentUser?.role === "kitchenSupervisor" ? "kitchen" : "";
    return (assignedDepartment || roleDepartment) === normalizeDepartment(request.approvalDepartment || request.from);
  };

  const submitMovementRequest = async (event, kind) => {
    event.preventDefault();
    if (busy) return;
    const quantity = Number(movementRequestForm.quantity);
    const from = normalizeDepartment(kind === "issue" ? activeDepartment : movementRequestForm.from);
    const to = normalizeDepartment(kind === "order" ? activeDepartment : movementRequestForm.to);
    if (!movementRequestForm.itemId) {
      notify("Select an item.", "error");
      return;
    }
    if (!Number.isFinite(quantity) || quantity <= 0) {
      notify("Enter a valid quantity greater than zero.", "error");
      return;
    }
    if (!movementRequestForm.date) {
      notify("Select a movement date.", "error");
      return;
    }
    if (!from || !to || from === to) {
      notify("Choose different source and destination departments.", "error");
      return;
    }
    if (!sourceOptions.some((source) => source.value === from) ||
        !sourceOptions.some((source) => source.value === to)) {
      notify("Choose valid source and destination departments.", "error");
      return;
    }
    const item = loadedItems.find((loadedItem) => loadedItem._id === movementRequestForm.itemId);
    if (!item) {
      notify("The selected item is no longer available.", "error");
      return;
    }

    setBusy(true);
    try {
      const requestedBy = currentUser?.username || currentUser?.name || "Staff";
      const request = {
        _id: createId("departmentMovement"),
        type: "departmentMovementRequest",
        action: kind,
        status: "pending",
        itemId: item._id,
        itemName: item.name,
        quantity,
        from,
        to,
        approvalDepartment: from,
        date: movementRequestForm.date,
        note: movementRequestForm.note.trim(),
        requestedBy,
        requestedById: currentUser?._id || null,
        createdAt: new Date().toISOString(),
      };
      await db.put(request);
      setMovementRequestForm((old) => ({
        ...old,
        itemId: "",
        quantity: "",
        date: todayLocal(),
        note: "",
      }));
      await loadMovementRequests();
      notify(`${kind === "order" ? "Order" : "Issue"} request sent for ${getDepartmentName(from)} approval.`);
      window.dispatchEvent(new CustomEvent("bosco:db-changed", {
        detail: { types: ["departmentMovementRequest"] },
      }));
    } catch (error) {
      console.error("Could not submit department movement request:", error);
      notify(error.message || "Could not submit the movement request.", "error");
    } finally {
      setBusy(false);
    }
  };

  const decideMovementRequest = async (request, decision, { quiet = false } = {}) => {
    if (approvingRequestId || request.status !== "pending") return false;
    if (!isMovementApprover(request)) {
      if (!quiet) {
        notify(`Only staff assigned to ${getDepartmentName(request.approvalDepartment || request.from)} can approve this movement.`, "error");
      }
      return false;
    }

    setApprovingRequestId(request._id);
    try {
      const approver = currentUser?.username || currentUser?.name || "Staff";
      if (decision === "approved") {
        let applied = false;
        let lastError = null;
        for (let attempt = 0; attempt < 5; attempt += 1) {
          try {
            const item = await db.get(request.itemId);
            if (item.type !== "product") throw new Error("The requested item no longer exists.");
            const movements = Array.isArray(item.movements) ? item.movements : [];
            if (!movements.some((movement) => movement.requestId === request._id)) {
              const from = normalizeDepartment(request.from);
              const to = normalizeDepartment(request.to);
              const rawStock = item.stockBySource ||
                (item.stock && typeof item.stock === "object" ? item.stock : {});
              const stock = {
                ...emptyStock(),
                ...Object.fromEntries(
                  Object.entries(rawStock).map(([source, value]) => [
                    normalizeDepartment(source),
                    Number(value) || 0,
                  ])
                ),
              };
              if (!item.stockBySource && typeof item.stock === "number" && item.source) {
                stock[normalizeDepartment(item.source)] = item.stock;
              }
              const available = Number(stock[from]) || 0;
              if (available < Number(request.quantity)) {
                throw new Error(`Not enough stock in ${getDepartmentName(from)}. Available: ${formatNumber(available)}.`);
              }
              stock[from] = available - Number(request.quantity);
              stock[to] = (Number(stock[to]) || 0) + Number(request.quantity);
              const now = new Date().toISOString();
              const movement = {
                id: createId("movement"),
                requestId: request._id,
                itemId: item._id,
                itemName: item.name,
                action: request.action,
                quantity: Number(request.quantity),
                from,
                to,
                date: request.date,
                note: request.note || "",
                status: "approved",
                requestedBy: request.requestedBy,
                approvedBy: approver,
                approvedAt: now,
                createdAt: now,
              };
              await db.put({
                ...item,
                stockBySource: stock,
                sources: [...new Set([
                  ...(Array.isArray(item.sources) ? item.sources : []),
                  from,
                  to,
                ].map(normalizeDepartment).filter(Boolean))],
                stock: Object.values(stock).reduce((sum, value) => sum + Number(value || 0), 0),
                movements: [...movements, movement],
                updatedAt: now,
              });
            }
            applied = true;
            break;
          } catch (error) {
            lastError = error;
            if (error.status === 409 && attempt < 4) continue;
            throw error;
          }
        }
        if (!applied) throw lastError || new Error("Could not apply the approved movement.");
      }

      const currentRequest = await db.get(request._id);
      if (currentRequest.status !== "pending" && currentRequest.status !== decision) {
        throw new Error("This movement request has already been reviewed.");
      }
      if (currentRequest.status === "pending") {
        await db.put({
          ...currentRequest,
          status: decision,
          approvedBy: approver,
          approvedById: currentUser?._id || null,
          approvedAt: new Date().toISOString(),
        });
      }
      await Promise.all([loadItems(), loadMovementRequests()]);
      window.dispatchEvent(new CustomEvent("bosco:db-changed", {
        detail: { types: ["product", "departmentMovementRequest"] },
      }));
      setSelectedMovementRequestIds((selected) => selected.filter((id) => id !== request._id));
      if (!quiet) {
        notify(decision === "approved" ? "Movement approved and stock updated." : "Movement request rejected.");
      }
      return true;
    } catch (error) {
      console.error("Department movement approval failed:", error);
      if (!quiet) notify(error.message || "Could not review this movement request.", "error");
      return false;
    } finally {
      setApprovingRequestId("");
    }
  };

  // --------------------------------------------------
  // MOVEMENT HISTORY
  // --------------------------------------------------

  const allMovements = useMemo(() => {
    const requestIds = new Set(movementRequests.map((request) => request._id));
    const recordedMovements = loadedItems
      .flatMap((item) =>
        (item.movements || []).map((movement) => ({
          ...movement,
          itemName: item.name,
          itemId: item._id,
        }))
      )
      .filter((movement) => !requestIds.has(movement.requestId));
    const requests = movementRequests.map((request) => ({
      ...request,
      id: request._id,
      status: request.status || "pending",
      itemName: request.itemName || loadedItems.find((item) => item._id === request.itemId)?.name || "Unknown item",
    }));
    return [...recordedMovements, ...requests].sort((a, b) => {
      const dateA = Date.parse(`${a.date || "2000-01-01"}T00:00:00`);
      const dateB = Date.parse(`${b.date || "2000-01-01"}T00:00:00`);
      return dateB - dateA;
    });
  }, [loadedItems, movementRequests]);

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

      const status = movement.status || "recorded";
      if (filters.status && status !== filters.status) return false;

      const query = filters.search.trim().toLowerCase();
      if (query && ![
        movement.itemName,
        movement.note,
        movement.requestedBy,
        movement.approvedBy,
      ].some((value) => String(value || "").toLowerCase().includes(query))) {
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
          normalizeDepartment(movement.from) === filters.department ||
          normalizeDepartment(movement.to) === filters.department;

        if (!matches) return false;
      }

      const quantity = Number(movement.quantity) || 0;
      if (filters.minQuantity && quantity < Number(filters.minQuantity)) return false;
      if (filters.maxQuantity && quantity > Number(filters.maxQuantity)) return false;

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
      status: "",
      search: "",
      minQuantity: "",
      maxQuantity: "",
    });
  };

  const exportMovementHistory = () => {
    try {
      const headers = [
        "Date",
        "Item",
        "Movement",
        "From department",
        "To department",
        "Quantity",
        "Status",
        "Requested by",
        "Approved by",
        "Note",
      ];
      const rows = filteredMovements.map((movement) => [
        movement.date,
        movement.itemName,
        movement.action,
        movement.from ? getDepartmentName(movement.from) : "External",
        getDepartmentName(movement.to),
        movement.quantity,
        movement.status || "recorded",
        movement.requestedBy || "",
        movement.approvedBy || "",
        movement.note || "",
      ]);
      const escapeCell = (value) => {
        let text = String(value ?? "");
        if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
        return `"${text.replace(/"/g, '""')}"`;
      };
      const csv = [headers, ...rows]
        .map((row) => row.map(escapeCell).join(","))
        .join("\r\n");
      const url = URL.createObjectURL(new Blob([`\uFEFF${csv}`], {
        type: "text/csv;charset=utf-8",
      }));
      const link = document.createElement("a");
      link.href = url;
      link.download = `department-movements-${historyFilters.fromDate || "all"}-to-${historyFilters.toDate || "all"}.csv`;
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (error) {
      console.error("Could not export movement history:", error);
      notify("Could not export movement history.", "error");
    }
  };

  // --------------------------------------------------
  // TOTAL STOCK
  // --------------------------------------------------

  const totalStock = useMemo(() => {
    return loadedItems.reduce(
      (total, item) =>
        total +
        Object.values(item._stockBySource || {}).reduce(
          (sum, quantity) => sum + Number(quantity || 0),
          0
        ),
      0
    );
  }, [loadedItems]);


  // Gather every source recorded on products, including custom departments.
  const [sourceFilter, setSourceFilter] = useState("freezer");

  const normalizedProducts = useMemo(() => {
    return loadedItems
      .map((p) => ({
        ...p,
        _sources: [...new Set([
          ...(Array.isArray(p.sources) ? p.sources : []),
          p.source,
          ...Object.entries(p._stockBySource || {})
            .filter(([, quantity]) => Number(quantity) > 0)
            .map(([source]) => source),
        ].map((source) => String(source || "").trim().toLowerCase()).filter(Boolean))],
      }))
  }, [loadedItems]);

  const sourceOptions = useMemo(() => {
    const sourceSet = new Set(DEPARTMENT_KEYS);
    normalizedProducts.forEach((product) => {
      product._sources.forEach((source) => sourceSet.add(source));
    });
    return [...sourceSet].map((s) => ({ value: s }));
  }, [normalizedProducts]);

    const visibleProducts = useMemo(() => {
    const query = search.trim().toLowerCase();
      const sourceFilteredProducts = normalizedProducts
        .filter((product) => product._sources.includes(sourceFilter))
        .map((product) => ({
        ...product,
          _selectedSource: sourceFilter,
          _sourceStock: product._stockBySource[sourceFilter] || 0,
        _stockBySource: product._stockBySource,
      }));

    if (!query) return sourceFilteredProducts;

    return sourceFilteredProducts.filter((product) => {
      const name = (product.name || "").toString().toLowerCase();
      const code = (product.code || product.sku || "").toString().toLowerCase();
      return name.includes(query) || code.includes(query);
    });
  }, [normalizedProducts, search, sourceFilter]);

  const requestSource = activeTab === "order"
    ? normalizeDepartment(movementRequestForm.from)
    : activeDepartment;
  const requestableItems = normalizedProducts.filter((product) =>
    product._sources.includes(requestSource)
  );
  const pendingMovementRequests = movementRequests.filter(
    (request) => (request.status || "pending") === "pending"
  );
  const approvableMovementRequests = pendingMovementRequests.filter(isMovementApprover);
  const selectedApprovableRequests = approvableMovementRequests.filter((request) =>
    selectedMovementRequestIds.includes(request._id)
  );
  const allApprovableRequestsSelected =
    approvableMovementRequests.length > 0 &&
    selectedApprovableRequests.length === approvableMovementRequests.length;
  const handleBulkApprove = async () => {
    if (bulkApproving || approvingRequestId || selectedApprovableRequests.length === 0) return;
    setBulkApproving(true);
    let approvedCount = 0;
    for (const request of selectedApprovableRequests) {
      if (await decideMovementRequest(request, "approved", { quiet: true })) {
        approvedCount += 1;
      }
    }
    setSelectedMovementRequestIds([]);
    setBulkApproving(false);
    const failedCount = selectedApprovableRequests.length - approvedCount;
    notify(
      failedCount
        ? `Approved ${approvedCount}; ${failedCount} request(s) could not be approved.`
        : `Approved ${approvedCount} movement request(s).`,
      failedCount ? "error" : "success"
    );
  };
  const selectDepartment = (department) => {
    const otherDepartment = sourceOptions.find((source) => source.value !== department)?.value || "";
    setActiveDepartment(department);
    setSourceFilter(department);
    setMovementRequestForm((old) => ({
      ...old,
      from: old.from === department ? otherDepartment : old.from,
      to: old.to === department ? otherDepartment : old.to,
      itemId: "",
    }));
  };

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
              <p>Create an item for {getDepartmentName(activeDepartment)}.</p>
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

      <div className="rounded-2xl border border-slate-200/80 bg-white p-2 shadow-sm">
          <div className="flex gap-2 flex-wrap">
            {sourceOptions.map((opt) => {
              const isActive = sourceFilter === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => selectDepartment(opt.value)}
                  className={[
                    "shrink-0 min-h-4 rounded-lg border px-3 py-2 text-sm font-bold whitespace-nowrap",
                    "focus:outline-none focus-visible:ring-2 focus-visible:ring-rose-500",
                    isActive
                      ? "active:scale-95 bg-rose-900 border-rose-900 text-white shadow"
                      : "bg-white border-slate-200 text-slate-600 hover:border-rose-300 hover:text-rose-700",
                  ].join(" ")}
                >
                  <span>{getDepartmentName(opt.value)}</span>
                </button>
              );
            })}
          </div>
        </div>

      <div className="fs-tabs mt-2" role="tablist" aria-label="Department stock sections">
        <button type="button" role="tab" aria-selected={activeTab === "inventory"} className={activeTab === "inventory" ? "active" : ""} onClick={() => setActiveTab("inventory")}>Inventory</button>
        <button type="button" role="tab" aria-selected={activeTab === "movement"} className={activeTab === "movement" ? "active" : ""} onClick={() => setActiveTab("movement")}>Record Movement</button>
        <button type="button" role="tab" aria-selected={activeTab === "order"} className={activeTab === "order" ? "active" : ""} onClick={() => setActiveTab("order")}>Make Order</button>
        <button type="button" role="tab" aria-selected={activeTab === "issue"} className={activeTab === "issue" ? "active" : ""} onClick={() => setActiveTab("issue")}>Record Issue</button>
        <button type="button" role="tab" aria-selected={activeTab === "history"} className={activeTab === "history" ? "active" : ""} onClick={() => setActiveTab("history")}>
          Movement History <span>({allMovements.length})</span>
        </button>
      </div>

      {pendingMovementRequests.length > 0 && (
        <section className="fs-panel">
          <div className="fs-panel-heading">
            <div>
              <h3>Pending department approvals</h3>
              <p>Stock changes only after the source department approves a request.</p>
            </div>
            <div className="flex flex-wrap items-center justify-end gap-3">
              <span className="fs-history-count">{pendingMovementRequests.length}</span>
              {approvableMovementRequests.length > 0 && (
                <>
                  <label className="inline-flex items-center gap-2 text-sm font-semibold text-slate-700">
                    <input
                      type="checkbox"
                      checked={allApprovableRequestsSelected}
                      disabled={bulkApproving}
                      onChange={(event) => {
                        const eligibleIds = approvableMovementRequests.map((request) => request._id);
                        setSelectedMovementRequestIds((selected) => event.target.checked
                          ? [...new Set([...selected, ...eligibleIds])]
                          : selected.filter((id) => !eligibleIds.includes(id))
                        );
                      }}
                    />
                    Select all approvable
                  </label>
                  <button
                    type="button"
                    className="fs-primary-button"
                    disabled={bulkApproving || !!approvingRequestId || selectedApprovableRequests.length === 0}
                    onClick={handleBulkApprove}
                  >
                    {bulkApproving
                      ? "Approving selected..."
                      : `Approve selected (${selectedApprovableRequests.length})`}
                  </button>
                </>
              )}
            </div>
          </div>
          <div className="space-y-3">
            {pendingMovementRequests.map((request) => (
              <div key={request._id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 p-4">
                {isMovementApprover(request) && (
                  <input
                    type="checkbox"
                    aria-label={`Select ${request.action} request for ${request.itemName}`}
                    checked={selectedMovementRequestIds.includes(request._id)}
                    disabled={bulkApproving || approvingRequestId === request._id}
                    onChange={(event) => setSelectedMovementRequestIds((selected) =>
                      event.target.checked
                        ? [...new Set([...selected, request._id])]
                        : selected.filter((id) => id !== request._id)
                    )}
                  />
                )}
                <div className="min-w-[220px] flex-1">
                  <strong className="text-slate-800">{request.itemName}</strong>
                  <p className="mt-1 text-sm text-slate-600">
                    {request.action === "order" ? "Order" : "Issue"} · {formatNumber(request.quantity)} · {getDepartmentName(request.from)} to {getDepartmentName(request.to)}
                  </p>
                  <p className="mt-1 text-xs text-slate-500">
                    Requested by {request.requestedBy || "Staff"} on {request.date}{request.note ? ` · ${request.note}` : ""}
                  </p>
                </div>
                {isMovementApprover(request) ? (
                  <button
                    type="button"
                    className="fs-primary-button"
                    disabled={bulkApproving || approvingRequestId === request._id}
                    onClick={() => decideMovementRequest(request, "approved")}
                  >
                    {approvingRequestId === request._id ? "Approving..." : "Approve & update stock"}
                  </button>
                ) : (
                  <span className="text-xs font-semibold text-amber-800">
                    Awaiting {getDepartmentName(request.approvalDepartment || request.from)} approval
                  </span>
                )}
              </div>
            ))}
          </div>
        </section>
      )}

      {/* INVENTORY PANEL */}
      {activeTab === "inventory" && <section className="fs-panel">
        <div className="fs-panel-heading fs-inventory-heading">
          <div>
            <h3 className="capitalize">{getDepartmentName(activeDepartment)} Inventory</h3>
            <p>
              {visibleProducts.length} item
              {visibleProducts.length === 1 ? "" : "s"} in the inventory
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
        ) : loadedItems.length === 0 ? (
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
        ) : visibleProducts.length === 0 ? (
          <div className="fs-empty">
            No items assigned to this department match your search.
          </div>
        ) : (
          <div className="fs-table-wrap">
            <table className="fs-table">
              <thead>
                <tr>
                  <th>Item</th>
                  {sourceOptions.map((option) => (
                    <th key={option.value}>{option.value}</th>
                  ))}
                  <th>Total</th>
                  <th>Action</th>
                </tr>
              </thead>

              <tbody>
                {visibleProducts.map((item) => {
                  const itemTotal = Object.values(item._stockBySource || {})
                    .reduce((sum, quantity) => sum + Number(quantity || 0), 0);

                  return (
                    <tr key={`${item._id}-${item._selectedSource}`}>
                      <td>
                        <div className="fs-item-name">
                          <span className="fs-item-dot" />
                          <strong>{item.name}</strong>
                        </div>
                      </td>

                      {sourceOptions.map((option) => (
                        <td key={option.value}>
                          <span
                            className={
                              option.value === item._selectedSource
                                ? "fs-active-balance"
                                : "fs-normal-balance"
                            }
                          >
                            {formatNumber(Number(item?._stockBySource?.[option.value]) || 0)}
                          </span>
                        </td>
                      ))}

                      <td>
                        <span className="fs-total-note">
                            Total: {formatNumber(itemTotal)}
                          </span>
                      </td>

                      <td>
                          <button
                            type="button"
                            className="fs-move-button"
                            onClick={() =>
                              openMove(item, item._selectedSource || activeDepartment)
                            }
                          >
                            Move
                          </button>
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
      </section>}

      {(activeTab === "order" || activeTab === "issue") && <section className="fs-panel">
        <div className="fs-panel-heading">
          <div>
            <h3>{activeTab === "order" ? "Make Department Order" : "Record Department Issue"}</h3>
            <p>Submit a request for approval. Inventory balances remain unchanged until approved by the source department.</p>
          </div>
        </div>
        <form onSubmit={(event) => submitMovementRequest(event, activeTab)} className="fs-movement-form">
          <div className="fs-form-grid">
            {activeTab === "order" ? (
              <>
                <div className="fs-field">
                  <label>Order from department</label>
                  <select
                    value={movementRequestForm.from}
                    onChange={(event) => setMovementRequestForm((old) => ({
                      ...old,
                      from: normalizeDepartment(event.target.value),
                      itemId: "",
                    }))}
                  >
                    {sourceOptions.map((source) => (
                      <option key={source.value} value={source.value}>{getDepartmentName(source.value)}</option>
                    ))}
                  </select>
                </div>
                <div className="fs-field">
                  <label>Receiving department</label>
                  <input value={getDepartmentName(activeDepartment)} readOnly />
                </div>
              </>
            ) : (
              <>
                <div className="fs-field">
                  <label>Issuing department</label>
                  <input value={getDepartmentName(activeDepartment)} readOnly />
                </div>
                <div className="fs-field">
                  <label>Issue to department</label>
                  <select
                    value={movementRequestForm.to}
                    onChange={(event) => setMovementRequestForm((old) => ({
                      ...old,
                      to: normalizeDepartment(event.target.value),
                    }))}
                  >
                    {sourceOptions.map((source) => (
                      <option key={source.value} value={source.value}>{getDepartmentName(source.value)}</option>
                    ))}
                  </select>
                </div>
              </>
            )}
            <div className="fs-field">
              <label>Item</label>
              <select
                value={movementRequestForm.itemId}
                onChange={(event) => setMovementRequestForm((old) => ({ ...old, itemId: event.target.value }))}
                required
              >
                <option value="">Select item</option>
                {requestableItems.map((item) => (
                  <option key={item._id} value={item._id}>{item.name}</option>
                ))}
              </select>
            </div>
            <div className="fs-field">
              <label>Quantity</label>
              <input
                type="number"
                min="0.001"
                step="any"
                value={movementRequestForm.quantity}
                onChange={(event) => setMovementRequestForm((old) => ({ ...old, quantity: event.target.value }))}
                required
              />
            </div>
            <div className="fs-field">
              <label>Request date</label>
              <input
                type="date"
                value={movementRequestForm.date}
                onChange={(event) => setMovementRequestForm((old) => ({ ...old, date: event.target.value }))}
                required
              />
            </div>
            <div className="fs-field">
              <label>Note (optional)</label>
              <input
                type="text"
                value={movementRequestForm.note}
                onChange={(event) => setMovementRequestForm((old) => ({ ...old, note: event.target.value }))}
                placeholder="Reason or delivery details"
              />
            </div>
          </div>
          <div className="fs-info">
            Approval is required from <strong>{getDepartmentName(activeTab === "order" ? movementRequestForm.from : activeDepartment)}</strong>.
          </div>
          <div className="fs-form-actions">
            <button type="button" className="fs-secondary-button" onClick={() => setActiveTab("inventory")}>Cancel</button>
            <button
              type="submit"
              className="fs-primary-button"
              disabled={
                busy ||
                requestableItems.length === 0 ||
                (activeTab === "order" && movementRequestForm.from === activeDepartment) ||
                (activeTab === "issue" && movementRequestForm.to === activeDepartment)
              }
            >
              {busy ? "Submitting..." : activeTab === "order" ? "Submit Order Request" : "Submit Issue Request"}
            </button>
          </div>
        </form>
      </section>}

      {activeTab === "movement" && <section className="fs-panel">
        <div className="fs-panel-heading">
          <div>
            <h3>Record Stock Movement</h3>
            <p>Add stock or transfer stock between sources.</p>
          </div>
        </div>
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
                  {loadedItems.map((item) => (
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
                    {sourceOptions.map((source) => (
                      <option
                        key={source.value}
                        value={source.value}
                      >
                        {getDepartmentName(source.value)}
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
                  {sourceOptions.map((source) => (
                    <option
                      key={source.value}
                      value={source.value}
                    >
                      {getDepartmentName(source.value)}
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

              <div className="fs-field">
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
                onClick={() => setActiveTab("inventory")}
              >
                Cancel
              </button>

              <button
                type="submit"
                className="fs-primary-button"
                disabled={busy || !loadedItems.length}
              >
                {busy ? "Saving..." : "Save Movement"}
              </button>
            </div>
          </form>
      </section>}

      {activeTab === "history" && <section className="fs-panel">
        <div className="fs-panel-heading">
          <div>
            <h3>Movement History</h3>
            <p>View stock additions and transfers.</p>
          </div>
          <span className="fs-history-count">{allMovements.length}</span>
        </div>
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
                  {loadedItems.map((item) => (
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
                  {sourceOptions.map((source) => (
                    <option
                      key={source.value}
                      value={source.value}
                    >
                      {getDepartmentName(source.value)}
                    </option>
                  ))}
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
                  <option value="issue">Transfer / Issue</option>
                  <option value="order">Department Order</option>
                </select>
              </div>

              <div className="fs-field">
                <label>Status</label>
                <select
                  value={historyFilters.status}
                  onChange={(e) => setHistoryFilters((old) => ({ ...old, status: e.target.value }))}
                >
                  <option value="">All statuses</option>
                  <option value="pending">Pending approval</option>
                  <option value="approved">Approved</option>
                  <option value="rejected">Rejected</option>
                  <option value="recorded">Recorded</option>
                </select>
              </div>

              <div className="fs-field">
                <label>Search item / note / staff</label>
                <input
                  type="search"
                  value={historyFilters.search}
                  onChange={(e) => setHistoryFilters((old) => ({ ...old, search: e.target.value }))}
                  placeholder="Search history..."
                />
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

              <div className="fs-field">
                <label>Minimum quantity</label>
                <input
                  type="number"
                  min="0"
                  step="any"
                  value={historyFilters.minQuantity}
                  onChange={(e) => setHistoryFilters((old) => ({ ...old, minQuantity: e.target.value }))}
                />
              </div>

              <div className="fs-field">
                <label>Maximum quantity</label>
                <input
                  type="number"
                  min="0"
                  step="any"
                  value={historyFilters.maxQuantity}
                  onChange={(e) => setHistoryFilters((old) => ({ ...old, maxQuantity: e.target.value }))}
                />
              </div>

              <button
                type="button"
                className="fs-primary-button"
                onClick={exportMovementHistory}
              >
                Export CSV
              </button>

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
                      <th>Status</th>
                      <th>Approved by</th>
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
                              ? movement.status ? "Department Issue" : "Transfer"
                              : movement.action === "order"
                              ? "Department Order"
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

                        <td>
                          <span className={`fs-action-badge ${movement.status || "recorded"}`}>
                            {movement.status || "Recorded"}
                          </span>
                        </td>

                        <td>{movement.approvedBy || "—"}</td>

                        <td>{movement.note || "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
      </section>}

      <div className="fs-bottom-note">
        <span>●</span> Stock balances update after a movement is recorded or an authorized request is approved.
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
.fs-move-button,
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
.fs-move-button:disabled {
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

.fs-move-button {
  min-height: 30px;
  padding: 5px 13px;
  border: 1px solid #b8e5d2;
  color: #047857;
  background: #effaf4;
  font-size: 11px;
}

.fs-move-button:hover:not(:disabled) {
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

.fs-history-empty {
  min-height: 100px;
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

import React, { useEffect, useMemo, useState } from "react";
import { db } from "../db";
import { useAuth } from "../context/AuthContext";
import { getRoleId } from "../auth/roles";
import { queueSyncDoc } from "../utils/syncQueue";

const isShiftManager = (role) => role === "owner" || role === "generalManager";
const KENYA_TIME_ZONE = "Africa/Nairobi";

function formatKenyaDateTime(value) {
  return new Date(value).toLocaleString("en-KE", { timeZone: KENYA_TIME_ZONE });
}

function toKenyaDateTimeInput(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: KENYA_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map(({ type, value: part }) => [type, part]));
  return `${values.year}-${values.month}-${values.day}T${values.hour}:${values.minute}`;
}

function fromKenyaDateTimeInput(value) {
  return new Date(`${value}:00+03:00`).toISOString();
}

export default function ShiftManagement({ mode = "manager" }) {
  const { currentUser } = useAuth();
  const [cashiers, setCashiers] = useState([]);
  const [shifts, setShifts] = useState([]);
  const [selectedCashierId, setSelectedCashierId] = useState("");
  const [startingBalance, setStartingBalance] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [editingShift, setEditingShift] = useState(null);
  const [editStartedAt, setEditStartedAt] = useState("");
  const [editClosedAt, setEditClosedAt] = useState("");
  const [editStartingBalance, setEditStartingBalance] = useState("");

  const canManageShifts = isShiftManager(currentUser?.role);
  const isCashier = currentUser?.role === "posCashier";
  const canUseThisMode =
    (mode === "manager" && canManageShifts) ||
    (mode === "cashier" && isCashier);

  const openShifts = useMemo(
    () => shifts.filter((shift) => shift.status === "open"),
    [shifts]
  );
  const cashierIdsWithOpenShifts = useMemo(
    () => new Set(openShifts.map((shift) => shift.userId)),
    [openShifts]
  );

  const loadData = async () => {
    setError("");
    try {
      const [usersResult, shiftsResult] = await Promise.all([
        canManageShifts
          ? db.allDocs({
            include_docs: true,
            startkey: "user:",
            endkey: "user:\uffff",
          })
          : Promise.resolve({ rows: [] }),
        db.allDocs({
          include_docs: true,
          startkey: "shift:",
          endkey: "shift:\uffff",
        }),
      ]);
      const nextCashiers = usersResult.rows
        .map((row) => row.doc)
        .filter((user) => user?.type === "user" && getRoleId(user.role) === "posCashier");
      const nextShifts = shiftsResult.rows
        .map((row) => row.doc)
        .filter((shift) =>
          shift?.type === "shift" &&
          (canManageShifts || shift.userId === currentUser?._id)
        );

      setCashiers(nextCashiers);
      setShifts(nextShifts);
      if (canManageShifts) {
        setSelectedCashierId((current) => {
          const isAvailable = (cashier) => !nextShifts.some(
            (shift) => shift.userId === cashier._id && shift.status === "open"
          );
          return nextCashiers.find((cashier) => cashier._id === current && isAvailable(cashier))?._id
            || nextCashiers.find(isAvailable)?._id
            || "";
        });
      }
    } catch (loadError) {
      console.error("Failed to load cashier shifts:", loadError);
      setError("Unable to load shifts. Please try again.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!canUseThisMode) return undefined;
    loadData();
    const handleDataRefresh = () => loadData();
    window.addEventListener("bosco:db-changed", handleDataRefresh);
    return () => window.removeEventListener("bosco:db-changed", handleDataRefresh);
  }, [canUseThisMode, currentUser?._id]);

  if (!canUseThisMode) return null;

  const handleStartShift = async (event) => {
    event.preventDefault();
    const cashier = isCashier
      ? currentUser
      : cashiers.find((user) => user._id === selectedCashierId);
    const balance = Number(startingBalance);
    if (!cashier || !Number.isFinite(balance) || balance < 0) return;
    if (cashierIdsWithOpenShifts.has(cashier._id)) {
      setError("This cashier already has an open shift.");
      return;
    }

    const startedAt = new Date().toISOString();
    const shift = {
      _id: `shift:${cashier._id}:${Date.now()}:${Math.floor(Math.random() * 1000000)}`,
      type: "shift",
      userId: cashier._id,
      username: cashier.username,
      startingBalance: balance,
      startedAt,
      status: "open",
      createdById: currentUser._id,
      createdBy: currentUser.username,
    };

    setSaving(true);
    setError("");
    try {
      await db.put(shift);
      //await queueSyncDoc(db, shift);
      window.dispatchEvent(new CustomEvent("bosco:db-changed", {
        detail: { types: ["shift"] },
      }));
      setStartingBalance("");
      await loadData();
    } catch (saveError) {
      console.error("Failed to start cashier shift:", saveError);
      setError("Unable to start the shift. Please try again.");
    } finally {
      setSaving(false);
    }
  };

  const handleCloseShift = async (shift) => {
    if (!canManageShifts && shift.userId !== currentUser?._id) return;
    const closedAt = new Date().toISOString();
    const closedShift = {
      ...shift,
      status: "closed",
      closedAt,
      closedById: currentUser._id,
      closedBy: currentUser.username,
    };

    setSaving(true);
    setError("");
    try {
      await db.put(closedShift);
      //await queueSyncDoc(db, closedShift);
      window.dispatchEvent(new CustomEvent("bosco:db-changed", {
        detail: { types: ["shift"] },
      }));
      await loadData();
    } catch (saveError) {
      console.error("Failed to close cashier shift:", saveError);
      setError("Unable to close the shift. Please try again.");
    } finally {
      setSaving(false);
    }
  };

  const beginEditingShift = (shift) => {
    setEditingShift(shift);
    setEditStartedAt(toKenyaDateTimeInput(shift.startedAt));
    setEditClosedAt(shift.closedAt ? toKenyaDateTimeInput(shift.closedAt) : "");
    setEditStartingBalance(String(shift.startingBalance ?? ""));
  };

  const handleSaveShiftEdit = async (event) => {
    event.preventDefault();
    if (!canManageShifts || !editingShift) return;
    const balance = Number(editStartingBalance);
    if (!Number.isFinite(balance) || balance < 0 || !editStartedAt) {
      setError("Enter a valid start time and non-negative starting balance.");
      return;
    }

    let startedAt;
    let closedAt;
    try {
      startedAt = fromKenyaDateTimeInput(editStartedAt);
      closedAt = editingShift.closedAt ? fromKenyaDateTimeInput(editClosedAt) : null;
    } catch (editError) {
      setError("Enter valid shift dates and times.");
      return;
    }
    if (closedAt && Date.parse(closedAt) < Date.parse(startedAt)) {
      setError("The closing time cannot be earlier than the start time.");
      return;
    }
    if (Date.parse(startedAt) > Date.now() || (closedAt && Date.parse(closedAt) > Date.now())) {
      setError("Shift times cannot be in the future.");
      return;
    }

    const updatedShift = {
      ...editingShift,
      startedAt,
      startingBalance: balance,
      ...(editingShift.closedAt ? { closedAt } : {}),
      updatedAt: new Date().toISOString(),
    };

    setSaving(true);
    setError("");
    try {
      await db.put(updatedShift);
      //await queueSyncDoc(db, updatedShift);
      window.dispatchEvent(new CustomEvent("bosco:db-changed", {
        detail: { types: ["shift"] },
      }));
      setEditingShift(null);
      await loadData();
    } catch (saveError) {
      console.error("Failed to update cashier shift:", saveError);
      setError("Unable to update the shift. Please try again.");
    } finally {
      setSaving(false);
    }
  };

  const closedShifts = [...shifts]
    .filter((shift) => shift.status === "closed")
    .sort((a, b) => Date.parse(b.closedAt) - Date.parse(a.closedAt));

  return (
    <>
      <section className="w-full max-w-full rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
        <h2 className="text-lg font-bold text-slate-900">
          {isCashier ? "Your shift" : "Cashier shifts"}
        </h2>
        <p className="mt-1 text-sm text-slate-500">
          {isCashier
            ? "Check in with your opening balance. You can close your shift when finished."
            : "Start, adjust, or close cashier shifts."}
        </p>

        {error && <p role="alert" className="mt-3 rounded-lg bg-rose-50 p-3 text-sm text-rose-700">{error}</p>}

        {(!isCashier || openShifts.length === 0) && (
          <form onSubmit={handleStartShift} className="mt-4 grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
            {canManageShifts ? (
              <label className="block text-sm font-medium text-slate-700">
                Cashier
                <select
                  required
                  value={selectedCashierId}
                  onChange={(event) => setSelectedCashierId(event.target.value)}
                  disabled={loading || saving}
                  className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3"
                >
                  <option value="">Select cashier</option>
                  {cashiers.map((cashier) => (
                    <option
                      key={cashier._id}
                      value={cashier._id}
                      disabled={cashierIdsWithOpenShifts.has(cashier._id)}
                    >
                      {cashier.username}{cashierIdsWithOpenShifts.has(cashier._id) ? " (shift open)" : ""}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <div className="text-sm font-medium text-slate-700">
                Cashier
                <p className="mt-1 flex min-h-11 items-center rounded-lg border border-slate-200 bg-slate-50 px-3">
                  {currentUser.username}
                </p>
              </div>
            )}
            <label className="block text-sm font-medium text-slate-700">
              Starting balance (KES)
              <input
                required
                type="number"
                min="0"
                step="0.01"
                value={startingBalance}
                onChange={(event) => setStartingBalance(event.target.value)}
                disabled={saving}
                className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 px-3"
              />
            </label>
            <button
              type="submit"
              disabled={
                loading ||
                saving ||
                !startingBalance.trim() ||
                (canManageShifts && !selectedCashierId)
              }
              className="min-h-11 rounded-lg bg-rose-900 px-4 font-semibold text-white disabled:opacity-50"
            >
              Check in
            </button>
          </form>
        )}

        <div className="mt-6">
          <h3 className="font-semibold text-slate-800">{isCashier ? "Current shift" : "Open shifts"}</h3>
          {loading ? (
            <p className="mt-2 text-sm text-slate-500">Loading shifts...</p>
          ) : openShifts.length === 0 ? (
            <p className="mt-2 text-sm text-slate-500">
              {isCashier ? "You are not checked in." : "No open cashier shifts."}
            </p>
          ) : (
            <ul className="mt-2 divide-y divide-slate-100">
              {openShifts.map((shift) => (
                <li key={shift._id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                  <div>
                    <p className="font-medium text-slate-900">{shift.username}</p>
                    <p className="text-sm text-slate-500">
                      Started {formatKenyaDateTime(shift.startedAt)} · Opening balance KES {Number(shift.startingBalance || 0).toLocaleString("en-KE")}
                    </p>
                  </div>
                  <div className="flex gap-2">
                    {canManageShifts && (
                      <button
                        type="button"
                        onClick={() => beginEditingShift(shift)}
                        disabled={saving}
                        className="min-h-10 rounded-lg border border-slate-200 px-3 text-sm font-semibold text-slate-700 disabled:opacity-50"
                      >
                        Adjust
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => handleCloseShift(shift)}
                      disabled={saving}
                      className="min-h-10 rounded-lg border border-rose-200 px-3 text-sm font-semibold text-rose-700 disabled:opacity-50"
                    >
                      Close shift
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>

        {canManageShifts && closedShifts.length > 0 && (
          <details className="mt-4">
            <summary className="cursor-pointer text-sm font-semibold text-slate-700">Closed shifts</summary>
            <ul className="mt-2 divide-y divide-slate-100">
              {closedShifts.map((shift) => (
                <li key={shift._id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm text-slate-600">
                  <span>{shift.username} · {formatKenyaDateTime(shift.startedAt)}–{formatKenyaDateTime(shift.closedAt)}</span>
                  <button
                    type="button"
                    onClick={() => beginEditingShift(shift)}
                    disabled={saving}
                    className="rounded-lg border border-slate-200 px-3 py-1.5 font-semibold text-slate-700 disabled:opacity-50"
                  >
                    Adjust
                  </button>
                </li>
              ))}
            </ul>
          </details>
        )}
      </section>

      {editingShift && canManageShifts && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4">
          <form
            role="dialog"
            aria-modal="true"
            aria-labelledby="edit-shift-title"
            onSubmit={handleSaveShiftEdit}
            className="w-full max-w-md space-y-3 rounded-2xl bg-white p-5 shadow-xl"
          >
            <h2 id="edit-shift-title" className="text-lg font-bold text-slate-900">
              Adjust {editingShift.username}&apos;s shift
            </h2>
            {error && <p role="alert" className="rounded-lg bg-rose-50 p-3 text-sm text-rose-700">{error}</p>}
            <label className="block text-sm font-medium text-slate-700">
              Start time (Kenya)
              <input
                required
                type="datetime-local"
                value={editStartedAt}
                onChange={(event) => setEditStartedAt(event.target.value)}
                className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 px-3"
              />
            </label>
            {editingShift.closedAt && (
              <label className="block text-sm font-medium text-slate-700">
                Close time (Kenya)
                <input
                  required
                  type="datetime-local"
                  value={editClosedAt}
                  onChange={(event) => setEditClosedAt(event.target.value)}
                  className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 px-3"
                />
              </label>
            )}
            <label className="block text-sm font-medium text-slate-700">
              Starting balance (KES)
              <input
                required
                type="number"
                min="0"
                step="0.01"
                value={editStartingBalance}
                onChange={(event) => setEditStartingBalance(event.target.value)}
                className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 px-3"
              />
            </label>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEditingShift(null)}
                disabled={saving}
                className="rounded-lg px-3 py-2 text-sm font-semibold text-slate-600"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="rounded-lg bg-rose-900 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
              >
                Save adjustments
              </button>
            </div>
          </form>
        </div>
      )}
    </>
  );
}

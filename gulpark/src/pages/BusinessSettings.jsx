import React, { useCallback, useEffect, useState } from "react";
import { Capacitor } from "@capacitor/core";
import { DEFAULT_APP_CONFIG, useBusinessConfig } from "../config";
import { useAuth } from "../context/AuthContext";
import { db } from "../db";
import { saveDatabaseBackup } from "../utils/databaseBackup";
import { showToast } from "../utils/toast";
import { ThermalPrinter } from '@delicity/capacitor-thermal-printer';

import {
  ROLE_DEFINITIONS,
  ROLE_PERMISSION_OPTIONS,
  normalizeRolePermissions,
} from "../auth/roles";

const fieldDefinitions = [
  { name: "businessName", label: "Business Name", placeholder: "" },
  { name: "businessCode", label: "Business Code", placeholder: "YL" },
  { name: "businessTel", label: "Business Contact", placeholder: "" },
  { name: "syncApikey", label: "Sync API key", placeholder: "" },
  { name: "syncUrl", label: "Sync url", placeholder: "" },
  /*{ name: "kraPin", label: "KRA PIN", placeholder: "A123456789B" },*/
  { name: "address", label: "Business Location/Postal Address", placeholder: "Located in..." },
  /*{ name: "businessDisplayName", label: "Display Name", placeholder: "XS Farm Nursery" },
  { name: "transactionDescription", label: "M-Pesa Transaction Description", placeholder: "XS Farm" }*/
];

export default function BusinessSettings() {
  const {
    currentUser,
    isAdmin,
    rolePermissions,
    printerMappings,
    saveBusinessSettings,
  } = useAuth();
  const { config, updateConfig } = useBusinessConfig();
  const isCapacitorNative = Capacitor.isNativePlatform();
  const [form, setForm] = useState(config);
  const [formDirty, setFormDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [backups, setBackups] = useState([]);
  const [selectedBackup, setSelectedBackup] = useState("");
  const [backupBusy, setBackupBusy] = useState(false);
  const [availablePrinters, setAvailablePrinters] = useState([]);
  const [printersQueried, setPrintersQueried] = useState(false);
  const [printersLoading, setPrintersLoading] = useState(false);
  const [printerQueryError, setPrinterQueryError] = useState("");

  useEffect(() => {
    if (formDirty) return;
    setForm((previous) => ({ ...previous, rolePermissions, printerMappings }));
  }, [formDirty, rolePermissions, printerMappings]);

  const loadBackups = useCallback(async () => {
    const response = await fetch("/api/backups");
    if (!response.ok) {
      throw new Error(`Backup list request failed (${response.status}).`);
    }
    const names = await response.json();
    if (!Array.isArray(names) || names.some((name) => typeof name !== "string")) {
      throw new Error("The server returned an invalid backup list.");
    }
    setBackups(names);
    setSelectedBackup((current) => (
      names.includes(current) ? current : names[0] || ""
    ));
  }, []);

  useEffect(() => {
    if (!isCapacitorNative || !currentUser || !isAdmin) return;
    loadBackups().catch((error) => {
      showToast(`Could not load backups: ${error.message}`);
    });
  }, [currentUser, isAdmin, isCapacitorNative, loadBackups]);

  if (!currentUser?.canView.settings) {
    return (
      <div className="p-8 text-center text-rose-600 font-bold">

      </div>
    );
  }

  const handleChange = (event) => {
    const { name, value } = event.target;
    setFormDirty(true);
    setForm((prev) => ({ ...prev, [name]: value }));
  };

  const updatePrinterMapping = (index, updates) => {
    setFormDirty(true);
    setForm((prev) => ({
      ...prev,
      printerMappings: (Array.isArray(prev.printerMappings) ? prev.printerMappings : []).map(
        (mapping, mappingIndex) => mappingIndex === index
          ? { ...mapping, ...updates }
          : mapping
      ),
    }));
  };

  const [printers, setPrinters] = useState([]);

  async function scanAndSetDefault() {
    await ThermalPrinter.requestPermissions();

    const { printers } = await ThermalPrinter.discoverPrinters({ timeoutMs: 8000 });

    return printers;
  }

  async function pickPrinter(printerId) {
    await ThermalPrinter.setDefaultPrinter({ printerId });
  }

  const queryPrinters = async () => {
    if (typeof window.electronAPI?.getPrinters !== "function") {
      setAvailablePrinters([]);
      setPrinterQueryError("Printer discovery is available in the Electron desktop app.");
      setPrintersQueried(false);
      return;
    }

    setPrintersLoading(true);
    setPrinterQueryError("");
    try {
      const printers = await window.electronAPI.getPrinters();
      if (!Array.isArray(printers) || printers.some((printer) => typeof printer !== "string")) {
        throw new Error("The printer service returned an invalid printer list.");
      }
      setAvailablePrinters([...new Set(printers.map((printer) => printer.trim()).filter(Boolean))]);
      setPrintersQueried(true);
    } catch (error) {
      setAvailablePrinters([]);
      setPrintersQueried(false);
      setPrinterQueryError(error instanceof Error ? error.message : String(error));
    } finally {
      setPrintersLoading(false);
    }
  };

  const addPrinterMapping = () => {
    setFormDirty(true);
    setForm((prev) => ({
      ...prev,
      printerMappings: [
        ...(Array.isArray(prev.printerMappings) ? prev.printerMappings : []),
        { name: "", sources: [] },
      ],
    }));
  };

  const removePrinterMapping = (index) => {
    setFormDirty(true);
    setForm((prev) => ({
      ...prev,
      printerMappings: (Array.isArray(prev.printerMappings) ? prev.printerMappings : [])
        .filter((_, mappingIndex) => mappingIndex !== index),
    }));
  };

  const handleSave = async (event) => {
    event.preventDefault();
    setSaving(true);

    try {
      const normalizedFields = Object.fromEntries(
        Object.entries(form)
          .filter(([key]) => key !== "rolePermissions")
          .map(([key, value]) => [
            key,
            typeof value === "string" ? value.trim() : value,
          ])
      );
      const printerMappings = (Array.isArray(form.printerMappings) ? form.printerMappings : [])
        .map((mapping) => ({
          name: typeof mapping.name === "string" ? mapping.name.trim() : "",
          sources: (typeof mapping.sourcesText === "string"
            ? mapping.sourcesText.split(",")
            : Array.isArray(mapping.sources) ? mapping.sources : [])
            .filter((source) => typeof source === "string")
            .map((source) => source.trim().toLowerCase())
            .filter(Boolean),
        }))
        .filter((mapping) => mapping.name);

      if (printersQueried) {
        const availableNames = new Set(availablePrinters.map((name) => name.toLowerCase()));
        const unavailableNames = printerMappings
          .filter((mapping) => !availableNames.has(mapping.name.toLowerCase()))
          .map((mapping) => mapping.name);
        if (unavailableNames.length > 0) {
          throw new Error(
            `These printer queues are not available on this computer: ${unavailableNames.join(", ")}. Choose an available queue or refresh the list.`
          );
        }
      }

      await saveBusinessSettings({
        rolePermissions: normalizeRolePermissions(form.rolePermissions),
        printerMappings,
      });
      const next = updateConfig({ ...normalizedFields, printerMappings });
      setForm((previous) => ({ ...previous, ...normalizedFields, printerMappings }));
      setFormDirty(false);
      if (next) showToast("Business settings updated successfully.");
    } catch (error) {
      showToast(`Could not save business settings: ${error.message}`);
    } finally {
      setSaving(false);
    }
  };

  const createDatabaseBackup = async () => {
    setBackupBusy(true);
    try {
      await saveDatabaseBackup();
      await loadBackups();
      showToast("Database backup saved to Android media storage.");
    } catch (error) {
      showToast(`Could not create database backup: ${error.message}`);
    } finally {
      setBackupBusy(false);
    }
  };

  const restoreDatabaseBackup = async (backup) => {
    if (!window.confirm("Merge newer records from this backup? Existing records will not be deleted.")) {
      return;
    }
    setBackupBusy(true);
    try {
      const result = await db.mergeBackup(backup);
      showToast(
        `Restore complete: ${result.inserted} added, ${result.updated} updated, ${result.skipped} unchanged.`
      );
    } catch (error) {
      showToast(`Could not restore database backup: ${error.message}`);
    } finally {
      setBackupBusy(false);
    }
  };

  const restoreSavedBackup = async () => {
    if (!selectedBackup) return;
    try {
      const response = await fetch(`/api/backups/${encodeURIComponent(selectedBackup)}`);
      if (!response.ok) {
        throw new Error(`Could not read the selected backup (${response.status}).`);
      }
      await restoreDatabaseBackup(await response.json());
    } catch (error) {
      showToast(`Could not restore database backup: ${error.message}`);
      setBackupBusy(false);
    }
  };

  const restoreBackupFile = async (event) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file) return;
    if (file.size > 50 * 1024 * 1024) {
      showToast("Database backup files must be 50 MB or smaller.");
      return;
    }
    try {
      await restoreDatabaseBackup(JSON.parse(await file.text()));
    } catch (error) {
      showToast(`Could not read database backup: ${error.message}`);
      setBackupBusy(false);
    }
  };
  return (
    <div className="p-4 pb-12 mb-4 max-w-4xl">
      <div className="mb-6">
        <h1 className="text-2xl font-bold text-slate-900">Business Settings</h1>
        <p className="text-sm text-slate-500">
          Update your business details used in receipt & across the app.
        </p>
      </div>

      <form onSubmit={handleSave} className="bg-white border border-slate-200 rounded-2xl shadow-sm p-5 space-y-5">
        <div className="grid gap-4 md:grid-cols-2">
          {fieldDefinitions.map((field) => (
            <label key={field.name} className="block text-sm font-medium text-slate-700">
              <span className="mb-1 block">{field.label}</span>
              <input
                type="text"
                name={field.name}
                value={form[field.name] ?? ""}
                onChange={handleChange}
                placeholder={field.placeholder}
                className="w-full border border-slate-300 rounded-xl px-3 py-2.5 focus:outline-none focus:ring-2 focus:ring-emerald-500/40 focus:border-emerald-500"
              />
            </label>
          ))}
        </div>

        <section className="border-t border-slate-200 pt-5 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-lg font-bold text-slate-900">Printers &amp; Departments</h2>
              <p className="text-sm text-slate-600 mt-1">
                Assign each product source or department to the printer that should receive its order.
                Separate multiple sources with commas.
              </p>
            </div>
            <button
              type="button"
              onClick={queryPrinters}
              disabled={printersLoading}
              className="border border-slate-300 text-slate-700 px-3 py-2 rounded-xl font-semibold hover:bg-slate-50 disabled:opacity-50"
            >
              {printersLoading ? "Checking printers..." : "Query printers"}
            </button>
            <button
              type="button"
              onClick={addPrinterMapping}
              className="border border-emerald-600 text-emerald-700 px-3 py-2 rounded-xl font-semibold hover:bg-emerald-50"
            >
              Add printer
            </button>
          </div>

          <div className="text-sm" aria-live="polite">
            {printerQueryError ? (
              <p className="text-rose-700">{printerQueryError}</p>
            ) : printersQueried ? (
              <p className={availablePrinters.length ? "text-emerald-700" : "text-amber-700"}>
                {availablePrinters.length
                  ? `${availablePrinters.length} printer queue${availablePrinters.length === 1 ? "" : "s"} found on this computer.`
                  : "No printer queues were found on this computer."}
              </p>
            ) : (
              <p className="text-slate-500">
                Query this computer's installed printer queues to validate printer names.
              </p>
            )}
          </div>
          <datalist id="available-printer-queues">
            {availablePrinters.map((printer) => (
              <option key={printer} value={printer} />
            ))}
          </datalist>

          <div className="space-y-3">
            {(Array.isArray(form.printerMappings) ? form.printerMappings : []).map((mapping, index) => (
              <div key={index} className="grid gap-3 md:grid-cols-[1fr_2fr_auto] items-end">
                <label className="block text-sm font-medium text-slate-700">
                  <span className="mb-1 block">Printer name</span>
                  <input
                    type="text"
                    list="available-printer-queues"
                    value={mapping.name || ""}
                    onChange={(event) => updatePrinterMapping(index, { name: event.target.value })}
                    placeholder="Choose an installed printer queue"
                    className="w-full border border-slate-300 rounded-xl px-3 py-2.5 focus:outline-none focus:ring-2 focus:ring-emerald-500/40 focus:border-emerald-500"
                  />
                  {printersQueried && mapping.name?.trim() && (
                    <span className={`mt-1 block text-xs ${availablePrinters.some(
                      (printer) => printer.toLowerCase() === mapping.name.trim().toLowerCase()
                    )
                      ? "text-emerald-700"
                      : "text-rose-700"
                      }`}>
                      {availablePrinters.some(
                        (printer) => printer.toLowerCase() === mapping.name.trim().toLowerCase()
                      )
                        ? "Queue available"
                        : "Queue not found; choose a name from the printer list"}
                    </span>
                  )}
                </label>
                <label className="block text-sm font-medium text-slate-700">
                  <span className="mb-1 block">Sources / departments</span>
                  <input
                    type="text"
                    value={mapping.sourcesText ?? (Array.isArray(mapping.sources) ? mapping.sources : []).join(", ")}
                    onChange={(event) => updatePrinterMapping(index, { sourcesText: event.target.value })}
                    placeholder="e.g. kitchen, butchery, milk..."
                    className="w-full border border-slate-300 rounded-xl px-3 py-2.5 focus:outline-none focus:ring-2 focus:ring-emerald-500/40 focus:border-emerald-500"
                  />
                </label>
                <button
                  type="button"
                  onClick={() => removePrinterMapping(index)}
                  className="border border-rose-200 text-rose-700 px-3 py-2.5 rounded-xl font-semibold hover:bg-rose-50"
                  aria-label={`Remove ${mapping.name || "printer"} mapping`}
                >
                  Remove
                </button>
              </div>
            ))}
            {(!Array.isArray(form.printerMappings) || form.printerMappings.length === 0) && (
              <p className="text-sm text-slate-500">No printers configured.</p>
            )}
          </div>
        </section>

        <section className="border-t border-slate-200 pt-5 space-y-4">
          <div>
            <h2 className="text-lg font-bold text-slate-900">Roles &amp; Permissions</h2>
            <p className="text-sm text-slate-600 mt-1">
              Choose which pages each role can open and whether it can view profit or stock counts.
              Owners always retain full access to prevent accidental lockout.
            </p>
          </div>

          {ROLE_DEFINITIONS.map((role) => {
            const rolePermissions = normalizeRolePermissions(form.rolePermissions)[role.id];
            const groups = [...new Set(ROLE_PERMISSION_OPTIONS.map(({ group }) => group))];

            return (
              <fieldset key={role.id} className="rounded-xl border border-slate-200 p-4">
                <legend className="px-1 text-sm font-bold text-slate-900">{role.label}</legend>
                <p className="mb-3 text-xs text-slate-500">{role.responsibility}</p>
                <div className="grid gap-4 sm:grid-cols-2">
                  {groups.map((group) => (
                    <div key={group} className="space-y-2">
                      <h3 className="text-xs font-bold uppercase tracking-wide text-slate-500">{group}</h3>
                      {ROLE_PERMISSION_OPTIONS
                        .filter((permission) => permission.group === group)
                        .map((permission) => (
                          <label
                            key={permission.key}
                            className={`flex items-center gap-2 text-sm ${role.id === "owner" ? "cursor-not-allowed text-slate-400" : "cursor-pointer text-slate-700"
                              }`}
                          >
                            <input
                              type="checkbox"
                              checked={!!rolePermissions[permission.key]}
                              disabled={role.id === "owner"}
                              onChange={(event) => {
                                setFormDirty(true);
                                const nextPermissions = normalizeRolePermissions(form.rolePermissions);
                                nextPermissions[role.id][permission.key] = event.target.checked;
                                setForm((previous) => ({
                                  ...previous,
                                  rolePermissions: nextPermissions,
                                }));
                              }}
                              className="rounded text-emerald-600 focus:ring-emerald-500"
                            />
                            {permission.label}
                          </label>
                        ))}
                    </div>
                  ))}
                </div>
              </fieldset>
            );
          })}
        </section>

        <div className="flex flex-wrap items-center justify-end gap-3 pt-2 border-t border-slate-200">
          <button
            type="submit"
            disabled={saving}
            className="bg-emerald-600 text-white px-4 py-2.5 rounded-xl font-semibold hover:bg-emerald-700 disabled:opacity-60"
          >
            {saving ? "Saving..." : "Save business settings"}
          </button>
        </div>
      </form>

      {isCapacitorNative && (
        <section className="bg-white border border-slate-200 rounded-2xl shadow-sm p-5 mt-5 space-y-4">

          <div>
            <button className="btn-primary" onClick={async () => setPrinters(await scanAndSetDefault())}>
              Scan Printers
            </button>

            {printers.map(p => (
              <button key={p.id} onClick={() => pickPrinter(p.id)}>
                {p.name} - {p.transport}
              </button>
            ))}
          </div>
          <div>
            <h2 className="text-lg font-bold text-slate-900">Database Backup &amp; Restore</h2>
            <p className="text-sm text-slate-600 mt-1">
              Backups are kept in <code>Android/media/com.boscopossync.pos/POS/Backups</code>.
              Restore merges newer records and never deletes existing records.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={createDatabaseBackup}
              disabled={backupBusy}
              className="bg-emerald-600 text-white px-4 py-2.5 rounded-xl font-semibold hover:bg-emerald-700 disabled:opacity-60"
            >
              {backupBusy ? "Working..." : "Create backup"}
            </button>
            <select
              value={selectedBackup}
              onChange={(event) => setSelectedBackup(event.target.value)}
              disabled={backupBusy || backups.length === 0}
              className="border border-slate-300 rounded-xl px-3 py-2.5"
              aria-label="Saved database backups"
            >
              {backups.length === 0
                ? <option value="">No saved backups</option>
                : backups.map((name) => <option key={name} value={name}>{name}</option>)}
            </select>
            <button
              type="button"
              onClick={restoreSavedBackup}
              disabled={backupBusy || !selectedBackup}
              className="border border-slate-300 text-slate-700 px-4 py-2.5 rounded-xl font-semibold hover:bg-slate-50 disabled:opacity-60"
            >
              Restore selected
            </button>
            <label className="border border-slate-300 text-slate-700 px-4 py-2.5 rounded-xl font-semibold hover:bg-slate-50 cursor-pointer">
              Restore from file
              <input
                type="file"
                accept=".json,application/json"
                onChange={restoreBackupFile}
                disabled={backupBusy}
                className="sr-only"
              />
            </label>
          </div>
          <p className="text-xs text-slate-500">
            Replace app web files by copying the contents of a new <code>dist</code> build into
            <code> Android/media/com.boscopossync.pos/POS/www</code>. The APK does not need to be rebuilt.
          </p>
        </section>
      )}

    </div>
  );
}

import React from "react";
import { ROLE_DEFINITIONS } from "../auth/roles";
import { DEPARTMENTS } from "../utils/departments";

export default function UserFormCard({
  form,
  editingUser,
  canAssignOwner,
  saving,
  onChange,
  onSave,
  onCancel,
}) {
  return (
    <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-sm space-y-4">
      <h2 className="text-base font-bold text-slate-900 flex items-center justify-between border-b border-slate-100 pb-2">
        <span>{editingUser ? "✏️ Edit User Account" : "👤 Add New User Account"}</span>
      </h2>

      <div className="space-y-3">
        <div>
          <label className="block text-xs font-bold text-slate-700 mb-1">
            Username <span className="text-rose-500">*</span>
          </label>
          <input
            type="text"
            className="w-full border border-slate-200 rounded-xl p-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
            placeholder="e.g. cashier1"
            value={form.username}
            onChange={(e) => onChange("username", e.target.value)}
          />
        </div>

        <div>
          <label className="block text-xs font-bold text-slate-700 mb-1">
            Password {editingUser ? "(Optional)" : "*"}
          </label>
          <input
            type="password"
            className="w-full border border-slate-200 rounded-xl p-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
            placeholder={
              editingUser
                ? "Leave blank to keep current password"
                : "Enter account password"
            }
            value={form.password}
            onChange={(e) => onChange("password", e.target.value)}
          />
        </div>

        <div>
          <label className="block text-xs font-bold text-slate-700 mb-1">
            PIN {form.role === "owner" ? "(Optional)" : editingUser ? "(Optional)" : "*"}
          </label>
          <input
            type="password"
            inputMode="numeric"
            pattern="[0-9]{4,12}"
            maxLength={12}
            required={form.role !== "owner" && !editingUser}
            className="w-full border border-slate-200 rounded-xl p-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
            placeholder={
              editingUser
                ? "Leave blank to keep current PIN"
                : form.role === "owner"
                ? "Optional sign-in PIN"
                : "Set a unique 4-12 digit PIN"
            }
            value={form.pin}
            onChange={(e) => onChange("pin", e.target.value.replace(/\D/g, ""))}
          />
          <p className="mt-1 text-[11px] text-slate-500">
            {form.role === "owner"
              ? "Owners can sign in with a PIN when one is set."
              : "Staff can sign in with this unique PIN or their username and password."}
          </p>
        </div>

        <div>
          <label className="block text-xs font-bold text-slate-700 mb-1">System Role</label>
          <select
            className="w-full border border-slate-200 rounded-xl p-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white"
            value={form.role}
            onChange={(e) => onChange("role", e.target.value)}
          >
            {ROLE_DEFINITIONS
              .filter(({ id }) => id !== "owner" || canAssignOwner)
              .map(({ id, label }) => (
                <option key={id} value={id}>{label}</option>
              ))}
          </select>
        </div>

        <div>
          <label className="block text-xs font-bold text-slate-700 mb-1">Assigned stock department</label>
          <select
            className="w-full border border-slate-200 rounded-xl p-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white"
            value={form.department}
            onChange={(e) => onChange("department", e.target.value)}
          >
            <option value="">Not assigned</option>
            {DEPARTMENTS.map(({ key, name }) => (
              <option key={key} value={key}>{name}</option>
            ))}
          </select>
          <p className="mt-1 text-[11px] text-slate-500">
            This department can approve stock requests that draw from its inventory.
          </p>
        </div>

        <div className="flex items-center gap-2 pt-2">
          <button
            type="button"
            onClick={onSave}
            disabled={saving}
            className="flex-1 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white font-bold text-xs py-2.5 px-4 rounded-xl transition-colors shadow-2xs"
          >
            {saving
              ? "Saving..."
              : editingUser
              ? "Update User Account"
              : "Create User Account"}
          </button>
          {editingUser && (
            <button
              type="button"
              onClick={onCancel}
              className="bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold text-xs py-2.5 px-4 rounded-xl transition-colors"
            >
              Cancel
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

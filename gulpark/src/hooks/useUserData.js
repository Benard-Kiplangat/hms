import { useState, useEffect } from "react";
import { useAuth } from "../context/AuthContext";
import { db } from "../db";
import { queueSyncDoc, removeAndQueueSyncDoc } from "../utils/syncQueue";
import { getRoleId, ROLE_DEFINITIONS } from "../auth/roles";

const initialForm = {
  username: "",
  password: "",
  pin: "",
  role: "posCashier",
  department: "",
  canViewProfit: false,
  canViewStock: false,
};

export function useUserData() {
  const { currentUser, users, refreshUsers, loading } = useAuth();
  const [form, setForm] = useState(initialForm);
  const [editingUser, setEditingUser] = useState(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setForm(initialForm);
    setEditingUser(null);
  }, [users]);

  useEffect(() => {
    const handleDataRefresh = () => {
      refreshUsers();
    };

    window.addEventListener("bosco:db-changed", handleDataRefresh);
    return () => window.removeEventListener("bosco:db-changed", handleDataRefresh);
  }, [refreshUsers]);

  const resetForm = () => {
    setEditingUser(null);
    setForm(initialForm);
  };

  const handleFormChange = (field, value) => {
    setForm((prev) => ({ ...prev, [field]: value }));
  };

  const handleEdit = (user) => {
    if (getRoleId(user.role) === "owner" && currentUser?.role !== "owner") {
      throw new Error("Only an Owner can edit an Owner account.");
    }
    setEditingUser(user);
    setForm({
      username: user.username,
      password: "",
      pin: "",
      role: getRoleId(user.role),
      department: user.department || "",
      canViewProfit: !!user.canViewProfit,
      canViewStock: !!user.canViewStock,
    });
  };

  const saveUser = async () => {
    if (!form.username.trim()) {
      throw new Error("Username is required.");
    }
    if (!editingUser && !form.password.trim()) {
      throw new Error("Password is required for new users.");
    }
    if (!ROLE_DEFINITIONS.some(({ id }) => id === form.role)) {
      throw new Error("Select a valid user role.");
    }
    if (form.role === "owner" && currentUser?.role !== "owner") {
      throw new Error("Only an Owner can create or assign an Owner account.");
    }
    if (editingUser && getRoleId(editingUser.role) === "owner" && currentUser?.role !== "owner") {
      throw new Error("Only an Owner can update an Owner account.");
    }
    if (
      editingUser?._id === currentUser?._id &&
      getRoleId(editingUser.role) === "owner" &&
      form.role !== "owner" &&
      users.filter((user) => getRoleId(user.role) === "owner").length <= 1
    ) {
      throw new Error("At least one Owner account must remain active.");
    }

    const pin = form.pin.trim();
    if (pin && !/^\d{4,12}$/.test(pin)) {
      throw new Error("PIN must be 4 to 12 digits.");
    }
    if (!editingUser && form.role !== "owner" && !pin) {
      throw new Error("A PIN is required for new staff users.");
    }
    if (pin && users.some((user) => user._id !== editingUser?._id && user.pin === pin)) {
      throw new Error("This PIN is already assigned to another user.");
    }

    const now = new Date().toISOString();
    const userDoc = editingUser
      ? {
          ...editingUser,
          username: form.username.trim(),
          updatedAt: now,
          role: form.role,
          department: form.department || "",
          ...(pin ? { pin } : {}),
          canViewProfit: form.canViewProfit,
          canViewStock: form.canViewStock,
          ...(form.password ? { password: form.password } : {}),
        }
      : {
          _id: `user:${form.username.trim()}:${Date.now()}`,
          type: "user",
          username: form.username.trim(),
          password: form.password,
          ...(pin ? { pin } : {}),
          role: form.role,
          department: form.department || "",
          canViewProfit: form.canViewProfit,
          canViewStock: form.canViewStock,
          createdAt: now,
          updatedAt: now,
        };

    setSaving(true);
    try {
      await db.put(userDoc);
    //  await queueSyncDoc(db, userDoc);
      await refreshUsers();
      resetForm();
      return userDoc;
    } finally {
      setSaving(false);
    }
  };

  const deleteUser = async (user) => {
    if (user._id === currentUser?._id) {
      throw new Error("You cannot delete your own active account.");
    }
    if (getRoleId(user.role) === "owner") {
      if (currentUser?.role !== "owner") {
        throw new Error("Only an Owner can delete an Owner account.");
      }
      if (users.filter((account) => getRoleId(account.role) === "owner").length <= 1) {
        throw new Error("At least one Owner account must remain active.");
      }
    }
    await removeAndQueueSyncDoc(db, user);
    await refreshUsers();
  };

  return {
    currentUser,
    users,
    loading,
    form,
    editingUser,
    saving,
    handleFormChange,
    handleEdit,
    resetForm,
    saveUser,
    deleteUser,
  };
}

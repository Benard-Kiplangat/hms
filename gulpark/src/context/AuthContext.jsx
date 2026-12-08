import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { db } from "../db";
import { DEFAULT_APP_CONFIG, useBusinessConfig } from "../config";
import { normalizeRolePermissions, normalizeUser } from "../auth/roles";
import { queueSyncDoc } from "../utils/syncQueue";

const AuthContext = createContext(null);

const STORAGE_KEY = "bosco_current_user";

function normalizePrinterMappings(mappings) {
  if (!Array.isArray(mappings)) return DEFAULT_APP_CONFIG.printerMappings;

  return mappings
    .filter((mapping) => mapping && typeof mapping.name === "string")
    .map((mapping) => ({
      name: mapping.name.trim(),
      sources: Array.isArray(mapping.sources)
        ? mapping.sources
            .filter((source) => typeof source === "string")
            .map((source) => source.trim().toLowerCase())
            .filter(Boolean)
        : [],
    }))
    .filter((mapping) => mapping.name);
}

async function getOptionalDoc(id) {
  try {
    return await db.get(id);
  } catch (error) {
    if (error.status === 404 || error.name === "not_found" || error.name === "missing") {
      return null;
    }
    throw error;
  }
}

export function AuthProvider({ children }) {
  const { config } = useBusinessConfig();
  const [rolePermissions, setRolePermissions] = useState(() =>
    normalizeRolePermissions(config.rolePermissions)
  );
  const [printerMappings, setPrinterMappings] = useState(() =>
    normalizePrinterMappings(config.printerMappings)
  );
  const [currentUser, setCurrentUser] = useState(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      return saved ? JSON.parse(saved) : null;
    } catch {
      return null;
    }
  });
  const [users, setUsers] = useState([]);
  const [loading, setLoading] = useState(true);

  const saveBusinessSettings = useCallback(async ({ rolePermissions: nextRolePermissions, printerMappings: nextPrinterMappings }) => {
    const normalizedRoles = normalizeRolePermissions(nextRolePermissions);
    const normalizedPrinters = normalizePrinterMappings(nextPrinterMappings);
    const existing = await getOptionalDoc("settings:business");
    const businessSettingsDoc = {
      ...(existing || {}),
      _id: "settings:business",
      type: "businessSettings",
      rolePermissions: normalizedRoles,
      printerMappings: normalizedPrinters,
      updatedAt: new Date().toISOString(),
    };
    await db.put(businessSettingsDoc);
   // await queueSyncDoc(db, businessSettingsDoc);
    setRolePermissions(normalizedRoles);
    setPrinterMappings(normalizedPrinters);
    return businessSettingsDoc;
  }, []);

  const refreshBusinessSettings = useCallback(async () => {
    const savedSettings = await getOptionalDoc("settings:business");
    if (savedSettings) {
      setRolePermissions(normalizeRolePermissions(savedSettings.rolePermissions));
      setPrinterMappings(normalizePrinterMappings(savedSettings.printerMappings));
      return;
    }

    const legacyRoleSettings = await getOptionalDoc("settings:roles");
    const legacyPermissions = legacyRoleSettings?.rolePermissions || config.rolePermissions;
    const legacyPrinters = normalizePrinterMappings(config.printerMappings);
    const hasCustomPrinters =
      JSON.stringify(legacyPrinters) !== JSON.stringify(DEFAULT_APP_CONFIG.printerMappings);
    const normalizedRoles = normalizeRolePermissions(legacyPermissions);

    setRolePermissions(normalizedRoles);
    setPrinterMappings(legacyPrinters);
    if (
      legacyRoleSettings ||
      (legacyPermissions && typeof legacyPermissions === "object") ||
      hasCustomPrinters
    ) {
      await saveBusinessSettings({
        rolePermissions: normalizedRoles,
        printerMappings: legacyPrinters,
      });
    }
  }, [config.printerMappings, config.rolePermissions, saveBusinessSettings]);

  const refreshUsers = useCallback(async () => {
    try {
      const result = await db.allDocs({
        include_docs: true,
        startkey: "user:",
        endkey: "user:\uffff",
      });
      const allUsers = result.rows
        .map((row) => row.doc)
        .filter((doc) => doc && doc.type === "user");

      setUsers(allUsers);

      if (!allUsers.length) {
        const defaultAdmin = {
          _id: "user:admin:seed",
          type: "user",
          username: "admin",
          password: "admin",
          role: "admin",
          canViewProfit: true,
          canViewStock: true,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };

        await db.put(defaultAdmin);
        setUsers([defaultAdmin]);
      }
    } catch (error) {
      console.error("Failed to load users", error);
      setUsers([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refreshUsers();
  }, [refreshUsers]);

  useEffect(() => {
    refreshBusinessSettings().catch((error) => {
      console.error("Failed to load synchronized business settings", error);
    });
  }, [refreshBusinessSettings]);

  useEffect(() => {
    const handleDbChanged = () => {
      refreshUsers();
      refreshBusinessSettings().catch((error) => {
        console.error("Failed to refresh synchronized business settings", error);
      });
    };

    window.addEventListener('bosco:db-changed', handleDbChanged);
    return () => window.removeEventListener('bosco:db-changed', handleDbChanged);
  }, [refreshBusinessSettings, refreshUsers]);

  const login = useCallback(async (username, password) => {
    try {
      const matchingUser = users.find(
        (doc) => doc && doc.type === "user" && doc.username === username && doc.password === password
      );

      if (!matchingUser) {
        const result = await db.allDocs({
          include_docs: true,
          startkey: "user:",
          endkey: "user:\uffff",
        });
        const fallbackUser = result.rows
          .map((row) => row.doc)
          .find((doc) => doc && doc.type === "user" && doc.username === username && doc.password === password);

        if (!fallbackUser) {
          return false;
        }

        setCurrentUser(fallbackUser);
        localStorage.setItem(STORAGE_KEY, JSON.stringify(fallbackUser));
        return true;
      }

      setCurrentUser(matchingUser);
      localStorage.setItem(STORAGE_KEY, JSON.stringify(matchingUser));
      return true;
    } catch (error) {
      console.error("Failed to login", error);
      return false;
    }
  }, [users]);

  const loginWithPin = useCallback(async (pin) => {
    try {
      const result = await db.allDocs({
        include_docs: true,
        startkey: "user:",
        endkey: "user:\uffff",
      });
      const matchingUsers = result.rows
        .map((row) => row.doc)
        .filter((doc) => doc && doc.type === "user" && doc.pin === pin);

      if (matchingUsers.length !== 1) {
        return false;
      }

      const matchingUser = matchingUsers[0];
      setCurrentUser(matchingUser);
      localStorage.setItem(STORAGE_KEY, JSON.stringify(matchingUser));
      return true;
    } catch (error) {
      console.error("Failed to login with PIN", error);
      return false;
    }
  }, []);

  const logout = useCallback(() => {
    setCurrentUser(null);
    localStorage.removeItem(STORAGE_KEY);
  }, []);

  const effectiveUser = useMemo(
    () => currentUser ? normalizeUser(currentUser, rolePermissions) : null,
    [currentUser, rolePermissions]
  );

  const value = useMemo(() => ({
    currentUser: effectiveUser,
    users,
    rolePermissions,
    printerMappings,
    loading,
    refreshUsers,
    refreshBusinessSettings,
    saveBusinessSettings,
    login,
    loginWithPin,
    logout,
    isAdmin: effectiveUser?.role === "owner",
    canViewStock: !!effectiveUser?.canView.stock,
    canViewProfit: !!effectiveUser?.canView.profit,
  }), [
    effectiveUser,
    users,
    rolePermissions,
    printerMappings,
    loading,
    refreshUsers,
    refreshBusinessSettings,
    saveBusinessSettings,
    login,
    loginWithPin,
    logout,
  ]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return context;
}

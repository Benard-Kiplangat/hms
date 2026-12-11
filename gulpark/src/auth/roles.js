export const ROLE_DEFINITIONS = [
  {
    id: "owner",
    label: "Owner",
    responsibility: "Full business oversight, financial visibility, user administration, and business configuration.",
  },
  {
    id: "generalManager",
    label: "General Manager",
    responsibility: "Oversees daily operations, sales, customers, stock, purchasing, and staff accounts.",
  },
  {
    id: "kitchenSupervisor",
    label: "Kitchen Supervisor",
    responsibility: "Oversees kitchen production, stock levels, and stock reconciliation.",
  },
  {
    id: "posCashier",
    label: "POS Cashier",
    responsibility: "Processes checkout transactions and reviews sales records.",
  },
  {
    id: "mainCashier",
    label: "Overall Cashier",
    responsibility: "Processes checkout transactions and reviews ALL sales records.",
  },
  {
    id: "milkCashier",
    label: "Milk Center Cashier",
    responsibility: "Processes checkout transactions and reviews sales records at milk center.",
  },
  {
    id: "butcheryCashier",
    label: "Butchery Cashier",
    responsibility: "Processes checkout transactions and reviews butchery sales records.",
  },
  {
    id: "waiterWaitress",
    label: "Waiter/Waitress",
    responsibility: "Handles customer checkout at the point of service.",
  },
];

export const ROLE_PERMISSION_OPTIONS = [
  { key: "pos", label: "POS Checkout", group: "Navigation" },
  { key: "milk", label: "Milk POS", group: "Navigation" },
  { key: "butchery", label: "Butchery POS", group: "Navigation" },
  { key: "stockManagement", label: "Stock Management", group: "Navigation" },
  { key: "production", label: "Kitchen Production", group: "Navigation" },
  { key: "reconciliation", label: "Stock Reconciliation", group: "Navigation" },
  { key: "purchases", label: "Purchases & Expenses", group: "Navigation" },
  { key: "sales", label: "Sales History", group: "Navigation" },
  { key: "customers", label: "Customer Directory", group: "Navigation" },
  { key: "users", label: "User Management", group: "Navigation" },
  { key: "settings", label: "Business Settings", group: "Navigation" },
  { key: "profit", label: "View profit figures", group: "Sensitive information" },
  { key: "stock", label: "View stock quantity counts", group: "Sensitive information" },
];

const allPermissions = Object.fromEntries(
  ROLE_PERMISSION_OPTIONS.map(({ key }) => [key, true])
);

export const DEFAULT_ROLE_PERMISSIONS = {
  owner: { ...allPermissions },
  generalManager: {
    pos: true,
    milk: true,
    butchery: true,
    stockManagement: true,
    production: true,
    reconciliation: true,
    purchases: true,
    sales: true,
    customers: true,
    users: true,
    settings: true,
    profit: true,
    stock: true,
  },
  kitchenSupervisor: {
    pos: false,
    milk: false,
    butchery: false,
    stockManagement: true,
    production: true,
    reconciliation: true,
    purchases: false,
    sales: false,
    customers: false,
    users: false,
    settings: false,
    profit: false,
    stock: true,
  },
  milkCashier: {
    pos: false,
    milk: true,
    butchery: false,
    stockManagement: false,
    production: false,
    reconciliation: false,
    purchases: false,
    sales: false,
    customers: true,
    users: false,
    settings: false,
    profit: false,
    stock: false,
  },
  posCashier: {
    pos: true,
    milk: false,
    butchery: false,
    stockManagement: false,
    production: false,
    reconciliation: false,
    purchases: true,
    sales: true,
    customers: true,
    users: false,
    settings: false,
    profit: false,
    stock: false,
  },
  mainCashier: {
    pos: true,
    milk: true,
    butchery: true,
    stockManagement: false,
    production: false,
    reconciliation: false,
    purchases: true,
    sales: true,
    customers: true,
    users: false,
    settings: false,
    profit: false,
    stock: false,
  },
  butcheryCashier: {
    pos: false,
    milk: false,
    butchery: true,
    stockManagement: false,
    production: false,
    reconciliation: false,
    purchases: false,
    sales: false,
    customers: true,
    users: false,
    settings: false,
    profit: false,
    stock: false,
  },
  waiterWaitress: {
    pos: true,
    milk: false,
    butchery: false,
    stockManagement: false,
    production: false,
    reconciliation: false,
    purchases: false,
    sales: false,
    customers: false,
    users: false,
    settings: false,
    profit: false,
    stock: false,
  },
};

const LEGACY_ROLE_IDS = {
  admin: "owner",
  staff: "posCashier",
};

export function getRoleId(role) {
  const normalizedRole = LEGACY_ROLE_IDS[role] || role;
  return ROLE_DEFINITIONS.some(({ id }) => id === normalizedRole)
    ? normalizedRole
    : "posCashier";
}

export function getRoleLabel(role) {
  return ROLE_DEFINITIONS.find(({ id }) => id === getRoleId(role))?.label || "POS Cashier";
}

export function normalizeRolePermissions(rolePermissions = {}) {
  const savedPermissions = rolePermissions && typeof rolePermissions === "object"
    ? rolePermissions
    : {};

  return Object.fromEntries(
    ROLE_DEFINITIONS.map(({ id }) => [
      id,
      id === "owner"
        ? { ...allPermissions }
        : {
          ...DEFAULT_ROLE_PERMISSIONS[id],
          ...(savedPermissions[id] && typeof savedPermissions[id] === "object"
            ? Object.fromEntries(
              ROLE_PERMISSION_OPTIONS
                .filter(({ key }) => typeof savedPermissions[id][key] === "boolean")
                .map(({ key }) => [key, savedPermissions[id][key]])
            )
            : {}),
        },
    ])
  );
}

export function getUserPermissions(user, rolePermissions = {}) {
  const roleId = getRoleId(user?.role);
  const savedPermissions = rolePermissions && typeof rolePermissions === "object"
    ? rolePermissions
    : {};
  const permissions = normalizeRolePermissions(savedPermissions)[roleId];
  const hasSavedRolePermissions = Object.prototype.hasOwnProperty.call(savedPermissions, roleId);

  if (!hasSavedRolePermissions && user?.role === "staff") {
    if (typeof user.canViewProfit === "boolean") permissions.profit = user.canViewProfit;
    if (typeof user.canViewStock === "boolean") permissions.stock = user.canViewStock;
  }

  return permissions;
}

export function normalizeUser(user, rolePermissions = {}) {
  const role = getRoleId(user?.role);
  const canView = getUserPermissions(user, rolePermissions);
  return {
    ...user,
    role,
    canView,
    canViewProfit: canView.profit,
    canViewStock: canView.stock,
  };
}

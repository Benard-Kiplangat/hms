// src/utils/importPurchasesCsv.js
// Turns a "Gulpark-Purchases.csv" export into purchase records in the shape Purchase.jsx saves.
//
//   const { records, skipped, errors } = parsePurchasesCsv(text, { products, suppliers, existing: purchases });
//   const result = await importPurchasesCsv(text, { products, suppliers, existing: purchases, persist: persistPurchase });
//
// Columns are matched by header name, so column order doesn't matter. Only these are read:
// Date, Item, Supplier, Quantity, Unit, Unit cost, Amount, Status, Mode, Location,
// Receipt / invoice, Payment date, Paid amount, Remarks. Others (Record type, Total amount,
// Pending amount, Phone, ID number) are ignored.
import { getProductSources } from "./productStock";

const norm = (v) => String(v ?? "").trim().toLowerCase().replace(/\s+/g, " ");
const money = (v) => Math.round(v * 100) / 100;

// Same values the form stores: "paid" = Cash/PoD, "unpaid" = Invoiced.
const STATUS = {
    invoiced: "unpaid", unpaid: "unpaid",
    "cash/pod": "paid", paid: "paid",
    production: "production", "reverted item": "reverted", counting: "counting",
};
const MODE = {
    cash: "Cash", virtual: "Virtual", credit: "Credit", loan: "Loan",
    "m-pesa payment": "Mpesa", mpesa: "Mpesa", "m-pesa": "Mpesa",
    "bank transfer": "Bank", bank: "Bank",
    "stock record": "Stock Record", "fund transfer": "Fund Transfer",
};

// Older exports use "Mpesa Till", "Mpesa Float", "Mpesa Cash" etc. Returns { mode, channel } or null.
const LEGACY_CHANNEL = { till: "Till", agent: "Agent", personal: "Personal", float: "Float (legacy)", cash: "Cash (legacy)" };
function resolveMode(raw) {
    const key = norm(raw);
    if (MODE[key]) return { mode: MODE[key], channel: "" };
    const squashed = key.replace(/[-\s]/g, "");
    if (squashed.startsWith("mpesa")) {
        const rest = squashed.slice(5).replace(/^payment/, "");
        return { mode: "Mpesa", channel: LEGACY_CHANNEL[rest] || "" };
    }
    if (squashed.startsWith("bank")) return { mode: "Bank", channel: "" };
    return null;
}

export function parseCsv(text) {
    const rows = [];
    let row = [], cell = "", quoted = false;
    const s = String(text).replace(/^\uFEFF/, "");
    for (let i = 0; i < s.length; i += 1) {
        const c = s[i];
        if (quoted) {
            if (c === '"' && s[i + 1] === '"') { cell += '"'; i += 1; }
            else if (c === '"') quoted = false;
            else cell += c;
        } else if (c === '"') quoted = true;
        else if (c === ",") { row.push(cell); cell = ""; }
        else if (c === "\n" || c === "\r") {
            if (c === "\r" && s[i + 1] === "\n") i += 1;
            row.push(cell); cell = "";
            if (row.some((v) => v.trim() !== "")) rows.push(row);
            row = [];
        } else cell += c;
    }
    row.push(cell);
    if (row.some((v) => v.trim() !== "")) rows.push(row);
    return rows;
}

const toNumber = (v) => {
    const cleaned = String(v ?? "").replace(/ksh|kes|,|\s/gi, "");
    return cleaned === "" ? null : Number(cleaned);
};

// Accepts 2026-12-11 and 11/12/2026 (day first). Returns YYYY-MM-DD or "".
const toDate = (v) => {
    const t = String(v ?? "").trim();
    let y, m, d;
    let hit = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (hit) [, y, m, d] = hit;
    else if ((hit = t.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/))) [, d, m, y] = hit;
    else return "";
    const iso = `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    const check = new Date(`${iso}T12:00:00Z`);
    return Number.isNaN(check.getTime()) || check.getUTCMonth() + 1 !== Number(m) ? "" : iso;
};

const duplicateKey = (date, item, supplier, receipt, total) =>
    [date, norm(item), norm(supplier), norm(receipt), money(Number(total) || 0)].join("|");

/**
 * options:
 *  products, suppliers  – arrays from your DB; used to link productId / supplierId by name
 *  existing             – saved purchases; rows already there are skipped (safe to re-import)
 *  addStock             – true: rows matching an inventory product are saved as stock purchases
 *                         (persistPurchase then adds the quantity). Default false: history only.
 */
export function parsePurchasesCsv(text, { products = [], suppliers = [], existing = [], addStock = false } = {}) {
    const rows = parseCsv(text);
    const records = [], skipped = [], errors = [], warnings = [];
    if (!rows.length) return { records, skipped, warnings, errors: [{ line: 0, message: "The file is empty." }] };

    const header = rows[0].map(norm);
    const col = (name) => header.indexOf(norm(name));
    const need = ["Date", "Item", "Quantity", "Status", "Mode"].filter((n) => col(n) < 0);
    if (need.length) return { records, skipped, warnings, errors: [{ line: 1, message: `Missing column(s): ${need.join(", ")}` }] };
    const get = (r, name) => (col(name) < 0 ? "" : String(r[col(name)] ?? "").trim());

    const productByName = new Map(), supplierByName = new Map();
    products.forEach((p) => { const k = norm(p.name); if (!productByName.has(k)) productByName.set(k, []); productByName.get(k).push(p); });
    suppliers.forEach((s) => supplierByName.set(norm(s.name), s));
    const seen = new Set(existing.map((p) => duplicateKey(String(p.date || "").slice(0, 10), p.item, p.supplierName, p.notes, p.totalCost)));
    const stamp = Date.now();

    rows.slice(1).forEach((r, index) => {
        const line = index + 2;
        const fail = (message) => errors.push({ line, item: get(r, "Item"), message });

        const date = toDate(get(r, "Date"));
        const item = get(r, "Item");
        const quantity = toNumber(get(r, "Quantity"));
        const statusKey = norm(get(r, "Status"));
        if (!date) return fail(`Invalid date "${get(r, "Date")}".`);
        if (!item) return fail("Item is empty.");
        if (!(quantity > 0)) return fail(`Invalid quantity "${get(r, "Quantity")}".`);
        const warn = (message) => warnings.push({ line, item, message });
        // Blank or unrecognised Status/Mode are imported, not rejected: see the fallbacks below.
        const rawMode = get(r, "Mode");
        const resolved = resolveMode(rawMode) || { mode: rawMode, channel: "" };
        if (rawMode && !resolveMode(rawMode)) warn(`Unknown mode "${rawMode}" kept as written.`);

        const amount = toNumber(get(r, "Amount"));
        let unitCost = toNumber(get(r, "Unit cost"));
        if (unitCost === null && amount !== null) unitCost = amount / quantity;
        if (!(unitCost >= 0)) return fail("Missing or invalid unit cost / amount.");
        const totalCost = money(amount !== null && amount >= 0 ? amount : quantity * unitCost);

        const { mode, channel } = resolved;
        let status = STATUS[statusKey];
        if (!status) {
            // blank/unknown status: credit means invoiced, anything else was paid
            status = mode === "Credit" ? "unpaid" : "paid";
            if (statusKey) warn(`Unknown status "${get(r, "Status")}"; treated as ${status === "paid" ? "Cash/PoD" : "Invoiced"}.`);
        }
        if (mode === "Credit") status = "unpaid";
        const finalMode = mode || (status === "unpaid" ? "Credit" : "");

        const supplierName = get(r, "Supplier");
        const supplier = supplierByName.get(norm(supplierName));
        const unit = get(r, "Unit");
        const matches = productByName.get(norm(item)) || [];
        const product = matches.find((p) => norm(p.unit) === norm(unit)) || matches[0];
        const receipt = get(r, "Receipt / invoice");

        const key = duplicateKey(date, item, supplier?.name || supplierName, receipt, totalCost);
        if (seen.has(key)) return skipped.push({ line, item, reason: "Already recorded." });
        seen.add(key);

        // Cash/PoD pays the full amount unless "Paid amount" says otherwise; Invoiced and Credit pay nothing.
        const givenPaid = toNumber(get(r, "Paid amount"));
        const paidAmount = status === "paid" && mode !== "Credit"
            ? money(Math.min(totalCost, givenPaid !== null && givenPaid >= 0 ? givenPaid : totalCost))
            : 0;
        const purchaseTimestamp = new Date(`${date}T12:00:00`).toISOString();
        const paymentDay = toDate(get(r, "Payment date"));
        const paymentTimestamp = paymentDay ? new Date(`${paymentDay}T12:00:00`).toISOString() : purchaseTimestamp;
        const isStock = addStock && !!product;

        records.push({
            _id: `purchase:${date}:${stamp}:${index}:${Math.floor(Math.random() * 1000)}`,
            type: "purchase",
            entryType: isStock ? "stock" : "legacy", // legacy = shows as "Purchase", never touches stock
            item,
            category: isStock ? "Food & Ingredients" : "Other",
            source: (product ? getProductSources(product)[0] : "") || "others",
            productId: product?._id || null,
            productName: product?.name || null,
            payee: "",
            stockAdded: false,
            supplierId: supplier?._id || null,
            supplierName: supplier?.name || supplierName || "Unspecified Supplier",
            supplierPin: supplier?.krapin ?? null,
            digitaxSupplierId: supplier?.digitaxSupplierId ?? null,
            quantity,
            units: unit,
            location: get(r, "Location"),
            unitCost,
            modeOfPayment: finalMode,
            paymentChannel: channel, // from the mode text (e.g. "Mpesa Till" -> Till); otherwise empty
            paymentReference: "",
            totalCost,
            notes: receipt,
            remarks: get(r, "Remarks"),
            date: purchaseTimestamp,
            // same rule as the form: not fully paid => "unpaid"
            paymentStatus: status === "paid" && paidAmount < totalCost ? "unpaid" : status,
            paidAmount,
            paymentHistory: paidAmount
                ? [{ amount: paidAmount, method: finalMode, channel, reference: "", date: paymentTimestamp }]
                : [],
            paymentDate: paidAmount ? paymentTimestamp : null,
            scheduledPaymentDate: null,
            imported: true,
        });
    });
    return { records, skipped, warnings, errors };
}

/** Parses and saves. Pass persistPurchase from Purchase.jsx (or any async (record) => void). Keeps going after a failed row. */
export async function importPurchasesCsv(text, { persist, onProgress, ...options } = {}) {
    if (typeof persist !== "function") throw new Error("importPurchasesCsv needs a persist function.");
    const { records, skipped, warnings, errors } = parsePurchasesCsv(text, options);
    let saved = 0;
    for (const record of records) {
        try {
            await persist(record);
            saved += 1;
        } catch (e) {
            errors.push({ item: record.item, message: e.purchaseSaved ? `Saved, but: ${e.message}` : e.message });
            if (e.purchaseSaved) saved += 1;
        }
        onProgress?.(saved, records.length);
    }
    return { saved, skipped, warnings, errors };
}
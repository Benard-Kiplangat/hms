// src/utils/dateRanges.js
// Human-friendly date ranges. All dates are LOCAL calendar days ("YYYY-MM-DD"), so "today"
// starts at local midnight and never leaks into yesterday (unlike toISOString(), which is UTC).
const pad = (n) => String(n).padStart(2, "0");
export const toDateKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const startOfWeek = (d, weekStartsOn) => addDays(startOfDay(d), -((d.getDay() - weekStartsOn + 7) % 7));

export const RANGE_PRESETS = [
  { value: "today", label: "Today" },
  { value: "yesterday", label: "Yesterday" },
  { value: "lastWeek", label: "Last week" },
  { value: "last7", label: "Last 7 days" },
  { value: "thisMonth", label: "This month" },
  { value: "lastMonth", label: "Last month" },
  { value: "last30", label: "Last 30 days" },
  { value: "thisYear", label: "This year" },
];

/** { from, to } for a preset. weekStartsOn: 0 = Sunday, 1 = Monday (default). */
export function getDateRange(preset, now = new Date(), weekStartsOn = 1) {
  const today = startOfDay(now);
  let from = today, to = today;
  switch (preset) {
    case "yesterday": from = to = addDays(today, -1); break;
    case "lastWeek": from = addDays(startOfWeek(today, weekStartsOn), -7); to = addDays(from, 6); break;
    case "last7": from = addDays(today, -6); break;
    case "thisMonth": from = new Date(today.getFullYear(), today.getMonth(), 1); break;
    case "lastMonth":
      from = new Date(today.getFullYear(), today.getMonth() - 1, 1);
      to = new Date(today.getFullYear(), today.getMonth(), 0);
      break;
    case "last30": from = addDays(today, -29); break;
    case "thisYear": from = new Date(today.getFullYear(), 0, 1); break;
    default: break; // "today"
  }
  return { from: toDateKey(from), to: toDateKey(to) };
}

/** Which preset the current from/to equals, or "custom". */
export function matchPreset(from, to, now = new Date(), weekStartsOn = 1) {
  const hit = RANGE_PRESETS.find((p) => {
    const r = getDateRange(p.value, now, weekStartsOn);
    return r.from === from && r.to === to;
  });
  return hit ? hit.value : "custom";
}

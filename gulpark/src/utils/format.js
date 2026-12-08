export function formatWhole(value) {
  return Math.trunc(Number(value || 0)).toLocaleString();
}

export function roundQty(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  return Math.round(num * 1000) / 1000;
}

export function formatQty(value) {
  const rounded = roundQty(value);
  return Number(rounded.toFixed(3)).toString();
}

export function normalizeSource(source) {
  return String(source || "").trim().toLowerCase() || "others";
}

function normalizeStockMap(stockBySource) {
  return Object.fromEntries(
    Object.entries(stockBySource || {}).map(([source, quantity]) => [
      normalizeSource(source),
      Number(quantity) || 0,
    ]),
  );
}

export function getProductSources(product) {
  const declaredSources = Array.isArray(product?.sources)
    ? product.sources
    : [];
  const sources = [...declaredSources, product?.source];
  const stockSources = Object.keys(normalizeStockMap(product?.stockBySource));
  return [...new Set([...sources, ...stockSources].map(normalizeSource))];
}

export function getSourceStock(product, source) {
  const sourceKey = normalizeSource(source);
  const stockBySource = normalizeStockMap(product?.stockBySource);
  if (
    stockBySource &&
    typeof stockBySource === "object"
  ) {
    if (Object.keys(stockBySource).length > 0) return stockBySource[sourceKey] || 0;
  }
  return normalizeSource(product?.source) === sourceKey
    ? Number(product?.stock) || 0
    : 0;
}

export function getProductStockBySource(product) {
  return Object.fromEntries(
    getProductSources(product).map((source) => [
      source,
      getSourceStock(product, source),
    ]),
  );
}

export function getTotalProductStock(product) {
  const stockBySource = normalizeStockMap(product?.stockBySource);
  if (
    stockBySource &&
    typeof stockBySource === "object" &&
    Object.keys(stockBySource).length > 0
  ) {
    return Object.values(stockBySource).reduce(
      (total, quantity) => total + (Number(quantity) || 0),
      0,
    );
  }
  return Number(product?.stock) || 0;
}

export function withSourceStock(product, source, quantity) {
  const sourceKey = normalizeSource(source);
  const stockBySource = getProductStockBySource(product);
  stockBySource[sourceKey] = Number(quantity) || 0;
  const sources = [...new Set([...getProductSources(product), sourceKey])];
  return {
    ...product,
    source: normalizeSource(product?.source || sources[0]),
    sources,
    stockBySource,
    stock: Object.values(stockBySource).reduce(
      (total, value) => total + (Number(value) || 0),
      0,
    ),
  };
}

export function withSourceStocks(product, sources, stockBySource) {
  const normalizedSources = [...new Set(sources.map(normalizeSource))];
  const sourceStock = normalizeStockMap(stockBySource);
  const normalizedStock = Object.fromEntries(
    normalizedSources.map((source) => [source, sourceStock[source] || 0]),
  );
  return {
    ...product,
    source: normalizedSources[0] || "others",
    sources: normalizedSources,
    stockBySource: normalizedStock,
    stock: Object.values(normalizedStock).reduce(
      (total, quantity) => total + quantity,
      0,
    ),
  };
}

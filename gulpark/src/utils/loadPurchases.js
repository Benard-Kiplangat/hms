// src/utils/loadPurchases.js
// Loads purchases for a date range without reading every purchase document.
//  - New ids look like  purchase:2026-12-11:<time>:<rand>  so the range is a cheap key lookup.
//  - Old ids (purchase:<timestamp>:<rand>) have no date in the id, so we list ids only (no bodies),
//    keep the ones whose timestamp falls in range, and fetch just those documents.
const DATED_ID = /^purchase:\d{4}-\d{2}-\d{2}:/;
const dayOf = (value) => {
  const t = typeof value === "number" ? value : Date.parse(value || "");
  return Number.isFinite(t) ? new Date(t).toISOString().slice(0, 10) : "";
};

export async function loadPurchasesInRange(db, startKey = "", endKey = "") {
  const inRange = (doc) => {
    const day = dayOf(doc?.date);
    return !!day && (!startKey || day >= startKey) && (!endKey || day <= endKey);
  };

  const dated = await db.allDocs({
    include_docs: true,
    startkey: startKey ? `purchase:${startKey}` : "purchase:",
    endkey: endKey ? `purchase:${endKey}\uffff` : "purchase:\uffff",
  });

  const everyId = await db.allDocs({ startkey: "purchase:", endkey: "purchase:\uffff" }); // ids only
  const legacyIds = everyId.rows
    .map((row) => row.id)
    .filter((id) => !DATED_ID.test(id))
    .filter((id) => {
      const stamp = id.match(/^purchase:(\d{10,})/)?.[1];
      if (!stamp) return true; // unknown format: fetch it and let inRange decide
      const day = dayOf(Number(stamp));
      return (!startKey || day >= startKey) && (!endKey || day <= endKey);
    });

  const legacyDocs = [];
  for (let i = 0; i < legacyIds.length; i += 500) {
    const chunk = await db.allDocs({ keys: legacyIds.slice(i, i + 500), include_docs: true });
    chunk.rows.forEach((row) => row.doc && legacyDocs.push(row.doc));
  }

  const byId = new Map();
  [...dated.rows.map((r) => r.doc), ...legacyDocs]
    .filter((doc) => doc?.type === "purchase" && inRange(doc))
    .forEach((doc) => byId.set(doc._id, doc));
  return [...byId.values()].sort((a, b) => new Date(b.date) - new Date(a.date));
}

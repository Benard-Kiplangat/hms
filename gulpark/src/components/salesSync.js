import { db } from "../db";
import { getEffectiveAppConfig } from "../config";
import { getSyncDeviceId, SYNC_ENABLED } from "../utils/syncQueue";
import {
  getSourceStock,
  normalizeSource,
  withSourceStock,
} from "../utils/productStock";

const SYNC_API_URL = "https://bometmicenter.co.ke/api/sync";
const SYNC_API_KEY = "random_characters";
const UPLOAD_BATCH_SIZE = 200;
const DOWNLOAD_BATCH_SIZE = 500;
const REQUEST_TIMEOUT_MS = 15_000;

let activeSync = null;

function getCursorKey(businessCode) {
  return `bosco_sales_sync_cursor_v2:${encodeURIComponent(
    SYNC_API_URL,
  )}:${encodeURIComponent(businessCode)}`;
}

function getCursor(key) {
  const raw = localStorage.getItem(key);
  if (raw === null) return null;
  const cursor = Number(raw);
  if (!Number.isSafeInteger(cursor) || cursor < 0) {
    throw new Error("The saved sync cursor is invalid. Contact your administrator.");
  }
  return cursor;
} 

function saveCursor(key, sequenceId) {
  if (!Number.isSafeInteger(sequenceId) || sequenceId < 0) {
    throw new Error("The server returned an invalid sync cursor.");
  }
  localStorage.setItem(key, String(sequenceId));
}

async function apiRequest(action, body) {
  if (!SYNC_API_URL || !SYNC_API_KEY) {
    throw new Error(
      "POS sync is not configured. Set VITE_POS_SYNC_API_URL and VITE_POS_SYNC_API_KEY before building the app.",
    );
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const response = await fetch(SYNC_API_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-sync-key": SYNC_API_KEY,
      },
      body: JSON.stringify({ action, ...body }),
      signal: controller.signal,
    });

    const text = await response.text();
    let result;
    try {
      result = text ? JSON.parse(text) : {};
    } catch {
      throw new Error(`Sync server returned invalid JSON (HTTP ${response.status}).`);
    }

    if (!response.ok) {
      throw new Error(result.error || `Sync request failed (HTTP ${response.status}).`);
    }
    return result;
  } catch (error) {
    if (error.name === "AbortError") {
      throw new Error("Sync request timed out. The device will retry automatically.");
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

function stripInternalFields(doc) {
  const copy = { ...doc };
  delete copy._rev;
  delete copy._revisions;
  delete copy._conflicts;
  delete copy.lastSyncSequenceId;
  if (copy.productData && typeof copy.productData === "object") {
    copy.productData = { ...copy.productData };
    delete copy.productData._rev;
    delete copy.productData._revisions;
    delete copy.productData._conflicts;
    delete copy.productData.lastSyncSequenceId;
  }
  return copy;
}

function unwrapQueuedDoc(queuedDoc, deviceId) {
  if (queuedDoc.type === "syncQueue" && queuedDoc.eventData) {
    return {
      queueDoc: queuedDoc,
      eventId: queuedDoc.eventId || queuedDoc._id.slice(2),
      doc: stripInternalFields(queuedDoc.eventData),
    };
  }

  const doc = stripInternalFields(queuedDoc);
  if (doc._id.startsWith("q")) doc._id = doc._id.slice(1);
  return {
    queueDoc: queuedDoc,
    eventId: `legacy:${deviceId}:${queuedDoc._id}:${queuedDoc.updatedAt || ""}`,
    doc,
  };
}

async function getQueuedEvents(deviceId) {
  const result = await db.allDocs({
    include_docs: true,
    startkey: "q",
    endkey: "q\uffff",
  });

  return result.rows
    .map((row) => row.doc)
    .filter((doc) => !doc.originDeviceId || doc.originDeviceId === deviceId)
    .map((doc) => unwrapQueuedDoc(doc, deviceId))
    .sort((left, right) => {
      const leftPriority = left.doc._deleted
        ? 2
        : left.doc.type === "product"
          ? 0
          : 1;
      const rightPriority = right.doc._deleted
        ? 2
        : right.doc.type === "product"
          ? 0
          : 1;
      if (leftPriority !== rightPriority) return leftPriority - rightPriority;
      const leftTime = Date.parse(
        left.doc.updatedAt || left.doc.timestamp || left.doc.createdAt || "",
      ) || 0;
      const rightTime = Date.parse(
        right.doc.updatedAt || right.doc.timestamp || right.doc.createdAt || "",
      ) || 0;
      return leftTime - rightTime;
    });
}

function getEventType(doc) {
  return doc.type || "document";
}

async function uploadQueuedEvents({
  businessCode,
  deviceId,
  report,
}) {
  const queuedEvents = await getQueuedEvents(deviceId);
  let uploaded = 0;
  let alreadyExisted = 0;

  for (let offset = 0; offset < queuedEvents.length; offset += UPLOAD_BATCH_SIZE) {
    const batch = queuedEvents.slice(offset, offset + UPLOAD_BATCH_SIZE);
    report("uploading", `Uploading ${Math.min(offset + batch.length, queuedEvents.length)} of ${queuedEvents.length} pending changes...`, {
      total: queuedEvents.length,
      completed: offset,
    });

    const response = await apiRequest("upload", {
      businessCode,
      deviceId,
      events: batch.map(({ eventId, doc }) => ({
        eventId,
        eventType: getEventType(doc),
        payload: doc,
      })),
    });

    if (!response.accepted || !Array.isArray(response.acknowledgedEventIds)) {
      throw new Error(response.error || "The server did not confirm the uploaded changes.");
    }

    const acknowledged = new Set(response.acknowledgedEventIds);
    const unacknowledged = batch.filter(({ eventId }) => !acknowledged.has(eventId));
    if (unacknowledged.length) {
      throw new Error(
        `The server did not acknowledge ${unacknowledged.length} uploaded change(s). They remain queued for retry.`,
      );
    }

    for (const { queueDoc, eventId } of batch) {
      if (!acknowledged.has(eventId)) continue;
      await db.remove(queueDoc);
    }

    uploaded += Number(response.inserted) || 0;
    alreadyExisted += Number(response.duplicates) || 0;
  }

  return { uploaded, alreadyExisted, queued: queuedEvents.length };
}

async function getDocOrNull(id) {
  try {
    return await db.get(id);
  } catch (error) {
    if (error.status === 404 || error.name === "not_found" || error.name === "missing") {
      return null;
    }
    throw error;
  }
}

function isConflict(error) {
  return error?.status === 409 || error?.name === "conflict";
}

async function updateDocWithRetry(id, buildDoc) {
  for (let attempt = 0; attempt < 10; attempt++) {
    const existing = await getDocOrNull(id);
    const next = await buildDoc(existing);
    if (!next) return null;

    try {
      await db.put({
        ...next,
        _id: id,
        ...(existing?._rev ? { _rev: existing._rev } : {}),
      });
      return next;
    } catch (error) {
      if (!isConflict(error) || attempt === 9) throw error;
    }
  }
  return null;
}

function normalizeRemoteDoc(event) {
  const doc = event?.payload;
  if (!doc || typeof doc !== "object" || Array.isArray(doc) || typeof doc._id !== "string") {
    throw new Error(`Invalid sync event ${event?.eventId || "without an ID"}.`);
  }
  const normalized = stripInternalFields(doc);
  if (normalized.type === "productAdd" && normalized.productId) {
    normalized._id = normalized.productId;
  }
  return normalized;
}

async function applyStockMovement(productId, quantity, sequenceId, productData, source) {
  const updated = await updateDocWithRetry(productId, (existing) => {
    const product = existing || (productData
      ? { ...stripInternalFields(productData), _id: productId }
      : null);
    if (!product) {
      throw new Error(`Cannot apply stock movement: product ${productId} does not exist.`);
    }
    if (Number(product.lastSyncSequenceId) >= sequenceId) return null;
    const stockSource = source || (product.stockBySource ? product.source : "");
    if (stockSource) {
      const normalizedSource = normalizeSource(stockSource);
      return {
        ...withSourceStock(
          product,
          normalizedSource,
          getSourceStock(product, normalizedSource) + quantity,
        ),
        lastSyncSequenceId: sequenceId,
      };
    }
    return {
      ...product,
      stock: (Number(product.stock) || 0) + quantity,
      lastSyncSequenceId: sequenceId,
    };
  });
  return Boolean(updated);
}

async function applyRemoteEvent(event) {
  const doc = normalizeRemoteDoc(event);
  const sequenceId = Number(event.sequenceId);
  if (!Number.isSafeInteger(sequenceId) || sequenceId < 1) {
    throw new Error(`Invalid sequence number for sync event ${event.eventId}.`);
  }

  if (doc._deleted === true) {
    const existing = await getDocOrNull(doc._id);
    if (!existing) return null;
    const currentTime = Date.parse(
      existing.updatedAt || existing.timestamp || existing.createdAt || "",
    ) || 0;
    const incomingTime = Date.parse(
      doc.updatedAt || doc.timestamp || doc.createdAt || "",
    ) || 0;
    if (incomingTime <= currentTime) return null;
    await db.remove(existing);
    return { _id: doc._id, type: doc.type || existing.type };
  }

  if (doc.type === "productAdd") {
    const productId = doc.productId || doc._id;
    const quantity = Number(doc.qty ?? doc.quantity ?? 0);
    if (!productId || !Number.isFinite(quantity) || quantity === 0) return null;
    const changed = await applyStockMovement(
      productId,
      quantity,
      sequenceId,
      doc.productData,
      doc.source,
    );
    return changed ? { _id: productId, type: "product" } : null;
  }

  if (doc.type === "sale") {
    const productData = doc.productData;
    delete doc.productData;
    const updated = await updateDocWithRetry(doc._id, async (existing) => {
      if (existing) {
      const currentTime = Date.parse(existing.updatedAt || existing.timestamp || 0) || 0;
      const incomingTime = Date.parse(doc.updatedAt || doc.timestamp || 0) || 0;
      if (incomingTime > currentTime) {
          return { ...existing, ...doc, _id: existing._id };
        }
        return null;
      }

      if (doc.productId) {
        const quantity = Number(doc.quantity ?? doc.qty) || 0;
        if (quantity > 0) {
          await applyStockMovement(
            doc.productId,
            -quantity,
            sequenceId,
            productData,
            doc.source,
          );
        }
      }
      return doc;
    });
    return updated ? doc : null;
  }

  const updated = await updateDocWithRetry(doc._id, (existing) => {
    if (!existing) {
      return {
        ...doc,
        ...(doc.type === "product" ? { lastSyncSequenceId: sequenceId } : {}),
      };
    }

    if (doc.type === "product") {
      const { stock: _remoteStock, ...remoteFields } = doc;
      return {
        ...existing,
        ...remoteFields,
        _id: existing._id,
        stock: existing.stock,
        lastSyncSequenceId: existing.lastSyncSequenceId,
      };
    }

    const currentTime = Date.parse(existing.updatedAt || existing.timestamp || 0) || 0;
    const incomingTime = Date.parse(doc.updatedAt || doc.timestamp || 0) || 0;
    return incomingTime > currentTime
      ? { ...existing, ...doc, _id: existing._id }
      : null;
  });
  if (!updated) return null;
  if (doc.type === "product") return { ...updated };
  return doc;
}

async function downloadAndApply({ businessCode, deviceId, cursorKey, report }) {
  let cursor = getCursor(cursorKey);
  let downloaded = 0;
  let inserted = 0;

  while (true) {
    const response = await apiRequest("download", {
      businessCode,
      deviceId,
      afterSequenceId: cursor,
      limit: DOWNLOAD_BATCH_SIZE,
    });
    if (!Array.isArray(response.events)) {
      throw new Error("The sync server returned an invalid event page.");
    }

    const changedDocs = [];
    report("importing", `Applying ${response.events.length} received changes...`, {
      total: response.events.length,
      cursor,
    });

    for (const event of response.events) {
      if (event.deviceId === deviceId) continue;
      const changed = await applyRemoteEvent(event);
      downloaded++;
      if (changed) {
        inserted++;
        changedDocs.push(changed);
      }
    }

    const nextCursor = Number(response.nextCursor);
    if (!Number.isSafeInteger(nextCursor) || nextCursor < cursor) {
      throw new Error("The sync server returned an invalid next cursor.");
    }
    saveCursor(cursorKey, nextCursor);
    cursor = nextCursor;

    if (changedDocs.length) {
      window.dispatchEvent(new CustomEvent("bosco:db-changed", {
        detail: { docs: changedDocs },
      }));
    }
    if (!response.hasMore) break;
  }

  return { downloaded, inserted, cursor };
}

async function runSyncSales({ onProgress, bCode } = {}) {
  const report = (stage, message, details = {}) => {
    onProgress?.({ stage, message, ...details });
  };
  const deviceId = getSyncDeviceId();
  const businessCode = String(
    bCode || getEffectiveAppConfig().businessCode || "",
  ).trim();
  if (!businessCode) throw new Error("A business code is required to synchronize this device.");
  if (!SYNC_API_URL || !SYNC_API_KEY) {
    throw new Error(
      "POS sync is not configured. Set VITE_POS_SYNC_API_URL and VITE_POS_SYNC_API_KEY before building the app.",
    );
  }

  const cursorKey = getCursorKey(businessCode);
  report("starting", "Preparing synchronization...");

  let cursor = getCursor(cursorKey);
  const firstSync = cursor === null;
  if (firstSync) {
    report("initializing", "Registering this terminal...");
    const initialized = await apiRequest("initialize", { businessCode, deviceId });
    if (!initialized.success || !Number.isSafeInteger(Number(initialized.baselineCursor))) {
      throw new Error(initialized.error || "The server could not initialize this terminal.");
    }
    cursor = Number(initialized.baselineCursor);
    saveCursor(cursorKey, cursor);
  }

  report("reading", "Checking pending local changes...");
  const uploadResult = await uploadQueuedEvents({
    businessCode,
    deviceId,
    report,
  });

  report("downloading", "Checking for changes from other terminals...");
  const importResult = await downloadAndApply({
    businessCode,
    deviceId,
    cursorKey,
    report,
  });

  report("complete", "Synchronization completed.", {
    uploaded: uploadResult.uploaded,
    downloaded: importResult.downloaded,
    inserted: importResult.inserted,
  });

  return {
    deviceId,
    businessCode,
    firstSync,
    ...uploadResult,
    ...importResult,
  };
}

export function syncSales(options = {}) {
  if (!SYNC_ENABLED) {
    return Promise.reject(new Error("Online synchronization is currently disabled."));
  }
  if (activeSync) return activeSync;
   switch (options.sycType) {
    case "upload":
      fkljd
    case "download":
      fjlkdjfl
    default:
      activeSync = runSyncSales(options).finally(() => {
    activeSync = null;
  });
  } 
  
  return activeSync;
}

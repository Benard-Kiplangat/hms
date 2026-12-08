// Set to true to resume online sync when no longer using the shared database.
export const SYNC_ENABLED = false;

export function createSyncId() {
  if (typeof crypto !== "undefined" && crypto.randomUUID) {
    return crypto.randomUUID();
  }

  return `event-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export function getSyncDeviceId() {
  const key = "bosco_sales_sync_device_id";
  let deviceId = localStorage.getItem(key);
  if (!deviceId) {
    deviceId = createSyncId();
    localStorage.setItem(key, deviceId);
  }
  return deviceId;
}

export async function queueSyncDoc(db, doc) {
  if (!SYNC_ENABLED) return;

  const eventId = createSyncId();
  const eventData = { ...doc };
  delete eventData._rev;
  delete eventData._revisions;
  delete eventData._conflicts;
  if (eventData.productData && typeof eventData.productData === "object") {
    eventData.productData = { ...eventData.productData };
    delete eventData.productData._rev;
    delete eventData.productData._revisions;
    delete eventData.productData._conflicts;
    delete eventData.productData.lastSyncSequenceId;
  }

  await db.put({
    _id: `q:${eventId}`,
    type: "syncQueue",
    eventId,
    originDeviceId: getSyncDeviceId(),
    eventType: eventData.type || "document",
    eventData,
    createdAt: new Date().toISOString(),
  });
}

export async function removeAndQueueSyncDoc(db, doc) {
  if (!doc || typeof doc._id !== "string" || !doc._id) {
    throw new Error("Cannot synchronize removal of a document without an ID.");
  }

  let current = doc;
  let shouldRemove = true;
  try {
    const stored = await db.get(doc._id);
    if (stored) current = stored;
    else shouldRemove = false;
  } catch (error) {
    if (error.status !== 404 && error.name !== "not_found" && error.name !== "missing") {
      throw error;
    }
    shouldRemove = false;
  }

  if (shouldRemove) await db.remove(current);
  if (!SYNC_ENABLED) return current;

  const previousTime = Date.parse(current.updatedAt || current.createdAt || "");
  const tombstone = {
    ...current,
    _id: doc._id,
    _deleted: true,
    updatedAt: new Date(
      Math.max(Date.now(), Number.isNaN(previousTime) ? 0 : previousTime + 1),
    ).toISOString(),
  };
  delete tombstone._rev;
  delete tombstone._revisions;
  delete tombstone._conflicts;

  await queueSyncDoc(db, tombstone);
  return tombstone;
}

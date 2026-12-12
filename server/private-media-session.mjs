const STATES = new Set(["created", "uploaded", "validated", "processing", "deletion_pending", "deleted"]);
const DELETE_REASONS = new Set(["processed", "rejected", "expired", "cancelled", "failed"]);
const NEXT = {
  created: new Set(["uploaded", "deletion_pending"]),
  uploaded: new Set(["validated", "deletion_pending"]),
  validated: new Set(["processing", "deletion_pending"]),
  processing: new Set(["deletion_pending"]),
  deletion_pending: new Set(["deleted"]),
  deleted: new Set()
};
const STORAGE_DELETE_PROOF = Symbol("storage-delete-proof");

function timestamp(value, label) {
  if (!Number.isSafeInteger(value) || value <= 0) throw new TypeError("Invalid " + label);
}
function opaqueId() {
  const bytes = new Uint8Array(32);
  if (!globalThis.crypto?.getRandomValues) throw new Error("Secure random generator unavailable");
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Creates metadata only. IDs are generated here with Web Crypto and carry no
 * tenant, subject, filename, challenge, or other semantic information.
 */
export function createPrivateMediaSession({ tenantId, createdAt, expiresAt }) {
  if (typeof tenantId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9:_-]{0,127}$/.test(tenantId)) {
    throw new TypeError("Invalid tenantId");
  }
  timestamp(createdAt, "createdAt");
  timestamp(expiresAt, "expiresAt");
  if (expiresAt <= createdAt) throw new TypeError("Invalid expiry window");
  return Object.freeze({
    schemaVersion: 1,
    sessionId: opaqueId(),
    objectKey: opaqueId(),
    tenantId,
    state: "created",
    createdAt,
    updatedAt: createdAt,
    expiresAt,
    deletionReason: null,
    deletionConfirmedAt: null
  });
}

function transition(session, nextState, { now, deletionReason = null } = {}, proof = null) {
  if (!session || session.schemaVersion !== 1 || !STATES.has(session.state)) {
    throw new TypeError("Invalid media session");
  }
  timestamp(now, "now");
  if (!STATES.has(nextState) || !NEXT[session.state].has(nextState)) {
    throw new TypeError("Invalid media session transition");
  }
  if (now < session.updatedAt || now < session.createdAt) {
    throw new TypeError("Transition time must be monotonic");
  }
  if (nextState === "deleted" && proof !== STORAGE_DELETE_PROOF) {
    throw new TypeError("Storage adapter confirmation required");
  }
  if (session.state !== "deletion_pending" && now >= session.expiresAt && nextState !== "deletion_pending") {
    throw new TypeError("Expired media session must enter deletion_pending");
  }
  let reason = session.deletionReason;
  let confirmedAt = session.deletionConfirmedAt;
  if (nextState === "deletion_pending") {
    if (!DELETE_REASONS.has(deletionReason)) throw new TypeError("Invalid deletion reason");
    reason = deletionReason;
  }
  if (nextState === "deleted") confirmedAt = now;
  return Object.freeze({
    ...session,
    state: nextState,
    updatedAt: now,
    deletionReason: reason,
    deletionConfirmedAt: confirmedAt
  });
}

/** Public transitions cannot mark an object deleted. */
export function transitionPrivateMediaSession(session, nextState, options = {}) {
  if (nextState === "deleted") throw new TypeError("Use the storage deletion operation");
  return transition(session, nextState, options);
}

/**
 * Calls the trusted storage adapter and marks the record deleted only after
 * that adapter confirms deletion of this exact opaque object key.
 * Adapter contract: deleteObject(objectKey) -> { confirmed: true, objectKey }.
 */
export async function deletePrivateMediaSessionObject(session, { now, storage } = {}) {
  if (!session || session.state !== "deletion_pending") {
    throw new TypeError("Media session is not pending deletion");
  }
  timestamp(now, "now");
  if (now < session.updatedAt) throw new TypeError("Transition time must be monotonic");
  if (!storage || typeof storage.deleteObject !== "function") {
    throw new TypeError("Storage deletion adapter required");
  }
  const result = await storage.deleteObject(session.objectKey);
  if (!result || result.confirmed !== true || result.objectKey !== session.objectKey) {
    throw new Error("Storage deletion was not confirmed");
  }
  return transition(session, "deleted", { now }, STORAGE_DELETE_PROOF);
}

export function assertPrivateMediaTenantScope(session, tenantId) {
  if (!session || typeof tenantId !== "string" || session.tenantId !== tenantId) {
    throw new Error("Media session not found");
  }
  return true;
}

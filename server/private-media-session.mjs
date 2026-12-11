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

function opaqueId(value, label) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{20,128}$/.test(value)) {
    throw new TypeError("Invalid " + label);
  }
}
function timestamp(value, label) {
  if (!Number.isSafeInteger(value) || value <= 0) throw new TypeError("Invalid " + label);
}

/**
 * Metadata-only lifecycle record. Never put a subject, filename, media bytes,
 * signed URL, capability, biometric result or credential in this record.
 * objectKey must be a cryptographically random, non-semantic identifier.
 */
export function createPrivateMediaSession({ sessionId, objectKey, tenantId, createdAt, expiresAt }) {
  opaqueId(sessionId, "sessionId");
  opaqueId(objectKey, "objectKey");
  if (typeof tenantId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9:_-]{0,127}$/.test(tenantId)) {
    throw new TypeError("Invalid tenantId");
  }
  timestamp(createdAt, "createdAt");
  timestamp(expiresAt, "expiresAt");
  if (expiresAt <= createdAt) throw new TypeError("Invalid expiry window");
  return Object.freeze({
    schemaVersion: 1, sessionId, objectKey, tenantId, state: "created",
    createdAt, updatedAt: createdAt, expiresAt,
    deletionReason: null, deletionConfirmedAt: null
  });
}

export function transitionPrivateMediaSession(session, nextState, {
  now, deletionReason = null, deletionConfirmed = false
} = {}) {
  if (!session || session.schemaVersion !== 1 || !STATES.has(session.state)) {
    throw new TypeError("Invalid media session");
  }
  timestamp(now, "now");
  if (!STATES.has(nextState) || !NEXT[session.state].has(nextState)) {
    throw new TypeError("Invalid media session transition");
  }
  if (now < session.createdAt) throw new TypeError("Invalid transition time");
  let reason = session.deletionReason;
  let confirmedAt = session.deletionConfirmedAt;
  if (nextState === "deletion_pending") {
    if (!DELETE_REASONS.has(deletionReason)) throw new TypeError("Invalid deletion reason");
    reason = deletionReason;
  }
  if (nextState === "deleted") {
    if (deletionConfirmed !== true) throw new TypeError("Storage deletion must be confirmed");
    confirmedAt = now;
  } else if (deletionConfirmed !== false) {
    throw new TypeError("Unexpected deletion confirmation");
  }
  return Object.freeze({
    ...session, state: nextState, updatedAt: now,
    deletionReason: reason, deletionConfirmedAt: confirmedAt
  });
}

export function assertPrivateMediaTenantScope(session, tenantId) {
  if (!session || typeof tenantId !== "string" || session.tenantId !== tenantId) {
    throw new Error("Media session not found");
  }
  return true;
}

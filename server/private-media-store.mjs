import {
  assertPrivateMediaTenantScope,
  transitionPrivateMediaSession
} from "./private-media-session.mjs";

const STATES = new Set(["created", "uploaded", "validated", "processing", "deletion_pending", "deleted"]);
const REASONS = new Set(["processed", "rejected", "expired", "cancelled", "failed"]);
const PRE_DELETE = ["created", "uploaded", "validated", "processing"];
const MAX_RETRY_MS = 6 * 60 * 60 * 1000;

function code(value, label) {
  if (typeof value !== "string" || !/^[A-Za-z0-9][A-Za-z0-9:_-]{0,127}$/.test(value)) {
    throw new TypeError("Invalid " + label);
  }
  return value;
}
function clock(value) {
  if (!Number.isSafeInteger(value) || value <= 0) throw new TypeError("Invalid timestamp");
  return value;
}
function limitValue(value) {
  if (!Number.isSafeInteger(value) || value < 1 || value > 100) throw new TypeError("Invalid limit");
  return value;
}
function fromRow(row) {
  if (!row) return null;
  const session = {
    schemaVersion: 1,
    sessionId: row.session_id,
    objectKey: row.object_key,
    tenantId: row.tenant_id,
    state: row.state,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    expiresAt: Number(row.expires_at),
    deletionReason: row.deletion_reason ?? null,
    deletionConfirmedAt: row.deletion_confirmed_at == null ? null : Number(row.deletion_confirmed_at)
  };
  if (!STATES.has(session.state)) throw new Error("Invalid stored media session");
  return Object.freeze(session);
}

export async function insertPrivateMediaSession(db, session) {
  if (!session || session.schemaVersion !== 1 || session.state !== "created") {
    throw new TypeError("Only a new media session can be inserted");
  }
  const sessionId = code(session.sessionId, "sessionId");
  const tenantId = code(session.tenantId, "tenantId");
  const objectKey = code(session.objectKey, "objectKey");
  clock(session.createdAt); clock(session.updatedAt); clock(session.expiresAt);
  if (session.updatedAt !== session.createdAt || session.expiresAt <= session.createdAt) {
    throw new TypeError("Invalid new media session timestamps");
  }
  await db.prepare(`INSERT INTO hero_trust_private_media_sessions
    (session_id, tenant_id, object_key, state, created_at, updated_at, expires_at,
     deletion_reason, deletion_confirmed_at, deletion_attempts, deletion_last_attempt_at, deletion_next_attempt_at)
    VALUES (?, ?, ?, 'created', ?, ?, ?, NULL, NULL, 0, NULL, NULL)`)
    .bind(sessionId, tenantId, objectKey, session.createdAt, session.updatedAt, session.expiresAt).run();
  return session;
}

export async function getPrivateMediaSession(db, { tenantId, sessionId } = {}) {
  const tenant = code(tenantId, "tenantId");
  const id = code(sessionId, "sessionId");
  const row = await db.prepare(`SELECT session_id, tenant_id, object_key, state, created_at,
    updated_at, expires_at, deletion_reason, deletion_confirmed_at
    FROM hero_trust_private_media_sessions WHERE tenant_id = ? AND session_id = ? LIMIT 1`)
    .bind(tenant, id).first();
  return fromRow(row);
}

/** Optimistic compare-and-set prevents two concurrent workers from advancing the same state. */
export async function transitionStoredPrivateMediaSession(db, {
  tenantId, sessionId, nextState, now, deletionReason = null, deletionConfirmed = false
} = {}) {
  const current = await getPrivateMediaSession(db, { tenantId, sessionId });
  if (!current) return null;
  const next = transitionPrivateMediaSession(current, nextState, {
    now, deletionReason, deletionConfirmed
  });
  const result = await db.prepare(`UPDATE hero_trust_private_media_sessions
    SET state = ?, updated_at = ?, deletion_reason = ?, deletion_confirmed_at = ?,
        deletion_next_attempt_at = CASE WHEN ? = 'deletion_pending' THEN COALESCE(deletion_next_attempt_at, ?) ELSE NULL END
    WHERE tenant_id = ? AND session_id = ? AND state = ? AND updated_at = ?`)
    .bind(next.state, next.updatedAt, next.deletionReason, next.deletionConfirmedAt,
      next.state, next.updatedAt, current.tenantId, current.sessionId, current.state, current.updatedAt).run();
  const changes = Number(result?.meta?.changes ?? result?.changes ?? 0);
  return changes === 1 ? next : null;
}

export async function expireStoredPrivateMediaSession(db, { tenantId, sessionId, now } = {}) {
  const current = await getPrivateMediaSession(db, { tenantId, sessionId });
  if (!current) return null;
  assertPrivateMediaTenantScope(current, tenantId);
  clock(now);
  if (current.state === "deleted" || current.state === "deletion_pending" || now < current.expiresAt) {
    return current;
  }
  try {
    return await transitionStoredPrivateMediaSession(db, {
      tenantId, sessionId, nextState: "deletion_pending", now, deletionReason: "expired"
    });
  } catch (error) {
    // Another expiry worker may have won the compare-and-set between reads.
    const latest = await getPrivateMediaSession(db, { tenantId, sessionId });
    if (latest?.state === "deletion_pending" || latest?.state === "deleted") return latest;
    throw error;
  }
}

export async function listExpiredPrivateMediaSessions(db, { now, limit = 25 } = {}) {
  clock(now); limitValue(limit);
  const rows = await db.prepare(`SELECT session_id, tenant_id, object_key, state, created_at,
    updated_at, expires_at, deletion_reason, deletion_confirmed_at
    FROM hero_trust_private_media_sessions
    WHERE state IN ('created', 'uploaded', 'validated', 'processing') AND expires_at <= ?
    ORDER BY expires_at ASC LIMIT ?`).bind(now, limit).all();
  return (rows?.results || []).map(fromRow);
}

/** Internal worker-only queue view. Never expose object keys to a browser or mobile client. */
export async function listDuePrivateMediaDeletions(db, { now, limit = 25 } = {}) {
  clock(now); limitValue(limit);
  const rows = await db.prepare(`SELECT session_id, tenant_id, object_key, state, created_at,
    updated_at, expires_at, deletion_reason, deletion_confirmed_at
    FROM hero_trust_private_media_sessions
    WHERE state = 'deletion_pending'
      AND (deletion_next_attempt_at IS NULL OR deletion_next_attempt_at <= ?)
    ORDER BY updated_at ASC LIMIT ?`).bind(now, limit).all();
  return (rows?.results || []).map(row => Object.freeze({
    session: fromRow(row),
    objectKey: row.object_key,
    tenantId: row.tenant_id
  }));
}

/** Record a failed provider attempt without exposing provider details in metadata or logs. */
export async function schedulePrivateMediaDeletionRetry(db, {
  tenantId, sessionId, now
} = {}) {
  const tenant = code(tenantId, "tenantId");
  const id = code(sessionId, "sessionId");
  clock(now);
  const current = await getPrivateMediaSession(db, { tenantId: tenant, sessionId: id });
  if (!current || current.state !== "deletion_pending") return null;
  const row = await db.prepare(`SELECT deletion_attempts FROM hero_trust_private_media_sessions
    WHERE tenant_id = ? AND session_id = ? AND state = 'deletion_pending'`)
    .bind(tenant, id).first();
  if (!row) return null;
  const attempts = Number(row.deletion_attempts) + 1;
  const delay = Math.min(MAX_RETRY_MS, 60_000 * (2 ** Math.min(attempts - 1, 8)));
  const nextAt = now + delay;
  const result = await db.prepare(`UPDATE hero_trust_private_media_sessions
    SET deletion_attempts = ?, deletion_last_attempt_at = ?, deletion_next_attempt_at = ?, updated_at = ?
    WHERE tenant_id = ? AND session_id = ? AND state = 'deletion_pending' AND updated_at = ? AND deletion_attempts = ?`)
    .bind(attempts, now, nextAt, now, tenant, id, current.updatedAt, Number(row.deletion_attempts)).run();
  return Number(result?.meta?.changes ?? result?.changes ?? 0) === 1
    ? Object.freeze({ attempts, nextAttemptAt: nextAt }) : null;
}

/** Call only after the private storage provider confirms deletion (including already-absent). */
export async function confirmStoredPrivateMediaDeletion(db, {
  tenantId, sessionId, now, storageConfirmed
} = {}) {
  if (storageConfirmed !== true) throw new Error("Storage deletion must be confirmed");
  const current = await getPrivateMediaSession(db, { tenantId, sessionId });
  if (!current) return null;
  if (current.state === "deleted") return current;
  return transitionStoredPrivateMediaSession(db, {
    tenantId, sessionId, nextState: "deleted", now, deletionConfirmed: true
  });
}

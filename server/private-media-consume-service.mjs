import { validatePrivateMediaBytes } from "./private-media-upload.mjs";

const MAX_MEDIA_BYTES = 8 * 1024 * 1024;
const DELETE_REASONS = new Set(["processed", "rejected", "failed", "cancelled"]);

function code(value, label) {
  if (typeof value !== "string" || !/^[A-Za-z0-9][A-Za-z0-9:_-]{0,127}$/.test(value)) {
    throw new TypeError("invalid_" + label);
  }
  return value;
}
function clock(value) {
  if (!Number.isSafeInteger(value) || value <= 0) throw new TypeError("invalid_clock");
  return value;
}
function changed(result) {
  return Number(result?.meta?.changes ?? result?.changes ?? 0) === 1;
}

/**
 * Atomically claims one uploaded object for a single private processor.
 * The returned bytes are intended only for an isolated server-side decoder;
 * this function must never be called from a browser-facing route.
 */
export async function consumePrivateMediaForProcessing(db, bucket, {
  tenantId, subjectId, mediaSessionId, now = Date.now()
} = {}) {
  const tenant = code(tenantId, "tenant");
  const subject = code(subjectId, "subject");
  const sessionId = code(mediaSessionId, "media_session_id");
  const at = clock(now);
  if (!bucket || typeof bucket.get !== "function") {
    throw new Error("private_media_storage_unavailable");
  }

  const row = await db.prepare(`SELECT object_key, state, expires_at, subject_id,
      challenge_hash, purpose, content_type, byte_size, consumed_at
    FROM hero_trust_private_media_sessions
    WHERE session_id = ? AND tenant_id = ? LIMIT 1`)
    .bind(sessionId, tenant).first();
  if (!row || row.subject_id !== subject || row.state !== "uploaded" ||
      row.consumed_at !== null && row.consumed_at !== undefined ||
      Number(row.expires_at) <= at || !row.challenge_hash ||
      !["driver_onboarding", "passenger_identity"].includes(row.purpose) ||
      !["image/jpeg", "image/png", "image/webp"].includes(row.content_type) ||
      !Number.isSafeInteger(Number(row.byte_size)) ||
      Number(row.byte_size) < 1 || Number(row.byte_size) > MAX_MEDIA_BYTES) {
    throw new Error("private_media_not_available");
  }

  const challenge = await db.prepare(`SELECT challenge_hash FROM hero_trust_challenges
    WHERE challenge_hash = ? AND tenant_id = ? AND subject_id = ? AND purpose = ?
      AND consumed_at IS NULL AND expires_at > ? LIMIT 1`)
    .bind(row.challenge_hash, tenant, subject, row.purpose, at).first();
  if (!challenge) throw new Error("challenge_unavailable");

  // This compare-and-set is the single-use boundary. Only one concurrent
  // caller can move uploaded -> processing and receive the object bytes.
  const claim = await db.prepare(`UPDATE hero_trust_private_media_sessions
    SET state = 'processing', consumed_at = ?, updated_at = ?
    WHERE session_id = ? AND tenant_id = ? AND subject_id = ?
      AND state = 'uploaded' AND consumed_at IS NULL AND expires_at > ?`)
    .bind(at, at, sessionId, tenant, subject, at).run();
  if (!changed(claim)) throw new Error("private_media_already_consumed");

  try {
    const object = await bucket.get(row.object_key);
    if (!object || typeof object.arrayBuffer !== "function" ||
        Number(object.size) !== Number(row.byte_size) ||
        object.customMetadata?.mediaSessionId !== sessionId ||
        object.httpMetadata?.contentType !== row.content_type) {
      throw new Error("private_media_object_invalid");
    }
    const bytes = new Uint8Array(await object.arrayBuffer());
    if (bytes.byteLength !== Number(row.byte_size) || bytes.byteLength > MAX_MEDIA_BYTES) {
      throw new Error("private_media_object_invalid");
    }
    const validation = validatePrivateMediaBytes(bytes, row.content_type);
    return Object.freeze({
      mediaSessionId: sessionId,
      contentType: validation.contentType,
      byteSize: validation.byteSize,
      bytes
    });
  } catch {
    // Never put a corrupt/missing object back into the uploadable state.
    await db.prepare(`UPDATE hero_trust_private_media_sessions
      SET state = 'deletion_pending', deletion_reason = 'failed',
          deletion_next_attempt_at = ?, updated_at = ?
      WHERE session_id = ? AND tenant_id = ? AND state = 'processing'
        AND consumed_at = ?`)
      .bind(at, at, sessionId, tenant, at).run();
    throw new Error("private_media_unavailable");
  }
}

/**
 * Delete a claimed object and mark it deleted only after R2's delete call
 * resolves. A failed delete remains in the existing retry queue.
 */
export async function deleteConsumedPrivateMedia(db, bucket, {
  tenantId, subjectId, mediaSessionId, reason = "processed", now = Date.now()
} = {}) {
  const tenant = code(tenantId, "tenant");
  const subject = code(subjectId, "subject");
  const sessionId = code(mediaSessionId, "media_session_id");
  const at = clock(now);
  if (!DELETE_REASONS.has(reason)) throw new TypeError("invalid_deletion_reason");
  if (!bucket || typeof bucket.delete !== "function") {
    throw new Error("private_media_storage_unavailable");
  }

  const row = await db.prepare(`SELECT object_key, state, subject_id, consumed_at
    FROM hero_trust_private_media_sessions
    WHERE session_id = ? AND tenant_id = ? LIMIT 1`)
    .bind(sessionId, tenant).first();
  if (!row || row.subject_id !== subject) throw new Error("private_media_not_available");
  if (row.state === "deleted") return Object.freeze({ deleted: true, alreadyDeleted: true });
  if (row.state === "processing") {
    const queued = await db.prepare(`UPDATE hero_trust_private_media_sessions
      SET state = 'deletion_pending', deletion_reason = ?,
          deletion_next_attempt_at = ?, updated_at = ?
      WHERE session_id = ? AND tenant_id = ? AND subject_id = ?
        AND state = 'processing' AND consumed_at IS NOT NULL`)
      .bind(reason, at, at, sessionId, tenant, subject).run();
    if (!changed(queued)) throw new Error("private_media_deletion_race");
  } else if (row.state !== "deletion_pending") {
    throw new Error("private_media_not_processing");
  }

  try {
    // R2 delete is idempotent; a resolved call confirms the object is absent.
    await bucket.delete(row.object_key);
  } catch {
    return Object.freeze({ deleted: false, retryable: true });
  }
  const result = await db.prepare(`UPDATE hero_trust_private_media_sessions
    SET state = 'deleted', deletion_confirmed_at = ?, deletion_next_attempt_at = NULL,
        updated_at = ?
    WHERE session_id = ? AND tenant_id = ? AND subject_id = ?
      AND state = 'deletion_pending'`)
    .bind(at, at, sessionId, tenant, subject).run();
  if (!changed(result)) {
    // Storage is already deleted. Leave the row pending so the scheduled
    // sweeper can idempotently repeat delete and persist confirmation.
    return Object.freeze({ deleted: false, retryable: true });
  }
  return Object.freeze({ deleted: true, alreadyDeleted: false });
}

import { hashChallengeId } from "./hero-trust-store.mjs";
import {
  createPrivateMediaCapability, hashPrivateMediaCapability,
  validatePrivateMediaBytes, validatePrivateMediaContext
} from "./private-media-upload.mjs";

const MAX_TTL_MS = 5 * 60_000;
const PURPOSES = new Set(["driver_onboarding", "passenger_identity"]);

function id(prefix, cryptoApi) {
  if (!cryptoApi?.randomUUID) throw new Error("secure_random_unavailable");
  return prefix + "_" + cryptoApi.randomUUID().replace(/-/g, "");
}
function requiredCode(value, label) {
  const valid = label === "challenge"
    ? typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value)
    : typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9:_-]{0,127}$/.test(value);
  if (!valid) throw new TypeError("invalid_" + label);
  return value;
}
function nowValue(value) {
  if (!Number.isSafeInteger(value) || value <= 0) throw new TypeError("invalid_clock");
  return value;
}

/**
 * Create a one-time upload capability bound to an existing, unconsumed challenge.
 * The object key and capability digest remain server-side; only the opaque
 * session id and raw one-time capability are returned to the authenticated caller.
 */
export async function createPrivateMediaUpload(db, {
  tenantId, subjectId, challengeId, purpose, bundleId = null,
  mediaRole = null, frameIndex = null, now = Date.now(),
  cryptoApi = globalThis.crypto
} = {}) {
  const tenant = requiredCode(tenantId, "tenant");
  const subject = requiredCode(subjectId, "subject");
  const challenge = requiredCode(challengeId, "challenge");
  const clock = nowValue(now);
  if (!PURPOSES.has(purpose)) throw new TypeError("invalid_purpose");
  const challengeHash = await hashChallengeId(challenge, cryptoApi);
  const challengeRow = await db.prepare(`SELECT expires_at FROM hero_trust_challenges
    WHERE challenge_hash = ? AND tenant_id = ? AND subject_id = ? AND purpose = ?
      AND consumed_at IS NULL AND issued_at <= ? AND expires_at > ? LIMIT 1`)
    .bind(challengeHash, tenant, subject, purpose, clock, clock).first();
  if (!challengeRow) throw new Error("challenge_unavailable");
  let bundle = null;
  if (bundleId !== null) {
    const bundleKey = requiredCode(bundleId, "bundle");
    if (mediaRole === "reference") {
      if (frameIndex !== null) throw new TypeError("invalid_frame_index");
    } else if (mediaRole === "frame") {
      if (!Number.isSafeInteger(frameIndex) || frameIndex < 0 || frameIndex > 39) {
        throw new TypeError("invalid_frame_index");
      }
    } else {
      throw new TypeError("invalid_media_role");
    }
    bundle = await db.prepare(`SELECT bundle_id, expires_at FROM hero_trust_private_media_bundles
      WHERE bundle_id = ? AND tenant_id = ? AND subject_id = ? AND challenge_hash = ?
        AND purpose = ? AND state = 'created' AND expires_at > ? LIMIT 1`)
      .bind(bundleKey, tenant, subject, challengeHash, purpose, clock).first();
    if (!bundle) throw new Error("media_bundle_unavailable");
  } else if (mediaRole !== null || frameIndex !== null) {
    throw new TypeError("invalid_media_bundle_context");
  }
  const expiresAt = Math.min(
    Number(challengeRow.expires_at), clock + MAX_TTL_MS,
    bundle ? Number(bundle.expires_at) : Number.MAX_SAFE_INTEGER
  );
  validatePrivateMediaContext({
    tenantId: tenant, subjectId: subject, challengeHash, purpose, now: clock, expiresAt
  });
  const capability = await createPrivateMediaCapability({ cryptoApi });
  const sessionId = id("media", cryptoApi);
  const objectKey = id("obj", cryptoApi);
  const insert = bundle
    ? await db.prepare(`INSERT INTO hero_trust_private_media_sessions
        (session_id, tenant_id, object_key, state, created_at, updated_at, expires_at,
         deletion_reason, deletion_confirmed_at, deletion_attempts, deletion_last_attempt_at,
         deletion_next_attempt_at, subject_id, challenge_hash, purpose, capability_hash,
         bundle_id, media_role, frame_index)
      SELECT ?, ?, ?, 'created', ?, ?, ?, NULL, NULL, 0, NULL, NULL, ?, ?, ?, ?, ?, ?, ?
      WHERE EXISTS (SELECT 1 FROM hero_trust_private_media_bundles
        WHERE bundle_id = ? AND tenant_id = ? AND subject_id = ?
          AND state = 'created' AND expires_at > ?)`)
      .bind(sessionId, tenant, objectKey, clock, clock, expiresAt, subject,
        challengeHash, purpose, capability.capabilityHash, bundle.bundle_id, mediaRole,
        frameIndex, bundle.bundle_id, tenant, subject, clock).run()
    : await db.prepare(`INSERT INTO hero_trust_private_media_sessions
        (session_id, tenant_id, object_key, state, created_at, updated_at, expires_at,
         deletion_reason, deletion_confirmed_at, deletion_attempts, deletion_last_attempt_at,
         deletion_next_attempt_at, subject_id, challenge_hash, purpose, capability_hash,
         bundle_id, media_role, frame_index)
      VALUES (?, ?, ?, 'created', ?, ?, ?, NULL, NULL, 0, NULL, NULL, ?, ?, ?, ?, NULL, NULL, NULL)`)
      .bind(sessionId, tenant, objectKey, clock, clock, expiresAt, subject,
        challengeHash, purpose, capability.capabilityHash).run();
  if (Number(insert?.meta?.changes ?? insert?.changes ?? 0) !== 1) {
    throw new Error("media_bundle_unavailable");
  }
  return Object.freeze({
    mediaSessionId: sessionId,
    uploadToken: capability.token,
    expiresAt
  });
}

/**
 * Store validated bytes in a private R2 binding. D1 is advanced only after R2
 * accepts the object. If the state transition loses a race, delete the object.
 */
export async function uploadPrivateMedia(db, bucket, {
  tenantId, subjectId, mediaSessionId, uploadToken, bytes, contentType,
  now = Date.now(), cryptoApi = globalThis.crypto
} = {}) {
  const tenant = requiredCode(tenantId, "tenant");
  const subject = requiredCode(subjectId, "subject");
  const sessionId = requiredCode(mediaSessionId, "mediaSessionId");
  const clock = nowValue(now);
  if (!bucket || typeof bucket.put !== "function" || typeof bucket.delete !== "function") {
    throw new Error("private_media_storage_unavailable");
  }
  const validation = validatePrivateMediaBytes(bytes, contentType);
  const capabilityHash = await hashPrivateMediaCapability(uploadToken, cryptoApi);
  const row = await db.prepare(`SELECT object_key, state, expires_at, subject_id,
      challenge_hash, purpose, capability_hash, bundle_id
    FROM hero_trust_private_media_sessions
    WHERE session_id = ? AND tenant_id = ? LIMIT 1`)
    .bind(sessionId, tenant).first();
  if (!row || row.subject_id !== subject || row.state !== "created" ||
      Number(row.expires_at) <= clock || row.capability_hash !== capabilityHash) {
    throw new Error("private_media_upload_not_available");
  }
  const challenge = await db.prepare(`SELECT challenge_hash FROM hero_trust_challenges
    WHERE challenge_hash = ? AND tenant_id = ? AND subject_id = ? AND purpose = ?
      AND consumed_at IS NULL AND expires_at > ? LIMIT 1`)
    .bind(row.challenge_hash, tenant, subject, row.purpose, clock).first();
  if (!challenge) throw new Error("challenge_unavailable");

  if (row.bundle_id) {
    const bundle = await db.prepare(`SELECT bundle_id FROM hero_trust_private_media_bundles
      WHERE bundle_id = ? AND tenant_id = ? AND subject_id = ?
        AND state = 'created' AND expires_at > ? LIMIT 1`)
      .bind(row.bundle_id, tenant, subject, clock).first();
    if (!bundle) throw new Error("media_bundle_unavailable");
  }
  await bucket.put(row.object_key, bytes, {
    httpMetadata: { contentType: validation.contentType, cacheControl: "private, no-store" },
    customMetadata: { mediaSessionId: sessionId }
  });
  const result = await db.prepare(`UPDATE hero_trust_private_media_sessions
    SET state = 'uploaded', updated_at = ?, content_type = ?, byte_size = ?, uploaded_at = ?
    WHERE session_id = ? AND tenant_id = ? AND subject_id = ? AND state = 'created'
      AND capability_hash = ? AND expires_at > ?
      AND (bundle_id IS NULL OR EXISTS (
        SELECT 1 FROM hero_trust_private_media_bundles b
        WHERE b.bundle_id = hero_trust_private_media_sessions.bundle_id
          AND b.tenant_id = ? AND b.subject_id = ? AND b.state = 'created' AND b.expires_at > ?
      ))`)
    .bind(clock, validation.contentType, validation.byteSize, clock,
      sessionId, tenant, subject, capabilityHash, clock, tenant, subject, clock).run();
  const changes = Number(result?.meta?.changes ?? result?.changes ?? 0);
  if (changes !== 1) {
    // Best-effort compensation. Scheduled deletion remains the recovery path
    // if the storage provider is temporarily unavailable.
    try { await bucket.delete(row.object_key); } catch {}
    throw new Error("private_media_upload_race");
  }
  return Object.freeze({
    mediaSessionId: sessionId,
    state: "uploaded",
    contentType: validation.contentType,
    byteSize: validation.byteSize
  });
}

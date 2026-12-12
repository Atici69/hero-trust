import { hashChallengeId } from "./hero-trust-store.mjs";
import { createPrivateMediaUpload } from "./private-media-upload-service.mjs";

const PURPOSES = new Set(["driver_onboarding", "passenger_identity"]);
const MAX_TTL_MS = 5 * 60_000;

function code(value, label) {
  const valid = label === "challenge"
    ? typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value)
    : typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9:_-]{0,127}$/.test(value);
  if (!valid) throw new TypeError("invalid_" + label);
  return value;
}
function clock(value) {
  if (!Number.isSafeInteger(value) || value <= 0) throw new TypeError("invalid_clock");
  return value;
}
function newId(cryptoApi) {
  if (!cryptoApi?.randomUUID) throw new Error("secure_random_unavailable");
  return "bundle_" + cryptoApi.randomUUID().replace(/-/g, "");
}

export async function createPrivateMediaBundle(db, {
  tenantId, subjectId, challengeId, purpose, now = Date.now(),
  cryptoApi = globalThis.crypto
} = {}) {
  const tenant = code(tenantId, "tenant");
  const subject = code(subjectId, "subject");
  const challenge = code(challengeId, "challenge");
  const at = clock(now);
  if (!PURPOSES.has(purpose)) throw new TypeError("invalid_purpose");
  const challengeHash = await hashChallengeId(challenge, cryptoApi);
  const row = await db.prepare(`SELECT expires_at, actions_json FROM hero_trust_challenges
    WHERE challenge_hash = ? AND tenant_id = ? AND subject_id = ? AND purpose = ?
      AND consumed_at IS NULL AND issued_at <= ? AND expires_at > ? LIMIT 1`)
    .bind(challengeHash, tenant, subject, purpose, at, at).first();
  if (!row || typeof row.actions_json !== "string") throw new Error("challenge_unavailable");
  let actions;
  try { actions = JSON.parse(row.actions_json); } catch { throw new Error("challenge_unavailable"); }
  if (!Array.isArray(actions) || actions.length !== 2 ||
      actions.some(action => !["turn_left", "turn_right", "look_up", "look_down", "blink"].includes(action)) ||
      actions[0] === actions[1]) throw new Error("challenge_unavailable");
  const expiresAt = Math.min(Number(row.expires_at), at + MAX_TTL_MS);
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= at) throw new Error("challenge_unavailable");
  const bundleId = newId(cryptoApi);
  await db.prepare(`INSERT INTO hero_trust_private_media_bundles
    (bundle_id, tenant_id, subject_id, challenge_hash, purpose, state,
     created_at, updated_at, expires_at, consumed_at, deletion_confirmed_at)
    VALUES (?, ?, ?, ?, ?, 'created', ?, ?, ?, NULL, NULL)`)
    .bind(bundleId, tenant, subject, challengeHash, purpose, at, at, expiresAt).run();
  return Object.freeze({ bundleId, expiresAt });
}

export async function createPrivateMediaBundleUpload(db, {
  tenantId, subjectId, challengeId, purpose, bundleId, mediaRole, frameIndex = null,
  now = Date.now(), cryptoApi = globalThis.crypto
} = {}) {
  const bundle = code(bundleId, "bundle");
  if (mediaRole !== "reference" && mediaRole !== "frame") throw new TypeError("invalid_media_role");
  if (mediaRole === "reference" && frameIndex !== null) throw new TypeError("invalid_frame_index");
  if (mediaRole === "frame" &&
      (!Number.isSafeInteger(frameIndex) || frameIndex < 0 || frameIndex > 39)) {
    throw new TypeError("invalid_frame_index");
  }
  return createPrivateMediaUpload(db, {
    tenantId, subjectId, challengeId, purpose, bundleId: bundle,
    mediaRole, frameIndex, now, cryptoApi
  });
}

/**
 * Freeze the bundle only when it contains exactly one reference image and
 * 8-40 uploaded frames with contiguous, unique zero-based frame indices.
 * The conditional UPDATE serializes against concurrent session creation.
 */
export async function completePrivateMediaBundle(db, {
  tenantId, subjectId, bundleId, now = Date.now()
} = {}) {
  const tenant = code(tenantId, "tenant");
  const subject = code(subjectId, "subject");
  const bundle = code(bundleId, "bundle");
  const at = clock(now);
  const result = await db.prepare(`UPDATE hero_trust_private_media_bundles
    SET state = 'ready', updated_at = ?
    WHERE bundle_id = ? AND tenant_id = ? AND subject_id = ?
      AND state = 'created' AND expires_at > ?
      AND EXISTS (
        SELECT 1 FROM hero_trust_challenges c
        WHERE c.challenge_hash = hero_trust_private_media_bundles.challenge_hash
          AND c.tenant_id = ? AND c.subject_id = ?
          AND c.purpose = hero_trust_private_media_bundles.purpose
          AND c.consumed_at IS NULL AND c.expires_at > ?
      )
      AND (SELECT COUNT(*) FROM hero_trust_private_media_sessions s
        WHERE s.bundle_id = hero_trust_private_media_bundles.bundle_id) BETWEEN 9 AND 41
      AND NOT EXISTS (SELECT 1 FROM hero_trust_private_media_sessions s
        WHERE s.bundle_id = hero_trust_private_media_bundles.bundle_id
          AND s.state <> 'uploaded')
      AND (SELECT COUNT(*) FROM hero_trust_private_media_sessions s
        WHERE s.bundle_id = hero_trust_private_media_bundles.bundle_id
          AND s.media_role = 'reference') = 1
      AND (SELECT COUNT(*) FROM hero_trust_private_media_sessions s
        WHERE s.bundle_id = hero_trust_private_media_bundles.bundle_id
          AND s.media_role = 'frame') BETWEEN 8 AND 40
      AND (SELECT MIN(frame_index) FROM hero_trust_private_media_sessions s
        WHERE s.bundle_id = hero_trust_private_media_bundles.bundle_id
          AND s.media_role = 'frame') = 0
      AND (SELECT MAX(frame_index) FROM hero_trust_private_media_sessions s
        WHERE s.bundle_id = hero_trust_private_media_bundles.bundle_id
          AND s.media_role = 'frame') =
        (SELECT COUNT(*) - 1 FROM hero_trust_private_media_sessions s
          WHERE s.bundle_id = hero_trust_private_media_bundles.bundle_id
            AND s.media_role = 'frame')`)
    .bind(at, bundle, tenant, subject, at, tenant, subject, at).run();
  const changes = Number(result?.meta?.changes ?? result?.changes ?? 0);
  if (changes !== 1) throw new Error("media_bundle_incomplete");
  return Object.freeze({ bundleId: bundle, state: "ready" });
}

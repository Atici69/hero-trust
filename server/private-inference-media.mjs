import { hashChallengeId } from "./hero-trust-store.mjs";

const MAX_OBJECT_BYTES = 8 * 1024 * 1024;
const MAX_TOTAL_BYTES = 64 * 1024 * 1024;

function code(value, label) {
  if (typeof value !== "string" || !/^[A-Za-z0-9][A-Za-z0-9:_-]{0,127}$/.test(value)) {
    throw new TypeError("invalid_" + label);
  }
  return value;
}
function changed(result) {
  return Number(result?.meta?.changes ?? result?.changes ?? 0);
}
async function digest(value, cryptoApi = globalThis.crypto) {
  const bytes = await cryptoApi.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), x => x.toString(16).padStart(2, "0")).join("");
}
function token(cryptoApi = globalThis.crypto) {
  const bytes = new Uint8Array(32);
  cryptoApi.getRandomValues(bytes);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return "hth_" + btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
function exactBearer(request, secret) {
  if (typeof secret !== "string" || secret.length < 32) return false;
  const expected = new TextEncoder().encode("Bearer " + secret);
  const actual = new TextEncoder().encode(request.headers.get("authorization") || "");
  let difference = expected.length ^ actual.length;
  const length = Math.max(expected.length, actual.length);
  for (let index = 0; index < length; index++) {
    difference |= (expected[index] || 0) ^ (actual[index] || 0);
  }
  return difference === 0;
}
function pack(header, objects) {
  const headerBytes = new TextEncoder().encode(JSON.stringify(header));
  let total = 4 + headerBytes.byteLength;
  for (const object of objects) total += 4 + object.byteLength;
  if (total > MAX_TOTAL_BYTES + 65_536) throw new Error("private_media_bundle_too_large");
  const output = new Uint8Array(total);
  const view = new DataView(output.buffer);
  let offset = 0;
  view.setUint32(offset, headerBytes.byteLength); offset += 4;
  output.set(headerBytes, offset); offset += headerBytes.byteLength;
  for (const object of objects) {
    view.setUint32(offset, object.byteLength); offset += 4;
    output.set(object, offset); offset += object.byteLength;
  }
  return output;
}

export async function createPrivateInferenceHandle(db, {
  tenantId, subjectId, challengeId, purpose, bundleId, now = Date.now(),
  cryptoApi = globalThis.crypto
} = {}) {
  const tenant = code(tenantId, "tenant");
  const subject = code(subjectId, "subject");
  const bundle = code(bundleId, "bundle");
  const challengeHash = await hashChallengeId(challengeId, cryptoApi);
  if (!["driver_onboarding", "passenger_identity"].includes(purpose) ||
      !Number.isSafeInteger(now) || now <= 0) throw new TypeError("invalid_context");
  const row = await db.prepare(`SELECT bundle_id, expires_at FROM hero_trust_private_media_bundles
    WHERE bundle_id = ? AND tenant_id = ? AND subject_id = ? AND challenge_hash = ?
      AND purpose = ? AND state = 'ready' AND expires_at > ? LIMIT 1`)
    .bind(bundle, tenant, subject, challengeHash, purpose, now).first();
  if (!row) throw new Error("media_bundle_unavailable");
  const challenge = await db.prepare(`SELECT actions_json, expires_at FROM hero_trust_challenges
    WHERE challenge_hash = ? AND tenant_id = ? AND subject_id = ? AND purpose = ?
      AND consumed_at IS NULL AND expires_at > ? LIMIT 1`)
    .bind(challengeHash, tenant, subject, purpose, now).first();
  if (!challenge || typeof challenge.actions_json !== "string") throw new Error("challenge_unavailable");
  const raw = token(cryptoApi);
  const handleHash = await digest(raw, cryptoApi);
  const expiresAt = Math.min(now + 60_000, Number(row.expires_at), Number(challenge.expires_at));
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= now) throw new Error("challenge_unavailable");
  await db.prepare(`INSERT INTO hero_trust_private_media_handles
    (handle_hash,bundle_id,tenant_id,subject_id,challenge_hash,purpose,state,created_at,expires_at,consumed_at)
    VALUES (?,?,?,?,?,?,'ready',?,?,NULL)`)
    .bind(handleHash, bundle, tenant, subject, challengeHash, purpose, now, expiresAt).run();
  return Object.freeze({ mediaHandle: raw, expiresAt });
}

export async function consumePrivateInferenceHandle(db, bucket, {
  mediaHandle, tenantId, subjectId, challengeId, purpose,
  now = Date.now(), cryptoApi = globalThis.crypto
} = {}) {
  if (typeof mediaHandle !== "string" || !/^hth_[A-Za-z0-9_-]{43}$/.test(mediaHandle) ||
      !bucket || typeof bucket.get !== "function") throw new Error("media_handle_unavailable");
  const tenant = code(tenantId, "tenant");
  const subject = code(subjectId, "subject");
  const challengeHash = await hashChallengeId(challengeId, cryptoApi);
  if (!["driver_onboarding", "passenger_identity"].includes(purpose)) throw new Error("media_handle_unavailable");
  const handleHash = await digest(mediaHandle, cryptoApi);
  const row = await db.prepare(`SELECT bundle_id,tenant_id,subject_id,challenge_hash,purpose,state,expires_at
    FROM hero_trust_private_media_handles WHERE handle_hash = ? LIMIT 1`)
    .bind(handleHash).first();
  if (!row || row.tenant_id !== tenant || row.subject_id !== subject ||
      row.challenge_hash !== challengeHash || row.purpose !== purpose ||
      row.state !== "ready" || Number(row.expires_at) <= now) {
    throw new Error("media_handle_unavailable");
  }
  const challenge = await db.prepare(`SELECT actions_json FROM hero_trust_challenges
    WHERE challenge_hash = ? AND tenant_id = ? AND subject_id = ? AND purpose = ?
      AND consumed_at IS NULL AND expires_at > ? LIMIT 1`)
    .bind(row.challenge_hash,row.tenant_id,row.subject_id,row.purpose,now).first();
  let actions;
  try { actions = JSON.parse(challenge?.actions_json); } catch { actions = null; }
  if (!Array.isArray(actions) || actions.length !== 2 ||
      actions.some(x => !["turn_left","turn_right","look_up","look_down","blink"].includes(x)) ||
      actions[0] === actions[1]) throw new Error("challenge_unavailable");
  const sessions = await db.prepare(`SELECT session_id,object_key,media_role,frame_index,content_type,byte_size
    FROM hero_trust_private_media_sessions WHERE bundle_id = ? AND tenant_id = ? AND subject_id = ?
      AND state = 'uploaded' ORDER BY CASE media_role WHEN 'reference' THEN -1 ELSE frame_index END`)
    .bind(row.bundle_id,row.tenant_id,row.subject_id).all();
  const items = sessions?.results || [];
  if (items.length < 9 || items.length > 41 ||
      items.filter(x => x.media_role === "reference").length !== 1 ||
      items.filter(x => x.media_role === "frame").length !== items.length - 1 ||
      items.slice(1).some((x,i) => Number(x.frame_index) !== i) ||
      items.some(x => !["image/jpeg","image/png","image/webp"].includes(x.content_type) ||
        !Number.isSafeInteger(Number(x.byte_size)) || Number(x.byte_size) < 1 || Number(x.byte_size) > MAX_OBJECT_BYTES)) {
    throw new Error("media_bundle_invalid");
  }
  const results = await db.batch([
    db.prepare(`UPDATE hero_trust_private_media_handles SET state='processing',consumed_at=?
      WHERE handle_hash=? AND state='ready' AND expires_at>?
        AND EXISTS (
          SELECT 1 FROM hero_trust_private_media_bundles b
          WHERE b.bundle_id=hero_trust_private_media_handles.bundle_id
            AND b.tenant_id=? AND b.subject_id=? AND b.challenge_hash=?
            AND b.purpose=? AND b.state='ready' AND b.expires_at>?
        )`).bind(now,handleHash,now,row.tenant_id,row.subject_id,row.challenge_hash,row.purpose,now),
    db.prepare(`UPDATE hero_trust_private_media_bundles SET state='processing',consumed_at=?,updated_at=?
      WHERE bundle_id=? AND tenant_id=? AND subject_id=? AND state='ready' AND expires_at>?`)
      .bind(now,now,row.bundle_id,row.tenant_id,row.subject_id,now),
    db.prepare(`UPDATE hero_trust_private_media_sessions SET state='processing',consumed_at=?,updated_at=?
      WHERE bundle_id=? AND tenant_id=? AND subject_id=? AND state='uploaded'`)
      .bind(now,now,row.bundle_id,row.tenant_id,row.subject_id)
  ]);
  if (changed(results[0]) !== 1 || changed(results[1]) !== 1 || changed(results[2]) !== items.length) {
    throw new Error("media_bundle_already_consumed");
  }
  const objects = [];
  let total = 0;
  for (const item of items) {
    const object = await bucket.get(item.object_key);
    if (!object || Number(object.size) !== Number(item.byte_size) ||
        object.customMetadata?.mediaSessionId !== item.session_id ||
        object.httpMetadata?.contentType !== item.content_type) throw new Error("private_media_object_invalid");
    const bytes = new Uint8Array(await object.arrayBuffer());
    if (bytes.byteLength !== Number(item.byte_size) || bytes.byteLength > MAX_OBJECT_BYTES) {
      throw new Error("private_media_object_invalid");
    }
    total += bytes.byteLength;
    if (total > MAX_TOTAL_BYTES) throw new Error("media_bundle_too_large");
    objects.push(bytes);
  }
  const header = {
    protocol: "hero-trust-private-media-v1",
    tenantId: row.tenant_id, subject: row.subject_id, challengeIdHash: row.challenge_hash,
    purpose: row.purpose, challengeActions: actions,
    media: items.map(x => ({ role: x.media_role, frameIndex: x.frame_index ?? null, contentType: x.content_type }))
  };
  return pack(header, objects);
}

export async function deletePrivateInferenceHandle(db, bucket, {
  mediaHandle, tenantId, subjectId, challengeId, purpose,
  now = Date.now(), cryptoApi = globalThis.crypto
} = {}) {
  if (typeof mediaHandle !== "string" || !/^hth_[A-Za-z0-9_-]{43}$/.test(mediaHandle) ||
      !bucket || typeof bucket.delete !== "function") return false;
  let tenant, subject, challengeHash;
  try { tenant = code(tenantId, "tenant"); subject = code(subjectId, "subject"); challengeHash = await hashChallengeId(challengeId, cryptoApi); }
  catch { return false; }
  if (!["driver_onboarding", "passenger_identity"].includes(purpose)) return false;
  const handleHash = await digest(mediaHandle, cryptoApi);
  const row = await db.prepare(`SELECT bundle_id,tenant_id,subject_id,challenge_hash,purpose,state
    FROM hero_trust_private_media_handles WHERE handle_hash=? LIMIT 1`).bind(handleHash).first();
  if (!row || row.tenant_id !== tenant || row.subject_id !== subject ||
      row.challenge_hash !== challengeHash || row.purpose !== purpose) return false;
  if (row.state === "deleted") return true;
  if (row.state !== "processing") return false;
  const sessions = await db.prepare(`SELECT session_id,object_key,state FROM hero_trust_private_media_sessions
    WHERE bundle_id=? AND tenant_id=? AND subject_id=?`)
    .bind(row.bundle_id,row.tenant_id,row.subject_id).all();
  const items = sessions?.results || [];
  if (items.length < 9 || items.length > 41 ||
      items.some(item => !["processing", "deletion_pending", "deleted"].includes(item.state))) return false;
  const pendingCount = items.filter(item => item.state !== "deleted").length;
  const queued = await db.batch([
    db.prepare(`UPDATE hero_trust_private_media_sessions
      SET state='deletion_pending',deletion_reason='processed',
          deletion_next_attempt_at=?,updated_at=?
      WHERE bundle_id=? AND tenant_id=? AND subject_id=?
        AND state IN ('processing','deletion_pending')`)
      .bind(now,now,row.bundle_id,row.tenant_id,row.subject_id),
    db.prepare(`UPDATE hero_trust_private_media_bundles
      SET state='deletion_pending',updated_at=?
      WHERE bundle_id=? AND tenant_id=? AND subject_id=?
        AND state IN ('processing','deletion_pending') AND consumed_at IS NOT NULL`)
      .bind(now,row.bundle_id,row.tenant_id,row.subject_id)
  ]);
  if (changed(queued[0]) !== pendingCount || changed(queued[1]) !== 1) return false;

  for (const item of items) {
    if (item.state === "deleted") continue;
    try { await bucket.delete(item.object_key); } catch { return false; }
  }
  await db.batch([
    db.prepare(`UPDATE hero_trust_private_media_sessions
      SET state='deleted',deletion_confirmed_at=?,deletion_next_attempt_at=NULL,updated_at=?
      WHERE bundle_id=? AND tenant_id=? AND subject_id=? AND state='deletion_pending'`)
      .bind(now,now,row.bundle_id,row.tenant_id,row.subject_id),
    db.prepare(`UPDATE hero_trust_private_media_bundles SET state='deleted',deletion_confirmed_at=?,updated_at=?
      WHERE bundle_id=? AND tenant_id=? AND subject_id=? AND state='deletion_pending' AND consumed_at IS NOT NULL`)
      .bind(now,now,row.bundle_id,row.tenant_id,row.subject_id),
    db.prepare(`UPDATE hero_trust_private_media_handles SET state='deleted'
      WHERE handle_hash=? AND state='processing'`).bind(handleHash)
  ]);
  const confirmed = await db.prepare(`SELECT COUNT(*) AS total,
      SUM(CASE WHEN state='deleted' AND deletion_confirmed_at IS NOT NULL THEN 1 ELSE 0 END) AS deleted
    FROM hero_trust_private_media_sessions WHERE bundle_id=? AND tenant_id=? AND subject_id=?`)
    .bind(row.bundle_id,row.tenant_id,row.subject_id).first();
  const bundleState = await db.prepare(`SELECT state,deletion_confirmed_at
    FROM hero_trust_private_media_bundles WHERE bundle_id=? AND tenant_id=? AND subject_id=?`)
    .bind(row.bundle_id,row.tenant_id,row.subject_id).first();
  const handleState = await db.prepare(`SELECT state FROM hero_trust_private_media_handles
    WHERE handle_hash=?`).bind(handleHash).first();
  return Number(confirmed?.total) === items.length &&
    Number(confirmed?.deleted) === items.length &&
    bundleState?.state === "deleted" && bundleState.deletion_confirmed_at != null &&
    handleState?.state === "deleted";
}

export function isPrivateInferenceServiceRequest(request, env) {
  return exactBearer(request, env?.INFERENCE_MEDIA_TOKEN);
}

import { sweepPrivateMediaDeletions } from "./private-media-sweep.mjs";
import { requestInferenceEvidence } from "./inference-adapter.mjs";
import { verifyTrustedInferenceEvidence } from "./hero-trust.mjs";
import { recordVerificationAtomically } from "./hero-trust-store.mjs";
import { createPrivateInferenceHandle, consumePrivateInferenceHandle, deletePrivateInferenceHandle, isPrivateInferenceServiceRequest } from "./private-inference-media.mjs";
import { createPrivateMediaUpload, uploadPrivateMedia } from "./private-media-upload-service.mjs";
import {
  createPrivateMediaBundle, createPrivateMediaBundleUpload, completePrivateMediaBundle
} from "./private-media-bundle-service.mjs";
/**
 * HERO TRUST Cloudflare Worker API — phase 1.
 *
 * Tenant API keys are server-to-server credentials. The integrating backend
 * MUST set X-Hero-Trust-Subject only after authenticating the end user itself.
 * Never expose tenant keys or this subject assertion to browser/mobile clients.
 */
import { authenticateTenantRequest } from "./tenant-auth.mjs";
import { createLivenessChallenge } from "./hero-trust.mjs";
import { insertChallengeWithAudit } from "./hero-trust-store.mjs";
import { verifyOperatorAccessRequest } from "./operator-auth.mjs";
import { consumeRateLimit } from "./rate-limit.mjs";
import {
  provisionTenant, changeTenantStatus, issueTenantKey, revokeTenantKey, rotateTenantKey,
  listTenants, listOperatorAuditEvents, listTenantKeys
} from "./operator-services.mjs";

const JSON_HEADERS = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };
const PURPOSES = new Set(["driver_onboarding", "passenger_identity"]);

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: JSON_HEADERS });
}

function validCode(value, max = 128) {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9:_-]*$/.test(value) && value.length <= max;
}
function validChallengeId(value) {
  return typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);
}

function subjectFromRequest(request) {
  const subject = request.headers.get("x-hero-trust-subject");
  return validCode(subject, 128) ? subject : null;
}

async function readJson(request, maxBytes = 2048) {
  const contentType = request.headers.get("content-type") || "";
  if (contentType.split(";", 1)[0].trim().toLowerCase() !== "application/json") return null;
  const declared = request.headers.get("content-length");
  if (declared !== null && (!/^(0|[1-9][0-9]*)$/.test(declared) || Number(declared) > maxBytes)) {
    return null;
  }
  if (!request.body) return null;

  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel("request_body_too_large").catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  let raw;
  try {
    raw = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
  try {
    const value = JSON.parse(raw);
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

function safeId(prefix) {
  return prefix + "_" + crypto.randomUUID().replace(/-/g, "");
}

async function readBinary(request, maxBytes = 8 * 1024 * 1024) {
  const declared = request.headers.get("content-length");
  if (declared !== null && (!/^(0|[1-9][0-9]*)$/.test(declared) || Number(declared) > maxBytes)) return null;
  if (!request.body) return null;
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel("media_too_large").catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

async function runVerification(request, env) {
  let auth;
  try { auth = await authenticateTenantRequest(request, env.DB, "verification:create"); }
  catch { return json({ error: "service_unavailable", status: "pending_review" }, 503); }
  if (!auth) return json({ error: "unauthorized" }, 401);
  const subject = subjectFromRequest(request);
  if (!subject) return json({ error: "invalid_subject_context" }, 400);
  if (!env.PRIVATE_MEDIA_BUCKET || typeof env.INFERENCE_SERVICE_URL !== "string" ||
      typeof env.INFERENCE_SERVICE_TOKEN !== "string" || env.INFERENCE_SERVICE_TOKEN.length < 32 ||
      typeof env.INFERENCE_MEDIA_TOKEN !== "string" || env.INFERENCE_MEDIA_TOKEN.length < 32 ||
      typeof env.INFERENCE_TRUSTED_KEYS !== "string") {
    return json({ error: "inference_not_configured", status: "unavailable" }, 503);
  }
  const body = await readJson(request, 2048);
  if (!exactKeys(body, ["challenge_id", "media_bundle_id", "purpose"]) ||
      !validChallengeId(body.challenge_id) || !validCode(body.media_bundle_id) ||
      !PURPOSES.has(body.purpose)) return json({ error: "invalid_request" }, 400);

  let handle;
  try {
    handle = await createPrivateInferenceHandle(env.DB, {
      tenantId: auth.tenantId, subjectId: subject,
      challengeId: body.challenge_id, purpose: body.purpose,
      bundleId: body.media_bundle_id
    });
  } catch {
    return json({ error: "media_bundle_unavailable", status: "pending_review" }, 409);
  }

  const verificationId = safeId("ver");
  const eventId = safeId("evt");
  const inference = await requestInferenceEvidence({
    endpoint: env.INFERENCE_SERVICE_URL,
    bearerToken: env.INFERENCE_SERVICE_TOKEN,
    requestId: safeId("req"),
    tenantId: auth.tenantId,
    subject,
    challengeId: body.challenge_id,
    purpose: body.purpose,
    mediaHandle: handle.mediaHandle,
    timeoutMs: 120_000
  });
  if (!inference.ok || inference.status !== "unverified") {
    return json({ error: "inference_unavailable", status: "pending_review" }, 503);
  }
  const evidence = await verifyTrustedInferenceEvidence({
    signedPayload: inference.signedPayload,
    signature: inference.signature,
    keyId: inference.keyId,
    expected: {
      tenantId: auth.tenantId, subject,
      challengeId: body.challenge_id, purpose: body.purpose
    },
    env
  });
  if (!evidence || evidence.status === "pending_review") {
    return json({ error: "trusted_evidence_rejected", status: "pending_review" }, 503);
  }
  try {
    const recorded = await recordVerificationAtomically(env.DB, {
      verificationId, eventId, tenantId: auth.tenantId, subjectId: subject,
      purpose: body.purpose, bundleId: body.media_bundle_id, evidence
    });
    return json({
      verification_id: recorded.verificationId,
      status: recorded.status,
      reason: recorded.reason
    }, 201);
  } catch {
    return json({ error: "verification_not_recorded", status: "pending_review" }, 409);
  }
}

async function internalMediaConsume(request, env) {
  if (!isPrivateInferenceServiceRequest(request, env)) return json({ error: "unauthorized" }, 401);
  if (!env.PRIVATE_MEDIA_BUCKET) return json({ error: "storage_unavailable" }, 503);
  const body = await readJson(request, 1024);
  if (!exactKeys(body, ["mediaHandle", "tenantId", "subject", "challengeId", "purpose"]) ||
      typeof body.mediaHandle !== "string" || !validCode(body.tenantId) ||
      !validCode(body.subject) || !validChallengeId(body.challengeId) || !PURPOSES.has(body.purpose)) {
    return json({ error: "invalid_request" }, 400);
  }
  try {
    const packed = await consumePrivateInferenceHandle(env.DB, env.PRIVATE_MEDIA_BUCKET, {
      mediaHandle: body.mediaHandle, tenantId: body.tenantId, subjectId: body.subject,
      challengeId: body.challengeId, purpose: body.purpose
    });
    return new Response(packed, {
      status: 200,
      headers: {
        "content-type": "application/octet-stream",
        "cache-control": "no-store, private",
        "x-content-type-options": "nosniff"
      }
    });
  } catch (error) {
    const safeReasons = new Set([
      "media_handle_unavailable", "challenge_unavailable", "media_bundle_invalid",
      "media_bundle_already_consumed", "private_media_object_invalid", "media_bundle_too_large"
    ]);
    return json({ error: "media_unavailable", reason: safeReasons.has(error?.message) ? error.message : env.NODE_ENV === "test" ? String(error?.message || "internal").slice(0, 120) : "internal" }, 409);
  }
}

async function internalMediaDelete(request, env) {
  if (!isPrivateInferenceServiceRequest(request, env)) return json({ error: "unauthorized" }, 401);
  if (!env.PRIVATE_MEDIA_BUCKET) return json({ error: "storage_unavailable" }, 503);
  const body = await readJson(request, 1024);
  if (!exactKeys(body, ["mediaHandle", "tenantId", "subject", "challengeId", "purpose"]) ||
      typeof body.mediaHandle !== "string" || !validCode(body.tenantId) ||
      !validCode(body.subject) || !validChallengeId(body.challengeId) || !PURPOSES.has(body.purpose)) {
    return json({ error: "invalid_request" }, 400);
  }
  const deleted = await deletePrivateInferenceHandle(env.DB, env.PRIVATE_MEDIA_BUCKET, {
    mediaHandle: body.mediaHandle, tenantId: body.tenantId, subjectId: body.subject,
    challengeId: body.challengeId, purpose: body.purpose
  });
  return deleted ? json({ deleted: true }) : json({ error: "media_deletion_unconfirmed" }, 503);
}

async function createMediaUploadSession(request, env) {
  let auth;
  try { auth = await authenticateTenantRequest(request, env.DB, "verification:create"); }
  catch { return json({ error: "service_unavailable" }, 503); }
  if (!auth) return json({ error: "unauthorized" }, 401);
  const subject = subjectFromRequest(request);
  if (!subject) return json({ error: "invalid_subject_context" }, 400);
  const body = await readJson(request, 2048);
  if (!exactKeys(body, ["challenge_id", "purpose"]) ||
      !validChallengeId(body.challenge_id) || !PURPOSES.has(body.purpose)) {
    return json({ error: "invalid_request" }, 400);
  }
  try {
    const upload = await createPrivateMediaUpload(env.DB, {
      tenantId: auth.tenantId, subjectId: subject,
      challengeId: body.challenge_id, purpose: body.purpose
    });
    return json({
      media_session_id: upload.mediaSessionId,
      upload_token: upload.uploadToken,
      expires_at: new Date(upload.expiresAt).toISOString()
    }, 201);
  } catch (error) {
    if (error instanceof TypeError) return json({ error: "invalid_request" }, 400);
    return json({ error: "media_session_unavailable" }, 409);
  }
}

async function createMediaBundle(request, env) {
  let auth;
  try { auth = await authenticateTenantRequest(request, env.DB, "verification:create"); }
  catch { return json({ error: "service_unavailable" }, 503); }
  if (!auth) return json({ error: "unauthorized" }, 401);
  const subject = subjectFromRequest(request);
  if (!subject) return json({ error: "invalid_subject_context" }, 400);
  const body = await readJson(request, 2048);
  if (!exactKeys(body, ["challenge_id", "purpose"]) ||
      !validChallengeId(body.challenge_id) || !PURPOSES.has(body.purpose)) {
    return json({ error: "invalid_request" }, 400);
  }
  try {
    const bundle = await createPrivateMediaBundle(env.DB, {
      tenantId: auth.tenantId, subjectId: subject,
      challengeId: body.challenge_id, purpose: body.purpose
    });
    return json({
      media_bundle_id: bundle.bundleId,
      expires_at: new Date(bundle.expiresAt).toISOString(),
      capture_contract: { reference_images: 1, frames_min: 8, frames_max: 40 }
    }, 201);
  } catch (error) {
    if (error instanceof TypeError) return json({ error: "invalid_request" }, 400);
    return json({ error: "media_bundle_unavailable" }, 409);
  }
}

async function createBundleMediaUploadSession(request, env, bundleId) {
  let auth;
  try { auth = await authenticateTenantRequest(request, env.DB, "verification:create"); }
  catch { return json({ error: "service_unavailable" }, 503); }
  if (!auth) return json({ error: "unauthorized" }, 401);
  const subject = subjectFromRequest(request);
  if (!subject) return json({ error: "invalid_subject_context" }, 400);
  const body = await readJson(request, 2048);
  if (!exactKeys(body, ["challenge_id", "purpose", "media_role", "frame_index"]) ||
      !validChallengeId(body.challenge_id) || !PURPOSES.has(body.purpose) ||
      !["reference", "frame"].includes(body.media_role) ||
      (body.media_role === "reference" && body.frame_index !== undefined) ||
      (body.media_role === "frame" &&
        (!Number.isSafeInteger(body.frame_index) || body.frame_index < 0 || body.frame_index > 39))) {
    return json({ error: "invalid_request" }, 400);
  }
  try {
    const upload = await createPrivateMediaBundleUpload(env.DB, {
      tenantId: auth.tenantId, subjectId: subject, challengeId: body.challenge_id,
      purpose: body.purpose, bundleId, mediaRole: body.media_role,
      frameIndex: body.media_role === "frame" ? body.frame_index : null
    });
    return json({
      media_session_id: upload.mediaSessionId,
      upload_token: upload.uploadToken,
      expires_at: new Date(upload.expiresAt).toISOString()
    }, 201);
  } catch (error) {
    if (error instanceof TypeError) return json({ error: "invalid_request" }, 400);
    return json({ error: "media_session_unavailable" }, 409);
  }
}

async function completeMediaBundle(request, env, bundleId) {
  let auth;
  try { auth = await authenticateTenantRequest(request, env.DB, "verification:create"); }
  catch { return json({ error: "service_unavailable" }, 503); }
  if (!auth) return json({ error: "unauthorized" }, 401);
  const subject = subjectFromRequest(request);
  if (!subject) return json({ error: "invalid_subject_context" }, 400);
  const body = await readJson(request, 512);
  if (!exactKeys(body, [])) return json({ error: "invalid_request" }, 400);
  try {
    const completed = await completePrivateMediaBundle(env.DB, {
      tenantId: auth.tenantId, subjectId: subject, bundleId
    });
    return json({ media_bundle_id: completed.bundleId, state: completed.state });
  } catch {
    return json({ error: "media_bundle_incomplete" }, 409);
  }
}

async function uploadMediaContent(request, env, mediaSessionId) {
  let auth;
  try { auth = await authenticateTenantRequest(request, env.DB, "verification:create"); }
  catch { return json({ error: "service_unavailable" }, 503); }
  if (!auth) return json({ error: "unauthorized" }, 401);
  const subject = subjectFromRequest(request);
  if (!subject) return json({ error: "invalid_subject_context" }, 400);
  if (!env.PRIVATE_MEDIA_BUCKET) return json({ error: "private_media_storage_unavailable" }, 503);
  const bytes = await readBinary(request);
  if (!bytes) return json({ error: "invalid_media_body" }, 400);
  try {
    const uploaded = await uploadPrivateMedia(env.DB, env.PRIVATE_MEDIA_BUCKET, {
      tenantId: auth.tenantId, subjectId: subject, mediaSessionId,
      uploadToken: request.headers.get("x-hero-trust-upload-token"),
      bytes, contentType: request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase()
    });
    return json(uploaded, 201);
  } catch (error) {
    if (error instanceof TypeError) return json({ error: "invalid_media" }, 400);
    if (error?.message === "private_media_storage_unavailable") return json({ error: "private_media_storage_unavailable" }, 503);
    return json({ error: "media_upload_rejected" }, 409);
  }
}


function exactKeys(value, allowed) {
  return value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).every(key => allowed.includes(key));
}

function requestedLimit(url) {
  const raw = url.searchParams.get("limit");
  if (raw === null) return 50;
  if (!/^(?:[1-9][0-9]?)$|^100$/.test(raw)) return null;
  return Number(raw);
}

async function operatorRequest(request, env, url) {
  const claims = await verifyOperatorAccessRequest(request, env);
  if (!claims) return json({ error: "unauthorized" }, 401);
  const path = url.pathname;
  const limit = requestedLimit(url);
  const cursorValues = url.searchParams.getAll("cursor");
  const cursor = cursorValues.length === 1 && cursorValues[0].length <= 512 ? cursorValues[0] : null;
  const tenantKeysListMatch = /^\/operator\/v1\/tenants\/([A-Za-z0-9][A-Za-z0-9:_-]{0,127})\/keys$/.exec(path);
  if ((path === "/operator/v1/tenants" || path === "/operator/v1/audit" || tenantKeysListMatch) &&
      (limit === null || cursorValues.length > 1 || (cursorValues.length === 1 && cursor === null))) {
    return json({ error: "invalid_limit" }, 400);
  }
  try {
    if (request.method === "GET" && path === "/operator/v1/tenants") {
      const page = await listTenants(env.DB, env, claims, { limit, cursor });
      return json({ tenants: page.items, next_cursor: page.nextCursor });
    }
    if (request.method === "POST" && path === "/operator/v1/tenants") {
      const body = await readJson(request, 4096);
      if (!exactKeys(body, ["tenant_id", "name"]) ||
          !validCode(body.tenant_id) || typeof body.name !== "string") {
        return json({ error: "invalid_request" }, 400);
      }
      const tenant = await provisionTenant(env.DB, env, claims, {
        tenantId: body.tenant_id, name: body.name
      });
      return json({ tenant }, 201);
    }
    if (request.method === "GET" && path === "/operator/v1/audit") {
      const page = await listOperatorAuditEvents(env.DB, env, claims, { limit, cursor });
      return json({ events: page.items, next_cursor: page.nextCursor });
    }
    const tenantMatch = /^\/operator\/v1\/tenants\/([A-Za-z0-9][A-Za-z0-9:_-]{0,127})$/.exec(path);
    if (request.method === "PATCH" && tenantMatch) {
      const body = await readJson(request, 2048);
      if (!exactKeys(body, ["status"]) || !["active", "suspended"].includes(body.status)) {
        return json({ error: "invalid_request" }, 400);
      }
      const changed = await changeTenantStatus(env.DB, env, claims, {
        tenantId: tenantMatch[1], status: body.status
      });
      return json({ tenant_id: tenantMatch[1], status: body.status, changed });
    }
    if (request.method === "GET" && tenantKeysListMatch) {
      const page = await listTenantKeys(env.DB, env, claims, {
        tenantId: tenantKeysListMatch[1], limit, cursor
      });
      return json({ keys: page.items, next_cursor: page.nextCursor });
    }
    const keyMatch = /^\/operator\/v1\/tenants\/([A-Za-z0-9][A-Za-z0-9:_-]{0,127})\/keys$/.exec(path);
    if (request.method === "POST" && keyMatch) {
      const body = await readJson(request, 2048);
      if (!exactKeys(body, ["key_id", "scopes", "expires_at"]) ||
          !validCode(body.key_id) || !Array.isArray(body.scopes) ||
          (body.expires_at !== undefined && body.expires_at !== null &&
            (!Number.isSafeInteger(body.expires_at) || body.expires_at <= Date.now()))) {
        return json({ error: "invalid_request" }, 400);
      }
      const key = await issueTenantKey(env.DB, env, claims, {
        tenantId: keyMatch[1], keyId: body.key_id, scopes: body.scopes,
        expiresAt: body.expires_at ?? null
      });
      return json({ key }, 201);
    }
    const rotateMatch = /^\/operator\/v1\/tenants\/([A-Za-z0-9][A-Za-z0-9:_-]{0,127})\/keys\/([A-Za-z0-9][A-Za-z0-9:_-]{0,127})\/rotate$/.exec(path);
    if (request.method === "POST" && rotateMatch) {
      const body = await readJson(request, 2048);
      if (!exactKeys(body, ["new_key_id", "scopes", "expires_at"]) ||
          !validCode(body.new_key_id) || !Array.isArray(body.scopes) ||
          (body.expires_at !== undefined && body.expires_at !== null &&
            (!Number.isSafeInteger(body.expires_at) || body.expires_at <= Date.now()))) {
        return json({ error: "invalid_request" }, 400);
      }
      const key = await rotateTenantKey(env.DB, env, claims, {
        tenantId: rotateMatch[1], oldKeyId: rotateMatch[2], newKeyId: body.new_key_id,
        scopes: body.scopes, expiresAt: body.expires_at ?? null
      });
      return json({ key }, 201);
    }
    const revokeMatch = /^\/operator\/v1\/tenants\/([A-Za-z0-9][A-Za-z0-9:_-]{0,127})\/keys\/([A-Za-z0-9][A-Za-z0-9:_-]{0,127})$/.exec(path);
    if (request.method === "DELETE" && revokeMatch) {
      const revoked = await revokeTenantKey(env.DB, env, claims, {
        tenantId: revokeMatch[1], keyId: revokeMatch[2]
      });
      return revoked ? json({ revoked: true }) : json({ error: "not_found" }, 404);
    }
    return json({ error: "not_found" }, 404);
  } catch (error) {
    if (error?.status === 403) return json({ error: "forbidden" }, 403);
    if (error?.status === 409) return json({ error: "conflict" }, 409);
    if (error instanceof TypeError) return json({ error: "invalid_request" }, 400);
    return json({ error: "operator_operation_failed" }, 503);
  }
}

async function createChallenge(request, env) {
  let auth;
  try {
    auth = await authenticateTenantRequest(request, env.DB, "verification:create");
  } catch {
    return json({ error: "service_unavailable" }, 503);
  }
  if (!auth) return json({ error: "unauthorized" }, 401);
  const subject = subjectFromRequest(request);
  if (!subject) return json({ error: "invalid_subject_context" }, 400);
  const body = await readJson(request);
  if (!body || Object.keys(body).some(key => !["purpose"].includes(key)) ||
      typeof body.purpose !== "string" || !PURPOSES.has(body.purpose)) {
    return json({ error: "invalid_request" }, 400);
  }

  const now = Date.now();
  try {
    const subjectLimit = await consumeRateLimit(env.DB, {
      tenantId: auth.tenantId, subjectId: subject, bucket: "challenge_subject",
      limit: 10, windowMs: 60_000, now, hmacKey: env.RATE_LIMIT_HMAC_KEY
    });
    if (!subjectLimit.allowed) {
      return json({ error: "rate_limited", retry_after_seconds: Math.max(1, Math.ceil((subjectLimit.resetAt - now) / 1000)) }, 429);
    }
    const tenantLimit = await consumeRateLimit(env.DB, {
      tenantId: auth.tenantId, subjectId: "tenant-wide-counter", bucket: "challenge_tenant",
      limit: 120, windowMs: 60_000, now, hmacKey: env.RATE_LIMIT_HMAC_KEY
    });
    if (!tenantLimit.allowed) {
      return json({ error: "rate_limited", retry_after_seconds: Math.max(1, Math.ceil((tenantLimit.resetAt - now) / 1000)) }, 429);
    }
  } catch {
    return json({ error: "rate_limit_unavailable" }, 503);
  }
  const challenge = createLivenessChallenge({ now, ttlMs: 90_000 });
  try {
    await insertChallengeWithAudit(env.DB, {
      challenge, tenantId: auth.tenantId, subjectId: subject,
      purpose: body.purpose, eventId: safeId("evt"), now
    });
  } catch {
    return json({ error: "challenge_creation_failed" }, 503);
  }

  return json({
    challenge_id: challenge.id,
    actions: challenge.actions,
    purpose: body.purpose,
    issued_at: new Date(challenge.issuedAt).toISOString(),
    expires_at: new Date(challenge.expiresAt).toISOString()
  }, 201);
}

async function getVerification(request, env, verificationId) {
  let auth;
  try {
    auth = await authenticateTenantRequest(request, env.DB, "verification:read");
  } catch {
    return json({ error: "service_unavailable" }, 503);
  }
  if (!auth) return json({ error: "unauthorized" }, 401);
  const subject = subjectFromRequest(request);
  if (!subject || !validCode(verificationId)) return json({ error: "not_found" }, 404);
  try {
    const row = await env.DB.prepare(`SELECT verification_id, status, reason_code, created_at
      FROM hero_trust_verifications
      WHERE verification_id = ? AND tenant_id = ? AND subject_id = ? LIMIT 1`)
      .bind(verificationId, auth.tenantId, subject).first();
    if (!row) return json({ error: "not_found" }, 404);
    return json({
      verification_id: row.verification_id,
      status: row.status,
      reason_code: row.reason_code,
      created_at: new Date(Number(row.created_at)).toISOString()
    });
  } catch {
    return json({ error: "service_unavailable" }, 503);
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/operator/v1/")) {
      return operatorRequest(request, env, url);
    }
    if (request.method === "GET" && url.pathname === "/healthz") {
      return json({ service: "HERO TRUST", status: "ok", api_version: "v1" });
    }
    if (request.method === "POST" && url.pathname === "/v1/challenges") {
      return createChallenge(request, env);
    }
    if (request.method === "POST" && url.pathname === "/v1/media-sessions") {
      return createMediaUploadSession(request, env);
    }
    if (request.method === "POST" && url.pathname === "/v1/media-bundles") {
      return createMediaBundle(request, env);
    }
    const bundleUploadMatch = /^\/v1\/media-bundles\/([A-Za-z0-9][A-Za-z0-9:_-]{0,127})\/media-sessions$/.exec(url.pathname);
    if (request.method === "POST" && bundleUploadMatch) {
      return createBundleMediaUploadSession(request, env, bundleUploadMatch[1]);
    }
    const bundleCompleteMatch = /^\/v1\/media-bundles\/([A-Za-z0-9][A-Za-z0-9:_-]{0,127})\/complete$/.exec(url.pathname);
    if (request.method === "POST" && bundleCompleteMatch) {
      return completeMediaBundle(request, env, bundleCompleteMatch[1]);
    }
    const mediaUploadMatch = /^\/v1\/media-sessions\/([A-Za-z0-9][A-Za-z0-9:_-]{0,127})\/content$/.exec(url.pathname);
    if (request.method === "PUT" && mediaUploadMatch) {
      return uploadMediaContent(request, env, mediaUploadMatch[1]);
    }
    const match = /^\/v1\/verifications\/([A-Za-z0-9][A-Za-z0-9:_-]{0,127})$/.exec(url.pathname);
    if (request.method === "GET" && match) return getVerification(request, env, match[1]);
    if (request.method === "POST" && url.pathname === "/internal/v1/media/consume") {
      return internalMediaConsume(request, env);
    }
    if (request.method === "POST" && url.pathname === "/internal/v1/media/delete") {
      return internalMediaDelete(request, env);
    }
    if (request.method === "POST" && url.pathname === "/v1/verifications") {
      return runVerification(request, env);
    }
    return json({ error: "not_found" }, 404);
  },
  async scheduled(controller, env) {
    const now = Date.now();
    await env.DB.prepare("DELETE FROM hero_trust_rate_limits WHERE expires_at <= ?")
      .bind(now).run();

    // Challenge retention is a policy decision. Never invent a default period.
    // When the approved duration is configured, remove only expired challenges
    // that have no verification record depending on their foreign key.
    if (env.CHALLENGE_RETENTION_MS !== undefined && env.CHALLENGE_RETENTION_MS !== "") {
      if (!/^[1-9][0-9]*$/.test(String(env.CHALLENGE_RETENTION_MS))) {
        throw new TypeError("Invalid CHALLENGE_RETENTION_MS");
      }
      const retentionMs = Number(env.CHALLENGE_RETENTION_MS);
      if (!Number.isSafeInteger(retentionMs) || retentionMs <= 0) {
        throw new TypeError("Invalid CHALLENGE_RETENTION_MS");
      }
      await env.DB.prepare(`DELETE FROM hero_trust_challenges
        WHERE expires_at <= ?
          AND NOT EXISTS (SELECT 1 FROM hero_trust_verifications v
            WHERE v.challenge_hash = hero_trust_challenges.challenge_hash)`)
        .bind(now - retentionMs).run();
    }

    // Private media cleanup stays dormant until a private R2 bucket binding is configured.
    // No bucket means no deletion is claimed and the queue remains untouched.
    if (env.PRIVATE_MEDIA_BUCKET) {
      await sweepPrivateMediaDeletions(env.DB, {
        bucket: env.PRIVATE_MEDIA_BUCKET,
        now,
        limit: 25
      });
    }
  }
};

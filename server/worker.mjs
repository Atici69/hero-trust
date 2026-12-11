/**
 * HERO TRUST Cloudflare Worker API — phase 1.
 *
 * Tenant API keys are server-to-server credentials. The integrating backend
 * MUST set X-Hero-Trust-Subject only after authenticating the end user itself.
 * Never expose tenant keys or this subject assertion to browser/mobile clients.
 */
import { authenticateTenantRequest } from "./tenant-auth.mjs";
import { createLivenessChallenge } from "./hero-trust.mjs";
import { insertChallenge, insertAuditEvent } from "./hero-trust-store.mjs";

const JSON_HEADERS = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };
const PURPOSES = new Set(["driver_onboarding", "passenger_identity"]);

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: JSON_HEADERS });
}

function validCode(value, max = 128) {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9:_-]*$/.test(value) && value.length <= max;
}

function subjectFromRequest(request) {
  const subject = request.headers.get("x-hero-trust-subject");
  return validCode(subject, 128) ? subject : null;
}

async function readJson(request, maxBytes = 2048) {
  const declared = Number(request.headers.get("content-length") || 0);
  if (declared > maxBytes) return null;
  const raw = await request.text();
  if (new TextEncoder().encode(raw).byteLength > maxBytes) return null;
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

async function createChallenge(request, env, context) {
  const auth = await authenticateTenantRequest(request, env.DB, "verification:create");
  if (!auth) return json({ error: "unauthorized" }, 401);
  const subject = subjectFromRequest(request);
  if (!subject) return json({ error: "invalid_subject_context" }, 400);
  const body = await readJson(request);
  if (!body || Object.keys(body).some(key => !["purpose"].includes(key)) ||
      typeof body.purpose !== "string" || !PURPOSES.has(body.purpose)) {
    return json({ error: "invalid_request" }, 400);
  }

  const now = Date.now();
  const challenge = createLivenessChallenge({ now, ttlMs: 90_000 });
  try {
    await insertChallenge(env.DB, {
      challenge, tenantId: auth.tenantId, subjectId: subject,
      purpose: body.purpose, now
    });
    await insertAuditEvent(env.DB, {
      eventId: safeId("evt"), tenantId: auth.tenantId, subjectId: subject,
      eventType: "challenge_created", reasonCode: "challenge_issued", now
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
  const auth = await authenticateTenantRequest(request, env.DB, "verification:read");
  if (!auth) return json({ error: "unauthorized" }, 401);
  const subject = subjectFromRequest(request);
  if (!subject || !validCode(verificationId)) return json({ error: "not_found" }, 404);
  const row = await env.DB.prepare(`SELECT verification_id, status, reason_code, created_at
    FROM hero_trust_verifications
    WHERE verification_id = ? AND tenant_id = ? AND subject_id = ? LIMIT 1`)
    .bind(verificationId, auth.tenantId, subject).first();
  if (!row) return json({ error: "not_found" }, 404);
  return json({
    verification_id: row.verification_id,
    status: row.status,
    reason_code: row.reason_code,
    updated_at: new Date(Number(row.created_at)).toISOString()
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/healthz") {
      return json({ service: "HERO TRUST", status: "ok", api_version: "v1" });
    }
    if (request.method === "POST" && url.pathname === "/v1/challenges") {
      return createChallenge(request, env);
    }
    const match = /^\/v1\/verifications\/([A-Za-z0-9][A-Za-z0-9:_-]{0,127})$/.exec(url.pathname);
    if (request.method === "GET" && match) return getVerification(request, env, match[1]);
    if (request.method === "POST" && url.pathname === "/v1/verifications") {
      const auth = await authenticateTenantRequest(request, env.DB, "verification:create");
      if (!auth) return json({ error: "unauthorized" }, 401);
      if (!subjectFromRequest(request)) return json({ error: "invalid_subject_context" }, 400);
      // Do not accept or queue biometric media until a trusted inference adapter
      // and private, short-lived upload pipeline are configured.
      return json({ error: "inference_not_configured", status: "unavailable" }, 503);
    }
    return json({ error: "not_found" }, 404);
  }
};

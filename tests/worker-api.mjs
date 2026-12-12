import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import worker from "../server/worker.mjs";
import { createTenant } from "../server/tenant-store.mjs";
import { createTenantApiKey, insertTenantApiKey } from "../server/tenant-auth.mjs";
import { createPrivateInferenceHandle } from "../server/private-inference-media.mjs";

const raw = new DatabaseSync(":memory:");
for (const migration of ["0001_hero_trust.sql", "0002_tenant_api_keys.sql", "0003_tenants.sql", "0006_rate_limits.sql", "0008_challenge_audit_atomicity.sql", "0010_private_media_sessions.sql", "0011_private_media_upload_context.sql", "0012_private_media_bundles.sql", "0013_persist_challenge_actions.sql","0014_private_media_inference_handles.sql"]) {
  raw.exec(readFileSync(new URL("../migrations/" + migration, import.meta.url), "utf8"));
}
const db = {
  failNextBatch: false,
  prepare(sql) {
    const statement = {
      sql, args: [],
      bind(...values) { this.args = values; return this; },
      async run() { const r = raw.prepare(this.sql).run(...this.args); return { meta: { changes: Number(r.changes) } }; },
      async first() { return raw.prepare(this.sql).get(...this.args) ?? null; },
      async all() { return { results: raw.prepare(this.sql).all(...this.args) }; }
    };
    return statement;
  },
  async batch(statements) {
    raw.exec("BEGIN IMMEDIATE");
    try {
      const results = [];
      for (let i = 0; i < statements.length; i++) {
        if (this.failNextBatch && i === 1) {
          this.failNextBatch = false;
          throw new Error("injected_audit_write_failure");
        }
        const result = raw.prepare(statements[i].sql).run(...statements[i].args);
        results.push({ meta: { changes: Number(result.changes) } });
      }
      raw.exec("COMMIT");
      return results;
    } catch (error) {
      raw.exec("ROLLBACK");
      throw error;
    }
  }
};
const now = Date.now();
await createTenant(db, { tenantId: "tenant-test", name: "Test tenant", now });
const issued = await createTenantApiKey({
  tenantId: "tenant-test", keyId: "key-test",
  scopes: ["verification:create", "verification:read"], now, cryptoApi: webcrypto
});
await insertTenantApiKey(db, issued.record);
const storedObjects = new Map();
const privateBucket = {
  async put(key, value, options) { storedObjects.set(key, { value: Uint8Array.from(value), options }); },
  async get(key) { const item = storedObjects.get(key); if (!item) return null; return { size: item.value.byteLength, arrayBuffer: async () => item.value.buffer.slice(item.value.byteOffset, item.value.byteOffset + item.value.byteLength), customMetadata: item.options.customMetadata, httpMetadata: item.options.httpMetadata }; },
  async delete(key) { storedObjects.delete(key); }
};
const env = { DB: db, RATE_LIMIT_HMAC_KEY: "a".repeat(64), NODE_ENV: "test" };
const request = (path, { method = "GET", token, subject, body } = {}) => new Request("https://api.herotrust.test" + path, {
  method,
  headers: {
    ...(token ? { authorization: "Bearer " + token } : {}),
    ...(subject ? { "x-hero-trust-subject": subject } : {}),
    ...(body !== undefined ? { "content-type": "application/json" } : {})
  },
  ...(body !== undefined ? { body: JSON.stringify(body) } : {})
});

let response = await worker.fetch(request("/healthz"), env);
assert.equal(response.status, 200);
assert.equal((await response.json()).status, "ok");

response = await worker.fetch(request("/v1/challenges", {
  method: "POST", subject: "driver:1", body: { purpose: "driver_onboarding" }
}), env);
assert.equal(response.status, 401);

// Challenge and audit persistence must roll back together if the audit write fails.
const challengesBeforeFailure = raw.prepare("SELECT COUNT(*) AS n FROM hero_trust_challenges").get().n;
const auditsBeforeFailure = raw.prepare("SELECT COUNT(*) AS n FROM hero_trust_audit").get().n;
db.failNextBatch = true;
response = await worker.fetch(request("/v1/challenges", {
  method: "POST", token: issued.token, subject: "driver:atomic-failure",
  body: { purpose: "driver_onboarding" }
}), env);
assert.equal(response.status, 503);
assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM hero_trust_challenges").get().n, challengesBeforeFailure);
assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM hero_trust_audit").get().n, auditsBeforeFailure);

// A real SQLite audit-trigger failure also rolls back the challenge insert.
raw.exec(`CREATE TRIGGER fail_challenge_audit BEFORE INSERT ON hero_trust_audit
  WHEN NEW.event_type = 'challenge_created' BEGIN SELECT RAISE(ABORT, 'audit unavailable'); END`);
const challengesBeforeTriggerFailure = raw.prepare("SELECT COUNT(*) AS n FROM hero_trust_challenges").get().n;
response = await worker.fetch(request("/v1/challenges", {
  method: "POST", token: issued.token, subject: "driver:trigger-failure",
  body: { purpose: "driver_onboarding" }
}), env);
assert.equal(response.status, 503);
assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM hero_trust_challenges").get().n, challengesBeforeTriggerFailure);
raw.exec("DROP TRIGGER fail_challenge_audit");

response = await worker.fetch(request("/v1/challenges", {
  method: "POST", token: issued.token, subject: "driver:1", body: { purpose: "driver_onboarding" }
}), env);
assert.equal(response.status, 201);
assert.equal(response.headers.get("cache-control"), "no-store");
assert.equal(response.headers.get("content-type"), "application/json; charset=utf-8");
const challenge = await response.json();
assert.equal(typeof challenge.challenge_id, "string");
assert.equal(challenge.actions.length, 2);
assert.notEqual(challenge.actions[0], challenge.actions[1]);

const mediaSessionResponse = await worker.fetch(request("/v1/media-sessions", {
  method: "POST", token: issued.token, subject: "driver:1",
  body: { challenge_id: challenge.challenge_id, purpose: "driver_onboarding" }
}), env);
assert.equal(mediaSessionResponse.status, 201);
const mediaSession = await mediaSessionResponse.json();
assert.equal(typeof mediaSession.media_session_id, "string");
assert.equal(typeof mediaSession.upload_token, "string");
assert.equal("object_key" in mediaSession, false);
env.PRIVATE_MEDIA_BUCKET = privateBucket;
const jpegBytes = Uint8Array.from([0xff,0xd8,0xff,0,0,0,0,0,0,0,0,0]);
response = await worker.fetch(new Request("https://api.herotrust.test/v1/media-sessions/" +
  mediaSession.media_session_id + "/content", {
  method: "PUT",
  headers: {
    authorization: "Bearer " + issued.token,
    "x-hero-trust-subject": "driver:1",
    "x-hero-trust-upload-token": mediaSession.upload_token,
    "content-type": "image/jpeg"
  },
  body: jpegBytes
}), env);
assert.equal(response.status, 201);
assert.equal((await response.json()).state, "uploaded");
assert.equal(storedObjects.size, 1);
// A capability is one-use, and the same session cannot be uploaded twice.
response = await worker.fetch(new Request("https://api.herotrust.test/v1/media-sessions/" +
  mediaSession.media_session_id + "/content", {
  method: "PUT",
  headers: {
    authorization: "Bearer " + issued.token,
    "x-hero-trust-subject": "driver:1",
    "x-hero-trust-upload-token": mediaSession.upload_token,
    "content-type": "image/jpeg"
  },
  body: jpegBytes
}), env);
assert.equal(response.status, 409);

// A capture bundle is complete only with one reference and eight uploaded frames.
const bundleResponse = await worker.fetch(request("/v1/media-bundles", {
  method: "POST", token: issued.token, subject: "driver:1",
  body: { challenge_id: challenge.challenge_id, purpose: "driver_onboarding" }
}), env);
assert.equal(bundleResponse.status, 201);
const bundle = await bundleResponse.json();
assert.equal(typeof bundle.media_bundle_id, "string");
assert.deepEqual(bundle.capture_contract, { reference_images: 1, frames_min: 8, frames_max: 40 });
const bundleSessions = [];
for (const role of ["reference", ...Array(8).fill("frame")]) {
  const index = bundleSessions.length - 1;
  const body = {
    challenge_id: challenge.challenge_id, purpose: "driver_onboarding",
    media_role: role,
    ...(role === "frame" ? { frame_index: index } : {})
  };
  const created = await worker.fetch(request(
    "/v1/media-bundles/" + bundle.media_bundle_id + "/media-sessions", {
      method: "POST", token: issued.token, subject: "driver:1", body
    }
  ), env);
  assert.equal(created.status, 201);
  bundleSessions.push(await created.json());
}
response = await worker.fetch(request(
  "/v1/media-bundles/" + bundle.media_bundle_id + "/complete", {
    method: "POST", token: issued.token, subject: "driver:1", body: {}
  }
), env);
assert.equal(response.status, 409); // None of the bundle objects has been uploaded yet.
for (const session of bundleSessions) {
  response = await worker.fetch(new Request("https://api.herotrust.test/v1/media-sessions/" +
    session.media_session_id + "/content", {
    method: "PUT",
    headers: {
      authorization: "Bearer " + issued.token,
      "x-hero-trust-subject": "driver:1",
      "x-hero-trust-upload-token": session.upload_token,
      "content-type": "image/jpeg"
    },
    body: jpegBytes
  }), env);
  assert.equal(response.status, 201);
}
response = await worker.fetch(request(
  "/v1/media-bundles/" + bundle.media_bundle_id + "/complete", {
    method: "POST", token: issued.token, subject: "driver:1", body: {}
  }
), env);
assert.equal(response.status, 200);
assert.deepEqual(await response.json(), {
  media_bundle_id: bundle.media_bundle_id, state: "ready"
});
env.INFERENCE_MEDIA_TOKEN = "m".repeat(48);
const inferenceHandle = await createPrivateInferenceHandle(db, {
  tenantId: "tenant-test", subjectId: "driver:1",
  challengeId: challenge.challenge_id, purpose: "driver_onboarding",
  bundleId: bundle.media_bundle_id, now: Date.now(), cryptoApi: webcrypto
});
let internalResponse = await worker.fetch(request("/internal/v1/media/consume", {
  method: "POST", token: env.INFERENCE_MEDIA_TOKEN, body: { mediaHandle: inferenceHandle.mediaHandle, tenantId: "tenant-test", subject: "driver:1", challengeId: challenge.challenge_id, purpose: "driver_onboarding" }
}), { ...env, PRIVATE_MEDIA_BUCKET: privateBucket });
if (internalResponse.status !== 200) console.log("private media consume diagnostic", await internalResponse.clone().text());
assert.equal(internalResponse.status, 200);
assert.equal(internalResponse.headers.get("content-type"), "application/octet-stream");
const transferred = new Uint8Array(await internalResponse.arrayBuffer());
assert.ok(transferred.byteLength > 0);
internalResponse = await worker.fetch(request("/internal/v1/media/delete", {
  method: "POST", token: env.INFERENCE_MEDIA_TOKEN, body: { mediaHandle: inferenceHandle.mediaHandle }
}), { ...env, PRIVATE_MEDIA_BUCKET: privateBucket });
assert.equal(internalResponse.status, 200);
assert.deepEqual(await internalResponse.json(), { deleted: true });
assert.equal(storedObjects.size, 1); // The unrelated standalone session is untouched.
delete env.PRIVATE_MEDIA_BUCKET;
const challengeAudit = raw.prepare(`SELECT c.audit_event_id, a.event_id
  FROM hero_trust_challenges c JOIN hero_trust_audit a ON a.event_id = c.audit_event_id
  WHERE c.tenant_id = ? AND c.subject_id = ? ORDER BY c.created_at DESC LIMIT 1`)
  .get("tenant-test", "driver:1");
assert.equal(typeof challengeAudit?.audit_event_id, "string");
assert.equal(challengeAudit?.event_id, challengeAudit?.audit_event_id);

response = await worker.fetch(request("/v1/challenges", {
  method: "POST", token: issued.token, subject: "driver:1", body: { purpose: "admin_override" }
}), env);
assert.equal(response.status, 400);

// Malformed JSON and unsupported methods fail without creating records.
response = await worker.fetch(new Request("https://api.herotrust.test/v1/challenges", {
  method: "POST",
  headers: {
    authorization: "Bearer " + issued.token,
    "x-hero-trust-subject": "driver:malformed",
    "content-type": "application/json"
  },
  body: "{ purpose:"
}), env);
assert.equal(response.status, 400);
response = await worker.fetch(request("/v1/challenges", { method: "GET" }), env);
assert.equal(response.status, 404);

// JSON endpoints reject missing or non-JSON media types.
for (const contentType of [null, "text/plain"]) {
  response = await worker.fetch(new Request("https://api.herotrust.test/v1/challenges", {
    method: "POST",
    headers: {
      authorization: "Bearer " + issued.token,
      "x-hero-trust-subject": "driver:content-type",
      ...(contentType ? { "content-type": contentType } : {})
    },
    body: JSON.stringify({ purpose: "driver_onboarding" })
  }), env);
  assert.equal(response.status, 400);
}


// Enforce the byte limit while streaming, even if Content-Length is absent or false.
const oversizedBody = JSON.stringify({ purpose: "driver_onboarding", padding: "x".repeat(4096) });
response = await worker.fetch(new Request("https://api.herotrust.test/v1/challenges", {
  method: "POST",
  headers: {
    authorization: "Bearer " + issued.token,
    "x-hero-trust-subject": "driver:oversized",
    "content-type": "application/json",
    "content-length": "1"
  },
  body: oversizedBody
}), env);
assert.equal(response.status, 400);

// Reject absent/invalid trusted subject context and unexpected request fields.
response = await worker.fetch(request("/v1/challenges", {
  method: "POST", token: issued.token, body: { purpose: "driver_onboarding" }
}), env);
assert.equal(response.status, 400);

response = await worker.fetch(request("/v1/challenges", {
  method: "POST", token: issued.token, subject: "driver:1",
  body: { purpose: "driver_onboarding", tenant_id: "tenant-other" }
}), env);
assert.equal(response.status, 400);

response = await worker.fetch(request("/v1/challenges", {
  method: "POST", token: issued.token, subject: "driver:1",
  body: ["driver_onboarding"]
}), env);
assert.equal(response.status, 400);

response = await worker.fetch(request("/v1/verifications", {
  method: "POST", token: issued.token, subject: "driver:1", body: { challenge_id: challenge.challenge_id }
}), env);
assert.equal(response.status, 503);
assert.equal((await response.json()).error, "inference_not_configured");

response = await worker.fetch(request("/v1/verifications/not-a-real-id", {
  token: issued.token, subject: "driver:2"
}), env);
assert.equal(response.status, 404);

const fixtureHash = "a".repeat(64);
raw.prepare(`INSERT INTO hero_trust_challenges
  (challenge_hash, tenant_id, subject_id, purpose, issued_at, expires_at, consumed_at, created_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
  .run(fixtureHash, "tenant-test", "driver:1", "driver_onboarding",
    now - 100_000, now - 90_000, now - 99_999, now - 100_000);
raw.prepare(`INSERT INTO hero_trust_verifications
  (verification_id, challenge_hash, tenant_id, subject_id, status, reason_code,
   inference_issuer, liveness_model_version, face_model_version,
   evidence_issued_at, evidence_expires_at, created_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
  .run("verification-owned", fixtureHash, "tenant-test", "driver:1", "manual_review",
    "liveness_not_confirmed", "test-inference", "live-test", "face-test",
    now, now + 30_000, now);
await worker.scheduled({ scheduledTime: Date.now() }, env);
assert.equal(raw.prepare("SELECT COUNT(*) n FROM hero_trust_challenges WHERE challenge_hash = ?")
  .get(fixtureHash).n, 1); // Verification foreign-key dependency prevents challenge deletion.

response = await worker.fetch(request("/v1/verifications/verification-owned", {
  token: issued.token, subject: "driver:1"
}), env);
assert.equal(response.status, 200);
const owned = await response.json();
assert.equal(owned.status, "manual_review");
assert.equal(owned.created_at, new Date(now).toISOString());
assert.equal("updated_at" in owned, false);

response = await worker.fetch(request("/v1/verifications/verification-owned", {
  token: issued.token, subject: "driver:2"
}), env);
assert.equal(response.status, 404);

await createTenant(db, { tenantId: "tenant-other", name: "Other tenant", now });
const otherKey = await createTenantApiKey({
  tenantId: "tenant-other", keyId: "key-other",
  scopes: ["verification:read"], now, cryptoApi: webcrypto
});
await insertTenantApiKey(db, otherKey.record);
response = await worker.fetch(request("/v1/verifications/verification-owned", {
  token: otherKey.token, subject: "driver:1"
}), env);
assert.equal(response.status, 404);

// A read-only tenant credential cannot create a challenge.
response = await worker.fetch(request("/v1/challenges", {
  method: "POST", token: otherKey.token, subject: "driver:1",
  body: { purpose: "driver_onboarding" }
}), env);
assert.equal(response.status, 401);

response = await worker.fetch(request("/v1/challenges", {
  method: "POST", token: issued.token, subject: "../unsafe", body: { purpose: "passenger_identity" }
}), env);
assert.equal(response.status, 400);

// A trusted subject is limited to ten challenge issuances per minute.
for (let i = 0; i < 10; i++) {
  response = await worker.fetch(request("/v1/challenges", {
    method: "POST", token: issued.token, subject: "driver:rate-limit",
    body: { purpose: "driver_onboarding" }
  }), env);
  assert.equal(response.status, 201);
}
response = await worker.fetch(request("/v1/challenges", {
  method: "POST", token: issued.token, subject: "driver:rate-limit",
  body: { purpose: "driver_onboarding" }
}), env);
assert.equal(response.status, 429);
assert.equal((await response.json()).error, "rate_limited");

const rateKey=env.RATE_LIMIT_HMAC_KEY;
delete env.RATE_LIMIT_HMAC_KEY;
response=await worker.fetch(request("/v1/challenges", {
  method: "POST", token: issued.token, subject: "driver:missing-rate-key",
  body: { purpose: "driver_onboarding" }
}), env);
assert.equal(response.status,503);
env.RATE_LIMIT_HMAC_KEY=rateKey;

// Scheduled maintenance removes expired rate-limit counters.
raw.prepare(`INSERT INTO hero_trust_rate_limits
  (tenant_id, subject_hash, bucket, window_start, request_count, expires_at)
  VALUES (?, ?, ?, ?, ?, ?)`).run("tenant-test", "b".repeat(64), "old_bucket", 0, 1, 1);
await worker.scheduled({ scheduledTime: Date.now() }, env);
assert.equal(raw.prepare("SELECT COUNT(*) n FROM hero_trust_rate_limits WHERE expires_at <= ?").get(Date.now()).n, 0);

// Challenge retention is opt-in: no duration is assumed without an approved policy.
const orphanChallengeHash = "c".repeat(64);
raw.prepare(`INSERT INTO hero_trust_challenges
  (challenge_hash, tenant_id, subject_id, purpose, issued_at, expires_at, consumed_at, created_at)
  VALUES (?, ?, ?, ?, ?, ?, NULL, ?)`)
  .run(orphanChallengeHash, "tenant-test", "driver:expired", "driver_onboarding",
    Date.now() - 120_000, Date.now() - 90_000, Date.now() - 120_000);
await worker.scheduled({ scheduledTime: Date.now() }, env);
assert.equal(raw.prepare("SELECT COUNT(*) n FROM hero_trust_challenges WHERE challenge_hash = ?")
  .get(orphanChallengeHash).n, 1);
env.CHALLENGE_RETENTION_MS = "1000";
await worker.scheduled({ scheduledTime: Date.now() }, env);
assert.equal(raw.prepare("SELECT COUNT(*) n FROM hero_trust_challenges WHERE challenge_hash = ?")
  .get(orphanChallengeHash).n, 0);
await worker.scheduled({ scheduledTime: Date.now() }, env);
assert.equal(raw.prepare("SELECT COUNT(*) n FROM hero_trust_challenges WHERE challenge_hash = ?")
  .get(fixtureHash).n, 1); // A verification-linked challenge is retained.
const approvedRetention = env.CHALLENGE_RETENTION_MS;
env.CHALLENGE_RETENTION_MS = "0";
await assert.rejects(worker.scheduled({ scheduledTime: Date.now() }, env));
env.CHALLENGE_RETENTION_MS = approvedRetention;


// Database outages return generic, non-cacheable errors without leaking SQL details.
const unavailableEnv = {
  DB: { prepare() { throw new Error("sensitive_database_connection_string"); } }
};
for (const [path, options] of [
  ["/v1/challenges", { method: "POST", token: issued.token, subject: "driver:db-outage", body: { purpose: "driver_onboarding" } }],
  ["/v1/verifications/verification-owned", { token: issued.token, subject: "driver:1" }],
  ["/v1/verifications", { method: "POST", token: issued.token, subject: "driver:1", body: { challenge_id: "not-accepted" } }]
]) {
  response = await worker.fetch(request(path, options), unavailableEnv);
  assert.equal(response.status, 503);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const payload = await response.json();
  assert.equal(payload.error, "service_unavailable");
  assert.equal(JSON.stringify(payload).includes("sensitive_database_connection_string"), false);
}

// Suspending a tenant immediately disables its previously issued key.
raw.prepare("UPDATE hero_trust_tenants SET status = 'suspended' WHERE tenant_id = ?").run("tenant-test");
response = await worker.fetch(request("/v1/challenges", {
  method: "POST", token: issued.token, subject: "driver:1",
  body: { purpose: "driver_onboarding" }
}), env);
assert.equal(response.status, 401);


raw.close();
console.log("HERO TRUST Worker API tests passed");

import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { webcrypto } from "node:crypto";
import { createLivenessChallenge, verifySignedInferenceEvidence } from "../server/hero-trust.mjs";
import { insertChallengeWithAudit, recordVerificationAtomically, hashChallengeId } from "../server/hero-trust-store.mjs";

const raw = new DatabaseSync(":memory:");
for (const migration of ["0001_hero_trust.sql", "0008_challenge_audit_atomicity.sql", "0009_atomic_verification_consumption.sql", "0010_private_media_sessions.sql", "0011_private_media_upload_context.sql", "0012_private_media_bundles.sql", "0013_persist_challenge_actions.sql", "0014_private_media_inference_handles.sql"]) {
  raw.exec(readFileSync(new URL("../migrations/" + migration, import.meta.url), "utf8"));
}

let batchTail = Promise.resolve();
const db = {
  prepare(sql) {
    let args = [];
    return {
      sql,
      bind(...values) { args = values; return this; },
      async run() {
        const result = raw.prepare(sql).run(...args);
        return { meta: { changes: Number(result.changes) } };
      },
      async first() { return raw.prepare(sql).get(...args) ?? null; },
      get args() { return args; }
    };
  },
  batch(statements) {
    const operation = batchTail.then(() => {
      raw.exec("BEGIN IMMEDIATE");
      try {
        const results = statements.map(statement => {
          const result = raw.prepare(statement.sql).run(...statement.args);
          return { meta: { changes: Number(result.changes) } };
        });
        raw.exec("COMMIT");
        return results;
      } catch (error) {
        raw.exec("ROLLBACK");
        throw error;
      }
    });
    batchTail = operation.catch(() => {});
    return operation;
  }
};

const now = Date.now();
const keyPair = await webcrypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
const publicKeyJwk = await webcrypto.subtle.exportKey("jwk", keyPair.publicKey);

async function setupEvidence(subjectId, challengeId, { livenessPassed = true, facePassed = true, issuedAt = now - 500, expiresAt = now + 30_000 } = {}) {
  const payload = {
    issuer: "test-inference", audience: "hero-trust-test", subject: subjectId,
    challengeId, issuedAt, expiresAt,
    liveness: { passed: livenessPassed, modelVersion: "live-test-v1" },
    faceMatch: { passed: facePassed, modelVersion: "face-test-v1" },
    provenance: {
      modelArtifactId: "artifact-test-v1",
      modelDigest: "sha256:" + "a".repeat(64),
      modelVersion: "model-test-v1",
      preprocessingVersion: "preprocess-v1",
      livenessMethodVersion: "liveness-method-v1",
      faceComparisonVersion: "face-method-v1",
      thresholdPolicyVersion: "threshold-v1",
      evaluationReportVersion: "evaluation-v1"
    },
  };
  const signedPayload = JSON.stringify(payload);
  const signature = Buffer.from(await webcrypto.subtle.sign(
    { name: "Ed25519" }, keyPair.privateKey, new TextEncoder().encode(signedPayload)
  )).toString("base64url");
  return verifySignedInferenceEvidence({
    signedPayload, signature, publicKeyJwk,
    expected: {
      issuer: payload.issuer, audience: payload.audience,
      subject: payload.subject, challengeId: payload.challengeId
    },
    now, cryptoApi: webcrypto
  });
}

async function newChallenge(subjectId, eventId) {
  const challenge = createLivenessChallenge({ now: now - 1000, ttlMs: 60_000, cryptoApi: webcrypto });
  await insertChallengeWithAudit(db, {
    challenge, tenantId: "tenant-a", subjectId, purpose: "driver_onboarding",
    eventId, now, cryptoApi: webcrypto
  });
  return challenge;
}

// Happy path: challenge consumption, verification and audit are all persisted.
const challenge = await newChallenge("driver-atomic", "audit-challenge-1");
const evidence = await setupEvidence("driver-atomic", challenge.id);
await assert.rejects(recordVerificationAtomically(db, {
  verificationId: "ver-before-delete", eventId: "evt-before-delete",
  tenantId: "tenant-atomic", subjectId: "driver-atomic",
  purpose: "driver_onboarding", bundleId: "missing-bundle", evidence, now
}));
assert.equal(raw.prepare("SELECT consumed_at FROM hero_trust_challenges WHERE challenge_hash = ?")
  .get(await hashChallengeId(challenge.id)).consumed_at, null);
const saved = await recordVerificationAtomically(db, {
  verificationId: "verification-atomic-1", eventId: "audit-verification-1",
  tenantId: "tenant-a", subjectId: "driver-atomic",
  purpose: "driver_onboarding", evidence, now
});
assert.equal(saved.status, "approved");
assert.equal(saved.auditEventId, "audit-verification-1");

const challengeRow = raw.prepare("SELECT consumed_at, consumption_event_id FROM hero_trust_challenges WHERE challenge_hash = ?")
  .get(saved.challengeHash);
assert.equal(challengeRow.consumed_at, now);
assert.equal(challengeRow.consumption_event_id, "audit-verification-1");

const verificationRow = raw.prepare("SELECT status, reason_code FROM hero_trust_verifications WHERE verification_id = ?")
  .get("verification-atomic-1");
assert.equal(verificationRow.status, "approved");
assert.equal(verificationRow.reason_code, "trusted_liveness_and_face_match_passed");

const auditRow = raw.prepare("SELECT event_type, verification_id, reason_code FROM hero_trust_audit WHERE event_id = ?")
  .get("audit-verification-1");
assert.equal(auditRow.event_type, "verification_recorded");
assert.equal(auditRow.verification_id, "verification-atomic-1");
assert.equal(auditRow.reason_code, verificationRow.reason_code);

// Retrying the exact same committed operation returns the original result.
const exactRetry = await recordVerificationAtomically(db, {
  verificationId: "verification-atomic-1", eventId: "audit-verification-1",
  tenantId: "tenant-a", subjectId: "driver-atomic",
  purpose: "driver_onboarding", evidence, now
});
assert.equal(exactRetry.verificationId, saved.verificationId);
assert.equal(exactRetry.status, saved.status);

// Reusing the idempotency identity with a different signed decision is rejected.
const conflictingEvidence = await setupEvidence("driver-atomic", challenge.id, { livenessPassed: false });
await assert.rejects(recordVerificationAtomically(db, {
  verificationId: "verification-atomic-1", eventId: "audit-verification-1",
  tenantId: "tenant-a", subjectId: "driver-atomic",
  purpose: "driver_onboarding", evidence: conflictingEvidence, now
}));

// Replay cannot create another verification or audit event.
await assert.rejects(recordVerificationAtomically(db, {
  verificationId: "verification-atomic-replay", eventId: "audit-verification-replay",
  tenantId: "tenant-a", subjectId: "driver-atomic",
  purpose: "driver_onboarding", evidence, now
}));
assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM hero_trust_verifications").get().n, 1);
assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM hero_trust_audit WHERE event_type = 'verification_recorded'").get().n, 1);

// Evidence must have been issued inside the challenge's validity window.
const staleWindowChallenge = await newChallenge("driver-stale-window", "audit-challenge-stale-window");
const staleWindowEvidence = await setupEvidence("driver-stale-window", staleWindowChallenge.id, {
  issuedAt: now - 2_000
});
await assert.rejects(recordVerificationAtomically(db, {
  verificationId: "verification-stale-window", eventId: "audit-stale-window",
  tenantId: "tenant-a", subjectId: "driver-stale-window",
  purpose: "driver_onboarding", evidence: staleWindowEvidence, now
}));
const staleWindowHash = await (await import("../server/hero-trust-store.mjs")).hashChallengeId(staleWindowChallenge.id, webcrypto);
assert.equal(raw.prepare("SELECT consumed_at FROM hero_trust_challenges WHERE challenge_hash = ?")
  .get(staleWindowHash).consumed_at, null);

// Two concurrent submissions for the same challenge can commit only one decision.
const concurrentChallenge = await newChallenge("driver-concurrent", "audit-challenge-concurrent");
const concurrentEvidence = await setupEvidence("driver-concurrent", concurrentChallenge.id);
const concurrentResults = await Promise.allSettled([
  recordVerificationAtomically(db, {
    verificationId: "verification-concurrent-1", eventId: "audit-concurrent-1",
    tenantId: "tenant-a", subjectId: "driver-concurrent",
    purpose: "driver_onboarding", evidence: concurrentEvidence, now
  }),
  recordVerificationAtomically(db, {
    verificationId: "verification-concurrent-2", eventId: "audit-concurrent-2",
    tenantId: "tenant-a", subjectId: "driver-concurrent",
    purpose: "driver_onboarding", evidence: concurrentEvidence, now
  })
]);
assert.equal(concurrentResults.filter(result => result.status === "fulfilled").length, 1);
assert.equal(concurrentResults.filter(result => result.status === "rejected").length, 1);
assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM hero_trust_verifications WHERE challenge_hash = ?")
  .get(await (await import("../server/hero-trust-store.mjs")).hashChallengeId(concurrentChallenge.id, webcrypto)).n, 1);

// An audit failure must roll back both the challenge consumption and verification insert.
const rollbackChallenge = await newChallenge("driver-rollback", "audit-challenge-2");
const rollbackEvidence = await setupEvidence("driver-rollback", rollbackChallenge.id);
raw.exec(`CREATE TRIGGER fail_verification_audit BEFORE INSERT ON hero_trust_audit
  WHEN NEW.event_type = 'verification_recorded'
  BEGIN SELECT RAISE(ABORT, 'audit unavailable'); END`);
const beforeVerifications = raw.prepare("SELECT COUNT(*) AS n FROM hero_trust_verifications").get().n;
const beforeAudits = raw.prepare("SELECT COUNT(*) AS n FROM hero_trust_audit").get().n;
await assert.rejects(recordVerificationAtomically(db, {
  verificationId: "verification-rollback", eventId: "audit-verification-rollback",
  tenantId: "tenant-a", subjectId: "driver-rollback",
  purpose: "driver_onboarding", evidence: rollbackEvidence, now
}));
raw.exec("DROP TRIGGER fail_verification_audit");
const rollbackHash = await (await import("../server/hero-trust-store.mjs")).hashChallengeId(rollbackChallenge.id, webcrypto);
const rollbackRow = raw.prepare("SELECT consumed_at, consumption_event_id FROM hero_trust_challenges WHERE challenge_hash = ?")
  .get(rollbackHash);
assert.equal(rollbackRow.consumed_at, null);
assert.equal(rollbackRow.consumption_event_id, null);
assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM hero_trust_verifications").get().n, beforeVerifications);
assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM hero_trust_audit").get().n, beforeAudits);

// Uncertain evidence persists as manual review, never as an automatic approval.
const reviewChallenge = await newChallenge("driver-review", "audit-challenge-3");
const reviewEvidence = await setupEvidence("driver-review", reviewChallenge.id, { livenessPassed: false });
const review = await recordVerificationAtomically(db, {
  verificationId: "verification-manual-review", eventId: "audit-manual-review",
  tenantId: "tenant-a", subjectId: "driver-review",
  purpose: "driver_onboarding", evidence: reviewEvidence, now
});
assert.equal(review.status, "manual_review");
assert.equal(review.reason, "liveness_not_confirmed");

raw.close();
console.log("Atomic verification tests passed.");

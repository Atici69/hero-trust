import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { webcrypto } from "node:crypto";
let failures = 0;
function check(name, ok) { if (!ok) failures++; console.log((ok ? "✓ " : "✗ ") + name); }
function summary() { console.log("\n" + failures + " failed"); return failures; }

import { consumeChallenge, insertAuditEvent, insertChallenge, insertVerification } from "../server/hero-trust-store.mjs";
import { createLivenessChallenge, verifySignedInferenceEvidence } from "../server/hero-trust.mjs";

const raw = new DatabaseSync(":memory:");
raw.exec(readFileSync(new URL("../migrations/0001_hero_trust.sql", import.meta.url), "utf8"));
raw.exec(readFileSync(new URL("../migrations/0013_persist_challenge_actions.sql", import.meta.url), "utf8"));
const db = {
  prepare(sql) {
    let args = [];
    return {
      bind(...values) { args = values; return this; },
      async run() {
        const result = raw.prepare(sql).run(...args);
        return { meta: { changes: Number(result.changes) } };
      },
      async first() { return raw.prepare(sql).get(...args) ?? null; }
    };
  }
};
const now = 1_800_000_000_000;
const challenge = createLivenessChallenge({ now: now - 1000, ttlMs: 60_000, cryptoApi: webcrypto });
let forgedChallengeRejected = false;
try {
  await insertChallenge(db, {
    challenge: { id: "caller-made-challenge-id-123456789", issuedAt: now - 1000, expiresAt: now + 60_000 },
    tenantId: "tenant-a", subjectId: "driver-1", now, cryptoApi: webcrypto
  });
} catch { forgedChallengeRejected = true; }
check("İstemcinin taklit ettiği challenge nesnesi D1'e kaydedilemez", forgedChallengeRejected);

const inserted = await insertChallenge(db, { challenge, tenantId: "tenant-a", subjectId: "driver-1", now, cryptoApi: webcrypto });
check("Challenge yalnızca hash olarak D1'e yazılır",
  raw.prepare("SELECT challenge_hash FROM hero_trust_challenges").get().challenge_hash === inserted.challengeHash &&
  inserted.challengeHash !== challenge.id);
const storedActions = JSON.parse(raw.prepare("SELECT actions_json FROM hero_trust_challenges WHERE challenge_hash = ?")
  .get(inserted.challengeHash).actions_json);
check("Sunucunun ürettiği iki liveness talimatı sırası korunur",
  JSON.stringify(storedActions) === JSON.stringify(challenge.actions));

const [first, second] = await Promise.all([
  consumeChallenge(db, { challengeId: challenge.id, tenantId: "tenant-a", subjectId: "driver-1", now: now + 100, cryptoApi: webcrypto }),
  consumeChallenge(db, { challengeId: challenge.id, tenantId: "tenant-a", subjectId: "driver-1", now: now + 101, cryptoApi: webcrypto })
]);
check("Eşzamanlı iki tüketim denemesinden yalnızca biri başarılı", [first, second].filter(x => x.consumed).length === 1);
const wrongTenant = await consumeChallenge(db, { challengeId: challenge.id, tenantId: "tenant-b", subjectId: "driver-1", now: now + 200, cryptoApi: webcrypto });
check("Tenant uyuşmazlığı challenge tüketemez", wrongTenant.consumed === false);

const scoped = createLivenessChallenge({ now: now - 1000, ttlMs: 60_000, cryptoApi: webcrypto });
await insertChallenge(db, { challenge: scoped, tenantId: "tenant-a", subjectId: "driver-2", now, cryptoApi: webcrypto });
const wrongSubject = await consumeChallenge(db, { challengeId: scoped.id, tenantId: "tenant-a", subjectId: "driver-1", now: now + 50, cryptoApi: webcrypto });
check("Subject uyuşmazlığı challenge tüketemez", wrongSubject.consumed === false);
const rightSubject = await consumeChallenge(db, { challengeId: scoped.id, tenantId: "tenant-a", subjectId: "driver-2", now: now + 60, cryptoApi: webcrypto });
check("Doğru tenant ve subject challenge'ı tüketebilir", rightSubject.consumed === true);

const purposeChallenge = createLivenessChallenge({ now: now - 1000, ttlMs: 60_000, cryptoApi: webcrypto });
await insertChallenge(db, { challenge: purposeChallenge, tenantId: "tenant-a", subjectId: "driver-5", purpose: "driver_onboarding", now, cryptoApi: webcrypto });
const wrongPurpose = await consumeChallenge(db, { challengeId: purposeChallenge.id, tenantId: "tenant-a", subjectId: "driver-5", purpose: "passenger_identity", now: now + 70, cryptoApi: webcrypto });
const rightPurpose = await consumeChallenge(db, { challengeId: purposeChallenge.id, tenantId: "tenant-a", subjectId: "driver-5", purpose: "driver_onboarding", now: now + 80, cryptoApi: webcrypto });
check("Purpose uyuşmazlığı challenge tüketimini engeller", !wrongPurpose.consumed && rightPurpose.consumed);

const expired = createLivenessChallenge({ now: now - 90_000, ttlMs: 15_000, cryptoApi: webcrypto });
let expiredRejected = false;
try { await insertChallenge(db, { challenge: expired, tenantId: "tenant-a", subjectId: "driver-1", now, cryptoApi: webcrypto }); }
catch { expiredRejected = true; }
check("Süresi dolmuş challenge kaydedilmez", expiredRejected);

const keyPair = await webcrypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
const publicKeyJwk = await webcrypto.subtle.exportKey("jwk", keyPair.publicKey);
const payload = {
  issuer: "inference-service", audience: "hero-taksi", subject: "driver-1",
  challengeId: challenge.id, issuedAt: now - 500, expiresAt: now + 30_000,
  liveness: { passed: true, modelVersion: "live-v1" },
  faceMatch: { passed: true, modelVersion: "face-v1" },
  provenance: {
    modelArtifactId: "artifact-test-v1",
    modelDigest: "sha256:" + "a".repeat(64),
    modelVersion: "model-test-v1",
    preprocessingVersion: "preprocess-v1",
    livenessMethodVersion: "liveness-method-v1",
    faceComparisonVersion: "face-method-v1",
    thresholdPolicyVersion: "threshold-v1",
    evaluationReportVersion: "evaluation-v1"
  }
};
const signedPayload = JSON.stringify(payload);
const signature = Buffer.from(await webcrypto.subtle.sign(
  { name: "Ed25519" }, keyPair.privateKey, new TextEncoder().encode(signedPayload)
)).toString("base64url");
const evidence = await verifySignedInferenceEvidence({
  signedPayload, signature, publicKeyJwk,
  expected: { issuer: payload.issuer, audience: payload.audience, subject: payload.subject, challengeId: payload.challengeId },
  now, cryptoApi: webcrypto
});
const verify = {
  verificationId: "verification-1", challengeHash: inserted.challengeHash,
  tenantId: "tenant-a", subjectId: "driver-1", evidence, now
};
let forgedWriteRejected = false;
try {
  await insertVerification(db, { ...verify, evidence: { ...evidence }, verificationId: "forged" });
} catch { forgedWriteRejected = true; }
check("İstemcinin taklit ettiği evidence nesnesi D1'e yazılamaz", forgedWriteRejected);

const unconsumed = createLivenessChallenge({ now: now - 1000, ttlMs: 60_000, cryptoApi: webcrypto });
const unconsumedRecord = await insertChallenge(db, { challenge: unconsumed, tenantId: "tenant-a", subjectId: "driver-3", now, cryptoApi: webcrypto });
const unconsumedPayload = {
  issuer: "inference-service", audience: "hero-taksi", subject: "driver-3",
  challengeId: unconsumed.id, issuedAt: now - 500, expiresAt: now + 30_000,
  liveness: { passed: true, modelVersion: "live-v1" },
  faceMatch: { passed: true, modelVersion: "face-v1" },
  provenance: {
    modelArtifactId: "artifact-test-v1",
    modelDigest: "sha256:" + "a".repeat(64),
    modelVersion: "model-test-v1",
    preprocessingVersion: "preprocess-v1",
    livenessMethodVersion: "liveness-method-v1",
    faceComparisonVersion: "face-method-v1",
    thresholdPolicyVersion: "threshold-v1",
    evaluationReportVersion: "evaluation-v1"
  }
};
const unconsumedSigned = JSON.stringify(unconsumedPayload);
const unconsumedSignature = Buffer.from(await webcrypto.subtle.sign(
  { name: "Ed25519" }, keyPair.privateKey, new TextEncoder().encode(unconsumedSigned)
)).toString("base64url");
const unconsumedEvidence = await verifySignedInferenceEvidence({
  signedPayload: unconsumedSigned, signature: unconsumedSignature, publicKeyJwk,
  expected: { issuer: unconsumedPayload.issuer, audience: unconsumedPayload.audience,
    subject: unconsumedPayload.subject, challengeId: unconsumedPayload.challengeId },
  now, cryptoApi: webcrypto
});
let unconsumedWriteRejected = false;
try { await insertVerification(db, { ...verify, verificationId: "verification-unconsumed", challengeHash: unconsumedRecord.challengeHash, subjectId: "driver-3", evidence: unconsumedEvidence }); }
catch { unconsumedWriteRejected = true; }
check("Tüketilmemiş challenge için inference kaydı oluşturulamaz", unconsumedWriteRejected);

const saved = await insertVerification(db, verify);
check("D1 kararını imzalı kanıttan kendisi üretir", saved.status === "approved" && saved.reason === "trusted_liveness_and_face_match_passed");

const reviewChallenge = createLivenessChallenge({ now: now - 1000, ttlMs: 60_000, cryptoApi: webcrypto });
const reviewRecord = await insertChallenge(db, { challenge: reviewChallenge, tenantId: "tenant-a", subjectId: "driver-4", now, cryptoApi: webcrypto });
const reviewConsumed = await consumeChallenge(db, { challengeId: reviewChallenge.id, tenantId: "tenant-a", subjectId: "driver-4", now: now + 10, cryptoApi: webcrypto });
const reviewPayload = {
  issuer: "inference-service", audience: "hero-taksi", subject: "driver-4",
  challengeId: reviewChallenge.id, issuedAt: now - 500, expiresAt: now + 30_000,
  liveness: { passed: false, modelVersion: "live-v1" },
  faceMatch: { passed: true, modelVersion: "face-v1" },
  provenance: {
    modelArtifactId: "artifact-test-v1",
    modelDigest: "sha256:" + "a".repeat(64),
    modelVersion: "model-test-v1",
    preprocessingVersion: "preprocess-v1",
    livenessMethodVersion: "liveness-method-v1",
    faceComparisonVersion: "face-method-v1",
    thresholdPolicyVersion: "threshold-v1",
    evaluationReportVersion: "evaluation-v1"
  }
};
const reviewSigned = JSON.stringify(reviewPayload);
const reviewSignature = Buffer.from(await webcrypto.subtle.sign(
  { name: "Ed25519" }, keyPair.privateKey, new TextEncoder().encode(reviewSigned)
)).toString("base64url");
const reviewEvidence = await verifySignedInferenceEvidence({
  signedPayload: reviewSigned, signature: reviewSignature, publicKeyJwk,
  expected: { issuer: reviewPayload.issuer, audience: reviewPayload.audience,
    subject: reviewPayload.subject, challengeId: reviewPayload.challengeId },
  now, cryptoApi: webcrypto
});
const reviewSaved = await insertVerification(db, {
  verificationId: "verification-review", challengeHash: reviewRecord.challengeHash,
  tenantId: "tenant-a", subjectId: "driver-4", evidence: reviewEvidence, now
});
check("Liveness başarısızsa D1 otomatik onay yerine manuel inceleme yazar",
  reviewConsumed.consumed && reviewSaved.status === "manual_review" && reviewSaved.reason === "liveness_not_confirmed");
let replayInsertRejected = false;
try { await insertVerification(db, { ...verify, verificationId: "verification-2" }); }
catch { replayInsertRejected = true; }
check("Aynı challenge için ikinci doğrulama kaydı UNIQUE kısıtıyla engellenir", replayInsertRejected);

let invalidStatusRejected = false;
try { await insertVerification(db, { ...verify, verificationId: "verification-3", challengeHash: "other-hash" }); }
catch { invalidStatusRejected = true; }
check("Challenge hash uyuşmazlığı doğrulama kaydını engeller", invalidStatusRejected);

await insertAuditEvent(db, {
  eventId: "audit-1", tenantId: "tenant-a", subjectId: "driver-1",
  verificationId: "verification-1", eventType: "verification_recorded",
  reasonCode: "liveness_not_confirmed", now
});
const audit = raw.prepare("SELECT * FROM hero_trust_audit WHERE event_id = ?").get("audit-1");
let crossTenantAuditRejected = false;
try {
  await insertAuditEvent(db, {
    eventId: "audit-cross-tenant", tenantId: "tenant-b", subjectId: "driver-1",
    verificationId: "verification-1", eventType: "verification_recorded",
    reasonCode: "test_reason", now
  });
} catch { crossTenantAuditRejected = true; }
check("Audit başka tenant'ın doğrulama kaydına bağlanamaz", crossTenantAuditRejected);

check("Audit kaydı yalnızca olay ve karar metadata'sı tutar",
  audit?.event_type === "verification_recorded" && !("image" in (audit || {})) && !("identity_number" in (audit || {})));

let freeformAuditRejected = false;
try {
  await insertAuditEvent(db, {
    eventId: "audit-2", tenantId: "tenant-a", subjectId: "driver-1",
    eventType: "free text containing personal data", reasonCode: "reason", now
  });
} catch { freeformAuditRejected = true; }
check("Audit alanları serbest metin/kişisel veri kabul etmez", freeformAuditRejected);

raw.close();
process.exit(summary() ? 1 : 0);

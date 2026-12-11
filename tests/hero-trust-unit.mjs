import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import {
  createLivenessChallenge,
  evaluateEvidence,
  isChallengeFresh,
  isValidTckn,
  normalizeTckn,
  verifySignedInferenceEvidence
} from "../server/hero-trust.mjs";

const fixedCrypto = {
  getRandomValues(bytes) {
    for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 13 + 7) % 256;
    return bytes;
  }
};

const challenge = createLivenessChallenge({ now: 1_000_000, cryptoApi: fixedCrypto });
assert.equal(challenge.actions.length, 2);
assert.notEqual(challenge.actions[0], challenge.actions[1]);
assert.equal(isChallengeFresh(challenge, 1_000_001), true);
assert.equal(isChallengeFresh(challenge, challenge.expiresAt), false);
assert.equal(isChallengeFresh(challenge, challenge.issuedAt - 1), false);

assert.equal(normalizeTckn(" 123-456 "), "123456");
assert.equal(isValidTckn("10000000146"), true);
assert.equal(isValidTckn("10000000147"), false);
assert.equal(isValidTckn("00000000000"), false);

// Caller-created flags must never be sufficient to approve.
assert.deepEqual(evaluateEvidence({
  verifiedBy: "trusted-inference",
  signatureVerified: true,
  liveness: { passed: true, modelVersion: "live-1" },
  faceMatch: { passed: true, modelVersion: "face-1" },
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
}), { status: "pending_review", reason: "trusted_evidence_missing" });

const keyPair = await webcrypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
const publicKeyJwk = await webcrypto.subtle.exportKey("jwk", keyPair.publicKey);
const now = 2_000_000;
const expected = {
  issuer: "hero-trust-inference",
  audience: "hero-taksi",
  subject: "driver:42",
  challengeId: "challenge-unique-12345678901234567890"
};
const payload = {
  ...expected,
  issuedAt: now - 1_000,
  expiresAt: now + 30_000,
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
    },
};
const signedPayload = JSON.stringify(payload);
const signature = Buffer.from(await webcrypto.subtle.sign(
  { name: "Ed25519" }, keyPair.privateKey, new TextEncoder().encode(signedPayload)
)).toString("base64url");

const evidence = await verifySignedInferenceEvidence({
  signedPayload, signature, publicKeyJwk, expected, now, cryptoApi: webcrypto
});
assert.equal(evaluateEvidence(evidence).status, "approved");
assert.equal(evaluateEvidence(evidence).modelVersions.liveness, "live-v1");
assert.equal(evaluateEvidence(evidence).modelVersions.provenance.modelDigest, "sha256:" + "a".repeat(64));
const missingProvenancePayload = { ...payload };
delete missingProvenancePayload.provenance;
const missingProvenanceText = JSON.stringify(missingProvenancePayload);
const missingProvenanceSignature = Buffer.from(await webcrypto.subtle.sign(
  { name: "Ed25519" }, keyPair.privateKey, new TextEncoder().encode(missingProvenanceText)
)).toString("base64url");
const missingProvenance = await verifySignedInferenceEvidence({
  signedPayload: missingProvenanceText, signature: missingProvenanceSignature,
  publicKeyJwk, expected, now, cryptoApi: webcrypto
});
assert.deepEqual(missingProvenance, { status: "pending_review", reason: "incomplete_evidence" });

const wrongAccount = await verifySignedInferenceEvidence({
  signedPayload, signature, publicKeyJwk,
  expected: { ...expected, subject: "driver:99" }, now, cryptoApi: webcrypto
});
assert.deepEqual(wrongAccount, { status: "pending_review", reason: "evidence_binding_mismatch" });

const tampered = await verifySignedInferenceEvidence({
  signedPayload: signedPayload.replace("live-v1", "live-v2"),
  signature, publicKeyJwk, expected, now, cryptoApi: webcrypto
});
assert.deepEqual(tampered, { status: "pending_review", reason: "signature_invalid" });

const expired = await verifySignedInferenceEvidence({
  signedPayload, signature, publicKeyJwk, expected, now: payload.expiresAt, cryptoApi: webcrypto
});
assert.deepEqual(expired, { status: "pending_review", reason: "evidence_expired_or_invalid_time" });

console.log("HERO TRUST unit tests passed");

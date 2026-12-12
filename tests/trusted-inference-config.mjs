import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { verifyTrustedInferenceEvidence } from "../server/hero-trust.mjs";

const now = Date.now();
const subject = "driver-key-rotation";
const challengeId = "challenge-key-rotation-0123456789abcdef";
const keyA = await webcrypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
const keyB = await webcrypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
const publicA = await webcrypto.subtle.exportKey("jwk", keyA.publicKey);
const publicB = await webcrypto.subtle.exportKey("jwk", keyB.publicKey);
const privateA = await webcrypto.subtle.exportKey("jwk", keyA.privateKey);

async function signedEvidence(keyPair, {
  issuer = "trusted-inference", audience = "hero-trust",
  subject: claimSubject = subject, tenantId = "tenant-a",
  purpose = "driver_onboarding"
} = {}) {
  const payload = {
    issuer, audience, subject: claimSubject, challengeId,
    tenantId, purpose,
    issuedAt: now - 500, expiresAt: now + 30_000,
    liveness: { passed: true, modelVersion: "live-v2" },
    faceMatch: { passed: true, modelVersion: "face-v3" },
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
  return { signedPayload, signature };
}

const config = entries => ({ INFERENCE_TRUSTED_KEYS: JSON.stringify(entries) });
const keyEntry = (kid, publicKeyJwk, overrides = {}) => ({
  kid, issuer: "trusted-inference", audience: "hero-trust",
  notBefore: now - 60_000, notAfter: now + 60_000,
  publicKeyJwk, ...overrides
});
const expected = { subject, challengeId, tenantId: "tenant-a", purpose: "driver_onboarding" };

const payloadA = await signedEvidence(keyA);
const entryA = keyEntry("inference-key-a", publicA);
const valid = await verifyTrustedInferenceEvidence({
  ...payloadA, keyId: "inference-key-a", expected, env: config([entryA]), now, cryptoApi: webcrypto
});
assert.equal(valid.issuer, "trusted-inference");
assert.equal(valid.subject, subject);

const payloadB = await signedEvidence(keyB);
const entryB = keyEntry("inference-key-b", publicB);
const rotated = await verifyTrustedInferenceEvidence({
  ...payloadB, keyId: "inference-key-b", expected,
  env: config([entryA, entryB]), now, cryptoApi: webcrypto
});
assert.equal(rotated.subject, subject);

// During an approved overlap, both old and new public keys are accepted.
const overlapOld = await verifyTrustedInferenceEvidence({
  ...payloadA, keyId: "inference-key-a", expected,
  env: config([entryA, entryB]), now, cryptoApi: webcrypto
});
assert.equal(overlapOld.subject, subject);

// Unknown, not-yet-active and expired keys fail closed.
for (const [keyId, entries] of [
  ["missing-key", [entryA]],
  ["inference-key-a", [keyEntry("inference-key-a", publicA, { notBefore: now + 1 })]],
  ["inference-key-a", [keyEntry("inference-key-a", publicA, { notAfter: now })]]
]) {
  const result = await verifyTrustedInferenceEvidence({
    ...payloadA, keyId, expected, env: config(entries), now, cryptoApi: webcrypto
  });
  assert.equal(result.status, "pending_review");
}

// Issuer, audience and authenticated subject binding are enforced by the signature verifier.
for (const options of [
  { issuer: "untrusted-inference" },
  { audience: "other-service" },
  { subject: "driver-someone-else" },
  { tenantId: "tenant-someone-else" },
  { purpose: "passenger_identity" }
]) {
  const altered = await signedEvidence(keyA, options);
  const result = await verifyTrustedInferenceEvidence({
    ...altered, keyId: "inference-key-a", expected, env: config([entryA]), now, cryptoApi: webcrypto
  });
  assert.equal(result.status, "pending_review");
}

// Malformed registries, duplicate IDs, private key material and extra entry fields are rejected.
const invalidConfigs = [
  "not-json",
  JSON.stringify({ kid: "inference-key-a" }),
  JSON.stringify([entryA, entryA]),
  JSON.stringify([keyEntry("inference-key-a", { ...publicA, d: privateA.d })]),
  JSON.stringify([{ ...entryA, enabled: true }]),
  JSON.stringify(Array.from({ length: 9 }, (_, i) => keyEntry("key-" + i, publicA)))
];
for (const raw of invalidConfigs) {
  const result = await verifyTrustedInferenceEvidence({
    ...payloadA, keyId: "inference-key-a", expected,
    env: { INFERENCE_TRUSTED_KEYS: raw }, now, cryptoApi: webcrypto
  });
  assert.equal(result.status, "pending_review");
  assert.equal(result.reason, "trusted_key_config_invalid");
}

const invalidKeyId = await verifyTrustedInferenceEvidence({
  ...payloadA, keyId: "../key", expected, env: config([entryA]), now, cryptoApi: webcrypto
});
assert.equal(invalidKeyId.reason, "trusted_key_config_invalid");

console.log("Trusted inference key registry tests passed.");

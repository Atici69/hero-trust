/**
 * HERO TRUST — shared verification policy primitives.
 *
 * Signed inference evidence is verified here, not trusted from client fields.
 * No live biometric model is bundled in this repository.
 */
export const HERO_TRUST_VERSION = "0.2.0";

const CHALLENGES = Object.freeze(["turn_left", "turn_right", "look_up", "look_down", "blink"]);
const verifiedEvidence = new WeakSet();
const generatedChallenges = new WeakSet();
const encoder = new TextEncoder();

function bytesToBase64Url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlToBytes(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value)) return null;
  try {
    const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
    const binary = atob(base64 + "=".repeat((4 - base64.length % 4) % 4));
    return Uint8Array.from(binary, char => char.charCodeAt(0));
  } catch {
    return null;
  }
}

export function createLivenessChallenge({ now = Date.now(), ttlMs = 90_000, cryptoApi = globalThis.crypto } = {}) {
  if (!cryptoApi || typeof cryptoApi.getRandomValues !== "function") throw new Error("Secure random generator unavailable");
  if (!Number.isFinite(now) || !Number.isFinite(ttlMs) || ttlMs < 15_000 || ttlMs > 180_000) {
    throw new TypeError("Invalid challenge timing");
  }
  const random = new Uint8Array(32);
  cryptoApi.getRandomValues(random);
  const actionBytes = new Uint8Array(2);
  cryptoApi.getRandomValues(actionBytes);
  const first = actionBytes[0] % CHALLENGES.length;
  let second = actionBytes[1] % CHALLENGES.length;
  if (second === first) second = (second + 1) % CHALLENGES.length;
  const challenge = Object.freeze({
    id: bytesToBase64Url(random),
    actions: Object.freeze([CHALLENGES[first], CHALLENGES[second]]),
    issuedAt: now,
    expiresAt: now + ttlMs,
    version: HERO_TRUST_VERSION
  });
  generatedChallenges.add(challenge);
  return challenge;
}

export function isGeneratedLivenessChallenge(challenge) {
  return !!challenge && generatedChallenges.has(challenge);
}

export function isChallengeFresh(challenge, now = Date.now()) {
  return !!challenge && typeof challenge.id === "string" && challenge.id.length >= 32 &&
    Number.isFinite(challenge.issuedAt) && Number.isFinite(challenge.expiresAt) &&
    Number.isFinite(now) && challenge.issuedAt <= now && challenge.expiresAt > now &&
    challenge.expiresAt - challenge.issuedAt <= 180_000;
}

export function normalizeTckn(value) {
  return String(value == null ? "" : value).replace(/\D/g, "");
}

/** Turkish ID-number checksum validation only; this is NOT identity verification. */
export function isValidTckn(value) {
  const d = normalizeTckn(value);
  if (!/^([1-9])\d{10}$/.test(d)) return false;
  const n = d.split("").map(Number);
  const odd = n[0] + n[2] + n[4] + n[6] + n[8];
  const even = n[1] + n[3] + n[5] + n[7];
  const tenth = ((odd * 7 - even) % 10 + 10) % 10;
  const eleventh = n.slice(0, 10).reduce((sum, x) => sum + x, 0) % 10;
  return n[9] === tenth && n[10] === eleventh;
}

/**
 * Verify an Ed25519-signed inference payload. signedPayload is the exact UTF-8
 * JSON string signed by the inference service; do not parse and re-serialize it.
 * expected must be populated from authenticated server-side request state.
 */
export async function verifySignedInferenceEvidence({
  signedPayload, signature, publicKeyJwk, expected, now = Date.now(),
  cryptoApi = globalThis.crypto, clockSkewMs = 10_000
} = {}) {
  const pending = reason => Object.freeze({ status: "pending_review", reason });
  if (typeof signedPayload !== "string" || signedPayload.length < 2 || signedPayload.length > 16_384 ||
      !expected || !cryptoApi?.subtle || !publicKeyJwk) return pending("invalid_evidence_envelope");

  const signatureBytes = base64UrlToBytes(signature);
  if (!signatureBytes || signatureBytes.length !== 64) return pending("invalid_signature_format");

  let payload;
  let key;
  try {
    payload = JSON.parse(signedPayload);
    key = await cryptoApi.subtle.importKey("jwk", publicKeyJwk, { name: "Ed25519" }, false, ["verify"]);
    const valid = await cryptoApi.subtle.verify(
      { name: "Ed25519" }, key, signatureBytes, encoder.encode(signedPayload)
    );
    if (!valid) return pending("signature_invalid");
  } catch {
    return pending("signature_verification_failed");
  }

  const required = ["issuer", "audience", "subject", "challengeId"];
  if (expected.tenantId !== undefined) required.push("tenantId");
  if (expected.purpose !== undefined) required.push("purpose");
  if (required.some(field => typeof payload?.[field] !== "string" || !payload[field])) {
    return pending("evidence_claims_missing");
  }
  if (payload.issuer !== expected.issuer || payload.audience !== expected.audience ||
      payload.subject !== expected.subject || payload.challengeId !== expected.challengeId ||
      (expected.tenantId !== undefined && payload.tenantId !== expected.tenantId) ||
      (expected.purpose !== undefined && payload.purpose !== expected.purpose)) {
    return pending("evidence_binding_mismatch");
  }
  if (!Number.isFinite(now) || !Number.isFinite(payload.issuedAt) || !Number.isFinite(payload.expiresAt) ||
      payload.issuedAt > now + clockSkewMs || payload.expiresAt <= now ||
      payload.expiresAt <= payload.issuedAt || payload.expiresAt - payload.issuedAt > 120_000) {
    return pending("evidence_expired_or_invalid_time");
  }
  const live = payload.liveness;
  const face = payload.faceMatch;
  const provenance = payload.provenance;
  const digestPattern = /^sha256:[a-f0-9]{64}$/;
  const provenanceFields = [
    provenance?.modelArtifactId, provenance?.modelDigest, provenance?.modelVersion,
    provenance?.preprocessingVersion, provenance?.livenessMethodVersion,
    provenance?.faceComparisonVersion, provenance?.thresholdPolicyVersion,
    provenance?.evaluationReportVersion
  ];
  if (!live || !face || typeof live.passed !== "boolean" || typeof face.passed !== "boolean" ||
      typeof live.modelVersion !== "string" || !live.modelVersion || live.modelVersion.length > 128 ||
      typeof face.modelVersion !== "string" || !face.modelVersion || face.modelVersion.length > 128 ||
      !provenance || typeof provenance !== "object" || Array.isArray(provenance) ||
      Object.keys(provenance).sort().join(",") !== [
        "evaluationReportVersion", "faceComparisonVersion", "livenessMethodVersion",
        "modelArtifactId", "modelDigest", "modelVersion", "preprocessingVersion",
        "thresholdPolicyVersion"
      ].sort().join(",") ||
      provenanceFields.some(value => typeof value !== "string" || !value.trim() || value.length > 160) ||
      !digestPattern.test(provenance.modelDigest)) {
    return pending("incomplete_evidence");
  }

  const evidence = Object.freeze({
    issuer: payload.issuer,
    ...(expected.tenantId !== undefined ? { tenantId: payload.tenantId } : {}),
    ...(expected.purpose !== undefined ? { purpose: payload.purpose } : {}),
    subject: payload.subject,
    challengeId: payload.challengeId,
    issuedAt: payload.issuedAt,
    expiresAt: payload.expiresAt,
    liveness: Object.freeze({ passed: live.passed, modelVersion: live.modelVersion }),
    faceMatch: Object.freeze({ passed: face.passed, modelVersion: face.modelVersion }),
    provenance: Object.freeze({
      modelArtifactId: provenance.modelArtifactId,
      modelDigest: provenance.modelDigest,
      modelVersion: provenance.modelVersion,
      preprocessingVersion: provenance.preprocessingVersion,
      livenessMethodVersion: provenance.livenessMethodVersion,
      faceComparisonVersion: provenance.faceComparisonVersion,
      thresholdPolicyVersion: provenance.thresholdPolicyVersion,
      evaluationReportVersion: provenance.evaluationReportVersion
    })
  });
  verifiedEvidence.add(evidence);
  return evidence;
}

/**
 * Verify evidence against a server-configured, rotating set of trusted Ed25519
 * public keys. keyId must come from the authenticated private inference
 * transport, never from an end-user capture client.
 *
 * INFERENCE_TRUSTED_KEYS is a JSON array of:
 * { kid, issuer, audience, notBefore, notAfter, publicKeyJwk }.
 */
export async function verifyTrustedInferenceEvidence({
  signedPayload, signature, keyId, expected, env,
  now = Date.now(), cryptoApi = globalThis.crypto
} = {}) {
  const pending = reason => Object.freeze({ status: "pending_review", reason });
  if (typeof keyId !== "string" || !/^[A-Za-z0-9._-]{1,64}$/.test(keyId) ||
      typeof env?.INFERENCE_TRUSTED_KEYS !== "string" ||
      env.INFERENCE_TRUSTED_KEYS.length < 2 || env.INFERENCE_TRUSTED_KEYS.length > 16_384 ||
      !Number.isFinite(now)) return pending("trusted_key_config_invalid");

  let entries;
  try {
    entries = JSON.parse(env.INFERENCE_TRUSTED_KEYS);
  } catch {
    return pending("trusted_key_config_invalid");
  }
  if (!Array.isArray(entries) || entries.length < 1 || entries.length > 8) {
    return pending("trusted_key_config_invalid");
  }

  const seen = new Set();
  for (const entry of entries) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry) ||
        Object.keys(entry).sort().join(",") !== "audience,kid,notAfter,notBefore,issuer,publicKeyJwk".split(",").sort().join(",") ||
        typeof entry.kid !== "string" || !/^[A-Za-z0-9._-]{1,64}$/.test(entry.kid) ||
        seen.has(entry.kid) || typeof entry.issuer !== "string" || !entry.issuer.trim() || entry.issuer.length > 200 ||
        typeof entry.audience !== "string" || !entry.audience.trim() || entry.audience.length > 200 ||
        !Number.isSafeInteger(entry.notBefore) || !Number.isSafeInteger(entry.notAfter) ||
        entry.notAfter <= entry.notBefore || !entry.publicKeyJwk || typeof entry.publicKeyJwk !== "object" ||
        entry.publicKeyJwk.kty !== "OKP" || entry.publicKeyJwk.crv !== "Ed25519" ||
        typeof entry.publicKeyJwk.x !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(entry.publicKeyJwk.x) ||
        Object.hasOwn(entry.publicKeyJwk, "d")) {
      return pending("trusted_key_config_invalid");
    }
    seen.add(entry.kid);
  }

  const entry = entries.find(item => item.kid === keyId);
  if (!entry) return pending("trusted_key_unknown");
  if (entry.notBefore > now || entry.notAfter <= now) return pending("trusted_key_inactive");

  return verifySignedInferenceEvidence({
    signedPayload, signature, publicKeyJwk: entry.publicKeyJwk,
    expected: {
      issuer: entry.issuer,
      audience: entry.audience,
      tenantId: expected?.tenantId,
      purpose: expected?.purpose,
      subject: expected?.subject,
      challengeId: expected?.challengeId
    },
    now, cryptoApi
  });
}

/** Persistence boundary helper: only verifier-created evidence objects pass. */
export function isVerifiedInferenceEvidence(evidence) {
  return !!evidence && verifiedEvidence.has(evidence);
}

/** Only objects returned by verifySignedInferenceEvidence can be evaluated. */
export function evaluateEvidence(evidence) {
  if (!evidence || !verifiedEvidence.has(evidence)) {
    return Object.freeze({ status: "pending_review", reason: "trusted_evidence_missing" });
  }
  if (evidence.liveness.passed !== true) {
    return Object.freeze({ status: "manual_review", reason: "liveness_not_confirmed" });
  }
  if (evidence.faceMatch.passed !== true) {
    return Object.freeze({ status: "manual_review", reason: "face_match_not_confirmed" });
  }
  return Object.freeze({
    status: "approved",
    reason: "trusted_liveness_and_face_match_passed",
    modelVersions: Object.freeze({
      liveness: evidence.liveness.modelVersion,
      faceMatch: evidence.faceMatch.modelVersion,
      provenance: evidence.provenance
    })
  });
}

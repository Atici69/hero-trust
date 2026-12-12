/**
 * HERO TRUST D1 persistence primitives.
 * Store only opaque challenge hashes and verification metadata; never biometric media.
 * The caller must derive tenantId/subjectId from authenticated server-side context.
 */
import { evaluateEvidence, isGeneratedLivenessChallenge, isVerifiedInferenceEvidence } from "./hero-trust.mjs";

const encoder = new TextEncoder();
const ALLOWED_CHALLENGE_ACTIONS = new Set(["turn_left", "turn_right", "look_up", "look_down", "blink"]);

function serializeChallengeActions(challenge) {
  const actions = challenge?.actions;
  if (!Array.isArray(actions) || actions.length !== 2 ||
      actions.some(action => !ALLOWED_CHALLENGE_ACTIONS.has(action)) ||
      actions[0] === actions[1]) {
    throw new TypeError("Invalid server-generated challenge actions");
  }
  return JSON.stringify(actions);
}

function requiredText(value, name, max = 200) {
  if (typeof value !== "string" || !value.trim() || value.length > max) {
    throw new TypeError("Invalid " + name);
  }
  return value.trim();
}

function requiredCode(value, name, max = 100) {
  const text = requiredText(value, name, max);
  if (!/^[A-Za-z0-9][A-Za-z0-9:_-]*$/.test(text)) {
    throw new TypeError("Invalid " + name + " format");
  }
  return text;
}

export async function hashChallengeId(challengeId, cryptoApi = globalThis.crypto) {
  const id = requiredText(challengeId, "challengeId", 256);
  if (!cryptoApi?.subtle) throw new Error("SHA-256 unavailable");
  const digest = await cryptoApi.subtle.digest("SHA-256", encoder.encode(id));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

export async function insertChallenge(db, {
  challenge, tenantId, subjectId, purpose = "identity", now = Date.now(), cryptoApi = globalThis.crypto
} = {}) {
  if (!isGeneratedLivenessChallenge(challenge)) {
    throw new Error("Only server-generated liveness challenges can be persisted");
  }
  if (!Number.isFinite(now) || !Number.isFinite(challenge.issuedAt) || !Number.isFinite(challenge.expiresAt) ||
      challenge.issuedAt > now || challenge.expiresAt <= now ||
      challenge.expiresAt - challenge.issuedAt > 180_000) throw new TypeError("Invalid or expired challenge");
  const tenant = requiredCode(tenantId, "tenantId", 128);
  const subject = requiredCode(subjectId, "subjectId", 128);
  const purposeValue = requiredCode(purpose, "purpose", 80);
  const challengeHash = await hashChallengeId(challenge.id, cryptoApi);
  const actionsJson = serializeChallengeActions(challenge);
  await db.prepare(`INSERT INTO hero_trust_challenges
    (challenge_hash, tenant_id, subject_id, purpose, issued_at, expires_at, consumed_at, created_at, actions_json)
    VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?)`)
    .bind(challengeHash, tenant, subject, purposeValue, challenge.issuedAt, challenge.expiresAt, now, actionsJson).run();
  return Object.freeze({ challengeHash, tenantId: tenant, subjectId: subject, expiresAt: challenge.expiresAt });
}

/**
 * Atomic compare-and-set: exactly one concurrent request can consume a challenge.
 * A consumed challenge remains consumed if later persistence fails (fail closed).
 */
/**
 * Persist a newly issued challenge and its audit event in one D1 batch.
 * D1 executes batch statements transactionally: if either statement fails,
 * neither row is committed. The migration marker ties the audit row to this
 * exact challenge insert without storing the challenge secret.
 */
export async function insertChallengeWithAudit(db, {
  challenge, tenantId, subjectId, purpose = "identity", eventId,
  now = Date.now(), cryptoApi = globalThis.crypto
} = {}) {
  if (!isGeneratedLivenessChallenge(challenge)) {
    throw new Error("Only server-generated liveness challenges can be persisted");
  }
  if (!Number.isFinite(now) || !Number.isFinite(challenge.issuedAt) ||
      !Number.isFinite(challenge.expiresAt) || challenge.issuedAt > now ||
      challenge.expiresAt <= now || challenge.expiresAt - challenge.issuedAt > 180_000) {
    throw new TypeError("Invalid or expired challenge");
  }
  const tenant = requiredCode(tenantId, "tenantId", 128);
  const subject = requiredCode(subjectId, "subjectId", 128);
  const purposeValue = requiredCode(purpose, "purpose", 80);
  const auditId = requiredCode(eventId, "eventId", 128);
  const challengeHash = await hashChallengeId(challenge.id, cryptoApi);
  const actionsJson = serializeChallengeActions(challenge);
  const results = await db.batch([
    db.prepare(`INSERT INTO hero_trust_challenges
      (challenge_hash, tenant_id, subject_id, purpose, issued_at, expires_at, consumed_at, created_at, audit_event_id, actions_json)
      VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`)
      .bind(challengeHash, tenant, subject, purposeValue, challenge.issuedAt, challenge.expiresAt, now, auditId, actionsJson),
    db.prepare(`INSERT INTO hero_trust_audit
      (event_id, tenant_id, subject_id, verification_id, event_type, reason_code, created_at)
      VALUES (?, ?, ?, NULL, 'challenge_created', 'challenge_issued', ?)`)
      .bind(auditId, tenant, subject, now)
  ]);
  if (Number(results?.[0]?.meta?.changes ?? 0) !== 1 ||
      Number(results?.[1]?.meta?.changes ?? 0) !== 1) {
    throw new Error("Challenge and audit persistence was incomplete");
  }
  return Object.freeze({ challengeHash, tenantId: tenant, subjectId: subject, expiresAt: challenge.expiresAt });
}

export async function consumeChallenge(db, {
  challengeId, tenantId, subjectId, purpose = "identity", now = Date.now(), cryptoApi = globalThis.crypto
} = {}) {
  if (!Number.isFinite(now)) throw new TypeError("Invalid clock");
  const challengeHash = await hashChallengeId(challengeId, cryptoApi);
  const result = await db.prepare(`UPDATE hero_trust_challenges
    SET consumed_at = ?
    WHERE challenge_hash = ? AND tenant_id = ? AND subject_id = ? AND purpose = ?
      AND consumed_at IS NULL AND issued_at <= ? AND expires_at > ?`)
    .bind(now, challengeHash, requiredCode(tenantId, "tenantId", 128),
      requiredCode(subjectId, "subjectId", 128), requiredCode(purpose, "purpose", 80), now, now).run();
  const changes = Number(result?.meta?.changes ?? result?.changes ?? 0);
  return Object.freeze({ consumed: changes === 1, challengeHash });
}

export async function insertVerification(db, {
  verificationId, challengeHash, tenantId, subjectId, purpose = "identity", evidence, now = Date.now()
} = {}) {
  if (!isVerifiedInferenceEvidence(evidence)) {
    throw new Error("Only verifier-created signed evidence can be persisted");
  }
  const tenant = requiredCode(tenantId, "tenantId", 128);
  const subject = requiredCode(subjectId, "subjectId", 128);
  const expectedHash = await hashChallengeId(evidence.challengeId);
  const suppliedHash = requiredText(challengeHash, "challengeHash", 128);
  if (expectedHash !== suppliedHash || evidence.subject !== subject) {
    throw new Error("Evidence does not match the persisted challenge or subject");
  }
  const consumed = await db.prepare(`SELECT challenge_hash FROM hero_trust_challenges
    WHERE challenge_hash = ? AND tenant_id = ? AND subject_id = ? AND purpose = ? AND consumed_at IS NOT NULL`)
    .bind(suppliedHash, tenant, subject, requiredCode(purpose, "purpose", 80)).first();
  if (!consumed) throw new Error("Challenge must be consumed for this tenant and subject before recording evidence");
  if (!Number.isFinite(evidence.issuedAt) || !Number.isFinite(evidence.expiresAt) ||
      evidence.expiresAt <= evidence.issuedAt || evidence.expiresAt - evidence.issuedAt > 120_000 ||
      !Number.isFinite(now) || evidence.expiresAt <= now) {
    throw new TypeError("Invalid or expired evidence time range");
  }
  const decision = evaluateEvidence(evidence);
  if (decision.status !== "approved" && decision.status !== "manual_review") {
    throw new Error("Evidence did not produce a persistable decision");
  }
  await db.prepare(`INSERT INTO hero_trust_verifications
    (verification_id, challenge_hash, tenant_id, subject_id, status, reason_code,
     inference_issuer, liveness_model_version, face_model_version,
     evidence_issued_at, evidence_expires_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(requiredCode(verificationId, "verificationId", 128), suppliedHash, tenant, subject,
      decision.status, decision.reason, requiredCode(evidence.issuer, "issuer", 200),
      requiredCode(evidence.liveness.modelVersion, "livenessModelVersion", 100),
      requiredCode(evidence.faceMatch.modelVersion, "faceModelVersion", 100),
      evidence.issuedAt, evidence.expiresAt, now).run();
  return Object.freeze({ verificationId, status: decision.status, reason: decision.reason });
}

/**
 * Atomically consume a challenge, persist the signed-evidence decision and
 * append its audit event. The per-transaction consumption marker prevents a
 * previously consumed challenge (including one consumed at the same clock
 * millisecond) from being mistaken for the challenge consumed by this batch.
 *
 * D1 batch is transactional: any SQL error, including an audit insert failure,
 * rolls back all three writes. A zero-row conditional update produces zero
 * downstream inserts and is rejected after the batch without changing state.
 */
export async function recordVerificationAtomically(db, {
  verificationId, eventId, tenantId, subjectId, purpose = "identity", bundleId = null,
  evidence, now = Date.now()
} = {}) {
  if (!isVerifiedInferenceEvidence(evidence)) {
    throw new Error("Only verifier-created signed evidence can be persisted");
  }
  if (!Number.isFinite(now) || !Number.isFinite(evidence.issuedAt) ||
      !Number.isFinite(evidence.expiresAt) || evidence.expiresAt <= now ||
      evidence.expiresAt <= evidence.issuedAt || evidence.expiresAt - evidence.issuedAt > 120_000) {
    throw new TypeError("Invalid or expired evidence time range");
  }

  const tenant = requiredCode(tenantId, "tenantId", 128);
  const subject = requiredCode(subjectId, "subjectId", 128);
  const purposeValue = requiredCode(purpose, "purpose", 80);
  const verification = requiredCode(verificationId, "verificationId", 128);
  const auditId = requiredCode(eventId, "eventId", 128);
  const bundle = bundleId == null ? null : requiredCode(bundleId, "bundleId", 128);
  const issuer = requiredCode(evidence.issuer, "issuer", 200);
  if (evidence.subject !== subject) {
    throw new Error("Evidence subject does not match authenticated subject");
  }

  const challengeHash = await hashChallengeId(evidence.challengeId);
  const decision = evaluateEvidence(evidence);
  if (decision.status !== "approved" && decision.status !== "manual_review") {
    throw new Error("Evidence did not produce a persistable decision");
  }

  const findCommitted = async () => {
    try {
      return await db.prepare(`SELECT c.consumption_event_id, v.verification_id,
          v.status, v.reason_code, v.inference_issuer,
          v.liveness_model_version, v.face_model_version,
          v.evidence_issued_at, v.evidence_expires_at, a.event_id
        FROM hero_trust_challenges c
        JOIN hero_trust_verifications v
          ON v.challenge_hash = c.challenge_hash
          AND v.tenant_id = c.tenant_id AND v.subject_id = c.subject_id
        JOIN hero_trust_audit a
          ON a.verification_id = v.verification_id
          AND a.tenant_id = v.tenant_id AND a.subject_id = v.subject_id
          AND a.event_type = 'verification_recorded'
        WHERE c.challenge_hash = ? AND c.tenant_id = ? AND c.subject_id = ?
          AND c.consumption_event_id = ? AND v.verification_id = ? AND a.event_id = ?
        LIMIT 1`)
        .bind(challengeHash, tenant, subject, auditId, verification, auditId).first();
    } catch {
      return null;
    }
  };
  const isSameCommittedRequest = row => !!row &&
    row.status === decision.status && row.reason_code === decision.reason &&
    row.inference_issuer === issuer &&
    row.liveness_model_version === evidence.liveness.modelVersion &&
    row.face_model_version === evidence.faceMatch.modelVersion &&
    Number(row.evidence_issued_at) === evidence.issuedAt &&
    Number(row.evidence_expires_at) === evidence.expiresAt;

  let results;
  try {
    results = await db.batch([
    db.prepare(`UPDATE hero_trust_challenges
      SET consumed_at = ?, consumption_event_id = ?
      WHERE challenge_hash = ? AND tenant_id = ? AND subject_id = ? AND purpose = ?
        AND consumed_at IS NULL AND issued_at <= ? AND expires_at > ?
        AND issued_at <= ? AND expires_at >= ?
        AND (? IS NULL OR EXISTS (
          SELECT 1 FROM hero_trust_private_media_bundles b
          WHERE b.bundle_id = ? AND b.tenant_id = ? AND b.subject_id = ?
            AND b.challenge_hash = hero_trust_challenges.challenge_hash
            AND b.purpose = hero_trust_challenges.purpose
            AND b.state = 'deleted' AND b.deletion_confirmed_at IS NOT NULL
        ))`)
      .bind(now, auditId, challengeHash, tenant, subject, purposeValue,
        now, now, evidence.issuedAt, evidence.expiresAt,
        bundle, bundle, tenant, subject),
    db.prepare(`INSERT INTO hero_trust_verifications
      (verification_id, challenge_hash, tenant_id, subject_id, status, reason_code,
       inference_issuer, liveness_model_version, face_model_version,
       evidence_issued_at, evidence_expires_at, created_at)
      SELECT ?, c.challenge_hash, c.tenant_id, c.subject_id, ?, ?, ?, ?, ?, ?, ?, ?
      FROM hero_trust_challenges c
      WHERE c.challenge_hash = ? AND c.tenant_id = ? AND c.subject_id = ?
        AND c.purpose = ? AND c.consumption_event_id = ? AND c.consumed_at = ?`)
      .bind(verification, decision.status, decision.reason, issuer,
        requiredCode(evidence.liveness.modelVersion, "livenessModelVersion", 100),
        requiredCode(evidence.faceMatch.modelVersion, "faceModelVersion", 100),
        evidence.issuedAt, evidence.expiresAt, now,
        challengeHash, tenant, subject, purposeValue, auditId, now),
    db.prepare(`INSERT INTO hero_trust_audit
      (event_id, tenant_id, subject_id, verification_id, event_type, reason_code, created_at)
      SELECT ?, v.tenant_id, v.subject_id, v.verification_id,
        'verification_recorded', v.reason_code, ?
      FROM hero_trust_verifications v
      WHERE v.verification_id = ? AND v.challenge_hash = ?
        AND v.tenant_id = ? AND v.subject_id = ?`)
      .bind(auditId, now, verification, challengeHash, tenant, subject)
    ]);
  } catch (error) {
    // A retry after a committed batch can hit the one-use/UNIQUE guards.
    // Return success only if the exact same decision and audit record exist.
    const committed = await findCommitted();
    if (isSameCommittedRequest(committed)) {
      return Object.freeze({
        verificationId: verification, status: decision.status,
        reason: decision.reason, challengeHash, auditEventId: auditId
      });
    }
    throw error;
  }

  const changes = results.map(result => Number(result?.meta?.changes ?? result?.changes ?? 0));
  if (changes.length !== 3 || changes.some(count => count !== 1)) {
    const committed = await findCommitted();
    if (isSameCommittedRequest(committed)) {
      return Object.freeze({
        verificationId: verification, status: decision.status,
        reason: decision.reason, challengeHash, auditEventId: auditId
      });
    }
    throw new Error("Verification transaction did not consume, persist and audit exactly one record");
  }
  return Object.freeze({
    verificationId: verification,
    status: decision.status,
    reason: decision.reason,
    challengeHash,
    auditEventId: auditId
  });
}

export async function insertAuditEvent(db, {
  eventId, tenantId, subjectId, verificationId = null, eventType, reasonCode, now = Date.now()
} = {}) {
  const tenant = requiredCode(tenantId, "tenantId", 128);
  const subject = requiredCode(subjectId, "subjectId", 128);
  const verification = verificationId == null ? null : requiredCode(verificationId, "verificationId", 128);
  if (verification) {
    const owner = await db.prepare(`SELECT verification_id FROM hero_trust_verifications
      WHERE verification_id = ? AND tenant_id = ? AND subject_id = ?`)
      .bind(verification, tenant, subject).first();
    if (!owner) throw new Error("Audit verification does not belong to this tenant and subject");
  }
  await db.prepare(`INSERT INTO hero_trust_audit
    (event_id, tenant_id, subject_id, verification_id, event_type, reason_code, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .bind(requiredCode(eventId, "eventId", 128), tenant, subject, verification,
      requiredCode(eventType, "eventType", 80), requiredCode(reasonCode, "reasonCode", 100), now).run();
}

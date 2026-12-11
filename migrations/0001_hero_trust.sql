-- HERO TRUST isolated D1 persistence. No biometric media or raw identity values are stored here.
CREATE TABLE IF NOT EXISTS hero_trust_challenges (
  challenge_hash TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  purpose TEXT NOT NULL,
  issued_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER,
  created_at INTEGER NOT NULL,
  CHECK (expires_at > issued_at),
  UNIQUE (challenge_hash, tenant_id, subject_id)
);
CREATE INDEX IF NOT EXISTS idx_ht_challenges_expiry
  ON hero_trust_challenges(expires_at);
CREATE INDEX IF NOT EXISTS idx_ht_challenges_subject
  ON hero_trust_challenges(tenant_id, subject_id, created_at);
CREATE TABLE IF NOT EXISTS hero_trust_verifications (
  verification_id TEXT PRIMARY KEY,
  challenge_hash TEXT NOT NULL UNIQUE,
  tenant_id TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending_review','manual_review','approved','rejected')),
  reason_code TEXT NOT NULL,
  inference_issuer TEXT NOT NULL,
  liveness_model_version TEXT NOT NULL,
  face_model_version TEXT NOT NULL,
  evidence_issued_at INTEGER NOT NULL,
  evidence_expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (challenge_hash, tenant_id, subject_id)
    REFERENCES hero_trust_challenges(challenge_hash, tenant_id, subject_id)
);
CREATE INDEX IF NOT EXISTS idx_ht_verifications_tenant_subject
  ON hero_trust_verifications(tenant_id, subject_id, created_at);
CREATE TABLE IF NOT EXISTS hero_trust_audit (
  event_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  verification_id TEXT,
  event_type TEXT NOT NULL,
  reason_code TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ht_audit_tenant_time
  ON hero_trust_audit(tenant_id, created_at);

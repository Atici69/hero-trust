-- Operator audit events are separate from end-user verification audit events.
-- Never store credentials, JWTs, personal data, or biometric data here.
CREATE TABLE IF NOT EXISTS hero_trust_operator_audit (
  event_id TEXT PRIMARY KEY,
  actor_subject TEXT NOT NULL,
  tenant_id TEXT,
  action TEXT NOT NULL,
  reason_code TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ht_operator_audit_time
  ON hero_trust_operator_audit(created_at);
CREATE INDEX IF NOT EXISTS idx_ht_operator_audit_tenant_time
  ON hero_trust_operator_audit(tenant_id, created_at);

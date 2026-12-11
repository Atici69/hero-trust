-- Add a non-secret target identifier for key lifecycle audit events.
ALTER TABLE hero_trust_operator_audit ADD COLUMN resource_id TEXT;
CREATE INDEX IF NOT EXISTS idx_ht_operator_audit_resource_time
  ON hero_trust_operator_audit(resource_id, created_at);

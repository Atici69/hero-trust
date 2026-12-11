-- Link a challenge issuance to its matching audit event.
-- D1 batch writes the challenge and audit row atomically.
ALTER TABLE hero_trust_challenges ADD COLUMN audit_event_id TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_ht_challenge_audit_event
  ON hero_trust_challenges(audit_event_id) WHERE audit_event_id IS NOT NULL;

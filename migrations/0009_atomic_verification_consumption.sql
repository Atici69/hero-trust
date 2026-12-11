-- Correlate one challenge consumption with one atomic verification transaction.
-- The event ID is random, non-secret and never supplied by the end-user client.
ALTER TABLE hero_trust_challenges ADD COLUMN consumption_event_id TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_ht_challenge_consumption_event
  ON hero_trust_challenges(consumption_event_id) WHERE consumption_event_id IS NOT NULL;

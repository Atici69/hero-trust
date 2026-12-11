-- Atomic rolling-window counters for tenant and subject challenge issuance.
CREATE TABLE IF NOT EXISTS hero_trust_rate_limits (
  tenant_id TEXT NOT NULL,
  subject_hash TEXT NOT NULL,
  bucket TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  request_count INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, subject_hash, bucket),
  CHECK (length(subject_hash) = 64),
  CHECK (request_count >= 1)
);
CREATE INDEX IF NOT EXISTS idx_ht_rate_limits_expiry
  ON hero_trust_rate_limits(expires_at);

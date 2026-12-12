CREATE TABLE IF NOT EXISTS hero_trust_private_media_handles (
  handle_hash TEXT PRIMARY KEY,
  bundle_id TEXT NOT NULL UNIQUE,
  tenant_id TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  challenge_hash TEXT NOT NULL,
  purpose TEXT NOT NULL CHECK (purpose IN ('driver_onboarding','passenger_identity')),
  state TEXT NOT NULL CHECK (state IN ('ready','processing','deleted','expired')),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER,
  FOREIGN KEY (bundle_id) REFERENCES hero_trust_private_media_bundles(bundle_id)
);
CREATE INDEX IF NOT EXISTS idx_ht_media_handles_expiry
  ON hero_trust_private_media_handles(state, expires_at);

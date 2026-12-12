-- A challenge-bound capture consists of one reference image and 8-40 ordered frames.
CREATE TABLE IF NOT EXISTS hero_trust_private_media_bundles (
  bundle_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  challenge_hash TEXT NOT NULL,
  purpose TEXT NOT NULL CHECK (purpose IN ('driver_onboarding', 'passenger_identity')),
  state TEXT NOT NULL CHECK (state IN ('created', 'ready', 'processing', 'deletion_pending', 'deleted')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER,
  deletion_confirmed_at INTEGER,
  CHECK (expires_at > created_at),
  CHECK ((state IN ('processing', 'deletion_pending', 'deleted') AND consumed_at IS NOT NULL) OR
         (state IN ('created', 'ready') AND consumed_at IS NULL)),
  CHECK ((state = 'deleted' AND deletion_confirmed_at IS NOT NULL) OR
         (state <> 'deleted' AND deletion_confirmed_at IS NULL))
);

ALTER TABLE hero_trust_private_media_sessions ADD COLUMN bundle_id TEXT;
ALTER TABLE hero_trust_private_media_sessions ADD COLUMN media_role TEXT;
ALTER TABLE hero_trust_private_media_sessions ADD COLUMN frame_index INTEGER;

CREATE UNIQUE INDEX IF NOT EXISTS idx_ht_media_bundle_reference
  ON hero_trust_private_media_sessions(bundle_id)
  WHERE bundle_id IS NOT NULL AND media_role = 'reference';

CREATE UNIQUE INDEX IF NOT EXISTS idx_ht_media_bundle_frame
  ON hero_trust_private_media_sessions(bundle_id, frame_index)
  WHERE bundle_id IS NOT NULL AND media_role = 'frame';

CREATE INDEX IF NOT EXISTS idx_ht_media_bundle_state
  ON hero_trust_private_media_sessions(bundle_id, state);

CREATE INDEX IF NOT EXISTS idx_ht_media_bundles_context
  ON hero_trust_private_media_bundles(tenant_id, subject_id, challenge_hash, state);

CREATE UNIQUE INDEX IF NOT EXISTS idx_ht_private_media_bundle_challenge
  ON hero_trust_private_media_bundles(challenge_hash);

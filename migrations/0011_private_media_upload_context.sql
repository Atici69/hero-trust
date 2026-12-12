-- Bind a private media capability to the exact authenticated verification context.
-- Existing metadata-only rows remain valid; new upload routes must populate every context field.
ALTER TABLE hero_trust_private_media_sessions ADD COLUMN subject_id TEXT;
ALTER TABLE hero_trust_private_media_sessions ADD COLUMN challenge_hash TEXT;
ALTER TABLE hero_trust_private_media_sessions ADD COLUMN purpose TEXT;
ALTER TABLE hero_trust_private_media_sessions ADD COLUMN capability_hash TEXT;
ALTER TABLE hero_trust_private_media_sessions ADD COLUMN content_type TEXT;
ALTER TABLE hero_trust_private_media_sessions ADD COLUMN byte_size INTEGER;
ALTER TABLE hero_trust_private_media_sessions ADD COLUMN uploaded_at INTEGER;
ALTER TABLE hero_trust_private_media_sessions ADD COLUMN consumed_at INTEGER;

CREATE UNIQUE INDEX IF NOT EXISTS idx_ht_private_media_capability_hash
  ON hero_trust_private_media_sessions(capability_hash)
  WHERE capability_hash IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_ht_private_media_context
  ON hero_trust_private_media_sessions(tenant_id, subject_id, challenge_hash, purpose, state);

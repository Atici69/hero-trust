CREATE TABLE IF NOT EXISTS hero_trust_private_media_sessions (
  session_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  object_key TEXT NOT NULL UNIQUE,
  state TEXT NOT NULL CHECK (state IN (
    'created', 'uploaded', 'validated', 'processing', 'deletion_pending', 'deleted'
  )),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  deletion_reason TEXT CHECK (
    deletion_reason IS NULL OR deletion_reason IN ('processed', 'rejected', 'expired', 'cancelled', 'failed')
  ),
  deletion_confirmed_at INTEGER,
  deletion_attempts INTEGER NOT NULL DEFAULT 0 CHECK (deletion_attempts >= 0),
  deletion_last_attempt_at INTEGER,
  deletion_next_attempt_at INTEGER,
  CHECK (expires_at > created_at),
  CHECK (
    (state IN ('deletion_pending', 'deleted') AND deletion_reason IS NOT NULL) OR
    (state NOT IN ('deletion_pending', 'deleted') AND deletion_reason IS NULL)
  ),
  CHECK (
    (state = 'deleted' AND deletion_confirmed_at IS NOT NULL) OR
    (state <> 'deleted' AND deletion_confirmed_at IS NULL)
  ),
  CHECK (
    (state = 'deletion_pending' AND deletion_next_attempt_at IS NOT NULL) OR
    (state <> 'deletion_pending' AND deletion_next_attempt_at IS NULL)
  )
);

CREATE INDEX IF NOT EXISTS idx_ht_private_media_expiry_state
  ON hero_trust_private_media_sessions(state, expires_at);

CREATE INDEX IF NOT EXISTS idx_ht_private_media_deletion_queue
  ON hero_trust_private_media_sessions(state, deletion_next_attempt_at, updated_at);

CREATE INDEX IF NOT EXISTS idx_ht_private_media_tenant_session
  ON hero_trust_private_media_sessions(tenant_id, session_id);

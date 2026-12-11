-- Tenant credentials: plaintext API keys are never persisted.
CREATE TABLE IF NOT EXISTS hero_trust_tenant_api_keys (
  key_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  scopes_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER,
  revoked_at INTEGER,
  CHECK (expires_at IS NULL OR expires_at > created_at),
  CHECK (revoked_at IS NULL OR revoked_at >= created_at)
);
CREATE INDEX IF NOT EXISTS idx_ht_api_keys_tenant
  ON hero_trust_tenant_api_keys(tenant_id, created_at);

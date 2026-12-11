-- Tenant registry. Tenant records are provisioned only by trusted operator tooling.
CREATE TABLE IF NOT EXISTS hero_trust_tenants (
  tenant_id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK (length(display_name) BETWEEN 1 AND 120)
);
CREATE INDEX IF NOT EXISTS idx_ht_tenants_status
  ON hero_trust_tenants(status, created_at);

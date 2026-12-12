-- Correlate each operator mutation with exactly one audit event.
ALTER TABLE hero_trust_tenants ADD COLUMN operator_event_id TEXT;
ALTER TABLE hero_trust_tenant_api_keys ADD COLUMN operator_event_id TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_ht_tenants_operator_event
  ON hero_trust_tenants(operator_event_id) WHERE operator_event_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_ht_keys_operator_event
  ON hero_trust_tenant_api_keys(operator_event_id) WHERE operator_event_id IS NOT NULL;

-- Preserve the exact server-generated action order for private inference.
-- Existing rows remain nullable and cannot be used to complete a new capture bundle.
ALTER TABLE hero_trust_challenges ADD COLUMN actions_json TEXT;

import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { webcrypto } from "node:crypto";
import { createTenantApiKey, insertTenantApiKey, authenticateTenantApiKey, revokeTenantApiKey } from "../server/tenant-auth.mjs";

const raw = new DatabaseSync(":memory:");
raw.exec(`
CREATE TABLE hero_trust_tenant_api_keys (
  key_id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, key_hash TEXT NOT NULL UNIQUE,
  scopes_json TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER, revoked_at INTEGER
);
`);
const db = {
  prepare(sql) {
    let args = [];
    return {
      bind(...values) { args = values; return this; },
      async run() { const r = raw.prepare(sql).run(...args); return { meta: { changes: Number(r.changes) } }; },
      async first() { return raw.prepare(sql).get(...args) ?? null; }
    };
  }
};
const now = 1_800_000_000_000;
const issued = await createTenantApiKey({
  tenantId: "tenant-alpha", keyId: "key-alpha-1",
  scopes: ["verification:create", "verification:read"],
  now, expiresAt: now + 60_000, cryptoApi: webcrypto
});
assert.match(issued.token, /^ht_live_[A-Za-z0-9_-]{43}$/);
await insertTenantApiKey(db, issued.record);
const stored = raw.prepare("SELECT * FROM hero_trust_tenant_api_keys").get();
assert.equal(stored.key_hash.length, 64);
assert.equal(JSON.stringify(stored).includes(issued.token), false);
assert.equal((await authenticateTenantApiKey(db, issued.token, "verification:create", { now, cryptoApi: webcrypto })).tenantId, "tenant-alpha");
assert.equal(await authenticateTenantApiKey(db, issued.token, "verification:admin", { now, cryptoApi: webcrypto }), null);
assert.equal(await authenticateTenantApiKey(db, "ht_live_invalid-token-value-that-is-long-enough", "verification:create", { now, cryptoApi: webcrypto }), null);
assert.equal(await authenticateTenantApiKey(db, issued.token, "verification:read", { now: now + 60_000, cryptoApi: webcrypto }), null);
assert.equal(await revokeTenantApiKey(db, { tenantId: "tenant-alpha", keyId: "key-alpha-1", now: now + 1 }), true);
assert.equal(await authenticateTenantApiKey(db, issued.token, "verification:create", { now: now + 2, cryptoApi: webcrypto }), null);
assert.equal(await revokeTenantApiKey(db, { tenantId: "tenant-alpha", keyId: "key-alpha-1", now: now + 3 }), false);
raw.close();
console.log("HERO TRUST tenant API-key tests passed");

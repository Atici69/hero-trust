import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  createTenantApiKey, insertTenantApiKey, authenticateTenantApiKey,
  authenticateTenantRequest, revokeTenantApiKey
} from "../server/tenant-auth.mjs";
import { createTenant, setTenantStatus } from "../server/tenant-store.mjs";

const raw = new DatabaseSync(":memory:");
raw.exec(readFileSync(new URL("../migrations/0002_tenant_api_keys.sql", import.meta.url), "utf8"));
raw.exec(readFileSync(new URL("../migrations/0003_tenants.sql", import.meta.url), "utf8"));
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
await createTenant(db, { tenantId: "tenant-alpha", name: "Tenant Alpha", now });
await createTenant(db, { tenantId: "tenant-beta", name: "Tenant Beta", now });
const issued = await createTenantApiKey({
  tenantId: "tenant-alpha", keyId: "key-alpha-1",
  scopes: ["verification:create", "verification:read"],
  now, expiresAt: now + 60_000, cryptoApi: webcrypto
});
assert.match(issued.token, /^ht_live_[A-Za-z0-9_-]{43}$/);
await insertTenantApiKey(db, issued.record);
const stored = raw.prepare("SELECT * FROM hero_trust_tenant_api_keys WHERE key_id = ?").get("key-alpha-1");
assert.equal(stored.key_hash.length, 64);
assert.equal(JSON.stringify(stored).includes(issued.token), false);

const request = authorization => new Request("https://api.example.test/v1/challenges", {
  headers: authorization === undefined ? {} : { authorization }
});
const authenticated = await authenticateTenantRequest(
  request("Bearer " + issued.token), db, "verification:create", { now, cryptoApi: webcrypto }
);
assert.equal(authenticated.tenantId, "tenant-alpha");
assert.equal(authenticated.keyId, "key-alpha-1");
assert.equal(await authenticateTenantRequest(request(undefined), db, "verification:create", { now, cryptoApi: webcrypto }), null);
assert.equal(await authenticateTenantRequest(request(issued.token), db, "verification:create", { now, cryptoApi: webcrypto }), null);
assert.equal(await authenticateTenantRequest({ headers: { get: () => "Bearer " + issued.token + " " } }, db, "verification:create", { now, cryptoApi: webcrypto }), null);
assert.equal(await authenticateTenantRequest(request("Bearer " + issued.token), db, "verification:admin", { now, cryptoApi: webcrypto }), null);

assert.equal((await authenticateTenantApiKey(db, issued.token, "verification:create", { now, cryptoApi: webcrypto })).tenantId, "tenant-alpha");
assert.equal(await authenticateTenantApiKey(db, issued.token, "verification:admin", { now, cryptoApi: webcrypto }), null);
assert.equal(await authenticateTenantApiKey(db, "ht_live_invalid-token-value-that-is-long-enough", "verification:create", { now, cryptoApi: webcrypto }), null);
assert.equal(await authenticateTenantApiKey(db, issued.token, "verification:read", { now: now + 60_000, cryptoApi: webcrypto }), null);

const otherTenant = await createTenantApiKey({
  tenantId: "tenant-beta", keyId: "key-beta-1",
  scopes: ["verification:read"], now, cryptoApi: webcrypto
});
await insertTenantApiKey(db, otherTenant.record);
assert.equal(await revokeTenantApiKey(db, { tenantId: "tenant-alpha", keyId: "key-beta-1", now: now + 1 }), false);
assert.equal((await authenticateTenantApiKey(db, otherTenant.token, "verification:read", { now, cryptoApi: webcrypto })).tenantId, "tenant-beta");

assert.equal(await revokeTenantApiKey(db, { tenantId: "tenant-alpha", keyId: "key-alpha-1", now: now + 1 }), true);
assert.equal(await authenticateTenantApiKey(db, issued.token, "verification:create", { now: now + 2, cryptoApi: webcrypto }), null);
assert.equal(await revokeTenantApiKey(db, { tenantId: "tenant-alpha", keyId: "key-alpha-1", now: now + 3 }), false);

raw.prepare("UPDATE hero_trust_tenant_api_keys SET scopes_json = ? WHERE key_id = ?").run("not-json", "key-beta-1");
assert.equal(await authenticateTenantApiKey(db, otherTenant.token, "verification:read", { now, cryptoApi: webcrypto }), null);
assert.equal(await setTenantStatus(db, { tenantId: "tenant-beta", status: "suspended", now: now + 4 }), true);
assert.equal(await authenticateTenantApiKey(db, otherTenant.token, "verification:read", { now: now + 5, cryptoApi: webcrypto }), null);
await assert.rejects(createTenant(db, { tenantId: "bad id", name: "Invalid", now }));
raw.close();
console.log("HERO TRUST tenant API-key tests passed");

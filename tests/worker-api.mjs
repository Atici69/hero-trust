import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import worker from "../server/worker.mjs";
import { createTenant } from "../server/tenant-store.mjs";
import { createTenantApiKey, insertTenantApiKey } from "../server/tenant-auth.mjs";

const raw = new DatabaseSync(":memory:");
for (const migration of ["0001_hero_trust.sql", "0002_tenant_api_keys.sql", "0003_tenants.sql"]) {
  raw.exec(readFileSync(new URL("../migrations/" + migration, import.meta.url), "utf8"));
}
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
const now = Date.now();
await createTenant(db, { tenantId: "tenant-test", name: "Test tenant", now });
const issued = await createTenantApiKey({
  tenantId: "tenant-test", keyId: "key-test",
  scopes: ["verification:create", "verification:read"], now, cryptoApi: webcrypto
});
await insertTenantApiKey(db, issued.record);
const env = { DB: db };
const request = (path, { method = "GET", token, subject, body } = {}) => new Request("https://api.herotrust.test" + path, {
  method,
  headers: {
    ...(token ? { authorization: "Bearer " + token } : {}),
    ...(subject ? { "x-hero-trust-subject": subject } : {}),
    ...(body !== undefined ? { "content-type": "application/json" } : {})
  },
  ...(body !== undefined ? { body: JSON.stringify(body) } : {})
});

let response = await worker.fetch(request("/healthz"), env);
assert.equal(response.status, 200);
assert.equal((await response.json()).status, "ok");

response = await worker.fetch(request("/v1/challenges", {
  method: "POST", subject: "driver:1", body: { purpose: "driver_onboarding" }
}), env);
assert.equal(response.status, 401);

response = await worker.fetch(request("/v1/challenges", {
  method: "POST", token: issued.token, subject: "driver:1", body: { purpose: "driver_onboarding" }
}), env);
assert.equal(response.status, 201);
const challenge = await response.json();
assert.equal(typeof challenge.challenge_id, "string");
assert.equal(challenge.actions.length, 2);
assert.notEqual(challenge.actions[0], challenge.actions[1]);

response = await worker.fetch(request("/v1/challenges", {
  method: "POST", token: issued.token, subject: "driver:1", body: { purpose: "admin_override" }
}), env);
assert.equal(response.status, 400);

response = await worker.fetch(request("/v1/verifications", {
  method: "POST", token: issued.token, subject: "driver:1", body: { challenge_id: challenge.challenge_id }
}), env);
assert.equal(response.status, 503);
assert.equal((await response.json()).error, "inference_not_configured");

response = await worker.fetch(request("/v1/verifications/not-a-real-id", {
  token: issued.token, subject: "driver:2"
}), env);
assert.equal(response.status, 404);

response = await worker.fetch(request("/v1/challenges", {
  method: "POST", token: issued.token, subject: "../unsafe", body: { purpose: "passenger_identity" }
}), env);
assert.equal(response.status, 400);

raw.close();
console.log("HERO TRUST Worker API tests passed");

import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { createTenant, getTenant, setTenantStatus } from "../server/tenant-store.mjs";

const raw = new DatabaseSync(":memory:");
raw.exec(readFileSync(new URL("../migrations/0003_tenants.sql", import.meta.url), "utf8"));
const db = {
  prepare(sql) {
    let args = [];
    return {
      bind(...values) { args = values; return this; },
      async run() {
        const result = raw.prepare(sql).run(...args);
        return { meta: { changes: Number(result.changes) } };
      },
      async first() { return raw.prepare(sql).get(...args) ?? null; }
    };
  }
};
const now = 1_800_000_000_000;
const created = await createTenant(db, { tenantId: "tenant-one", name: "  Example Partner  ", now });
assert.deepEqual(created, {
  tenantId: "tenant-one", name: "Example Partner", status: "active", createdAt: now
});
assert.deepEqual(await getTenant(db, "tenant-one"), {
  tenantId: "tenant-one", name: "Example Partner", status: "active",
  createdAt: now, updatedAt: now
});
assert.equal(await getTenant(db, "missing-tenant"), null);
await assert.rejects(createTenant(db, { tenantId: "tenant-one", name: "Duplicate", now }));
await assert.rejects(createTenant(db, { tenantId: "bad tenant", name: "Invalid", now }));
await assert.rejects(createTenant(db, { tenantId: "tenant-two", name: " ".repeat(2), now }));
assert.equal(await setTenantStatus(db, { tenantId: "tenant-one", status: "suspended", now: now + 1 }), true);
assert.equal((await getTenant(db, "tenant-one")).status, "suspended");
assert.equal(await setTenantStatus(db, { tenantId: "tenant-one", status: "suspended", now: now + 2 }), false);
assert.equal(await setTenantStatus(db, { tenantId: "tenant-one", status: "active", now: now + 3 }), true);
assert.equal((await getTenant(db, "tenant-one")).status, "active");
await assert.rejects(setTenantStatus(db, { tenantId: "tenant-one", status: "deleted", now: now + 4 }));
raw.close();
console.log("HERO TRUST tenant registry tests passed");

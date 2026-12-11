import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import { provisionTenant, changeTenantStatus, issueTenantKey, revokeTenantKey, rotateTenantKey, listTenants, listOperatorAuditEvents, listTenantKeys } from "../server/operator-services.mjs";
import { authenticateTenantApiKey } from "../server/tenant-auth.mjs";

const raw = new DatabaseSync(":memory:");
for (const file of ["0002_tenant_api_keys.sql", "0003_tenants.sql", "0004_operator_audit.sql", "0005_operator_event_markers.sql", "0007_operator_audit_resource.sql"]) {
  raw.exec(readFileSync(new URL("../migrations/" + file, import.meta.url), "utf8"));
}
const db = {
  prepare(sql) {
    let args=[];
    return { bind(...v){args=v;return this;}, async run(){const r=raw.prepare(sql).run(...args);return {meta:{changes:Number(r.changes)}};},
      async first(){return raw.prepare(sql).get(...args)??null;}, async all(){return {results:raw.prepare(sql).all(...args)}} };
  },
  async batch(statements) {
    raw.exec("SAVEPOINT operator_batch");
    try {
      const results=[];
      for (const s of statements) {
        const r=raw.prepare(s.sql).run(...s.args);
        results.push({meta:{changes:Number(r.changes)}});
      }
      raw.exec("RELEASE operator_batch");
      return results;
    } catch(e) { raw.exec("ROLLBACK TO operator_batch"); raw.exec("RELEASE operator_batch"); throw e; }
  }
};
// SQLite adapter exposes prepared statement details for the batch test double.
const originalPrepare=db.prepare;
db.prepare=(sql)=>{const s=originalPrepare(sql);s.sql=sql;const bind=s.bind;s.bind=function(...args){bind.apply(this,args);this.args=args;return this;};return s;};
const env={OPERATOR_PERMISSIONS:JSON.stringify({
  "operator-admin":["tenant:read","tenant:manage","tenant:key:issue","tenant:key:revoke","audit:read"],
  "operator-read":["tenant:read"]
})};
const admin={subject:"operator-admin"}, reader={subject:"operator-read"};
const now=1_800_000_000_000;
await assert.rejects(provisionTenant(db,env,reader,{tenantId:"denied",name:"Denied",now}),e=>e.status===403);
await provisionTenant(db,env,admin,{tenantId:"tenant-a",name:"Partner A",now});
assert.equal(raw.prepare("SELECT COUNT(*) n FROM hero_trust_operator_audit").get().n,1);
await assert.rejects(provisionTenant(db,env,admin,{tenantId:"tenant-a",name:"Duplicate",now}));
assert.equal(raw.prepare("SELECT COUNT(*) n FROM hero_trust_operator_audit").get().n,1);
raw.exec(`CREATE TRIGGER fail_tenant_audit BEFORE INSERT ON hero_trust_operator_audit
  WHEN NEW.tenant_id = 'tenant-fail' BEGIN SELECT RAISE(ABORT, 'audit unavailable'); END`);
await assert.rejects(provisionTenant(db,env,admin,{tenantId:"tenant-fail",name:"Rollback Partner",now}));
assert.equal(raw.prepare("SELECT COUNT(*) n FROM hero_trust_tenants WHERE tenant_id='tenant-fail'").get().n,0);
raw.exec("DROP TRIGGER fail_tenant_audit");
const issued=await issueTenantKey(db,env,admin,{tenantId:"tenant-a",keyId:"key-a",scopes:["verification:read"],now,cryptoApi:webcrypto});
assert.match(issued.token,/^ht_live_/);
raw.exec(`CREATE TRIGGER fail_key_audit BEFORE INSERT ON hero_trust_operator_audit
  WHEN NEW.resource_id = 'key-audit-fail' BEGIN SELECT RAISE(ABORT, 'audit unavailable'); END`);
await assert.rejects(issueTenantKey(db,env,admin,{tenantId:"tenant-a",keyId:"key-audit-fail",scopes:["verification:read"],now,cryptoApi:webcrypto}));
assert.equal(raw.prepare("SELECT COUNT(*) n FROM hero_trust_tenant_api_keys WHERE key_id='key-audit-fail'").get().n,0);
raw.exec("DROP TRIGGER fail_key_audit");
assert.equal(raw.prepare("SELECT key_hash FROM hero_trust_tenant_api_keys WHERE key_id='key-a'").get().key_hash===issued.token,false);
assert.equal((await authenticateTenantApiKey(db,issued.token,"verification:read",{now,cryptoApi:webcrypto})).tenantId,"tenant-a");
const initialKeys=await listTenantKeys(db,env,admin,{tenantId:"tenant-a"});
assert.equal(initialKeys.items.length,1);
assert.equal(initialKeys.items[0].keyId,"key-a");
assert.equal("keyHash" in initialKeys.items[0],false);
assert.equal("token" in initialKeys.items[0],false);
const rotated=await rotateTenantKey(db,env,admin,{tenantId:"tenant-a",oldKeyId:"key-a",newKeyId:"key-a2",scopes:["verification:read"],now:now+1,cryptoApi:webcrypto});
assert.equal(rotated.oldKeyId,"key-a");
assert.equal(await authenticateTenantApiKey(db,issued.token,"verification:read",{now:now+2,cryptoApi:webcrypto}),null);
assert.equal((await authenticateTenantApiKey(db,rotated.token,"verification:read",{now:now+2,cryptoApi:webcrypto})).tenantId,"tenant-a");
const rotatedKeys=await listTenantKeys(db,env,reader,{tenantId:"tenant-a"});
assert.equal(rotatedKeys.items.length,2);
assert.ok(rotatedKeys.items.some(k=>k.keyId==="key-a" && k.revokedAt===now+1));
assert.ok(rotatedKeys.items.some(k=>k.keyId==="key-a2" && k.revokedAt===null));
await assert.rejects(rotateTenantKey(db,env,admin,{tenantId:"tenant-a",oldKeyId:"key-a2",newKeyId:"key-a",scopes:["verification:read"],now:now+2,cryptoApi:webcrypto}));
assert.equal((await authenticateTenantApiKey(db,rotated.token,"verification:read",{now:now+3,cryptoApi:webcrypto})).tenantId,"tenant-a");
assert.equal(await revokeTenantKey(db,env,admin,{tenantId:"tenant-a",keyId:"key-a2",now:now+4}),true);
assert.equal(await authenticateTenantApiKey(db,rotated.token,"verification:read",{now:now+5,cryptoApi:webcrypto}),null);
assert.equal(await changeTenantStatus(db,env,admin,{tenantId:"tenant-a",status:"suspended",now:now+6}),true);
assert.equal(await changeTenantStatus(db,env,admin,{tenantId:"tenant-a",status:"suspended",now:now+6}),false);
await assert.rejects(issueTenantKey(db,env,admin,{tenantId:"tenant-a",keyId:"key-b",scopes:["verification:read"],now:now+7,cryptoApi:webcrypto}));
const events=raw.prepare("SELECT action,actor_subject FROM hero_trust_operator_audit ORDER BY created_at,event_id").all();
assert.equal(events.length,6);
assert.ok(events.every(e=>e.actor_subject==="operator-admin"));
assert.ok(events.some(e=>e.action==="tenant:key:issue"));
assert.equal((await listTenants(db,env,reader,{limit:10})).items.length,1);
const listedAudit=await listOperatorAuditEvents(db,env,admin,{limit:10});
assert.equal(listedAudit.items.length,6);
assert.ok(listedAudit.items.some(e=>e.action==="tenant:key:issue" && e.resourceId==="key-a"));
assert.ok(listedAudit.items.some(e=>e.action==="tenant:key:rotate_issue" && e.resourceId==="key-a2"));
assert.ok(listedAudit.items.some(e=>e.action==="tenant:key:rotate_revoke" && e.resourceId==="key-a"));
assert.ok(listedAudit.items.some(e=>e.action==="tenant:key:revoke" && e.resourceId==="key-a2"));
await assert.rejects(listOperatorAuditEvents(db,env,reader),e=>e.status===403);
await assert.rejects(listTenants(db,env,reader,{limit:101}));
const auditPage1=await listOperatorAuditEvents(db,env,admin,{limit:2});
assert.equal(auditPage1.items.length,2);
assert.ok(auditPage1.nextCursor);
const auditPage2=await listOperatorAuditEvents(db,env,admin,{limit:2,cursor:auditPage1.nextCursor});
assert.equal(auditPage2.items.length,2);
assert.equal(auditPage2.items.some(a=>auditPage1.items.some(b=>a.eventId===b.eventId)),false);
await assert.rejects(listOperatorAuditEvents(db,env,admin,{limit:2,cursor:"not-a-valid-cursor"}));
raw.close();
console.log("HERO TRUST operator service tests passed");

import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";

const db=new DatabaseSync(":memory:");
for(let i=1;i<=14;i++){
  const name=String(i).padStart(4,"0");
  db.exec(readFileSync(new URL("../migrations/"+name+"_"+({
    1:"hero_trust",2:"tenant_api_keys",3:"tenants",4:"operator_audit",
    5:"operator_event_markers",6:"rate_limits",7:"operator_audit_resource",8:"challenge_audit_atomicity",9:"atomic_verification_consumption",10:"private_media_sessions",11:"private_media_upload_context",12:"private_media_bundles",13:"persist_challenge_actions",14:"private_media_inference_handles"
  }[i])+".sql",import.meta.url),"utf8"));
}
const tables=new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row=>row.name));
for(const name of ["hero_trust_challenges","hero_trust_verifications","hero_trust_tenants",
  "hero_trust_tenant_api_keys","hero_trust_operator_audit","hero_trust_rate_limits","hero_trust_private_media_sessions","hero_trust_private_media_bundles","hero_trust_private_media_handles"]) {
  assert.equal(tables.has(name),true,"missing migrated table "+name);
}
const challengeColumns=new Set(db.prepare("PRAGMA table_info(hero_trust_challenges)").all().map(row=>row.name));
assert.equal(challengeColumns.has("audit_event_id"),true);
assert.equal(challengeColumns.has("consumption_event_id"),true);
assert.equal(challengeColumns.has("actions_json"),true);
const tenantColumns=new Set(db.prepare("PRAGMA table_info(hero_trust_tenants)").all().map(row=>row.name));
const keyColumns=new Set(db.prepare("PRAGMA table_info(hero_trust_tenant_api_keys)").all().map(row=>row.name));
const auditColumns=new Set(db.prepare("PRAGMA table_info(hero_trust_operator_audit)").all().map(row=>row.name));
assert.equal(tenantColumns.has("operator_event_id"),true);
assert.equal(keyColumns.has("operator_event_id"),true);
assert.equal(auditColumns.has("resource_id"),true);
const indexes=new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='index'").all().map(row=>row.name));
assert.equal(indexes.has("idx_ht_rate_limits_expiry"),true);
assert.equal(indexes.has("idx_ht_challenge_audit_event"),true);
assert.equal(indexes.has("idx_ht_challenge_consumption_event"),true);
assert.equal(indexes.has("idx_ht_operator_audit_resource_time"),true);
assert.equal(indexes.has("idx_ht_private_media_expiry_state"),true);
assert.equal(indexes.has("idx_ht_private_media_deletion_queue"),true);
assert.equal(indexes.has("idx_ht_private_media_tenant_session"),true);
assert.equal(indexes.has("idx_ht_private_media_capability_hash"),true);
assert.equal(indexes.has("idx_ht_private_media_context"),true);
assert.equal(indexes.has("idx_ht_media_bundle_reference"),true);
assert.equal(indexes.has("idx_ht_media_bundle_frame"),true);
assert.equal(indexes.has("idx_ht_media_bundle_state"),true);
assert.equal(indexes.has("idx_ht_private_media_bundle_challenge"),true);
assert.equal(indexes.has("idx_ht_media_handles_expiry"),true);
const mediaColumns=new Set(db.prepare("PRAGMA table_info(hero_trust_private_media_sessions)").all().map(row=>row.name));
for (const column of ["subject_id","challenge_hash","purpose","capability_hash","content_type","byte_size","uploaded_at","consumed_at","bundle_id","media_role","frame_index"]) assert.equal(mediaColumns.has(column),true);
db.close();
console.log("HERO TRUST full migration chain tests passed");

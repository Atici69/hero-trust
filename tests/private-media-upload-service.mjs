import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { createPrivateMediaUpload, uploadPrivateMedia } from "../server/private-media-upload-service.mjs";
import { createLivenessChallenge } from "../server/hero-trust.mjs";
import { insertChallengeWithAudit } from "../server/hero-trust-store.mjs";

const raw = new DatabaseSync(":memory:");
const migrations = [
 "0001_hero_trust.sql","0002_tenant_api_keys.sql","0003_tenants.sql",
 "0004_operator_audit.sql","0005_operator_event_markers.sql",
 "0006_rate_limits.sql","0007_operator_audit_resource.sql",
 "0008_challenge_audit_atomicity.sql","0009_atomic_verification_consumption.sql",
 "0010_private_media_sessions.sql","0011_private_media_upload_context.sql","0012_private_media_bundles.sql","0013_persist_challenge_actions.sql","0014_private_media_inference_handles.sql"
];
for (const file of migrations) raw.exec(readFileSync(new URL("../migrations/"+file,import.meta.url),"utf8"));
const db={
 prepare(sql){return {sql,args:[],bind(...args){this.args=args;return this;},
 async run(){const r=raw.prepare(this.sql).run(...this.args);return {meta:{changes:Number(r.changes)}};},
 async first(){return raw.prepare(this.sql).get(...this.args)??null;}};},
 async batch(items){raw.exec("BEGIN IMMEDIATE");try{const out=items.map(s=>raw.prepare(s.sql).run(...s.args));raw.exec("COMMIT");return out.map(x=>({meta:{changes:Number(x.changes)}}));}catch(e){raw.exec("ROLLBACK");throw e;}}
};
const now=Date.now();
const challenge=createLivenessChallenge({now,ttlMs:90_000});
await insertChallengeWithAudit(db,{challenge,tenantId:"tenant-a",subjectId:"driver-1",purpose:"driver_onboarding",eventId:"evt-test",now,cryptoApi:webcrypto});
const created=await createPrivateMediaUpload(db,{
 tenantId:"tenant-a",subjectId:"driver-1",challengeId:challenge.id,
 purpose:"driver_onboarding",now:now+1,cryptoApi:webcrypto
});
assert.equal(typeof created.uploadToken,"string");
assert.equal(created.expiresAt<=challenge.expiresAt,true);
const keyRow=raw.prepare("SELECT object_key,capability_hash,state FROM hero_trust_private_media_sessions WHERE session_id=?").get(created.mediaSessionId);
assert.equal(keyRow.state,"created");
assert.notEqual(keyRow.capability_hash,created.uploadToken);
const jpeg=Uint8Array.from([0xff,0xd8,0xff,0,0,0,0,0,0,0,0,0]);
const objects=new Map();
const bucket={
 async put(key,value,options){objects.set(key,{value,options});},
 async delete(key){objects.delete(key);}
};
const uploaded=await uploadPrivateMedia(db,bucket,{
 tenantId:"tenant-a",subjectId:"driver-1",mediaSessionId:created.mediaSessionId,
 uploadToken:created.uploadToken,bytes:jpeg,contentType:"image/jpeg",now:now+2,cryptoApi:webcrypto
});
assert.equal(uploaded.state,"uploaded");
assert.equal(objects.has(keyRow.object_key),true);
const stored=raw.prepare("SELECT state,content_type,byte_size,uploaded_at FROM hero_trust_private_media_sessions WHERE session_id=?").get(created.mediaSessionId);
assert.equal(stored.state,"uploaded");
assert.equal(stored.content_type,"image/jpeg");
assert.equal(stored.byte_size,12);
await assert.rejects(uploadPrivateMedia(db,bucket,{
 tenantId:"tenant-a",subjectId:"driver-1",mediaSessionId:created.mediaSessionId,
 uploadToken:created.uploadToken,bytes:jpeg,contentType:"image/jpeg",now:now+3,cryptoApi:webcrypto
}),/not_available/);
await assert.rejects(uploadPrivateMedia(db,bucket,{
 tenantId:"tenant-b",subjectId:"driver-1",mediaSessionId:created.mediaSessionId,
 uploadToken:created.uploadToken,bytes:jpeg,contentType:"image/jpeg",now:now+3,cryptoApi:webcrypto
}),/not_available/);
const second=await createPrivateMediaUpload(db,{
 tenantId:"tenant-a",subjectId:"driver-1",challengeId:challenge.id,
 purpose:"driver_onboarding",now:now+4,cryptoApi:webcrypto
});
await assert.rejects(uploadPrivateMedia(db,bucket,{
 tenantId:"tenant-a",subjectId:"driver-1",mediaSessionId:second.mediaSessionId,
 uploadToken:"htm_"+"A".repeat(43),bytes:jpeg,contentType:"image/jpeg",now:now+5,cryptoApi:webcrypto
}),/not_available/);
raw.close();
console.log("private media R2 upload service tests passed");

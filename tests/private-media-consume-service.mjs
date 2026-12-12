import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { createPrivateMediaUpload, uploadPrivateMedia } from "../server/private-media-upload-service.mjs";
import {
  consumePrivateMediaForProcessing, deleteConsumedPrivateMedia
} from "../server/private-media-consume-service.mjs";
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
const db = {
  prepare(sql) {
    return {
      sql, args: [],
      bind(...args) { this.args=args; return this; },
      async run() {
        const result=raw.prepare(this.sql).run(...this.args);
        return {meta:{changes:Number(result.changes)}};
      },
      async first() { return raw.prepare(this.sql).get(...this.args) ?? null; }
    };
  },
  async batch(items) {
    raw.exec("BEGIN IMMEDIATE");
    try {
      const out=items.map(statement=>raw.prepare(statement.sql).run(...statement.args));
      raw.exec("COMMIT");
      return out.map(result=>({meta:{changes:Number(result.changes)}}));
    } catch(error) {
      raw.exec("ROLLBACK");
      throw error;
    }
  }
};
const now=Date.now();
const challenge=createLivenessChallenge({now,ttlMs:90_000});
await insertChallengeWithAudit(db,{
  challenge,tenantId:"tenant-a",subjectId:"driver-1",
  purpose:"driver_onboarding",eventId:"evt-consume",now,cryptoApi:webcrypto
});
const created=await createPrivateMediaUpload(db,{
  tenantId:"tenant-a",subjectId:"driver-1",challengeId:challenge.id,
  purpose:"driver_onboarding",now:now+1,cryptoApi:webcrypto
});
const jpeg=Uint8Array.from([0xff,0xd8,0xff,0,0,0,0,0,0,0,0,0]);
const objects=new Map();
const bucket={
  async put(key,value,options) {
    objects.set(key,{
      bytes:new Uint8Array(value),size:value.byteLength,
      httpMetadata:options.httpMetadata,customMetadata:options.customMetadata
    });
  },
  async get(key) {
    const item=objects.get(key);
    if(!item)return null;
    return {
      size:item.size,httpMetadata:item.httpMetadata,customMetadata:item.customMetadata,
      async arrayBuffer(){return item.bytes.buffer.slice(item.bytes.byteOffset,item.bytes.byteOffset+item.bytes.byteLength);}
    };
  },
  async delete(key){objects.delete(key);}
};
await uploadPrivateMedia(db,bucket,{
  tenantId:"tenant-a",subjectId:"driver-1",mediaSessionId:created.mediaSessionId,
  uploadToken:created.uploadToken,bytes:jpeg,contentType:"image/jpeg",
  now:now+2,cryptoApi:webcrypto
});
const row=raw.prepare("SELECT object_key FROM hero_trust_private_media_sessions WHERE session_id=?")
  .get(created.mediaSessionId);
const results=await Promise.allSettled([
  consumePrivateMediaForProcessing(db,bucket,{
    tenantId:"tenant-a",subjectId:"driver-1",mediaSessionId:created.mediaSessionId,now:now+3
  }),
  consumePrivateMediaForProcessing(db,bucket,{
    tenantId:"tenant-a",subjectId:"driver-1",mediaSessionId:created.mediaSessionId,now:now+3
  })
]);
assert.equal(results.filter(x=>x.status==="fulfilled").length,1);
assert.equal(results.filter(x=>x.status==="rejected").length,1);
const consumed=results.find(x=>x.status==="fulfilled").value;
assert.equal(consumed.contentType,"image/jpeg");
assert.deepEqual([...consumed.bytes],[...jpeg]);
assert.equal(objects.has(row.object_key),true);
const stored=raw.prepare("SELECT state,consumed_at FROM hero_trust_private_media_sessions WHERE session_id=?")
  .get(created.mediaSessionId);
assert.equal(stored.state,"processing");
assert.equal(stored.consumed_at,now+3);
await assert.rejects(consumePrivateMediaForProcessing(db,bucket,{
  tenantId:"tenant-a",subjectId:"driver-1",mediaSessionId:created.mediaSessionId,now:now+4
}),/not_available|already_consumed/);
const deleted=await deleteConsumedPrivateMedia(db,bucket,{
  tenantId:"tenant-a",subjectId:"driver-1",mediaSessionId:created.mediaSessionId,
  reason:"processed",now:now+5
});
assert.deepEqual(deleted,{deleted:true,alreadyDeleted:false});
assert.equal(objects.has(row.object_key),false);
const final=raw.prepare("SELECT state,deletion_reason,deletion_confirmed_at FROM hero_trust_private_media_sessions WHERE session_id=?")
  .get(created.mediaSessionId);
assert.equal(final.state,"deleted");
assert.equal(final.deletion_reason,"processed");
assert.equal(final.deletion_confirmed_at,now+5);
const again=await deleteConsumedPrivateMedia(db,bucket,{
  tenantId:"tenant-a",subjectId:"driver-1",mediaSessionId:created.mediaSessionId,now:now+6
});
assert.deepEqual(again,{deleted:true,alreadyDeleted:true});

const failedCreate=await createPrivateMediaUpload(db,{
  tenantId:"tenant-a",subjectId:"driver-1",challengeId:challenge.id,
  purpose:"driver_onboarding",now:now+7,cryptoApi:webcrypto
});
await uploadPrivateMedia(db,bucket,{
  tenantId:"tenant-a",subjectId:"driver-1",mediaSessionId:failedCreate.mediaSessionId,
  uploadToken:failedCreate.uploadToken,bytes:jpeg,contentType:"image/jpeg",
  now:now+8,cryptoApi:webcrypto
});
const failedRow=raw.prepare("SELECT object_key FROM hero_trust_private_media_sessions WHERE session_id=?")
  .get(failedCreate.mediaSessionId);
const failedBucket={...bucket,async delete(){throw new Error("provider-secret-detail");}};
await consumePrivateMediaForProcessing(db,bucket,{
  tenantId:"tenant-a",subjectId:"driver-1",mediaSessionId:failedCreate.mediaSessionId,now:now+9
});
const retry=await deleteConsumedPrivateMedia(db,failedBucket,{
  tenantId:"tenant-a",subjectId:"driver-1",mediaSessionId:failedCreate.mediaSessionId,
  reason:"failed",now:now+10
});
assert.equal(retry.deleted,false);
const pending=raw.prepare("SELECT state,deletion_next_attempt_at FROM hero_trust_private_media_sessions WHERE session_id=?")
  .get(failedCreate.mediaSessionId);
assert.equal(pending.state,"deletion_pending");
assert.equal(pending.deletion_next_attempt_at,now+10);
assert.equal(objects.has(failedRow.object_key),true);
raw.close();
console.log("private media consume and confirmed deletion tests passed");

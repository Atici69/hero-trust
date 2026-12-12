import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { createLivenessChallenge } from "../server/hero-trust.mjs";
import { insertChallengeWithAudit } from "../server/hero-trust-store.mjs";
import { createPrivateMediaUpload, uploadPrivateMedia } from "../server/private-media-upload-service.mjs";
import { createPrivateInferenceHandle, consumePrivateInferenceHandle, deletePrivateInferenceHandle } from "../server/private-inference-media.mjs";
import {
  createPrivateMediaBundle, createPrivateMediaBundleUpload, completePrivateMediaBundle
} from "../server/private-media-bundle-service.mjs";

const raw = new DatabaseSync(":memory:");
const migrations = [
  "0001_hero_trust.sql","0002_tenant_api_keys.sql","0003_tenants.sql",
  "0004_operator_audit.sql","0005_operator_event_markers.sql","0006_rate_limits.sql",
  "0007_operator_audit_resource.sql","0008_challenge_audit_atomicity.sql",
  "0009_atomic_verification_consumption.sql","0010_private_media_sessions.sql",
  "0011_private_media_upload_context.sql","0012_private_media_bundles.sql","0013_persist_challenge_actions.sql","0014_private_media_inference_handles.sql"
];
for (const file of migrations) raw.exec(readFileSync(new URL("../migrations/"+file,import.meta.url),"utf8"));
const db = {
  prepare(sql) {
    return {
      sql,args:[],
      bind(...args){this.args=args;return this;},
      async run(){const r=raw.prepare(this.sql).run(...this.args);return {meta:{changes:Number(r.changes)}};},
      async first(){return raw.prepare(this.sql).get(...this.args)??null;},
      async all(){return {results:raw.prepare(this.sql).all(...this.args)}}
    };
  },
  async batch(items) {
    raw.exec("BEGIN IMMEDIATE");
    try {
      const results=items.map(item=>raw.prepare(item.sql).run(...item.args));
      raw.exec("COMMIT");
      return results.map(r=>({meta:{changes:Number(r.changes)}}));
    } catch(error) { raw.exec("ROLLBACK"); throw error; }
  }
};
const now=Date.now();
const challenge=createLivenessChallenge({now,ttlMs:90_000});
await insertChallengeWithAudit(db,{
  challenge,tenantId:"tenant-a",subjectId:"driver-a",purpose:"driver_onboarding",
  eventId:"evt-bundle",now,cryptoApi:webcrypto
});
const bundle=await createPrivateMediaBundle(db,{
  tenantId:"tenant-a",subjectId:"driver-a",challengeId:challenge.id,
  purpose:"driver_onboarding",now:now+1,cryptoApi:webcrypto
});
assert.equal(bundle.expiresAt<=challenge.expiresAt,true);

const jpeg=Uint8Array.from([0xff,0xd8,0xff,0,0,0,0,0,0,0,0,0]);
const objects=new Map();
let failDelete=false;
const bucket={
  async put(key,value,options){objects.set(key,{value:Uint8Array.from(value),options});},
  async get(key){const item=objects.get(key);if(!item)return null;return {size:item.value.byteLength,arrayBuffer:async()=>item.value.buffer.slice(item.value.byteOffset,item.value.byteOffset+item.value.byteLength),customMetadata:item.options.customMetadata,httpMetadata:item.options.httpMetadata};},
  async delete(key){if(failDelete)throw new Error("simulated_r2_delete_failure");objects.delete(key);}
};
const uploads=[];
const reference=await createPrivateMediaBundleUpload(db,{
  tenantId:"tenant-a",subjectId:"driver-a",challengeId:challenge.id,
  purpose:"driver_onboarding",bundleId:bundle.bundleId,mediaRole:"reference",
  now:now+2,cryptoApi:webcrypto
});
uploads.push(reference);
for(let index=0;index<8;index++){
  uploads.push(await createPrivateMediaBundleUpload(db,{
    tenantId:"tenant-a",subjectId:"driver-a",challengeId:challenge.id,
    purpose:"driver_onboarding",bundleId:bundle.bundleId,mediaRole:"frame",
    frameIndex:index,now:now+3+index,cryptoApi:webcrypto
  }));
}
await assert.rejects(createPrivateMediaBundleUpload(db,{
  tenantId:"tenant-a",subjectId:"driver-a",challengeId:challenge.id,
  purpose:"driver_onboarding",bundleId:bundle.bundleId,mediaRole:"frame",
  frameIndex:7,now:now+12,cryptoApi:webcrypto
}));
await assert.rejects(completePrivateMediaBundle(db,{
  tenantId:"tenant-a",subjectId:"driver-a",bundleId:bundle.bundleId,now:now+13
}),/incomplete/);

for(let index=0;index<uploads.length;index++){
  await uploadPrivateMedia(db,bucket,{
    tenantId:"tenant-a",subjectId:"driver-a",mediaSessionId:uploads[index].mediaSessionId,
    uploadToken:uploads[index].uploadToken,bytes:jpeg,contentType:"image/jpeg",
    now:now+20+index,cryptoApi:webcrypto
  });
}
const completed=await completePrivateMediaBundle(db,{
  tenantId:"tenant-a",subjectId:"driver-a",bundleId:bundle.bundleId,now:now+40
});
assert.deepEqual(completed,{bundleId:bundle.bundleId,state:"ready"});
const stored=raw.prepare("SELECT state FROM hero_trust_private_media_bundles WHERE bundle_id=?")
  .get(bundle.bundleId);
assert.equal(stored.state,"ready");
const inferenceHandle=await createPrivateInferenceHandle(db,{
  tenantId:"tenant-a",subjectId:"driver-a",challengeId:challenge.id,
  purpose:"driver_onboarding",bundleId:bundle.bundleId,now:now+43,cryptoApi:webcrypto
});
const competingHandle=await createPrivateInferenceHandle(db,{
  tenantId:"tenant-a",subjectId:"driver-a",challengeId:challenge.id,
  purpose:"driver_onboarding",bundleId:bundle.bundleId,now:now+43,cryptoApi:webcrypto
});
const packed=await consumePrivateInferenceHandle(db,bucket,{
  mediaHandle:inferenceHandle.mediaHandle,tenantId:"tenant-a",subjectId:"driver-a",challengeId:challenge.id,purpose:"driver_onboarding",now:now+44,cryptoApi:webcrypto
});
await assert.rejects(consumePrivateInferenceHandle(db,bucket,{
  mediaHandle:competingHandle.mediaHandle,tenantId:"tenant-a",subjectId:"driver-a",challengeId:challenge.id,purpose:"driver_onboarding",now:now+44,cryptoApi:webcrypto
}),/media_bundle_invalid|unavailable/);
assert.equal(await deletePrivateInferenceHandle(db,bucket,{
  mediaHandle:competingHandle.mediaHandle,tenantId:"tenant-a",subjectId:"driver-a",challengeId:challenge.id,purpose:"driver_onboarding",now:now+44,cryptoApi:webcrypto
}),false);
const headerSize=new DataView(packed.buffer,packed.byteOffset,packed.byteLength).getUint32(0);
const header=JSON.parse(new TextDecoder().decode(packed.slice(4,4+headerSize)));
assert.equal(header.tenantId,"tenant-a");
assert.equal(header.subject,"driver-a");
assert.deepEqual(header.challengeActions,challenge.actions);
assert.equal(header.media.length,9);
await assert.rejects(consumePrivateInferenceHandle(db,bucket,{
  mediaHandle:inferenceHandle.mediaHandle,tenantId:"tenant-a",subjectId:"driver-a",challengeId:challenge.id,purpose:"driver_onboarding",now:now+45,cryptoApi:webcrypto
}),/unavailable/);
failDelete=true;
assert.equal(await deletePrivateInferenceHandle(db,bucket,{
  mediaHandle:inferenceHandle.mediaHandle,tenantId:"tenant-a",subjectId:"driver-a",challengeId:challenge.id,purpose:"driver_onboarding",now:now+46,cryptoApi:webcrypto
}),false);
assert.equal(raw.prepare("SELECT state FROM hero_trust_private_media_bundles WHERE bundle_id=?")
  .get(bundle.bundleId).state,"deletion_pending");
assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM hero_trust_private_media_sessions WHERE bundle_id=? AND state='deletion_pending'")
  .get(bundle.bundleId).n,9);
failDelete=false;
assert.equal(await deletePrivateInferenceHandle(db,bucket,{
  mediaHandle:inferenceHandle.mediaHandle,tenantId:"tenant-a",subjectId:"driver-a",challengeId:challenge.id,purpose:"driver_onboarding",now:now+47,cryptoApi:webcrypto
}),true);
assert.equal(raw.prepare("SELECT state FROM hero_trust_private_media_bundles WHERE bundle_id=?")
  .get(bundle.bundleId).state,"deleted");
assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM hero_trust_private_media_sessions WHERE bundle_id=? AND state='deleted'")
  .get(bundle.bundleId).n,9);
assert.equal(objects.size,0);
await assert.rejects(createPrivateMediaBundleUpload(db,{
  tenantId:"tenant-a",subjectId:"driver-a",challengeId:challenge.id,
  purpose:"driver_onboarding",bundleId:bundle.bundleId,mediaRole:"frame",
  frameIndex:8,now:now+41,cryptoApi:webcrypto
}),/unavailable/);
await assert.rejects(completePrivateMediaBundle(db,{
  tenantId:"tenant-a",subjectId:"driver-a",bundleId:bundle.bundleId,now:now+42
}),/incomplete/);

const otherChallenge=createLivenessChallenge({now:now+50,ttlMs:90_000});
await insertChallengeWithAudit(db,{
  challenge:otherChallenge,tenantId:"tenant-a",subjectId:"driver-a",
  purpose:"driver_onboarding",eventId:"evt-bundle-short",now:now+50,cryptoApi:webcrypto
});
const short=await createPrivateMediaBundle(db,{
  tenantId:"tenant-a",subjectId:"driver-a",challengeId:otherChallenge.id,
  purpose:"driver_onboarding",now:now+51,cryptoApi:webcrypto
});
const shortUploads=[];
for(let index=0;index<8;index++){
  shortUploads.push(await createPrivateMediaBundleUpload(db,{
    tenantId:"tenant-a",subjectId:"driver-a",challengeId:otherChallenge.id,
    purpose:"driver_onboarding",bundleId:short.bundleId,
    mediaRole:index===0?"reference":"frame",frameIndex:index===0?null:index-1,
    now:now+52+index,cryptoApi:webcrypto
  }));
}
for(let index=0;index<shortUploads.length;index++){
  await uploadPrivateMedia(db,bucket,{
    tenantId:"tenant-a",subjectId:"driver-a",mediaSessionId:shortUploads[index].mediaSessionId,
    uploadToken:shortUploads[index].uploadToken,bytes:jpeg,contentType:"image/jpeg",
    now:now+65+index,cryptoApi:webcrypto
  });
}
await assert.rejects(completePrivateMediaBundle(db,{
  tenantId:"tenant-a",subjectId:"driver-a",bundleId:short.bundleId,now:now+80
}),/incomplete/);
raw.close();
console.log("private media capture bundle tests passed");

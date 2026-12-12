import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { createLivenessChallenge } from "../server/hero-trust.mjs";
import { insertChallengeWithAudit } from "../server/hero-trust-store.mjs";
import { createPrivateMediaUpload, uploadPrivateMedia } from "../server/private-media-upload-service.mjs";
import {
  createPrivateMediaBundle, createPrivateMediaBundleUpload, completePrivateMediaBundle
} from "../server/private-media-bundle-service.mjs";

const raw = new DatabaseSync(":memory:");
const migrations = [
  "0001_hero_trust.sql","0002_tenant_api_keys.sql","0003_tenants.sql",
  "0004_operator_audit.sql","0005_operator_event_markers.sql","0006_rate_limits.sql",
  "0007_operator_audit_resource.sql","0008_challenge_audit_atomicity.sql",
  "0009_atomic_verification_consumption.sql","0010_private_media_sessions.sql",
  "0011_private_media_upload_context.sql","0012_private_media_bundles.sql","0013_persist_challenge_actions.sql"
];
for (const file of migrations) raw.exec(readFileSync(new URL("../migrations/"+file,import.meta.url),"utf8"));
const db = {
  prepare(sql) {
    return {
      sql,args:[],
      bind(...args){this.args=args;return this;},
      async run(){const r=raw.prepare(this.sql).run(...this.args);return {meta:{changes:Number(r.changes)}};},
      async first(){return raw.prepare(this.sql).get(...this.args)??null;}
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
const bucket={
  async put(key,value,options){objects.set(key,{value,options});},
  async delete(key){objects.delete(key);}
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

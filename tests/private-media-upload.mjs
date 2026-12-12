import assert from "node:assert/strict";
import {
  createPrivateMediaCapability, hashPrivateMediaCapability,
  validatePrivateMediaContext, validatePrivateMediaBytes, PRIVATE_MEDIA_MAX_BYTES
} from "../server/private-media-upload.mjs";

const cryptoApi = globalThis.crypto;
const capability = await createPrivateMediaCapability({ cryptoApi });
assert.match(capability.token, /^htm_[A-Za-z0-9_-]{43}$/);
assert.equal(capability.capabilityHash, await hashPrivateMediaCapability(capability.token, cryptoApi));
assert.notEqual(capability.capabilityHash, capability.token);
assert.throws(() => validatePrivateMediaContext({
  tenantId:"tenant-a",subjectId:"subject-a",challengeHash:"a".repeat(64),
  purpose:"driver_onboarding",now:1000,expiresAt:1000+5*60_000+1
}));
assert.equal(validatePrivateMediaContext({
  tenantId:"tenant-a",subjectId:"subject-a",challengeHash:"a".repeat(64),
  purpose:"driver_onboarding",now:1000,expiresAt:2000
}), true);
const jpeg = Uint8Array.from([0xff,0xd8,0xff,0,0,0,0,0,0,0,0,0]);
assert.deepEqual(validatePrivateMediaBytes(jpeg,"image/jpeg"),{
  contentType:"image/jpeg",byteSize:12,sha256InputBytes:12
});
assert.throws(() => validatePrivateMediaBytes(jpeg,"image/png"));
assert.throws(() => validatePrivateMediaBytes(new Uint8Array(PRIVATE_MEDIA_MAX_BYTES+1),"image/jpeg"));
console.log("HERO TRUST private media upload foundation tests passed");

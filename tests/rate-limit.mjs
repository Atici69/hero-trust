import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import { consumeRateLimit } from "../server/rate-limit.mjs";

const raw=new DatabaseSync(":memory:");
raw.exec(readFileSync(new URL("../migrations/0006_rate_limits.sql",import.meta.url),"utf8"));
const db={prepare(sql){let args=[];return {bind(...v){args=v;return this;},async first(){return raw.prepare(sql).get(...args)??null;}};}};
const now=1_800_000_000_000;
for(let i=1;i<=10;i++){
  const result=await consumeRateLimit(db,{tenantId:"tenant-a",subjectId:"driver-42",bucket:"challenge_subject",limit:10,now,hmacKey:"a".repeat(64),cryptoApi:webcrypto});
  assert.equal(result.allowed,true);
  assert.equal(result.count,i);
}
const blocked=await consumeRateLimit(db,{tenantId:"tenant-a",subjectId:"driver-42",bucket:"challenge_subject",limit:10,now,hmacKey:"a".repeat(64),cryptoApi:webcrypto});
assert.equal(blocked.allowed,false);
assert.equal(blocked.count,11);
const nextWindow=await consumeRateLimit(db,{tenantId:"tenant-a",subjectId:"driver-42",bucket:"challenge_subject",limit:10,now:now+60_000,hmacKey:"a".repeat(64),cryptoApi:webcrypto});
assert.equal(nextWindow.allowed,true);
assert.equal(nextWindow.count,1);
const otherSubject=await consumeRateLimit(db,{tenantId:"tenant-a",subjectId:"driver-43",bucket:"challenge_subject",limit:10,now,hmacKey:"a".repeat(64),cryptoApi:webcrypto});
assert.equal(otherSubject.count,1);
const otherTenant=await consumeRateLimit(db,{tenantId:"tenant-b",subjectId:"driver-42",bucket:"challenge_subject",limit:10,now,hmacKey:"a".repeat(64),cryptoApi:webcrypto});
assert.equal(otherTenant.count,1);
const tenantOne=await consumeRateLimit(db,{tenantId:"tenant-a",subjectId:"tenant-wide-counter",bucket:"challenge_tenant",limit:2,now,hmacKey:"a".repeat(64),cryptoApi:webcrypto});
const tenantTwo=await consumeRateLimit(db,{tenantId:"tenant-a",subjectId:"tenant-wide-counter",bucket:"challenge_tenant",limit:2,now,hmacKey:"a".repeat(64),cryptoApi:webcrypto});
const tenantBlocked=await consumeRateLimit(db,{tenantId:"tenant-a",subjectId:"tenant-wide-counter",bucket:"challenge_tenant",limit:2,now,hmacKey:"a".repeat(64),cryptoApi:webcrypto});
assert.equal(tenantOne.allowed,true);
assert.equal(tenantTwo.allowed,true);
assert.equal(tenantBlocked.allowed,false);
const concurrent=await Promise.all(Array.from({length:20},()=>consumeRateLimit(db,{
  tenantId:"tenant-concurrent",subjectId:"same-subject",bucket:"challenge_subject",
  limit:5,now,hmacKey:"c".repeat(64),cryptoApi:webcrypto
})));
assert.equal(concurrent.filter(item=>item.allowed).length,5);
assert.equal(concurrent.filter(item=>!item.allowed).length,15);
const stored=raw.prepare("SELECT subject_hash FROM hero_trust_rate_limits LIMIT 1").get();
assert.match(stored.subject_hash,/^[a-f0-9]{64}$/);
assert.equal(stored.subject_hash.includes("driver-42"),false);
const rotatedKey=await consumeRateLimit(db,{tenantId:"tenant-a",subjectId:"driver-42",bucket:"challenge_subject",limit:10,now,hmacKey:"b".repeat(64),cryptoApi:webcrypto});
assert.equal(rotatedKey.count,1);
await assert.rejects(consumeRateLimit(db,{tenantId:"tenant-a",subjectId:"driver-42",bucket:"challenge_subject",limit:10,now,cryptoApi:webcrypto}));
await assert.rejects(consumeRateLimit(db,{tenantId:"bad tenant",subjectId:"x",bucket:"challenge_subject",limit:10,now,hmacKey:"a".repeat(64),cryptoApi:webcrypto}));
raw.close();
console.log("HERO TRUST rate limit tests passed");

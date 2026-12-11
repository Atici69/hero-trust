import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { createPrivateMediaSession } from "../server/private-media-session.mjs";
import {
  insertPrivateMediaSession, getPrivateMediaSession, transitionStoredPrivateMediaSession,
  expireStoredPrivateMediaSession, listExpiredPrivateMediaSessions, listDuePrivateMediaDeletions,
  schedulePrivateMediaDeletionRetry, confirmStoredPrivateMediaDeletion
} from "../server/private-media-store.mjs";

const raw = new DatabaseSync(":memory:");
for (let i = 1; i <= 10; i++) {
  const names = {
    1:"hero_trust",2:"tenant_api_keys",3:"tenants",4:"operator_audit",
    5:"operator_event_markers",6:"rate_limits",7:"operator_audit_resource",
    8:"challenge_audit_atomicity",9:"atomic_verification_consumption",10:"private_media_sessions"
  };
  raw.exec(readFileSync(new URL("../migrations/" + String(i).padStart(4,"0") + "_" + names[i] + ".sql", import.meta.url), "utf8"));
}
const db = {
  prepare(sql) {
    return {
      bind(...args) {
        return {
          async run() {
            const result = raw.prepare(sql).run(...args);
            return { meta: { changes: Number(result.changes) } };
          },
          async first() {
            const row = raw.prepare(sql).get(...args);
            return row ? { ...row } : null;
          },
          async all() {
            return { results: raw.prepare(sql).all(...args).map(row => ({ ...row })) };
          }
        };
      }
    };
  }
};
const seed = {
  sessionId: "session_0123456789abcdefghij",
  objectKey: "object_0123456789abcdefghij",
  tenantId: "tenant_demo", createdAt: 1000, expiresAt: 91000
};
const session = createPrivateMediaSession(seed);
await insertPrivateMediaSession(db, session);
assert.equal((await getPrivateMediaSession(db, { tenantId: "tenant_demo", sessionId: seed.sessionId })).state, "created");
assert.equal(await getPrivateMediaSession(db, { tenantId: "tenant_other", sessionId: seed.sessionId }), null);
assert.equal((await listExpiredPrivateMediaSessions(db, { now: 90000 })).length, 0);

const expired = await expireStoredPrivateMediaSession(db, {
  tenantId: seed.tenantId, sessionId: seed.sessionId, now: 91000
});
assert.equal(expired.state, "deletion_pending");
assert.equal(expired.deletionReason, "expired");
assert.equal((await listDuePrivateMediaDeletions(db, { now: 91000 })).length, 1);

const retry1 = await schedulePrivateMediaDeletionRetry(db, {
  tenantId: seed.tenantId, sessionId: seed.sessionId, now: 92000
});
assert.equal(retry1.attempts, 1);
assert.equal(retry1.nextAttemptAt, 152000);
assert.equal((await listDuePrivateMediaDeletions(db, { now: 151999 })).length, 0);
assert.equal((await listDuePrivateMediaDeletions(db, { now: 152000 })).length, 1);

const retry2 = await schedulePrivateMediaDeletionRetry(db, {
  tenantId: seed.tenantId, sessionId: seed.sessionId, now: 152000
});
assert.equal(retry2.attempts, 2);
assert.equal(retry2.nextAttemptAt, 272000);
await assert.rejects(confirmStoredPrivateMediaDeletion(db, {
  tenantId: seed.tenantId, sessionId: seed.sessionId, now: 273000, storageConfirmed: false
}), /must be confirmed/);
const deleted = await confirmStoredPrivateMediaDeletion(db, {
  tenantId: seed.tenantId, sessionId: seed.sessionId, now: 273000, storageConfirmed: true
});
assert.equal(deleted.state, "deleted");
assert.equal(deleted.deletionConfirmedAt, 273000);
assert.equal((await listDuePrivateMediaDeletions(db, { now: 999999 })).length, 0);

const raceSeed = createPrivateMediaSession({
  sessionId: "session_abcdefghij0123456789",
  objectKey: "object_abcdefghij0123456789",
  tenantId: "tenant_demo", createdAt: 2000, expiresAt: 92000
});
await insertPrivateMediaSession(db, raceSeed);
const raced = await Promise.all([
  transitionStoredPrivateMediaSession(db, { tenantId: "tenant_demo", sessionId: raceSeed.sessionId, nextState: "uploaded", now: 3000 }),
  transitionStoredPrivateMediaSession(db, { tenantId: "tenant_demo", sessionId: raceSeed.sessionId, nextState: "uploaded", now: 3000 })
]);
assert.equal(raced.filter(Boolean).length, 1);
assert.equal((await getPrivateMediaSession(db, { tenantId: "tenant_demo", sessionId: raceSeed.sessionId })).state, "uploaded");
await assert.rejects(listDuePrivateMediaDeletions(db, { now: 1, limit: 101 }), /Invalid limit/);
raw.close();
console.log("private media D1 persistence tests passed");

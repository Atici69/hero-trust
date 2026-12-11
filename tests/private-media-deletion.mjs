import assert from "node:assert/strict";
import { createPrivateMediaSession, transitionPrivateMediaSession } from "../server/private-media-session.mjs";
import { attemptPrivateMediaDeletion, expirePrivateMediaSession } from "../server/private-media-deletion.mjs";

const seed = {
  sessionId: "session_0123456789abcdefghij",
  objectKey: "object_0123456789abcdefghij",
  tenantId: "tenant_demo",
  createdAt: 1000,
  expiresAt: 5000
};
const created = createPrivateMediaSession(seed);
assert.equal(expirePrivateMediaSession(created, { tenantId: seed.tenantId, now: 4999 }), created);
const expired = expirePrivateMediaSession(created, { tenantId: seed.tenantId, now: 5000 });
assert.equal(expired.state, "deletion_pending");
assert.equal(expired.deletionReason, "expired");
assert.equal(expirePrivateMediaSession(expired, { tenantId: seed.tenantId, now: 6000 }), expired);
assert.throws(() => expirePrivateMediaSession(created, { tenantId: "tenant_other", now: 6000 }), /not found/);

const pending = transitionPrivateMediaSession(created, "deletion_pending", {
  now: 2000, deletionReason: "cancelled"
});
let attempts = 0;
const flakyStorage = {
  async deleteObject({ key }) {
    attempts++;
    assert.equal(key, seed.objectKey);
    return { deleted: attempts > 1 };
  }
};
const first = await attemptPrivateMediaDeletion(pending, {
  tenantId: seed.tenantId, storage: flakyStorage, now: 3000
});
assert.equal(first.deleted, false);
assert.equal(first.retryable, true);
assert.equal(first.session.state, "deletion_pending");

const second = await attemptPrivateMediaDeletion(first.session, {
  tenantId: seed.tenantId, storage: flakyStorage, now: 4000
});
assert.equal(second.deleted, true);
assert.equal(second.session.state, "deleted");
assert.equal(second.session.deletionConfirmedAt, 4000);

const third = await attemptPrivateMediaDeletion(second.session, {
  tenantId: seed.tenantId, storage: flakyStorage, now: 5000
});
assert.equal(third.deleted, true);
assert.equal(third.alreadyDeleted, true);
assert.equal(attempts, 2);

const thrown = await attemptPrivateMediaDeletion(pending, {
  tenantId: seed.tenantId,
  storage: { async deleteObject() { throw new Error("provider detail must not escape"); } },
  now: 3000
});
assert.equal(thrown.deleted, false);
assert.equal(thrown.session.state, "deletion_pending");
await assert.rejects(attemptPrivateMediaDeletion(pending, {
  tenantId: "tenant_other", storage: flakyStorage, now: 3000
}), /not found/);
await assert.rejects(attemptPrivateMediaDeletion(created, {
  tenantId: seed.tenantId, storage: flakyStorage, now: 3000
}), /not pending/);
console.log("private media deletion retry tests passed");

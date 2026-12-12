import assert from "node:assert/strict";
import {
  createPrivateMediaSession,
  transitionPrivateMediaSession,
  deletePrivateMediaSessionObject,
  assertPrivateMediaTenantScope
} from "../server/private-media-session.mjs";

const created = createPrivateMediaSession({
  tenantId: "tenant_demo", createdAt: 1000, expiresAt: 91000
});
assert.equal(created.state, "created");
assert.equal(created.schemaVersion, 1);
assert.match(created.sessionId, /^[a-f0-9]{64}$/);
assert.match(created.objectKey, /^[a-f0-9]{64}$/);
assert.notEqual(created.sessionId, created.objectKey);
assert.equal(created.deletionReason, null);
assert.equal(assertPrivateMediaTenantScope(created, "tenant_demo"), true);
assert.throws(() => assertPrivateMediaTenantScope(created, "tenant_other"), /not found/);

const uploaded = transitionPrivateMediaSession(created, "uploaded", { now: 2000 });
const validated = transitionPrivateMediaSession(uploaded, "validated", { now: 3000 });
const processing = transitionPrivateMediaSession(validated, "processing", { now: 4000 });
const pending = transitionPrivateMediaSession(processing, "deletion_pending", {
  now: 5000, deletionReason: "processed"
});
assert.equal(pending.state, "deletion_pending");
assert.equal(pending.deletionReason, "processed");
assert.equal(pending.deletionConfirmedAt, null);

assert.throws(() => transitionPrivateMediaSession(pending, "deleted", { now: 6000 }), /storage deletion operation/i);
await assert.rejects(
  deletePrivateMediaSessionObject(pending, {
    now: 6000,
    storage: { deleteObject: async () => ({ confirmed: false, objectKey: pending.objectKey }) }
  }),
  /not confirmed/
);
const deleted = await deletePrivateMediaSessionObject(pending, {
  now: 7000,
  storage: {
    deleteObject: async objectKey => ({ confirmed: true, objectKey })
  }
});
assert.equal(deleted.state, "deleted");
assert.equal(deleted.deletionConfirmedAt, 7000);
assert.throws(() => transitionPrivateMediaSession(deleted, "uploaded", { now: 8000 }));

for (const reason of ["rejected", "expired", "cancelled", "failed"]) {
  const terminal = transitionPrivateMediaSession(created, "deletion_pending", {
    now: 2000, deletionReason: reason
  });
  assert.equal(terminal.deletionReason, reason);
}
assert.throws(() => transitionPrivateMediaSession(created, "processing", { now: 2000 }));
assert.throws(() => transitionPrivateMediaSession(created, "deletion_pending", {
  now: 2000, deletionReason: "unknown"
}));
assert.throws(() => createPrivateMediaSession({ tenantId: "tenant_demo", createdAt: 1000, expiresAt: 1000 }));
assert.throws(() => transitionPrivateMediaSession(uploaded, "validated", { now: 1500 }), /monotonic/);
assert.throws(() => transitionPrivateMediaSession(created, "uploaded", { now: 91000 }), /Expired/);

const expiredPending = transitionPrivateMediaSession(created, "deletion_pending", {
  now: 91000, deletionReason: "expired"
});
assert.equal(expiredPending.deletionReason, "expired");
await assert.rejects(
  deletePrivateMediaSessionObject(expiredPending, {
    now: 91000,
    storage: { deleteObject: async () => ({ confirmed: true, objectKey: "wrong-object" }) }
  }),
  /not confirmed/
);
console.log("private media lifecycle tests passed");

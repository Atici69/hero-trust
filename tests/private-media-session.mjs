import assert from "node:assert/strict";
import {
  createPrivateMediaSession, transitionPrivateMediaSession, assertPrivateMediaTenantScope
} from "../server/private-media-session.mjs";

const base = {
  sessionId: "session_0123456789abcdefghij",
  objectKey: "object_0123456789abcdefghij",
  tenantId: "tenant_demo", createdAt: 1000, expiresAt: 91000
};
const created = createPrivateMediaSession(base);
assert.equal(created.state, "created");
assert.equal(created.schemaVersion, 1);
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
assert.throws(() => transitionPrivateMediaSession(pending, "deleted", { now: 6000 }), /must be confirmed/);
const deleted = transitionPrivateMediaSession(pending, "deleted", {
  now: 7000, deletionConfirmed: true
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
assert.throws(() => transitionPrivateMediaSession(created, "deleted", {
  now: 2000, deletionConfirmed: true
}));
assert.throws(() => transitionPrivateMediaSession(created, "processing", { now: 2000 }));
assert.throws(() => transitionPrivateMediaSession(uploaded, "validated", { now: 1999 }), /transition time/);
assert.throws(() => transitionPrivateMediaSession(created, "deletion_pending", {
  now: 2000, deletionReason: "unknown"
}));
assert.throws(() => createPrivateMediaSession({ ...base, expiresAt: base.createdAt }));
assert.throws(() => createPrivateMediaSession({ ...base, objectKey: "driver-selfie.jpg" }));
console.log("private media lifecycle tests passed");

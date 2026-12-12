import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { insertOperatorAuditEvent } from "../server/operator-store.mjs";

const raw = new DatabaseSync(":memory:");
raw.exec(readFileSync(new URL("../migrations/0004_operator_audit.sql", import.meta.url), "utf8"));
raw.exec(readFileSync(new URL("../migrations/0007_operator_audit_resource.sql", import.meta.url), "utf8"));
const db = {
  prepare(sql) {
    let args = [];
    return {
      bind(...values) { args = values; return this; },
      async run() {
        const result = raw.prepare(sql).run(...args);
        return { meta: { changes: Number(result.changes) } };
      }
    };
  }
};
const now = 1_800_000_000_000;
const saved = await insertOperatorAuditEvent(db, {
  eventId: "evt-1", actor: "cf-access-subject-123", tenantId: "tenant-a", resourceId: "key-a",
  action: "tenant:suspend", reasonCode: "operator_request", now
});
assert.deepEqual(saved, {
  eventId: "evt-1", actor: "cf-access-subject-123", tenantId: "tenant-a", resourceId: "key-a",
  action: "tenant:suspend", reasonCode: "operator_request", createdAt: now
});
const row = raw.prepare("SELECT * FROM hero_trust_operator_audit WHERE event_id = ?").get("evt-1");
assert.equal(row.actor_subject, "cf-access-subject-123");
assert.equal(row.tenant_id, "tenant-a");
assert.equal(row.resource_id, "key-a");
assert.equal(row.action, "tenant:suspend");
assert.equal(Object.hasOwn(row, "token"), false);
assert.equal(Object.hasOwn(row, "jwt"), false);
await assert.rejects(insertOperatorAuditEvent(db, {
  eventId: "evt-1", actor: "cf-access-subject-123", action: "tenant:read",
  reasonCode: "duplicate", now
}));
await assert.rejects(insertOperatorAuditEvent(db, {
  eventId: "evt-2", actor: "actor", tenantId: "bad tenant",
  action: "tenant:suspend", reasonCode: "test", now
}));
await assert.rejects(insertOperatorAuditEvent(db, {
  eventId: "evt-3", actor: "actor", action: "free text with spaces",
  reasonCode: "test", now
}));
await assert.rejects(insertOperatorAuditEvent(db, {
  eventId: "evt-4", actor: "actor\nforged", action: "tenant:read",
  reasonCode: "test", now
}));
await assert.rejects(insertOperatorAuditEvent(db, {
  eventId: "evt-5", actor: "actor", action: "tenant:read",
  reasonCode: "test", now: -1
}));
assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM hero_trust_operator_audit").get().n, 1);
raw.close();
console.log("HERO TRUST operator audit tests passed");

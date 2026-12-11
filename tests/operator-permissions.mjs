import assert from "node:assert/strict";
import { authorizeOperator, OPERATOR_PERMISSIONS } from "../server/operator-permissions.mjs";

const claims = { subject: "operator-123" };
const env = { OPERATOR_PERMISSIONS: JSON.stringify({
  "operator-123": ["tenant:read", "audit:read"],
  "operator-456": ["tenant:manage", "tenant:key:issue", "tenant:key:revoke"]
}) };
assert.equal(authorizeOperator(claims, "tenant:read", env), true);
assert.equal(authorizeOperator(claims, "audit:read", env), true);
assert.equal(authorizeOperator(claims, "tenant:manage", env), false);
assert.equal(authorizeOperator({ subject: "operator-456" }, "tenant:key:issue", env), true);
assert.equal(authorizeOperator({ subject: "operator-456" }, "audit:read", env), false);
assert.equal(authorizeOperator({ subject: "unknown" }, "tenant:read", env), false);
assert.equal(authorizeOperator({ subject: "operator-123" }, "root", env), false);
assert.equal(authorizeOperator({ subject: "operator-123" }, "tenant:read", {}), false);
assert.equal(authorizeOperator({ subject: "operator-123" }, "tenant:read", { OPERATOR_PERMISSIONS: "{" }), false);
assert.equal(authorizeOperator({ subject: "operator-123" }, "tenant:read", { OPERATOR_PERMISSIONS: "[]" }), false);
assert.equal(authorizeOperator({ subject: "operator-123" }, "tenant:read", {
  OPERATOR_PERMISSIONS: JSON.stringify({ "operator-123": ["tenant:read", "tenant:read"] })
}), false);
assert.equal(authorizeOperator({ subject: "operator-123" }, "tenant:read", {
  OPERATOR_PERMISSIONS: JSON.stringify({ "operator-123": ["tenant:read", "superuser"] })
}), false);
assert.equal(authorizeOperator({ subject: "operator-123" }, "tenant:read", {
  OPERATOR_PERMISSIONS: JSON.stringify({ "operator-123": "tenant:read" })
}), false);
assert.equal(authorizeOperator({ subject: "operator-123" }, "tenant:read", {
  OPERATOR_PERMISSIONS: "x".repeat(16_385)
}), false);
assert.equal(authorizeOperator({ subject: "operator-123" }, "tenant:read", {
  OPERATOR_PERMISSIONS: JSON.stringify(Object.fromEntries(OPERATOR_PERMISSIONS.map(p => ["operator-123", [p]])))
}), false);
assert.equal(authorizeOperator({ subject: "" }, "tenant:read", env), false);
assert.equal(authorizeOperator(null, "tenant:read", env), false);
console.log("HERO TRUST operator permission tests passed");

/**
 * Append-only operator audit persistence. Call only after Access JWT verification
 * and permission authorization. This module intentionally has no read/update/delete API.
 */
function safeCode(value, name, max = 100) {
  if (typeof value !== "string" || !/^[A-Za-z0-9][A-Za-z0-9:_-]*$/.test(value) ||
      value.length > max) throw new TypeError("Invalid " + name);
  return value;
}

function actorSubject(value) {
  if (typeof value !== "string" || !value.trim() || value.length > 256 ||
      /[\u0000-\u001f\u007f]/.test(value)) throw new TypeError("Invalid actor subject");
  return value;
}

export async function insertOperatorAuditEvent(db, {
  eventId, actor, tenantId = null, resourceId = null, action, reasonCode, now = Date.now()
} = {}) {
  if (!Number.isSafeInteger(now) || now < 0) throw new TypeError("Invalid clock");
  const event = safeCode(eventId, "eventId", 128);
  const subject = actorSubject(actor);
  const tenant = tenantId === null ? null : safeCode(tenantId, "tenantId", 128);
  const resource = resourceId === null ? null : safeCode(resourceId, "resourceId", 128);
  const actionValue = safeCode(action, "action", 80);
  const reason = safeCode(reasonCode, "reasonCode", 100);
  await db.prepare(`INSERT INTO hero_trust_operator_audit
    (event_id, actor_subject, tenant_id, resource_id, action, reason_code, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .bind(event, subject, tenant, resource, actionValue, reason, now).run();
  return Object.freeze({
    eventId: event, actor: subject, tenantId: tenant, resourceId: resource,
    action: actionValue, reasonCode: reason, createdAt: now
  });
}

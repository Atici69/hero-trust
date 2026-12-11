/**
 * Operator-only tenant lifecycle services.
 * Callers must pass claims returned by verifyOperatorAccessRequest, never raw JWT claims.
 * All state changes and their audit rows are submitted in one D1 batch.
 */
import { authorizeOperator } from "./operator-permissions.mjs";
import { createTenantApiKey } from "./tenant-auth.mjs";

function requirePermission(claims, permission, env) {
  if (!authorizeOperator(claims, permission, env)) {
    const error = new Error("Forbidden");
    error.status = 403;
    throw error;
  }
}
function code(value, name, max = 128) {
  if (typeof value !== "string" || !/^[A-Za-z0-9][A-Za-z0-9:_-]*$/.test(value) || value.length > max) {
    throw new TypeError("Invalid " + name);
  }
  return value;
}
function actor(claims) {
  return code(claims?.subject, "operator subject", 256);
}
function eventId() {
  return "op_" + crypto.randomUUID().replace(/-/g, "");
}
function auditStatement(db, { id, actorSubject, tenantId, resourceId = null, action, reasonCode, now, condition, conditionArgs = [] }) {
  return db.prepare(`INSERT INTO hero_trust_operator_audit
    (event_id, actor_subject, tenant_id, resource_id, action, reason_code, created_at)
    SELECT ?, ?, ?, ?, ?, ?, ? WHERE ${condition}`)
    .bind(id, actorSubject, tenantId, resourceId, action, reasonCode, now, ...conditionArgs);
}

export async function provisionTenant(db, env, claims, {
  tenantId, name, now = Date.now()
} = {}) {
  requirePermission(claims, "tenant:manage", env);
  const subject = actor(claims), tenant = code(tenantId, "tenantId");
  if (typeof name !== "string" || !name.trim() || name.trim().length > 120 ||
      !Number.isSafeInteger(now) || now < 0) throw new TypeError("Invalid tenant details");
  const id = eventId();
  const results = await db.batch([
    db.prepare(`INSERT INTO hero_trust_tenants
      (tenant_id, display_name, status, created_at, updated_at, operator_event_id)
      VALUES (?, ?, 'active', ?, ?, ?)`).bind(tenant, name.trim(), now, now, id),
    auditStatement(db, { id, actorSubject: subject, tenantId: tenant,
      action: "tenant:create", reasonCode: "operator_request", now,
      condition: "EXISTS (SELECT 1 FROM hero_trust_tenants WHERE tenant_id = ? AND operator_event_id = ?)",
      conditionArgs: [tenant, id] })
  ]);
  if (Number(results?.[0]?.meta?.changes ?? 0) !== 1) throw new Error("Tenant creation failed");
  return { tenantId: tenant, status: "active", createdAt: now };
}

export async function changeTenantStatus(db, env, claims, {
  tenantId, status, now = Date.now()
} = {}) {
  requirePermission(claims, "tenant:manage", env);
  const subject = actor(claims), tenant = code(tenantId, "tenantId");
  if (!["active", "suspended"].includes(status) || !Number.isSafeInteger(now) || now < 0) {
    throw new TypeError("Invalid tenant status request");
  }
  const action = status === "suspended" ? "tenant:suspend" : "tenant:activate";
  const event = eventId();
  const results = await db.batch([
    db.prepare(`UPDATE hero_trust_tenants SET status = ?, updated_at = ?, operator_event_id = ?
      WHERE tenant_id = ? AND status <> ?`).bind(status, now, event, tenant, status),
    auditStatement(db, { id: event, actorSubject: subject, tenantId: tenant,
      action, reasonCode: "operator_request", now,
      condition: "EXISTS (SELECT 1 FROM hero_trust_tenants WHERE tenant_id = ? AND operator_event_id = ?)",
      conditionArgs: [tenant, event] })
  ]);
  return Number(results?.[0]?.meta?.changes ?? 0) === 1;
}

export async function issueTenantKey(db, env, claims, {
  tenantId, keyId, scopes, now = Date.now(), expiresAt = null,
  cryptoApi = globalThis.crypto
} = {}) {
  requirePermission(claims, "tenant:key:issue", env);
  const subject = actor(claims), tenant = code(tenantId, "tenantId");
  const issued = await createTenantApiKey({ tenantId: tenant, keyId, scopes, now, expiresAt, cryptoApi });
  const record = issued.record;
  const event = eventId();
  const results = await db.batch([
    db.prepare(`INSERT INTO hero_trust_tenant_api_keys
      (key_id, tenant_id, key_hash, scopes_json, created_at, expires_at, revoked_at, operator_event_id)
      SELECT ?, ?, ?, ?, ?, ?, NULL, ?
      WHERE EXISTS (SELECT 1 FROM hero_trust_tenants WHERE tenant_id = ? AND status = 'active')`)
      .bind(record.keyId, record.tenantId, record.keyHash, JSON.stringify(record.scopes),
        record.createdAt, record.expiresAt, event, tenant),
    auditStatement(db, { id: event, actorSubject: subject, tenantId: tenant,
      resourceId: record.keyId, action: "tenant:key:issue", reasonCode: "operator_request", now,
      condition: "EXISTS (SELECT 1 FROM hero_trust_tenant_api_keys WHERE key_id = ? AND tenant_id = ? AND operator_event_id = ?)",
      conditionArgs: [record.keyId, tenant, event] })
  ]);
  if (Number(results?.[0]?.meta?.changes ?? 0) !== 1) throw new Error("Tenant is not active or key issue failed");
  return Object.freeze({ keyId: record.keyId, tenantId: tenant, token: issued.token,
    scopes: [...record.scopes], expiresAt: record.expiresAt });
}

export async function revokeTenantKey(db, env, claims, {
  tenantId, keyId, now = Date.now()
} = {}) {
  requirePermission(claims, "tenant:key:revoke", env);
  const subject = actor(claims), tenant = code(tenantId, "tenantId"), key = code(keyId, "keyId");
  const event = eventId();
  if (!Number.isSafeInteger(now) || now < 0) throw new TypeError("Invalid clock");
  const results = await db.batch([
    db.prepare(`UPDATE hero_trust_tenant_api_keys SET revoked_at = ?, operator_event_id = ?
      WHERE tenant_id = ? AND key_id = ? AND revoked_at IS NULL`).bind(now, event, tenant, key),
    auditStatement(db, { id: event, actorSubject: subject, tenantId: tenant,
      resourceId: key, action: "tenant:key:revoke", reasonCode: "operator_request", now,
      condition: "EXISTS (SELECT 1 FROM hero_trust_tenant_api_keys WHERE key_id = ? AND tenant_id = ? AND operator_event_id = ?)",
      conditionArgs: [key, tenant, event] })
  ]);
  return Number(results?.[0]?.meta?.changes ?? 0) === 1;
}


function pageSize(value = 50) {
  if (!Number.isSafeInteger(value) || value < 1 || value > 100) throw new TypeError("Invalid page size");
  return value;
}

function encodePageCursor(kind, createdAt, id) {
  const bytes = new TextEncoder().encode(JSON.stringify({ v: 1, k: kind, t: Number(createdAt), i: id }));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\\+/g, "-").replace(/\\//g, "_").replace(/=+$/g, "");
}

function decodePageCursor(value, kind) {
  if (value == null) return null;
  if (typeof value !== "string" || value.length < 1 || value.length > 512 ||
      !/^[A-Za-z0-9_-]+$/.test(value)) throw new TypeError("Invalid page cursor");
  try {
    const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
    const binary = atob(base64 + "=".repeat((4 - base64.length % 4) % 4));
    const bytes = Uint8Array.from(binary, character => character.charCodeAt(0));
    const payload = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    if (!payload || Object.keys(payload).sort().join(",") !== "i,k,t,v" ||
        payload.v !== 1 || payload.k !== kind || !Number.isSafeInteger(payload.t) ||
        payload.t < 0 || typeof payload.i !== "string" ||
        !/^[A-Za-z0-9][A-Za-z0-9:_-]{0,127}$/.test(payload.i)) {
      throw new Error("invalid_cursor_payload");
    }
    return payload;
  } catch {
    throw new TypeError("Invalid page cursor");
  }
}

function makePage(rows, limit, kind, mapRow) {
  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const items = pageRows.map(mapRow);
  const last = pageRows.at(-1);
  return Object.freeze({
    items,
    nextCursor: hasMore && last ? encodePageCursor(kind, last.created_at, last.cursor_id) : null
  });
}

export async function listTenants(db, env, claims, { limit = 50, cursor = null } = {}) {
  requirePermission(claims, "tenant:read", env);
  const size = pageSize(limit), after = decodePageCursor(cursor, "tenants");
  const where = after ? "WHERE (created_at < ? OR (created_at = ? AND tenant_id > ?))" : "";
  const args = after ? [after.t, after.t, after.i, size + 1] : [size + 1];
  const result = await db.prepare(`SELECT tenant_id, display_name, status, created_at, updated_at,
      tenant_id AS cursor_id
    FROM hero_trust_tenants ${where}
    ORDER BY created_at DESC, tenant_id ASC LIMIT ?`).bind(...args).all();
  return makePage(result?.results ?? [], size, "tenants", row => Object.freeze({
    tenantId: row.tenant_id, name: row.display_name, status: row.status,
    createdAt: Number(row.created_at), updatedAt: Number(row.updated_at)
  }));
}

export async function listOperatorAuditEvents(db, env, claims, { limit = 50, cursor = null } = {}) {
  requirePermission(claims, "audit:read", env);
  const size = pageSize(limit), after = decodePageCursor(cursor, "audit");
  const where = after ? "WHERE (created_at < ? OR (created_at = ? AND event_id < ?))" : "";
  const args = after ? [after.t, after.t, after.i, size + 1] : [size + 1];
  const result = await db.prepare(`SELECT event_id, actor_subject, tenant_id, resource_id, action, reason_code,
      created_at, event_id AS cursor_id
    FROM hero_trust_operator_audit ${where}
    ORDER BY created_at DESC, event_id DESC LIMIT ?`).bind(...args).all();
  return makePage(result?.results ?? [], size, "audit", row => Object.freeze({
    eventId: row.event_id, actor: row.actor_subject, tenantId: row.tenant_id,
    resourceId: row.resource_id, action: row.action, reasonCode: row.reason_code, createdAt: Number(row.created_at)
  }));
}

export async function rotateTenantKey(db, env, claims, {
  tenantId, oldKeyId, newKeyId, scopes, now = Date.now(), expiresAt = null,
  cryptoApi = globalThis.crypto
} = {}) {
  requirePermission(claims, "tenant:key:issue", env);
  requirePermission(claims, "tenant:key:revoke", env);
  const subject = actor(claims), tenant = code(tenantId, "tenantId");
  const oldKey = code(oldKeyId, "oldKeyId"), nextKey = code(newKeyId, "newKeyId");
  if (oldKey === nextKey || !Number.isSafeInteger(now) || now < 0) {
    throw new TypeError("Invalid key rotation request");
  }
  const issued = await createTenantApiKey({
    tenantId: tenant, keyId: nextKey, scopes, now, expiresAt, cryptoApi
  });
  const record = issued.record;
  const revokeEvent = eventId(), issueEvent = eventId();
  const results = await db.batch([
    db.prepare(`UPDATE hero_trust_tenant_api_keys SET revoked_at = ?, operator_event_id = ?
      WHERE tenant_id = ? AND key_id = ? AND revoked_at IS NULL
      AND EXISTS (SELECT 1 FROM hero_trust_tenants WHERE tenant_id = ? AND status = 'active')`)
      .bind(now, revokeEvent, tenant, oldKey, tenant),
    db.prepare(`INSERT INTO hero_trust_tenant_api_keys
      (key_id, tenant_id, key_hash, scopes_json, created_at, expires_at, revoked_at, operator_event_id)
      SELECT ?, ?, ?, ?, ?, ?, NULL, ?
      WHERE EXISTS (SELECT 1 FROM hero_trust_tenants WHERE tenant_id = ? AND status = 'active')
      AND EXISTS (SELECT 1 FROM hero_trust_tenant_api_keys
        WHERE tenant_id = ? AND key_id = ? AND revoked_at = ? AND operator_event_id = ?)`)
      .bind(record.keyId, record.tenantId, record.keyHash, JSON.stringify(record.scopes),
        record.createdAt, record.expiresAt, issueEvent, tenant, tenant, oldKey, now, revokeEvent),
    auditStatement(db, { id: revokeEvent, actorSubject: subject, tenantId: tenant,
      resourceId: oldKey, action: "tenant:key:rotate_revoke", reasonCode: "operator_request", now,
      condition: "EXISTS (SELECT 1 FROM hero_trust_tenant_api_keys WHERE tenant_id = ? AND key_id = ? AND operator_event_id = ?)",
      conditionArgs: [tenant, oldKey, revokeEvent] }),
    auditStatement(db, { id: issueEvent, actorSubject: subject, tenantId: tenant,
      resourceId: nextKey, action: "tenant:key:rotate_issue", reasonCode: "operator_request", now,
      condition: "EXISTS (SELECT 1 FROM hero_trust_tenant_api_keys WHERE tenant_id = ? AND key_id = ? AND operator_event_id = ?)",
      conditionArgs: [tenant, nextKey, issueEvent] })
  ]);
  if (Number(results?.[0]?.meta?.changes ?? 0) !== 1 ||
      Number(results?.[1]?.meta?.changes ?? 0) !== 1) {
    const error = new Error("Key rotation could not be completed");
    error.status = 409;
    throw error;
  }
  return Object.freeze({ oldKeyId: oldKey, keyId: record.keyId, tenantId: tenant,
    token: issued.token, scopes: [...record.scopes], expiresAt: record.expiresAt });
}


export async function listTenantKeys(db, env, claims, {
  tenantId, limit = 50, cursor = null
} = {}) {
  requirePermission(claims, "tenant:read", env);
  const tenant = code(tenantId, "tenantId"), size = pageSize(limit);
  const after = decodePageCursor(cursor, "keys:" + tenant);
  const where = after
    ? "AND (created_at < ? OR (created_at = ? AND key_id > ?))"
    : "";
  const args = after
    ? [tenant, after.t, after.t, after.i, size + 1]
    : [tenant, size + 1];
  const result = await db.prepare(`SELECT key_id, scopes_json, created_at, expires_at, revoked_at,
      key_id AS cursor_id
    FROM hero_trust_tenant_api_keys WHERE tenant_id = ? ${where}
    ORDER BY created_at DESC, key_id ASC LIMIT ?`).bind(...args).all();
  return makePage(result?.results ?? [], size, "keys:" + tenant, row => {
    let scopes;
    try {
      scopes = JSON.parse(row.scopes_json);
      if (!Array.isArray(scopes) || scopes.length > 20 ||
          scopes.some(scope => typeof scope !== "string" || !/^[A-Za-z0-9][A-Za-z0-9:_-]{0,63}$/.test(scope))) {
        throw new Error("invalid_scopes");
      }
    } catch {
      throw new Error("Stored API key metadata is invalid");
    }
    return Object.freeze({
      keyId: row.key_id, tenantId: tenant, scopes,
      createdAt: Number(row.created_at),
      expiresAt: row.expires_at === null ? null : Number(row.expires_at),
      revokedAt: row.revoked_at === null ? null : Number(row.revoked_at)
    });
  });
}

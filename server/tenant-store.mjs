/**
 * HERO TRUST tenant registry primitives.
 * Provisioning and suspension are operator-only operations; never expose them
 * through tenant-authenticated public API routes.
 */
function tenantCode(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9][A-Za-z0-9:_-]{0,127}$/.test(value)) {
    throw new TypeError("Invalid tenantId");
  }
  return value;
}

function displayName(value) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > 120) {
    throw new TypeError("Invalid tenant display name");
  }
  return value.trim();
}

export async function createTenant(db, {
  tenantId, name, now = Date.now()
} = {}) {
  if (!Number.isSafeInteger(now) || now < 0) throw new TypeError("Invalid clock");
  const tenant = tenantCode(tenantId);
  const label = displayName(name);
  await db.prepare(`INSERT INTO hero_trust_tenants
    (tenant_id, display_name, status, created_at, updated_at)
    VALUES (?, ?, 'active', ?, ?)`)
    .bind(tenant, label, now, now).run();
  return Object.freeze({ tenantId: tenant, name: label, status: "active", createdAt: now });
}

export async function getTenant(db, tenantId) {
  const row = await db.prepare(`SELECT tenant_id, display_name, status, created_at, updated_at
    FROM hero_trust_tenants WHERE tenant_id = ? LIMIT 1`)
    .bind(tenantCode(tenantId)).first();
  if (!row) return null;
  return Object.freeze({
    tenantId: row.tenant_id,
    name: row.display_name,
    status: row.status,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at)
  });
}

export async function setTenantStatus(db, {
  tenantId, status, now = Date.now()
} = {}) {
  if (status !== "active" && status !== "suspended") throw new TypeError("Invalid tenant status");
  if (!Number.isSafeInteger(now) || now < 0) throw new TypeError("Invalid clock");
  const result = await db.prepare(`UPDATE hero_trust_tenants SET status = ?, updated_at = ?
    WHERE tenant_id = ? AND status <> ?`)
    .bind(status, now, tenantCode(tenantId), status).run();
  return Number(result?.meta?.changes ?? result?.changes ?? 0) === 1;
}

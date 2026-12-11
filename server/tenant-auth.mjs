/**
 * HERO TRUST tenant API-key primitives.
 *
 * Keys are high-entropy bearer credentials. Only SHA-256 digests are stored.
 * Issue and revoke keys from trusted operator tooling, never from public clients.
 */
const encoder = new TextEncoder();
const PREFIX = "ht_live_";

function base64Url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function code(value, name, max = 128) {
  if (typeof value !== "string" || !/^[A-Za-z0-9][A-Za-z0-9:_-]*$/.test(value) || value.length > max) {
    throw new TypeError("Invalid " + name);
  }
  return value;
}

function scopes(value) {
  if (!Array.isArray(value) || value.length < 1 || value.length > 20) {
    throw new TypeError("Invalid scopes");
  }
  return [...new Set(value.map(item => code(item, "scope", 64)))].sort();
}

export async function hashTenantApiKey(token, cryptoApi = globalThis.crypto) {
  if (typeof token !== "string" || !token.startsWith(PREFIX) ||
      token.length < 40 || token.length > 128 || !cryptoApi?.subtle) {
    throw new TypeError("Invalid tenant API key");
  }
  const digest = await cryptoApi.subtle.digest("SHA-256", encoder.encode(token));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

/** Creates a one-time display secret and a hash-only persistence record. */
export async function createTenantApiKey({
  tenantId, keyId, scopes: requestedScopes, now = Date.now(),
  expiresAt = null, cryptoApi = globalThis.crypto
} = {}) {
  if (!cryptoApi?.getRandomValues || !Number.isFinite(now) ||
      (expiresAt !== null && (!Number.isFinite(expiresAt) || expiresAt <= now))) {
    throw new TypeError("Invalid API key configuration");
  }
  const tenant = code(tenantId, "tenantId");
  const id = code(keyId, "keyId");
  const allowedScopes = scopes(requestedScopes);
  const random = new Uint8Array(32);
  cryptoApi.getRandomValues(random);
  const token = PREFIX + base64Url(random);
  const keyHash = await hashTenantApiKey(token, cryptoApi);
  return Object.freeze({
    token,
    record: Object.freeze({
      keyId: id,
      tenantId: tenant,
      keyHash,
      scopes: Object.freeze(allowedScopes),
      createdAt: now,
      expiresAt
    })
  });
}

/** Persist only the hash; the plaintext token is returned once to the operator. */
export async function insertTenantApiKey(db, record) {
  if (!record || typeof record !== "object") throw new TypeError("Invalid key record");
  const tenant = code(record.tenantId, "tenantId");
  const keyId = code(record.keyId, "keyId");
  const keyHash = code(record.keyHash, "keyHash", 64);
  if (!/^[a-f0-9]{64}$/.test(keyHash) || !Number.isFinite(record.createdAt) ||
      (record.expiresAt !== null && !Number.isFinite(record.expiresAt))) {
    throw new TypeError("Invalid key record");
  }
  const allowed = scopes(record.scopes);
  const tenantRow = await db.prepare("SELECT status FROM hero_trust_tenants WHERE tenant_id = ? LIMIT 1").bind(tenant).first();
  if (!tenantRow || tenantRow.status !== "active") throw new Error("Tenant is not active");
  await db.prepare(`INSERT INTO hero_trust_tenant_api_keys
    (key_id, tenant_id, key_hash, scopes_json, created_at, expires_at, revoked_at)
    VALUES (?, ?, ?, ?, ?, ?, NULL)`)
    .bind(keyId, tenant, keyHash, JSON.stringify(allowed), record.createdAt, record.expiresAt).run();
}

/** Returns a tenant identity only for an active, unexpired key with the required scope. */
export async function authenticateTenantApiKey(db, token, requiredScope, {
  now = Date.now(), cryptoApi = globalThis.crypto
} = {}) {
  if (!Number.isFinite(now)) throw new TypeError("Invalid clock");
  const scope = code(requiredScope, "requiredScope", 64);
  let keyHash;
  try { keyHash = await hashTenantApiKey(token, cryptoApi); }
  catch { return null; }
  const row = await db.prepare(`SELECT k.key_id, k.tenant_id, k.scopes_json, k.expires_at, k.revoked_at
    FROM hero_trust_tenant_api_keys k
    INNER JOIN hero_trust_tenants t ON t.tenant_id = k.tenant_id
    WHERE k.key_hash = ? AND t.status = ? LIMIT 1`).bind(keyHash, "active").first();
  if (!row || (row.revoked_at !== null && row.revoked_at !== undefined) ||
      (row.expires_at !== null && row.expires_at !== undefined && Number(row.expires_at) <= now)) return null;
  let granted;
  try { granted = scopes(JSON.parse(row.scopes_json)); } catch { return null; }
  try { code(row.tenant_id, "tenantId"); code(row.key_id, "keyId"); } catch { return null; }
  if (!granted.includes(scope)) return null;
  return Object.freeze({ tenantId: row.tenant_id, keyId: row.key_id, scopes: Object.freeze(granted) });
}

/**
 * Framework-neutral Request adapter. The caller must use the returned tenant
 * context; never accept tenantId or subjectId from request JSON/query params.
 * Missing, malformed, expired, revoked and under-scoped credentials all fail closed.
 */
export async function authenticateTenantRequest(request, db, requiredScope, options = {}) {
  const authorization = request?.headers?.get?.("authorization");
  if (typeof authorization !== "string" || authorization.length > 256) return null;
  const match = /^Bearer (ht_live_[A-Za-z0-9_-]{43})$/.exec(authorization);
  if (!match) return null;
  return authenticateTenantApiKey(db, match[1], requiredScope, options);
}

export async function revokeTenantApiKey(db, { tenantId, keyId, now = Date.now() } = {}) {
  if (!Number.isFinite(now)) throw new TypeError("Invalid clock");
  const result = await db.prepare(`UPDATE hero_trust_tenant_api_keys SET revoked_at = ?
    WHERE tenant_id = ? AND key_id = ? AND revoked_at IS NULL`)
    .bind(now, code(tenantId, "tenantId"), code(keyId, "keyId")).run();
  return Number(result?.meta?.changes ?? result?.changes ?? 0) === 1;
}

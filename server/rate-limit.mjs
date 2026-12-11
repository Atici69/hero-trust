/**
 * Atomic D1 fixed-window rate limiting.
 * Only a keyed HMAC-SHA-256 digest of the trusted subject is persisted.
 */
const encoder = new TextEncoder();

async function subjectDigest(subject, hmacKey, cryptoApi = globalThis.crypto) {
  if (typeof subject !== "string" || !subject || subject.length > 128 || !cryptoApi?.subtle ||
      typeof hmacKey !== "string" || !/^[a-f0-9]{64}$/.test(hmacKey)) {
    throw new TypeError("Invalid rate-limit subject or HMAC key");
  }
  const keyBytes = Uint8Array.from(hmacKey.match(/.{2}/g), byte => Number.parseInt(byte, 16));
  const key = await cryptoApi.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const digest = await cryptoApi.subtle.sign("HMAC", key, encoder.encode(subject));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

export async function consumeRateLimit(db, {
  tenantId, subjectId, bucket, limit, windowMs = 60_000,
  now = Date.now(), hmacKey, cryptoApi = globalThis.crypto
} = {}) {
  if (typeof tenantId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9:_-]{0,127}$/.test(tenantId) ||
      typeof bucket !== "string" || !/^[a-z][a-z0-9_-]{0,31}$/.test(bucket) ||
      !Number.isSafeInteger(limit) || limit < 1 || limit > 10_000 ||
      !Number.isSafeInteger(windowMs) || windowMs < 1_000 || windowMs > 3_600_000 ||
      !Number.isSafeInteger(now) || now < 0) throw new TypeError("Invalid rate-limit configuration");
  const hash = await subjectDigest(subjectId, hmacKey, cryptoApi);
  const windowStart = Math.floor(now / windowMs) * windowMs;
  const expiresAt = windowStart + windowMs * 2;
  const row = await db.prepare(`INSERT INTO hero_trust_rate_limits
    (tenant_id, subject_hash, bucket, window_start, request_count, expires_at)
    VALUES (?, ?, ?, ?, 1, ?)
    ON CONFLICT(tenant_id, subject_hash, bucket) DO UPDATE SET
      request_count = CASE WHEN hero_trust_rate_limits.window_start = excluded.window_start
        THEN hero_trust_rate_limits.request_count + 1 ELSE 1 END,
      window_start = excluded.window_start,
      expires_at = excluded.expires_at
    RETURNING request_count`)
    .bind(tenantId, hash, bucket, windowStart, expiresAt).first();
  if (!row || !Number.isSafeInteger(Number(row.request_count))) throw new Error("Rate limit storage unavailable");
  return Object.freeze({
    allowed: Number(row.request_count) <= limit,
    count: Number(row.request_count),
    limit,
    resetAt: windowStart + windowMs
  });
}

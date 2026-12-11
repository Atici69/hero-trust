/**
 * Cloudflare Access JWT verifier used by the Worker operator routes.
 * The verifier fails closed when configuration or token validation is unavailable.
 */
const encoder = new TextEncoder();
const MAX_TOKEN_LENGTH = 16_384;
const JWKS_CACHE_TTL_MS = 5 * 60_000;
const jwksCache = new Map();

function decodePart(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value)) throw new Error("malformed_token");
  const padded = value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - value.length % 4) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, char => char.charCodeAt(0));
}

function parseJsonPart(value) {
  const parsed = JSON.parse(new TextDecoder().decode(decodePart(value)));
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("malformed_token");
  return parsed;
}

function issuerFor(teamDomain) {
  if (typeof teamDomain !== "string" || !/^[a-z0-9-]+\.cloudflareaccess\.com$/.test(teamDomain)) return null;
  return "https://" + teamDomain;
}

async function loadJwks(issuer, fetcher, now, force = false) {
  const cached = jwksCache.get(issuer);
  if (!force && cached && cached.expiresAt > now) return cached.keys;
  const response = await fetcher(issuer + "/cdn-cgi/access/certs", {
    method: "GET", headers: { accept: "application/json" },
    signal: AbortSignal.timeout(3000)
  });
  if (!response?.ok) throw new Error("jwks_unavailable");
  const document = await response.json();
  if (!document || !Array.isArray(document.keys) || document.keys.length < 1 || document.keys.length > 32) {
    throw new Error("invalid_jwks");
  }
  const keys = new Map();
  for (const jwk of document.keys) {
    if (jwk?.kty !== "RSA" || jwk?.alg !== "RS256" || jwk?.use !== "sig" ||
        typeof jwk.kid !== "string" || !jwk.kid || keys.has(jwk.kid)) continue;
    keys.set(jwk.kid, jwk);
  }
  if (keys.size === 0) throw new Error("invalid_jwks");
  jwksCache.set(issuer, { keys, expiresAt: now + JWKS_CACHE_TTL_MS });
  return keys;
}

/**
 * Returns verified operator claims or null. OPERATOR_SUBJECTS is a comma-separated
 * exact-subject allowlist configured outside source control. No email/header role is trusted.
 */
export async function verifyOperatorAccessRequest(request, env, {
  now = Date.now(), fetcher = globalThis.fetch, cryptoApi = globalThis.crypto
} = {}) {
  try {
    if (!Number.isFinite(now) || typeof fetcher !== "function" || !cryptoApi?.subtle) return null;
    const issuer = issuerFor(env?.ACCESS_TEAM_DOMAIN);
    const audience = env?.ACCESS_AUD;
    const allowlist = typeof env?.OPERATOR_SUBJECTS === "string"
      ? env.OPERATOR_SUBJECTS.split(",").map(value => value.trim()).filter(Boolean)
      : [];
    if (!issuer || typeof audience !== "string" || !audience || audience.length > 256 || allowlist.length === 0) return null;
    const token = request?.headers?.get?.("cf-access-jwt-assertion");
    if (typeof token !== "string" || token.length > MAX_TOKEN_LENGTH) return null;
    const parts = token.split(".");
    if (parts.length !== 3 || parts.some(part => !part)) return null;
    const header = parseJsonPart(parts[0]);
    const claims = parseJsonPart(parts[1]);
    if (header.alg !== "RS256" || typeof header.kid !== "string" || !header.kid ||
        header.typ !== "JWT") return null;
    const keys = await loadJwks(issuer, fetcher, now);
    let jwk = keys.get(header.kid);
    if (!jwk) jwk = (await loadJwks(issuer, fetcher, now, true)).get(header.kid);
    if (!jwk) return null;
    const key = await cryptoApi.subtle.importKey("jwk", jwk,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    const validSignature = await cryptoApi.subtle.verify(
      { name: "RSASSA-PKCS1-v1_5" }, key, decodePart(parts[2]), encoder.encode(parts[0] + "." + parts[1]));
    if (!validSignature) return null;
    const seconds = Math.floor(now / 1000);
    const validAudience = claims.aud === audience || (Array.isArray(claims.aud) && claims.aud.includes(audience));
    if (claims.iss !== issuer || !validAudience || !Number.isFinite(claims.exp) || claims.exp <= seconds ||
        (claims.nbf !== undefined && (!Number.isFinite(claims.nbf) || claims.nbf > seconds)) ||
        typeof claims.sub !== "string" || !claims.sub || claims.sub.length > 256 ||
        !allowlist.includes(claims.sub)) return null;
    return Object.freeze({ subject: claims.sub, issuer, audience });
  } catch {
    return null;
  }
}

// Test helper only: clear process-local JWKS cache between isolated test cases.
export function clearOperatorJwksCacheForTests() { jwksCache.clear(); }

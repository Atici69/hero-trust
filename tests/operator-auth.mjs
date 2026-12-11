import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { verifyOperatorAccessRequest, clearOperatorJwksCacheForTests } from "../server/operator-auth.mjs";

const issuer = "https://sample-team.cloudflareaccess.com";
const env = { ACCESS_TEAM_DOMAIN: "sample-team.cloudflareaccess.com", ACCESS_AUD: "app-audience", OPERATOR_SUBJECTS: "operator-123,operator-456" };
const now = 1_800_000_000_000;
const pair = await webcrypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
const publicJwk = await webcrypto.subtle.exportKey("jwk", pair.publicKey);
Object.assign(publicJwk, { kid: "key-1", alg: "RS256", use: "sig" });
let fetchCount = 0;
const fetcher = async url => {
  fetchCount++;
  assert.equal(url, issuer + "/cdn-cgi/access/certs");
  return { ok: true, async json() { return { keys: [publicJwk] }; } };
};
const b64 = value => btoa(typeof value === "string" ? value : String.fromCharCode(...value)).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
async function token(claimOverrides = {}, headerOverrides = {}) {
  const header = { alg: "RS256", typ: "JWT", kid: "key-1", ...headerOverrides };
  const claims = { iss: issuer, aud: "app-audience", sub: "operator-123", iat: now / 1000, exp: now / 1000 + 300, ...claimOverrides };
  const input = b64(JSON.stringify(header)) + "." + b64(JSON.stringify(claims));
  const signature = new Uint8Array(await webcrypto.subtle.sign({ name: "RSASSA-PKCS1-v1_5" }, pair.privateKey, new TextEncoder().encode(input)));
  return input + "." + b64(signature);
}
const request = value => new Request("https://operator.herotrust.test/operator/v1/tenants", { headers: value ? { "cf-access-jwt-assertion": value } : {} });

clearOperatorJwksCacheForTests();
let result = await verifyOperatorAccessRequest(request(await token()), env, { now, fetcher, cryptoApi: webcrypto });
assert.deepEqual({ subject: result?.subject, issuer: result?.issuer, audience: result?.audience }, { subject: "operator-123", issuer, audience: "app-audience" });
assert.equal(fetchCount, 1);

// Cached JWKS is reused for subsequent valid assertions.
assert.equal((await verifyOperatorAccessRequest(request(await token()), env, { now: now + 1000, fetcher, cryptoApi: webcrypto }))?.subject, "operator-123");
assert.equal(fetchCount, 1);

// Missing token/configuration, invalid claims and unauthorized subjects all deny.
assert.equal(await verifyOperatorAccessRequest(request(null), env, { now, fetcher, cryptoApi: webcrypto }), null);
assert.equal(await verifyOperatorAccessRequest(request(await token({ iss: "https://attacker.cloudflareaccess.com" })), env, { now, fetcher, cryptoApi: webcrypto }), null);
assert.equal(await verifyOperatorAccessRequest(request(await token({ aud: "wrong-audience" })), env, { now, fetcher, cryptoApi: webcrypto }), null);
assert.equal(await verifyOperatorAccessRequest(request(await token({ exp: now / 1000 })), env, { now, fetcher, cryptoApi: webcrypto }), null);
assert.equal(await verifyOperatorAccessRequest(request(await token({ nbf: now / 1000 + 60 })), env, { now, fetcher, cryptoApi: webcrypto }), null);
assert.equal(await verifyOperatorAccessRequest(request(await token({ sub: "not-allowlisted" })), env, { now, fetcher, cryptoApi: webcrypto }), null);
assert.equal(await verifyOperatorAccessRequest(request(await token({}, { alg: "HS256" })), env, { now, fetcher, cryptoApi: webcrypto }), null);
assert.equal(await verifyOperatorAccessRequest(request(await token({}, { typ: "NOT-JWT" })), env, { now, fetcher, cryptoApi: webcrypto }), null);
assert.equal(await verifyOperatorAccessRequest(request(await token()), { ...env, ACCESS_AUD: "" }, { now, fetcher, cryptoApi: webcrypto }), null);
assert.equal(await verifyOperatorAccessRequest(request(await token()), { ...env, OPERATOR_SUBJECTS: "" }, { now, fetcher, cryptoApi: webcrypto }), null);

// Invalid signatures and JWKS outages fail closed.
const valid = await token();
const tampered = valid.slice(0, -2) + (valid.endsWith("A") ? "B" : "A");
assert.equal(await verifyOperatorAccessRequest(request(tampered), env, { now, fetcher, cryptoApi: webcrypto }), null);
clearOperatorJwksCacheForTests();
assert.equal(await verifyOperatorAccessRequest(request(valid), env, { now, fetcher: async () => ({ ok: false }), cryptoApi: webcrypto }), null);


assert.equal((await verifyOperatorAccessRequest(request(await token({ aud: ["other", "app-audience"] })), env, { now, fetcher, cryptoApi: webcrypto }))?.subject, "operator-123");

// Unknown kid forces a JWKS refresh and accepts the newly rotated signing key.
const pair2 = await webcrypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
const jwk2 = await webcrypto.subtle.exportKey("jwk", pair2.publicKey);
Object.assign(jwk2, { kid: "key-2", alg: "RS256", use: "sig" });
let publishedKeys = [publicJwk];
let rotationFetches = 0;
const rotatingFetcher = async () => {
  rotationFetches++;
  return { ok: true, async json() { return { keys: publishedKeys }; } };
};
async function rotatedToken() {
  const input = b64(JSON.stringify({ alg: "RS256", typ: "JWT", kid: "key-2" })) + "." +
    b64(JSON.stringify({ iss: issuer, aud: "app-audience", sub: "operator-123",
      exp: now / 1000 + 300, nbf: now / 1000 - 1 }));
  const signature = new Uint8Array(await webcrypto.subtle.sign(
    { name: "RSASSA-PKCS1-v1_5" }, pair2.privateKey, new TextEncoder().encode(input)));
  return input + "." + b64(signature);
}
clearOperatorJwksCacheForTests();
assert.equal((await verifyOperatorAccessRequest(request(await token()), env, { now, fetcher: rotatingFetcher, cryptoApi: webcrypto }))?.subject, "operator-123");
publishedKeys = [jwk2];
assert.equal((await verifyOperatorAccessRequest(request(await rotatedToken()), env, { now: now + 1000, fetcher: rotatingFetcher, cryptoApi: webcrypto }))?.subject, "operator-123");
assert.equal(rotationFetches, 2);

console.log("HERO TRUST operator JWT tests passed");

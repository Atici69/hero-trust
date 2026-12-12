const MAX_MEDIA_BYTES = 8 * 1024 * 1024;
const ALLOWED_PURPOSES = new Set(["driver_onboarding", "passenger_identity"]);
const MIME_SIGNATURES = Object.freeze({
  "image/jpeg": bytes => bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff,
  "image/png": bytes => bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 &&
    bytes[2] === 0x4e && bytes[3] === 0x47 && bytes[4] === 0x0d && bytes[5] === 0x0a &&
    bytes[6] === 0x1a && bytes[7] === 0x0a,
  "image/webp": bytes => bytes.length >= 12 &&
    String.fromCharCode(...bytes.subarray(0, 4)) === "RIFF" &&
    String.fromCharCode(...bytes.subarray(8, 12)) === "WEBP"
});

function validCode(value, max = 128) {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9:_-]*$/.test(value) && value.length <= max;
}

function toHex(bytes) {
  return Array.from(bytes, value => value.toString(16).padStart(2, "0")).join("");
}

function toBase64Url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

/** Generate a one-time, high-entropy upload capability. Persist only its SHA-256 digest. */
export async function createPrivateMediaCapability({ cryptoApi = globalThis.crypto } = {}) {
  if (!cryptoApi?.getRandomValues || !cryptoApi?.subtle) throw new Error("secure_random_unavailable");
  const random = new Uint8Array(32);
  cryptoApi.getRandomValues(random);
  const token = "htm_" + toBase64Url(random);
  const digest = await cryptoApi.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return Object.freeze({ token, capabilityHash: toHex(new Uint8Array(digest)) });
}

/** Validate trusted server-side context before a capability is persisted. */
export function validatePrivateMediaContext({
  tenantId, subjectId, challengeHash, purpose, now, expiresAt
} = {}) {
  if (!validCode(tenantId) || !validCode(subjectId) ||
      typeof challengeHash !== "string" || !/^[a-f0-9]{64}$/.test(challengeHash) ||
      !ALLOWED_PURPOSES.has(purpose) || !Number.isSafeInteger(now) ||
      !Number.isSafeInteger(expiresAt) || expiresAt <= now ||
      expiresAt - now > 5 * 60_000) {
    throw new TypeError("private_media_context_invalid");
  }
  return true;
}

/** Bounded byte-level media validation; never trust a client MIME declaration alone. */
export function validatePrivateMediaBytes(bytes, declaredContentType, {
  maxBytes = MAX_MEDIA_BYTES
} = {}) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 12 ||
      !Number.isSafeInteger(maxBytes) || maxBytes < 12 || maxBytes > MAX_MEDIA_BYTES ||
      bytes.byteLength > maxBytes) {
    throw new TypeError("private_media_size_invalid");
  }
  const signatureCheck = MIME_SIGNATURES[declaredContentType];
  if (!signatureCheck || !signatureCheck(bytes)) {
    throw new TypeError("private_media_format_invalid");
  }
  return Object.freeze({
    contentType: declaredContentType,
    byteSize: bytes.byteLength,
    sha256InputBytes: bytes.byteLength
  });
}

/** Hash an upload capability for constant-time-independent lookup by digest. */
export async function hashPrivateMediaCapability(token, cryptoApi = globalThis.crypto) {
  if (typeof token !== "string" || !/^htm_[A-Za-z0-9_-]{43}$/.test(token) || !cryptoApi?.subtle) {
    throw new TypeError("private_media_capability_invalid");
  }
  const digest = await cryptoApi.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return toHex(new Uint8Array(digest));
}

export const PRIVATE_MEDIA_MAX_BYTES = MAX_MEDIA_BYTES;

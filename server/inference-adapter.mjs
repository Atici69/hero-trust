/**
 * Provider-neutral, server-to-server inference adapter contract.
 *
 * This module is deliberately not wired to a public route. It forwards only
 * an opaque, short-lived media handle; raw media never enters Worker memory.
 * The provider response is an untrusted signed envelope until the trusted
 * key registry verifies it.
 */

const MAX_RESPONSE_BYTES = 16_384;
const encoder = new TextEncoder();

function fail(code) {
  return Object.freeze({ ok: false, status: "pending_review", reason: code });
}

function validOpaque(value, max = 128) {
  return typeof value === "string" && value.length > 0 && value.length <= max &&
    /^[A-Za-z0-9._:-]+$/.test(value);
}

function validBaseUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password &&
      !url.hash && !url.search;
  } catch {
    return false;
  }
}

async function readBoundedJson(response, maxBytes) {
  if (!response?.body || !response.ok) return null;
  const type = (response.headers.get("content-type") || "").split(";", 1)[0].trim().toLowerCase();
  if (type !== "application/json") return null;

  const declared = response.headers.get("content-length");
  if (declared !== null && (!/^(0|[1-9][0-9]*)$/.test(declared) || Number(declared) > maxBytes)) {
    try { await response.body.cancel(); } catch {}
    return null;
  }

  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    const parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Calls an approved private inference endpoint exactly once.
 * No automatic retries are performed: replay safety belongs to a separately
 * specified provider idempotency protocol. All failures are non-diagnostic.
 */
export async function requestInferenceEvidence({
  endpoint,
  bearerToken,
  requestId,
  tenantId,
  subject,
  challengeId,
  purpose,
  mediaHandle,
  timeoutMs = 5_000,
  fetchImpl = globalThis.fetch
} = {}) {
  if (!validBaseUrl(endpoint) || typeof bearerToken !== "string" ||
      bearerToken.length < 32 || bearerToken.length > 4096 ||
      !validOpaque(requestId) || !validOpaque(tenantId) ||
      !validOpaque(subject) || !validOpaque(challengeId) ||
      !["driver_onboarding", "passenger_identity"].includes(purpose) ||
      !validOpaque(mediaHandle, 256) ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 250 || timeoutMs > 120_000 ||
      typeof fetchImpl !== "function") {
    return fail("inference_configuration_invalid");
  }

  const controller = new AbortController();
  let timer;
  const timeoutPromise = new Promise(resolve => {
    timer = setTimeout(() => {
      controller.abort();
      resolve({ timedOut: true });
    }, timeoutMs);
  });

  try {
    const fetchResult = await Promise.race([
      fetchImpl(endpoint, {
        method: "POST",
        redirect: "error",
        signal: controller.signal,
        headers: {
          "authorization": `Bearer ${bearerToken}`,
          "content-type": "application/json",
          "accept": "application/json",
          "x-hero-trust-request-id": requestId
        },
        body: JSON.stringify({
          protocol: "hero-trust-inference-v1",
          requestId,
          tenantId,
          subject,
          challengeId,
          purpose,
          mediaHandle
        })
      }).then(response => ({ response }), () => ({ requestFailed: true })),
      timeoutPromise
    ]);
    if (fetchResult.timedOut) return fail("inference_timeout");
    if (fetchResult.requestFailed) return fail("inference_unavailable");
    const response = fetchResult.response;
    if (!response?.ok) {
      try { response?.body?.cancel().catch(() => {}); } catch {}
      return fail("inference_unavailable");
    }

    const readResult = await Promise.race([
      readBoundedJson(response, MAX_RESPONSE_BYTES).then(envelope => ({ envelope })),
      timeoutPromise
    ]);
    if (readResult.timedOut) {
      try { response.body?.cancel().catch(() => {}); } catch {}
      return fail("inference_timeout");
    }
    const envelope = readResult.envelope;
  if (!envelope || Object.keys(envelope).sort().join(",") !==
      ["keyId", "signature", "signedPayload"].sort().join(",") ||
      !validOpaque(envelope.keyId, 64) ||
      typeof envelope.signature !== "string" || envelope.signature.length > 128 ||
      typeof envelope.signedPayload !== "string" ||
      encoder.encode(envelope.signedPayload).byteLength < 2 ||
      encoder.encode(envelope.signedPayload).byteLength > MAX_RESPONSE_BYTES) {
    return fail("inference_response_invalid");
  }

  return Object.freeze({
    ok: true,
    status: "unverified",
    requestId,
    keyId: envelope.keyId,
    signature: envelope.signature,
    signedPayload: envelope.signedPayload
  });
  } finally {
    clearTimeout(timer);
  }
}

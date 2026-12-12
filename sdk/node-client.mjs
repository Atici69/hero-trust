const SUBJECT_RE = /^[A-Za-z0-9][A-Za-z0-9:_-]{0,127}$/;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9:_-]{0,127}$/;
const PURPOSES = new Set(["driver_onboarding", "passenger_identity"]);
const MAX_RESPONSE_BYTES = 8192;

export class HeroTrustApiError extends Error {
  constructor(status, code) {
    super("HERO TRUST API request failed");
    this.name = "HeroTrustApiError";
    this.status = status;
    this.code = code;
  }
}

function validateSubject(subjectRef) {
  if (typeof subjectRef !== "string" || !SUBJECT_RE.test(subjectRef)) {
    throw new TypeError("subjectRef must be an opaque server-generated reference");
  }
}

function validateBaseUrl(value) {
  const url = new URL(value);
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if ((url.protocol !== "https:" && !(local && url.protocol === "http:")) ||
      url.username || url.password || url.search || url.hash) {
    throw new TypeError("baseUrl must be an HTTPS origin without credentials, query or fragment");
  }
  return url.toString().replace(/\/$/, "");
}

async function readJson(response) {
  const type = response.headers.get("content-type") || "";
  if (!type.toLowerCase().startsWith("application/json")) {
    throw new HeroTrustApiError(response.status, "invalid_response");
  }
  if (!response.body) throw new HeroTrustApiError(response.status, "invalid_response");

  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_RESPONSE_BYTES) {
        await reader.cancel().catch(() => {});
        throw new HeroTrustApiError(response.status, "response_too_large");
      }
      chunks.push(value);
    }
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
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new HeroTrustApiError(response.status, "invalid_response");
  }
}

/**
 * Server-side HERO TRUST client.
 * Never instantiate this class in browser code or a mobile application.
 * The tenant API key must remain in server-side secret storage.
 */
export class HeroTrustClient {
  constructor({ baseUrl, apiKey, fetchImpl = globalThis.fetch, timeoutMs = 5000 }) {
    this.baseUrl = validateBaseUrl(baseUrl);
    if (typeof apiKey !== "string" || !/^ht_live_[A-Za-z0-9_-]{32,}$/.test(apiKey)) {
      throw new TypeError("A valid server-side HERO TRUST API key is required");
    }
    if (typeof fetchImpl !== "function") throw new TypeError("fetchImpl must be a function");
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 30000) {
      throw new TypeError("timeoutMs must be between 100 and 30000");
    }
    this.apiKey = apiKey;
    this.fetchImpl = fetchImpl;
    this.timeoutMs = timeoutMs;
  }

  async request(path, { method, subjectRef, body, signal } = {}) {
    validateSubject(subjectRef);
    const timeoutSignal = AbortSignal.timeout(this.timeoutMs);
    const requestSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
    let response;
    try {
      response = await this.fetchImpl(this.baseUrl + path, {
        method,
        redirect: "error",
        signal: requestSignal,
        headers: {
          authorization: `Bearer ${this.apiKey}`,
          "x-hero-trust-subject": subjectRef,
          ...(body ? { "content-type": "application/json" } : {})
        },
        ...(body ? { body: JSON.stringify(body) } : {})
      });
    } catch {
      // Do not include fetch exceptions: they may contain URLs or request details.
      throw new HeroTrustApiError(0, "network_error");
    }

    const payload = await readJson(response);
    if (!response.ok) {
      const code = typeof payload?.error === "string" &&
        /^[a-z][a-z0-9_]{0,63}$/.test(payload.error) ? payload.error : "request_failed";
      throw new HeroTrustApiError(response.status, code);
    }
    return payload;
  }

  async createChallenge({ subjectRef, purpose, signal }) {
    if (!PURPOSES.has(purpose)) throw new TypeError("Unsupported challenge purpose");
    return this.request("/v1/challenges", {
      method: "POST", subjectRef, signal, body: { purpose }
    });
  }

  async getVerification({ subjectRef, verificationId, signal }) {
    if (typeof verificationId !== "string" || !ID_RE.test(verificationId)) {
      throw new TypeError("Invalid verificationId");
    }
    return this.request("/v1/verifications/" + encodeURIComponent(verificationId), {
      method: "GET", subjectRef, signal
    });
  }
}

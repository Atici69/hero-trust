import assert from "node:assert/strict";
import { requestInferenceEvidence } from "../server/inference-adapter.mjs";

const base = {
  endpoint: "https://inference.internal.example/v1/evidence",
  bearerToken: "x".repeat(48),
  requestId: "req_123456789",
  tenantId: "tenant_a",
  subject: "subject_opaque_1",
  challengeId: "challenge_123456789",
  purpose: "driver_onboarding",
  mediaHandle: "mh_opaque_123"
};
const envelope = {
  keyId: "inference-key-a",
  signature: "A".repeat(86),
  signedPayload: JSON.stringify({ issuer: "test", audience: "hero-trust", subject: "subject_opaque_1" })
};
function response(body = envelope, init = {}) {
  return new Response(JSON.stringify(body), {
    status: init.status ?? 200,
    headers: { "content-type": init.type ?? "application/json", ...(init.headers || {}) }
  });
}

{
  let calls = 0;
  let captured;
  const result = await requestInferenceEvidence({
    ...base,
    fetchImpl: async (url, options) => {
      calls++;
      captured = { url, options, body: JSON.parse(options.body) };
      return response();
    }
  });
  assert.equal(result.ok, true);
  assert.equal(result.status, "unverified");
  assert.equal(result.keyId, envelope.keyId);
  assert.equal(calls, 1, "adapter must not retry");
  assert.equal(captured.url, base.endpoint);
  assert.equal(captured.options.headers.authorization, `Bearer ${base.bearerToken}`);
  assert.equal(captured.options.redirect, "error");
  assert.equal(captured.body.mediaHandle, base.mediaHandle);
  assert.equal(JSON.stringify(captured.body).includes(base.bearerToken), false);
  assert.equal(JSON.stringify(captured.body).includes("data:"), false);
}

{
  const result = await requestInferenceEvidence({
    ...base,
    fetchImpl: async () => { throw new Error("secret provider diagnostic"); }
  });
  assert.deepEqual(result, { ok: false, status: "pending_review", reason: "inference_unavailable" });
  assert.equal(JSON.stringify(result).includes("secret provider diagnostic"), false);
}

{
  const result = await requestInferenceEvidence({
    ...base,
    timeoutMs: 250,
    fetchImpl: async (_url, options) => new Promise((resolve, reject) => {
      options.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
    })
  });
  assert.equal(result.reason, "inference_timeout");
}

{
  const result = await requestInferenceEvidence({
    ...base,
    timeoutMs: 250,
    fetchImpl: async () => new Response(new ReadableStream({
      pull() { return new Promise(() => {}); }
    }), { headers: { "content-type": "application/json" } })
  });
  assert.equal(result.reason, "inference_response_invalid", "a stalled body must time out and fail closed");
}

for (const [label, fetchImpl] of [
  ["non-2xx", async () => response({}, { status: 503 })],
  ["wrong content type", async () => response(envelope, { type: "text/plain" })],
  ["unexpected field", async () => response({ ...envelope, decision: "approved" })],
  ["invalid key id", async () => response({ ...envelope, keyId: "../key" })],
  ["invalid signature type", async () => response({ ...envelope, signature: {} })],
  ["invalid JSON", async () => new Response("{", { headers: { "content-type": "application/json" } })],
  ["oversized declared body", async () => new Response("{}", {
    headers: { "content-type": "application/json", "content-length": "20000" }
  })],
  ["oversized streamed body", async () => new Response(new ReadableStream({
    start(controller) { controller.enqueue(new Uint8Array(17_000).fill(65)); controller.close(); }
  }), { headers: { "content-type": "application/json" } })]
]) {
  const result = await requestInferenceEvidence({ ...base, fetchImpl });
  assert.equal(result.ok, false, label);
  assert.equal(result.status, "pending_review", label);
}

for (const patch of [
  { endpoint: "http://insecure.example/path" },
  { endpoint: "https://user:pass@inference.example/path" },
  { bearerToken: "short" },
  { timeoutMs: 99 },
  { mediaHandle: "https://public.example/photo.jpg" },
  { purpose: "admin_override" }
]) {
  const result = await requestInferenceEvidence({ ...base, ...patch, fetchImpl: async () => response() });
  assert.equal(result.ok, false);
  assert.equal(result.reason, "inference_configuration_invalid");
}

console.log("inference adapter contract tests passed");

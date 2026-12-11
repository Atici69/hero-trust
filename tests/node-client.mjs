import assert from "node:assert/strict";
import { HeroTrustClient, HeroTrustApiError } from "../sdk/node-client.mjs";

const apiKey = "ht_live_" + "a".repeat(40);
const calls = [];
const client = new HeroTrustClient({
  baseUrl: "https://sandbox.example.test/",
  apiKey,
  fetchImpl: async (url, init) => {
    calls.push({ url, init });
    return new Response(JSON.stringify({
      challenge_id: "ch_123",
      actions: ["turn_left", "blink"],
      purpose: "driver_onboarding",
      issued_at: "2026-01-01T00:00:00.000Z",
      expires_at: "2026-01-01T00:01:30.000Z"
    }), { status: 201, headers: { "content-type": "application/json" } });
  }
});

const challenge = await client.createChallenge({
  subjectRef: "driver_opaque_123",
  purpose: "driver_onboarding"
});
assert.equal(challenge.challenge_id, "ch_123");
assert.equal(calls.length, 1);
assert.equal(calls[0].url, "https://sandbox.example.test/v1/challenges");
assert.equal(calls[0].init.method, "POST");
assert.equal(calls[0].init.redirect, "error");
assert.equal(calls[0].init.headers.authorization, `Bearer ${apiKey}`);
assert.equal(calls[0].init.headers["x-hero-trust-subject"], "driver_opaque_123");
assert.deepEqual(JSON.parse(calls[0].init.body), { purpose: "driver_onboarding" });

let invalid = new HeroTrustClient({
  baseUrl: "https://sandbox.example.test",
  apiKey,
  fetchImpl: async () => new Response(JSON.stringify({
    verification_id: "ver_123", status: "pending_review",
    reason_code: "awaiting_inference", created_at: "2026-01-01T00:00:00.000Z"
  }), { status: 200, headers: { "content-type": "application/json" } })
});
const status = await invalid.getVerification({ subjectRef: "driver_opaque_123", verificationId: "ver_123" });
assert.equal(status.status, "pending_review");

assert.throws(() => new HeroTrustClient({
  baseUrl: "http://public.example.test", apiKey
}), /HTTPS/);
assert.throws(() => new HeroTrustClient({
  baseUrl: "https://sandbox.example.test", apiKey: "short"
}), /API key/);
await assert.rejects(
  () => client.createChallenge({ subjectRef: "Yakup name", purpose: "driver_onboarding" }),
  /opaque server-generated/
);
await assert.rejects(
  () => client.createChallenge({ subjectRef: "driver_1", purpose: "unknown" }),
  /Unsupported challenge/
);

let retries = 0;
const failClosed = new HeroTrustClient({
  baseUrl: "https://sandbox.example.test",
  apiKey,
  fetchImpl: async () => {
    retries++;
    return new Response(JSON.stringify({ error: "inference_not_configured" }), {
      status: 503, headers: { "content-type": "application/json" }
    });
  }
});
await assert.rejects(
  () => failClosed.createChallenge({ subjectRef: "driver_1", purpose: "driver_onboarding" }),
  error => error instanceof HeroTrustApiError && error.status === 503 &&
    error.code === "inference_not_configured"
);
assert.equal(retries, 1, "SDK must not retry API requests automatically");

console.log("HERO TRUST Node SDK tests passed");

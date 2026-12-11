# HERO TRUST — Inference adapter contract

**Status:** provider-neutral transport contract and synthetic tests only. It is not wired to a public route and does not enable media ingestion or identity decisions.

## Request contract

The Worker calls one preconfigured HTTPS endpoint from server-side code. It sends:

- protocol version: `hero-trust-inference-v1`
- one server-generated request ID
- authenticated tenant and opaque subject context
- server-created challenge ID and approved purpose
- an opaque, short-lived media handle (not a URL, object key, or raw media bytes)

The request uses a server-held bearer credential, strict JSON content type, redirects disabled, and a bounded timeout. The credential must be stored as a Worker secret and never appear in source control, APKs, browser bundles, responses, or logs.

## Response contract

The provider returns exactly:

```json
{
  "keyId": "inference-key-a",
  "signedPayload": "{...exact UTF-8 JSON bytes signed by provider...}",
  "signature": "base64url-ed25519-signature"
}
```

The adapter treats this as **unverified**. The caller must pass the exact signed payload, signature, and transport-authenticated key ID to `verifyTrustedInferenceEvidence`. The end-user client cannot choose the key ID. The signed claims must bind issuer, audience, tenant, subject, challenge, issue/expiry times and an exact provenance object containing model artifact ID and SHA-256 digest, model version, preprocessing version, liveness-method version, face-comparison version, threshold-policy version and evaluation-report version.

## Required signed model provenance

Before an inference result can be considered, the signed payload must identify immutable, versioned provenance for:

- model artifact identifier and cryptographic digest;
- model release/version;
- preprocessing pipeline and version;
- liveness method and version;
- face-comparison method and version;
- decision-threshold policy/version;
- evaluation report/version and applicable operating conditions.

A version string alone is not evidence of accuracy. Independent evaluation must document false-accept/false-reject behavior, demographic performance, spoof resistance, device/environment limitations, calibration, and change-control. No model is selected or endorsed by this repository.

## Failure semantics

- The adapter makes exactly one request and does not retry. Any future retry requires a provider-enforced idempotency contract and explicit replay analysis.
- Timeout, network failure, non-success status, malformed JSON, unexpected fields, invalid content type and oversized response all produce a generic fail-closed result.
- Provider error bodies and exception messages are never returned or logged.
- The adapter has no in-memory circuit breaker: Worker isolates are ephemeral and an isolate-local counter is not a reliable distributed control. Before production, use an explicitly designed shared/durable circuit-breaker or provider-side admission control, with fail-closed behavior and operational alarms.
- The public verification endpoint remains disabled. The adapter output alone can never approve a verification.

## Media and privacy boundary

No raw image/video/audio is accepted by this adapter. A media handle is only a placeholder contract for a future private-media pipeline. That pipeline remains blocked on lawful basis, notice, purpose limitation, access controls, encryption, region/vendor selection, retention, deletion verification, incident procedures and qualified privacy/legal approval. Do not use real people's biometric media in development tests.

## Current implementation and evidence

- `server/inference-adapter.mjs` implements bounded HTTPS request/response handling, server-side bearer authentication, timeout, strict response shape and no automatic retries.
- `tests/inference-adapter.mjs` covers the success envelope, no-retry behavior, timeout, network errors, non-2xx, content-type, malformed/extra/oversized response and invalid configuration.
- Returned evidence is marked `unverified`; trusted key/signature/claim verification remains a separate mandatory step.
- No provider endpoint, bearer secret, signer, model, media store or production deployment is configured.

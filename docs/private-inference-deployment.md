# HERO TRUST private inference deployment runbook

**Do not switch on production verification yet.** This runbook describes the required deployment wiring. The repository intentionally has no approved biometric model weights or independent evaluation report; the Python process will refuse to start until those are supplied and approved.

## 1. Cloudflare Worker

Create a private R2 bucket (do not enable `r2.dev`, public access, or public custom domains) and bind it to the Worker as:

- Binding: `PRIVATE_MEDIA_BUCKET`
- Bucket: your private HERO TRUST media bucket

The binding name must match the code exactly. Keep D1 binding `DB` and apply migrations through `0014_private_media_inference_handles.sql` before deploying the updated Worker.

Set the following Worker variables/secrets in Cloudflare:

| Name | Type | Purpose |
|---|---|---|
| `INFERENCE_SERVICE_URL` | Variable | Full HTTPS URL ending in `/internal/v1/inference-evidence` |
| `INFERENCE_SERVICE_TOKEN` | Secret | Random 32+ byte shared secret; Worker → Python authentication |
| `INFERENCE_MEDIA_TOKEN` | Secret | Separate random 32+ byte shared secret; Python → Worker private media consume/delete authentication |
| `INFERENCE_TRUSTED_KEYS` | Secret | JSON trusted Ed25519 public-key registry |

Use different random values for the two tokens. The `INFERENCE_MEDIA_TOKEN` value must be identical in the Worker and Python service. Never put either token in source control, client apps, or browser code.

Example secret setup with Wrangler (run locally; enter secret values interactively):

```sh
wrangler secret put INFERENCE_SERVICE_TOKEN
wrangler secret put INFERENCE_MEDIA_TOKEN
wrangler secret put INFERENCE_TRUSTED_KEYS
wrangler secret put RATE_LIMIT_HMAC_KEY
```

Set `INFERENCE_SERVICE_URL` as a Worker variable in the dashboard or Wrangler configuration. Use the complete private service URL, not just its hostname.

## 2. Python private inference service

Build the container from the `biometric-engine` directory:

```sh
docker build -t hero-trust-private-inference .
```

Deploy it to a private container service with HTTPS ingress restricted to the HERO TRUST Worker/approved network path. Do not expose this service as a public unauthenticated API. Mount the model directory read-only and mount the Ed25519 private key from a secret manager, not from the image.

Required Python environment:

| Name | Example/meaning |
|---|---|
| `HERO_TRUST_MODEL_DIR` | Read-only model artifact directory |
| `INFERENCE_SIGNING_KEY_FILE` | Mounted PEM private-key path |
| `INFERENCE_KEY_ID` | Key ID matching the Worker trusted-key entry |
| `INFERENCE_ISSUER` | Exact issuer configured in trusted-key registry |
| `INFERENCE_AUDIENCE` | Exact audience configured in trusted-key registry |
| `LIVENESS_THRESHOLD` | Independently calibrated 0–1 threshold |
| `FACE_MATCH_THRESHOLD` | Independently calibrated 0–1 threshold |
| `MIN_DETECTION_CONFIDENCE` | Independently calibrated 0–1 threshold |
| `MODEL_EVALUATION_APPROVED` | Must remain unset/false until independent approval |
| `HERO_TRUST_WORKER_INTERNAL_URL` | `https://hero-trust.herotaksi.workers.dev` |
| `INFERENCE_MEDIA_TOKEN` | Same secret as the Worker |
| `INFERENCE_SERVICE_TOKEN` | Same secret as the Worker |
| `MEDIA_TRANSFER_TIMEOUT_SECONDS` | Optional; defaults to 30 |

The four required ONNX files are `detector.onnx`, `liveness.onnx`, `embedding.onnx`, and `pose.onnx`. The matching manifest must contain exact SHA-256 digests and all required provenance versions. These artifacts are not currently supplied by this repository.

## 3. Trusted public key registration

The Worker receives only the Ed25519 public key. Generate its raw public bytes from the mounted private key in a secure environment, then base64url-encode them without padding as the JWK `x` value. Register an entry with this exact shape:

```json
[
  {
    "kid": "your-key-id",
    "issuer": "your-configured-issuer",
    "audience": "hero-trust",
    "notBefore": 1797033600000,
    "notAfter": 1828569600000,
    "publicKeyJwk": {
      "kty": "OKP",
      "crv": "Ed25519",
      "x": "43-character-base64url-public-key"
    }
  }
]
```

Replace all example values with actual key material and validity timestamps. Never include the private key or a JWK `d` parameter in `INFERENCE_TRUSTED_KEYS`.

## 4. Activation sequence

1. Provision the private R2 bucket and binding.
2. Apply D1 migrations through 0014.
3. Deploy the Worker with the two service secrets and trusted public-key registry.
4. Deploy the private Python container with the matching secrets.
5. Verify private service authentication, consume-once behavior, deletion retries, signature verification and atomic D1 persistence using synthetic fixtures.
6. Complete lawful-basis, KVKK notice/consent, retention/deletion, access, incident-response and independent biometric performance/spoof/demographic evaluation reviews.
7. Only after all approvals and real model artifacts are in place, set `MODEL_EVALUATION_APPROVED=true`, configure calibrated thresholds, and enable tenant use.

A successful `/healthz` response only proves the Worker is running. It does not prove the Python service, model artifacts or biometric decision path are live. Any missing configuration or failed deletion must remain fail-closed.

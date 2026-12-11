# HERO TRUST — Trusted inference key operations

**Status:** verifier-side key-registry implementation and synthetic tests exist. No inference service, production key, Worker secret/variable or deployment is configured.

## Registry format

The Worker environment variable `INFERENCE_TRUSTED_KEYS` is a JSON array. Each entry has exactly these fields:

```json
[
  {
    "kid": "inference-2026-a",
    "issuer": "approved-inference-service",
    "audience": "hero-trust",
    "notBefore": 1800000000000,
    "notAfter": 1800086400000,
    "publicKeyJwk": {
      "kty": "OKP",
      "crv": "Ed25519",
      "x": "BASE64URL_ENCODED_PUBLIC_KEY"
    }
  }
]
```

The timestamps above are illustrative only. Use actual approved UTC epoch-millisecond values when configuring a non-production environment. The registry is limited to eight entries and 16 KiB. Each key ID must be unique. Only public Ed25519 JWK material is accepted; private `d` material is rejected.

Public keys are not signing secrets, but configuration integrity is security-critical. Restrict who can change Worker variables, review every change, and retain a controlled change record. The inference service's Ed25519 private key must remain only in its protected key-management environment and must never enter this repository, Worker variables, mobile apps, logs or test artifacts.

## Verification contract

- `keyId` must be obtained from the authenticated private service-to-service inference envelope. Never accept a key ID selected by a passenger/driver client.
- The verifier selects a key by exact `kid`, enforces its `notBefore` / `notAfter` window, and checks the signed payload against the configured issuer and audience.
- Authenticated tenant/subject/challenge context must be supplied by the server-side workflow; it must not be copied from untrusted client claims.
- Unknown, duplicate, malformed, inactive or expired keys fail closed to `pending_review`.
- The signed payload is verified over its exact UTF-8 bytes; do not parse and re-serialize before signature verification.
- Key configuration is a trust root. Do not fetch arbitrary JWKS URLs or accept keys supplied by the inference payload itself.

## Rotation procedure

1. Generate a new Ed25519 key pair in the inference service's protected key-management environment.
2. Keep the private key there; export only the public JWK.
3. Add a new unique `kid` entry to the trusted registry with an approved activation time.
4. Deploy the verifier registry first, then switch the inference signer to the new key.
5. Keep the old public key active only for the documented overlap needed for in-flight evidence, with a fixed `notAfter`.
6. Confirm new-key verification and old-key overlap using synthetic signed test payloads in non-production.
7. Remove the old key after the overlap window; verify old-key payloads now fail closed.
8. For suspected compromise, revoke the affected key immediately by removing it or setting an already-expired validity window, then investigate affected decisions and rotate dependent credentials.

Do not extend overlap indefinitely. Record key owner, purpose, creation, activation, expiry, revocation and incident contact in the organization's key inventory.

## Current code and test coverage

- `verifyTrustedInferenceEvidence` validates the configured registry, exact key ID, Ed25519 public JWK shape, issuer/audience and validity window before delegating to the signed-payload verifier.
- Synthetic tests cover valid signatures, two-key overlap, new-key use, unknown IDs, not-yet-active/expired keys, issuer/audience/subject mismatch, duplicate IDs, malformed config, private-key rejection and invalid key IDs.
- No public route calls this verifier yet. No inference signer or production key exists.
- This is a key-trust primitive, not a complete inference service, model evaluation, liveness implementation or production approval.

# HERO TRUST

Independent identity-verification infrastructure. Hero Taksi is the first planned integration, not the product boundary.

## Current status

The repository contains a security and persistence foundation plus an initial tenant-authenticated Cloudflare Worker API:
- short-lived, server-generated liveness challenges;
- Ed25519 signed inference-evidence verification;
- fail-closed evidence policy;
- D1 schema and tenant/subject/purpose-bound replay protection;
- operator-only tenant registry with active/suspended status;
- tenant API-key issuance, SHA-256-only storage, scope checks, expiry and revocation;
- tenant- and subject-bound challenge creation and verification status lookup routes;
- Cloudflare Access JWT-guarded operator routes for tenant lifecycle, API-key issue/atomic rotation/revoke, and audit listing;
- least-privilege operator permissions and mutation-correlated append-only audit events;
- atomic per-subject/per-tenant challenge rate limits with scheduled cleanup handler;
- first-party native biometric inference runtime foundation in `biometric-engine/`.

**Not production-ready:** trained and independently evaluated biometric model artifacts, private media-upload pipeline, operator management UI, production Cloudflare Access/D1/domain configuration, official government identity verification, and completed KVKK assessment are not included. Verification submission deliberately returns HTTP 503 until trusted inference is configured. Do not use this foundation to make real-world identity or access decisions.

## Development

Requires Node.js 22.5 or later.

```sh
npm run check
npm test
```

The persistence and Worker API tests use Node's built-in `node:sqlite` with an in-memory SQLite database to exercise the D1-compatible SQL contract. They do not validate a deployed Cloudflare environment or biometric accuracy.

The native engine is a separate Python 3.11+ package. See [biometric-engine/README.md](biometric-engine/README.md) for local setup and its model artifact contracts.

## Documentation
- [Architecture and release gates](docs/hero-trust-architecture.md)
- [Master delivery roadmap](docs/delivery-roadmap.md)
- [Threat model and privacy engineering baseline](docs/threat-model.md)
- [Native biometric engine implementation](docs/native-biometric-engine.md)
- [Private media pipeline design — proposal only](docs/private-media-pipeline-design.md)
- [Manual review and appeal policy — proposal only](docs/manual-review-policy.md)
- [Trusted inference key operations — implementation/test baseline only](docs/trusted-inference-key-operations.md)
- [Inference adapter contract — transport only, not wired](docs/inference-adapter-contract.md)
- [Data retention and deletion decision register](docs/data-retention-register.md)
- [API deployment checklist](docs/api-deployment.md)
- [Operator access security and route contract](docs/operator-access-security.md)
- [Biometric data protection and retention release gates](docs/biometric-data-protection.md)
- [Cloudflare setup and deployment template](docs/cloudflare-setup.md)
- [Wrangler configuration template](wrangler.toml.example)
- [Draft OpenAPI contract](docs/hero-trust-openapi.yaml)
- [D1 migrations](migrations/)

## Security

Never trust client-provided biometric scores or pass/fail flags. Production inference keys must be pinned in server-side configuration. Tenant API keys must remain server-side and must never be embedded in mobile/browser applications. The integrating backend must authenticate the end user before asserting `X-Hero-Trust-Subject`. Do not commit secrets or biometric media.

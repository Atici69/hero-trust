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
- API contract, architecture and deployment documentation.

**Not production-ready:** the biometric inference adapter, private media-upload pipeline, operator management UI, production D1/domain deployment, official government identity verification, and completed KVKK assessment are not included. Verification submission deliberately returns HTTP 503 until trusted inference is configured. Do not use this foundation to make real-world identity or access decisions.

## Development

Requires Node.js 22.5 or later.

```sh
npm run check
npm test
```

The persistence and Worker API tests use Node's built-in `node:sqlite` with an in-memory SQLite database to exercise the D1-compatible SQL contract. They do not validate a deployed Cloudflare environment or biometric accuracy.

## Documentation
- [Architecture and release gates](docs/hero-trust-architecture.md)
- [API deployment checklist](docs/api-deployment.md)
- [Draft OpenAPI contract](docs/hero-trust-openapi.yaml)
- [D1 migrations](migrations/)

## Security

Never trust client-provided biometric scores or pass/fail flags. Production inference keys must be pinned in server-side configuration. Tenant API keys must remain server-side and must never be embedded in mobile/browser applications. The integrating backend must authenticate the end user before asserting `X-Hero-Trust-Subject`. Do not commit secrets or biometric media.

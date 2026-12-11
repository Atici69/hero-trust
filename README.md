# HERO TRUST

Independent identity-verification infrastructure. Hero Taksi is the first planned integration, not the product boundary.

## Current status

This repository contains the initial security and persistence foundation:
- short-lived, server-generated liveness challenges;
- Ed25519 signed inference-evidence verification;
- fail-closed evidence policy;
- D1 schema and tenant/subject/purpose-bound replay protection;
- operator-only tenant registry with active/suspended status;
- tenant API-key issuance, hash-only storage, scope checks, expiry and revocation primitives; authentication is rejected immediately when a tenant is suspended;
- draft API contract and architecture notes.

**Not production-ready:** no biometric inference model, production API routes, deployed service, official government identity verification, or completed KVKK assessment is included. Do not use this foundation to make real-world identity or access decisions.

## Development

Requires Node.js 22 or later.

```sh
npm test
```

The persistence tests use Node's built-in `node:sqlite` and an in-memory SQLite database to exercise the D1-compatible SQL contract.

## Documentation
- [Architecture and release gates](docs/hero-trust-architecture.md)
- [Draft OpenAPI contract](docs/hero-trust-openapi.yaml)
- [D1 migration](migrations/0001_hero_trust.sql)
- [Tenant API-key migration](migrations/0002_tenant_api_keys.sql)
- [Tenant registry migration](migrations/0003_tenants.sql)

## Security
Never trust client-provided biometric scores or pass/fail flags. Production inference keys must be pinned in server-side configuration. Do not commit secrets or biometric media. See the architecture document before extending the trust boundary.

# HERO TRUST — Operator access security design

## Status

Partially implemented security foundation. The Worker-side Cloudflare Access JWT verifier, subject-based least-privilege permission checker, and separate metadata-only operator audit table/store are implemented and covered by unit tests. No operator HTTP routes, admin UI, production credentials, or Cloudflare Access configuration are implemented. Tenant provisioning and API-key lifecycle operations remain internal primitives. Do not expose them until every remaining gate below is implemented and tested.

Implemented modules:
- `server/operator-auth.mjs`: verifies Cloudflare Access RS256 JWTs and exact allowlisted subjects.
- `server/operator-permissions.mjs`: checks permissions from the server-side `OPERATOR_PERMISSIONS` JSON environment variable.
- `server/operator-store.mjs` and migration `0004_operator_audit.sql`: append-only operator audit metadata, separate from end-user verification audit events.
- Tests: `tests/operator-auth.mjs`, `tests/operator-permissions.mjs`, and `tests/operator-store.mjs`.

The permission map is keyed by the verified Access JWT `sub`, not email or request data. Example shape (use real subject IDs only in deployment configuration; do not commit them):

```json
{
  "verified-operator-subject": ["tenant:read", "audit:read"],
  "another-verified-subject": ["tenant:manage", "tenant:key:issue", "tenant:key:revoke"]
}
```

These modules are not yet wired into routes. The audit store currently exposes insertion only; operator audit listing and transactional mutation-plus-audit services remain release blockers.

## Security objective

Only explicitly authorized HERO TRUST operators may create, suspend, or reactivate tenants; issue, rotate, and revoke tenant API keys; and inspect tenant-level operational metadata and security audit events.

Tenant API credentials are not operator credentials. A tenant key must never authorize platform-wide administration.

## Recommended identity boundary

Protect a dedicated operator hostname or path with Cloudflare Access and validate the Access JWT again inside the Worker. The Access policy is an outer gate; it does not replace origin-side token verification.

The Worker must:
1. Require the Cf-Access-Jwt-Assertion header on every operator route.
2. Verify the JWT signature using the Cloudflare Access team's published JWKS for the configured team domain.
3. Pin the accepted signing algorithm to RS256; reject none, algorithm substitution, malformed tokens, unknown key IDs, and invalid signatures.
4. Validate exact issuer, configured application audience, exp, nbf when present, and a non-empty subject.
5. Authorize the verified identity against a server-side operator allowlist or explicitly configured Access group claim. Never accept operator email, role, tenant ID, or group from request JSON, query parameters, or unverified headers.
6. Fail closed on missing configuration, JWKS/network errors, invalid claims, or unavailable authorization data. No fallback shared password and no bypass header.
7. Use bounded JWKS caching and support key rotation by kid. Never log JWTs, assertion headers, API keys, or bearer credentials.

All configuration (team domain, audience, allowed operator identities/groups) must be set outside source control using Worker environment configuration/secrets appropriate to its sensitivity. Never commit live values.

## Route and authorization model

Keep operator routes separate from tenant routes, for example under /operator/v1. Each route must call one common operator-authentication guard before reading or mutating data.

Suggested least-privilege permissions: tenant:read, tenant:manage, tenant:key:issue, tenant:key:revoke, audit:read.

Initially, a single tightly controlled operator group may receive all permissions. Keep the permission model explicit so future roles do not require trusting client-supplied role names.

Mutations must:
- validate strict JSON schemas and reject unknown fields;
- use parameterized SQL and server-generated identifiers;
- enforce tenant state and ownership rules in the service layer;
- write an append-only audit event with actor subject, action, target tenant/key ID, timestamp, and a short reason code;
- never include plaintext API keys or raw personal/biometric data in audit records;
- return a newly issued API key only once, with Cache-Control: no-store; never persist or log its plaintext;
- make revoke and suspend operations idempotent where practical.

## Browser/admin UI protections

If an operator browser UI is later added:
- keep it behind the same Cloudflare Access application and Worker-side JWT validation;
- do not place tenant API keys or operator secrets in browser storage or frontend bundles;
- protect state-changing requests against CSRF (same-site policy plus origin validation and an anti-CSRF token where cookie-based sessions are used);
- use restrictive CSP, frame protections, and no permissive CORS;
- require explicit confirmation for tenant suspension and key revocation;
- display a newly issued key only once and warn the operator to store it in an approved secret manager.

## Required tests before routes are enabled

Unit tests must cover missing assertion, malformed JWT, unsupported algorithm, invalid signature, unknown kid; wrong issuer/audience, expired token, future nbf, missing subject; valid signature but non-allowlisted identity/group; missing Access configuration and JWKS retrieval failure (all deny); key rotation with a new kid; tenant credentials rejected on operator routes and Access JWT rejected on tenant routes; each missing operator permission; audit events for successful mutations with no secrets in audit output; and key plaintext returned only at issuance, never by list/read/revoke operations.

Integration tests must run against a non-production Cloudflare Access application and a disposable D1 database. Verify that direct-origin requests without a valid Access assertion are denied.

## Release gate

Do not implement or enable operator routes until the JWT verifier, configuration validation, permission checks, audit trail, rate limits, and tests above are complete. Do not deploy or create real tenant credentials as part of this design-only phase.

## Operator lifecycle service status

The following operator-only service functions are implemented in `server/operator-services.mjs`:
- `provisionTenant`: creates an active tenant and writes an audit event in the same D1 batch.
- `changeTenantStatus`: activates or suspends a tenant and writes an audit event only when the state changes.
- `issueTenantKey`: creates a high-entropy one-time key, stores only its SHA-256 hash, and audits successful issuance.
- `revokeTenantKey`: revokes a tenant-scoped key and audits successful revocation.

Every function checks the verified subject against the required server-side permission. Mutations and audit inserts are batched atomically. These are service-layer functions only: they are not exposed through Worker HTTP routes, and there is no operator dashboard. The plaintext API key is returned only to the trusted caller once; it must not be logged or persisted by caller code.

Read-only operator services are also implemented: `listTenants` requires `tenant:read`, and `listOperatorAuditEvents` requires `audit:read`. Both enforce a bounded page size and return only operational metadata; API-key hashes and plaintext credentials are never included.

# HERO TRUST — Architecture and delivery gates

HERO TRUST is being developed as an independently deployable identity-verification service. Hero Taksi is its first planned integration, not its permanent code boundary.

## Repository separation target

This repository owns the verification service, API contract, tenant isolation, inference adapter, migrations, SDK/client and operational documentation. The Hero Taksi repository will retain camera UX, authenticated account context and a thin API client. Shared verification policy must not remain duplicated across products.

## Current Hero Taksi baseline

- Driver selfie capture stores an encrypted submission as `pending`; it does not currently perform liveness detection or face matching.
- Passenger TCKN handling validates the checksum and stores the value encrypted. A checksum does not prove ownership or query an official registry.
- Driver shift/rest enforcement is server-side and must not be bypassed as part of identity work.

## Trust boundary

1. Capture clients obtain a short-lived, one-use challenge from the server.
2. A trusted inference service performs liveness and face comparison outside untrusted client code.
3. The inference service signs the exact JSON payload with Ed25519. The HERO TRUST server verifies the signature using a pinned public key and binds issuer, audience, subject and challenge ID to authenticated server-side state.
4. The policy engine accepts only evidence objects created by the verifier in-process. Client-supplied scores, `passed` flags and `signatureVerified` booleans are never sufficient.
5. Invalid, expired, replayed or mismatched evidence fails closed to pending review. Challenge consumption and replay protection must be persisted atomically in D1 before production use.

## Signed inference payload contract

The signed UTF-8 JSON payload contains `issuer`, `audience`, `subject`, `challengeId`, `issuedAt`, `expiresAt`, `liveness` and `faceMatch`. Both model results carry a boolean `passed` and a non-empty `modelVersion`. The signature is Ed25519 over the exact payload bytes; do not parse and re-serialize before verification.

The verifier validates cryptographic signature, expiry, request binding and model provenance. The verifier can now resolve a configured Ed25519 public key by an exact key ID from a bounded server-side registry, enforce issuer/audience and key activation/expiry, and support controlled old/new key overlap. It rejects unknown, malformed, duplicate, private-key-bearing and inactive key entries. The isolated D1 store persists one-time challenges as SHA-256 hashes, binds them to tenant/subject/purpose, atomically consumes them with a conditional UPDATE, and enforces one verification per challenge with a UNIQUE constraint plus a composite tenant/subject foreign key. A verification decision can be persisted only from the exact in-process evidence object returned by the signature verifier; the store derives approved/manual-review status itself rather than accepting a caller-provided status. Audit metadata fields are restricted to short code tokens. The D1 challenge primitive is wired to the Worker challenge-creation route. Challenge persistence and its matching audit event are written in one transactional D1 batch, with a unique correlation marker; failure-injection tests confirm both writes roll back together. Challenge issuance and audit are transactional. The store also now provides `recordVerificationAtomically`: a D1 batch conditionally consumes one challenge using a unique per-consumption event marker, inserts a decision derived from verifier-created signed evidence, and writes the matching audit event. Replay, concurrent submission, challenge/evidence time-window binding, exact-operation idempotent retry, conflicting replay rejection and audit-failure rollback are covered by SQLite tests. An exact retry is accepted only when the persisted decision and audit metadata match. The primitive is not wired to the public verification route; concurrent Cloudflare D1 integration testing and the trusted inference/media services remain outstanding. No inference signer, biometric model or official identity assertion is configured or implemented.

## Passenger identity boundary

- TCKN checksum validation detects malformed values only.
- Official name/TCKN/identity status confirmation requires an authorized government interface or legally permitted verification channel.
- Data collection must be purpose-limited, supported by a valid legal basis and transparent notice; biometric processing requires a dedicated KVKK assessment.

## Automatic approval release gates

Automatic approval remains disabled until all of the following are complete:
- Trusted inference runtime deployed behind authenticated private service-to-service access.
- Public verification key pinned and rotated through controlled configuration.
- Challenge issuance, account/role binding, one-time consumption and replay prevention persisted atomically.
- Model versions, thresholds and demographic performance evaluated and documented.
- Real-device anti-spoof, low-light, occlusion, false-reject and recovery tests pass.
- KVKK assessment, retention/deletion, least-privilege access, audit and incident response approved.

## Delivery sequence

The authoritative implementation order, phase gates and verified status are maintained in
[`docs/delivery-roadmap.md`](delivery-roadmap.md). The current code/API-hardening phase is
complete in the draft PR; privacy/legal approval, private media, trusted inference, full
verification transactionality, operator UI, Hero Taksi integration and production release
remain separate unfinished gates.

No live face model, official government identity verification or zero-error guarantee is claimed by this code.


## Tenant API credentials

The tenant registry stores a tenant's stable ID, display name, active/suspended state and timestamps. Provisioning and suspension are operator-only primitives. API-key issuance checks that the tenant exists and is active; every authentication joins against the registry, so suspending a tenant immediately disables all of its keys without deleting audit history. The credential module generates high-entropy bearer keys with a `ht_live_` prefix, returns the plaintext key only at issuance time, and persists only its SHA-256 digest. Credentials can be restricted by scope, expire, and be revoked within their tenant. The repository now includes a framework-neutral `authenticateTenantRequest(request, db, requiredScope)` adapter. It accepts only a strictly formatted `Authorization: Bearer ht_live_…` header and returns a server-derived tenant/key context or `null`; callers must use that returned context and must never trust a tenant ID supplied in request JSON or query parameters. The helper is wired into tenant-authenticated Worker routes. Tenant/key lifecycle operations are exposed through Cloudflare Access-protected operator routes with server-side permissions and audit records. No operator UI or production Cloudflare deployment exists. Never put a tenant API key in a mobile or browser application; tenant credentials belong only on the integrating company's server.

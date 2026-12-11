# HERO TRUST ↔ HeroTaksi integration plan

**Status:** integration contract and target mapping only. No live connection is configured.

## Target application

The current HeroTaksi application repository is `Atici69/hoptaksi`. Its README identifies the product as HeroTaksi and describes the passenger app, driver app and shared Worker server.

The relevant server is `server/worker.js`. The current driver identity workflow already has these routes:

- `POST /api/driver/identity/selfie` — authenticated driver submits a JPEG selfie.
- `GET /api/driver/identity/status` — driver reads the latest identity-review state.
- `GET /api/admin/driver/identity-checks` — administrator lists pending checks.
- `GET /api/admin/driver/identity-check?id=...` — administrator views a submitted selfie and profile photo.
- `POST /api/admin/driver/identity-review` — administrator approves or rejects a pending check.

The existing implementation encrypts selfie bytes with AES-GCM and stores the encrypted submission in D1. Its documented cleanup window is seven days. The current decision is manual administrator review; it does not implement automatic liveness detection or face comparison.

## Integration boundary

HeroTaksi remains responsible for:
- authenticating the passenger or driver;
- owning the user account and role;
- creating a stable opaque, tenant-scoped subject reference from authenticated server-side context;
- camera permissions, user notice and capture experience;
- showing status and providing the existing manual-review fallback.

HERO TRUST remains responsible for:
- tenant API-key authentication;
- issuing short-lived one-use challenges;
- receiving only approved, short-lived private upload references once that pipeline is implemented;
- verifying signed evidence from a trusted inference service;
- binding evidence to tenant, opaque subject, purpose and challenge;
- atomically consuming the challenge and persisting the resulting status and audit event;
- returning only the minimum status metadata to the authorized tenant.

## Planned route mapping

| HeroTaksi integration point | HERO TRUST contract | Current state |
|---|---|---|
| Driver starts identity check | `POST /v1/challenges` with `driver_onboarding` | API route exists; production service not deployed |
| Driver completes guided capture | Private upload authorization and upload completion | Not implemented |
| Trusted service evaluates evidence | Signed Ed25519 inference envelope with required model provenance | Transport/verifier primitives exist; no provider is connected |
| HeroTaksi backend records result | Atomic verification persistence | D1 primitive exists; not wired to public verification route |
| Driver/admin reads status | `GET /v1/verifications/{id}` | Status read route exists; real verification records cannot yet be created through the public API |

## Required implementation sequence

1. Provision a non-production Cloudflare Worker and D1 database; apply all migrations and run D1-specific concurrency/rollback tests.
2. Configure a tenant for HeroTaksi and issue separate least-privilege server credentials. Keep the key in Worker secrets only, never in APKs or browser code.
3. Implement an HMAC-derived opaque subject reference on the authenticated HeroTaksi backend. Do not use a name, phone, email or national identity number.
4. Add a driver challenge endpoint and update the driver app to display the challenge instructions before capture. Keep the current manual review path available.
5. Complete a private, short-lived media upload design and implementation only after privacy/legal review has approved purpose, notice, lawful basis, retention, deletion and processor/region choices.
6. Connect a trusted inference provider behind private server-to-server authentication. Require signed model provenance and independent security/model evaluation.
7. Wire signature verification and atomic challenge consumption to the public verification workflow. Keep uncertain outcomes in manual review.
8. Update the HeroTaksi admin panel to show HERO TRUST status, reason codes and a manual-review/appeal path without exposing raw provider payloads.
9. Run synthetic end-to-end tests, then non-production real-device tests with explicit test consent and approved data handling.
10. Complete independent security review and privacy/legal approval before any production rollout.

## Release safeguards

- Keep the existing HeroTaksi manual selfie review as the fallback until the complete new flow is verified.
- Do not automatically approve a driver from a client-supplied score, client boolean or unsigned provider response.
- Do not place tenant credentials in Android apps or browser bundles.
- Do not send real biometric media to the current HERO TRUST API: the public verification route intentionally returns `503 inference_not_configured`.
- Do not claim that checksum validation or a selfie review is official government identity verification.
- Do not enable production biometric processing until qualified privacy/legal review, security testing and organizational approval are recorded.

## Evidence reviewed

- HeroTaksi repository README: `Atici69/hoptaksi`.
- HeroTaksi identity implementation: `server/worker.js`.
- Existing identity workflow notes: `docs/driver-shifts-identity.md`.
- HERO TRUST API contract: `docs/hero-trust-openapi.yaml`.
- HERO TRUST delivery gates: `docs/delivery-roadmap.md`.


## Staged HeroTaksi bridge status (11 December 2026)

The HeroTaksi repository `Atici69/hoptaksi` now has a draft integration PR:
https://github.com/Atici69/hoptaksi/pull/133

That change adds a server-only, feature-flagged challenge request route:
`POST /api/driver/identity/hero-trust/challenge`.

Current boundaries:
- It is disabled unless `HERO_TRUST_ENABLED=1` is explicitly configured.
- It authenticates the driver in HeroTaksi and derives an opaque subject reference using a Worker-held HMAC secret.
- The tenant API key stays in Worker secret storage; it is never sent to Android/browser clients.
- It requests a short-lived driver-onboarding challenge only.
- It does not upload selfies, create media upload permissions, run inference, or approve drivers.
- The existing encrypted selfie + manual administrator review flow remains unchanged.

The bridge is code preparation, not a live integration. It must remain disabled until the HERO TRUST Worker/API, tenant key, Cloudflare secrets, private media pipeline, trusted inference provider, privacy/legal review, and production security gates are complete.

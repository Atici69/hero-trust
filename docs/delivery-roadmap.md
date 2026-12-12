# HERO TRUST — Master delivery roadmap

This roadmap is the execution order for completing HERO TRUST as an independent verification service. Work is performed in small, reviewable changes on the feature branch. Every phase must pass its automated checks before the next phase is treated as complete.

## Operating rules

- Keep the service fail-closed. Do not accept real biometric media or issue identity decisions until the relevant gates pass.
- Do not store tenant API keys, Access tokens, biometric media, or secrets in source control, mobile apps, browser bundles, logs, or test artifacts.
- Keep Hero Taksi as the first integration, not as a hard dependency of the service.
- Do not merge or deploy production changes merely because unit tests pass.
- Use synthetic test fixtures and disposable non-production infrastructure only.
- No claim of KVKK compliance, biometric accuracy, government identity verification, or production readiness without independent evidence and qualified review.

## Phase 0 — Repository and API hardening <complete>

1. [x] Reconcile architecture, API, OpenAPI and deployment documentation with the actual Worker routes.
2. [x] Review every public and operator route for authentication, authorization, input bounds, error leakage, cache behavior and tenant/subject isolation.
3. [x] Verify challenge creation and audit-event consistency with a transactional D1 batch and injected audit-write failure.
4. [x] Add stable, bounded cursor pagination for operator tenant, key and audit listings.
5. [x] Extend route contract tests to malformed JSON, oversized streaming bodies, unsupported methods, content types and unexpected fields.
6. [x] Run full CI and inspect the final check-run conclusion.

Exit gate: met for the current code/API-hardening scope. All route, store, migration and security regression tests pass; documentation and OpenAPI match the implementation. This does not authorize production deployment or biometric processing.

## Phase 1 — Threat model and privacy engineering

1. [x] Draft assets, trust boundaries, abuse cases and mitigations in `docs/threat-model.md`; independent review remains open.
2. [x] Define tenant/subject data classification and prohibit raw subject, credential, challenge and request-body values in application logs; keep structured operational events metadata-only.
3. Specify retention periods, deletion triggers, backup expiry, incident response and access review owners with qualified privacy/legal input; track decisions in `docs/data-retention-register.md`.
4. Keep raw media ingestion disabled until the required lawful basis, notice and retention decisions are approved.
5. [x] Draft human review, appeal/correction and uncertain-result guardrails in `docs/manual-review-policy.md`; implementation and owner approval remain pending.

Exit gate: threat model reviewed; privacy requirements and retention decisions approved by the responsible organization and qualified counsel. This is not a substitute for legal advice.

## Phase 2 — Private media pipeline (non-production first)

1. [x] Draft provider-neutral private media storage, upload authorization, lifecycle, deletion and test requirements in `docs/private-media-pipeline-design.md`; provider and region selection remain blocked on privacy/legal review.
2. Add short-lived, narrowly scoped upload authorization bound to tenant, subject, challenge, purpose, size and expiry.
3. Enforce byte limits while streaming, content-type allowlists, file signature checks and upload completion validation.
4. Deny public bucket access and prevent media URLs/tokens from appearing in logs or audit records.
5. Implement deletion on success, failure, timeout, cancellation and abandoned upload, with TTL cleanup as a backstop.
6. Add integration tests for cross-tenant access, expired/replayed upload authorization, public access denial and verified deletion.

Exit gate: disposable non-production storage passes all security and deletion tests. Do not upload real people's biometric data during development.

## Phase 3 — Trusted inference adapter

1. [x] Implement a fail-closed trusted Ed25519 key registry with issuer/audience binding and validity windows; document key rotation. Authenticated transport and model provenance remain pending.
2. [x] Add a provider-neutral, versioned server-to-server inference transport contract with HTTPS-only endpoint validation, bearer authentication, bounded response parsing, timeout and no automatic retries; keep it unwired from public routes.
3. Implement the provider's actual liveness and face-comparison service; isolate model runtime from the public Worker.
4. Verify Ed25519 evidence signatures, issuer, audience, tenant, subject, challenge, timestamps and signed model provenance.
5. [x] Add verifier-side public-key overlap/expiry/revocation handling and synthetic rotation tests. The transport has a bounded timeout and no retry; service-side key custody, shared circuit-breaker and operational outage controls remain pending.
6. Evaluate false accept/reject behavior, demographic performance, spoof resistance and real-device conditions with representative, lawfully sourced test data.
7. Keep uncertain cases in manual review; do not treat model scores as proof of legal identity.

Exit gate: independent security review and documented model evaluation pass; no automatic approval before the policy and privacy release gates are approved.

## Phase 4 — Atomic verification workflow

1. [x] Add a D1 batch primitive that atomically consumes a challenge, persists the verifier-derived decision and inserts the corresponding audit event; the public verification route remains disabled.
2. [x] Enforce one-time challenge consumption with a unique per-transaction marker and UNIQUE verification challenge; add replay and rollback regression tests. Concurrent Cloudflare D1 integration testing remains pending.
3. Persist only the minimum verification metadata; keep raw media and derived features outside D1.
4. Add idempotency and safe retry semantics without allowing duplicate decisions.
5. Add status transitions, manual-review queue contract and immutable decision/audit history.
6. Add tenant/subject scoped read tests for every verification resource.

Exit gate: concurrency, replay, failure-injection and migration tests pass against disposable D1 as well as local SQLite.

## Phase 5 — Operator experience and operations

1. Build a minimal operator console using Cloudflare Access and server-side permissions.
2. Provide tenant lifecycle, key issuance/rotation/revocation and audit search with metadata-only views.
3. Add pagination, filters, audit export controls, security alerts and operator access review.
4. Configure monitoring, edge rate limits, alarms, backups, recovery procedures and scheduled cleanup.
5. Test direct-origin denial and Access JWT validation in a non-production Cloudflare environment.

Exit gate: least-privilege operator workflow and operational runbooks are tested; secrets remain outside source control.

## Phase 6 — SDK and Hero Taksi integration

1. [x] Publish a server-side integration contract and minimal Node.js backend SDK/client; never embed tenant credentials in APKs. The SDK enforces HTTPS for non-local origins, bounded timeouts and responses, no automatic retries, opaque subject-reference validation and sanitized errors.
2. Connect Hero Taksi backend to challenge creation and verification status APIs.
3. Keep end-user identity/subject binding on the authenticated Hero Taksi backend.
4. Add driver onboarding capture UX and admin manual-review/status UX; do not silently auto-approve.
5. Add Turkish, English and Arabic user-facing messages and accessibility/error recovery.
6. Test passenger/driver flows on real devices against a non-production HERO TRUST environment.

Exit gate: end-to-end tests pass without production biometric processing; product owners approve staged rollout.

## Phase 7 — Independent security, legal and release review

1. Complete external penetration testing and remediate findings.
2. Complete KVKK/privacy impact review, notices, lawful-basis analysis, retention schedule and processor/transfer review.
3. Verify incident response, breach triage, deletion, backup expiry, key rotation and disaster recovery.
4. Confirm model evaluation, manual review and contestability processes.
5. Run staged rollout with monitoring and an explicit rollback plan.

Exit gate: all critical/high findings resolved, qualified legal/privacy approvals recorded, and production owners explicitly authorize release.

## Current verified baseline

- Worker API, tenant authentication, operator Access JWT authentication and permission checks exist in the repository.
- Tenant/key lifecycle routes and audit services exist.
- D1 migrations and in-memory SQLite tests exist.
- Rate limiting uses keyed HMAC subject digests.
- Request JSON is read with a streaming byte limit and strict `application/json` media-type validation.
- Challenge and challenge-audit persistence use one transactional D1 batch with failure-injection coverage.
- Operator tenant, API-key and audit listings use stable cursor pagination with bounded page sizes.
- A threat-model/privacy-engineering baseline is drafted in `docs/threat-model.md`, with a pending-decision retention register in `docs/data-retention-register.md`; neither is a legal or independent security approval.
- A provider-neutral private-media pipeline design is documented in `docs/private-media-pipeline-design.md`; no upload or storage implementation is enabled.
- Manual-review, appeal and uncertain-outcome guardrails are drafted in `docs/manual-review-policy.md`; no review queue or automatic approval is enabled.
- Expired orphaned challenge cleanup is implemented behind the optional `CHALLENGE_RETENTION_MS` setting; the setting remains unset until an approved retention period exists.
- `POST /v1/verifications` intentionally returns `503 inference_not_configured`; the new atomic persistence primitive is not exposed as a public decision route.
- Private-media pipeline architecture and release tests are specified, but provider selection, storage, upload signing and processing remain unimplemented.
- No live inference service or signer, private media pipeline, Cloudflare account configuration, deployed endpoint, operator UI, KVKK approval or Hero Taksi integration is claimed complete.

## Verified execution update — 2026-12-11

- Transactional challenge plus audit write, including rollback injection test: complete.
- Strict JSON media-type enforcement and regression tests: complete.
- Route contract tests cover malformed JSON, oversized streaming bodies, unsupported methods, content types and unexpected fields: complete.
- Tenant/subject classification and metadata-only logging rules documented; current Worker does not emit request/body/credential logs: complete.
- Cursor pagination for tenant, key and audit metadata lists, including continuation and invalid-cursor tests: complete.
- Opt-in expired-challenge cleanup, invalid-policy rejection and verification-linked retention tests: complete.
- GitHub Actions run `48858526931` passed syntax checks and the complete test suite for commit `906624d4246cde7e970243f5438ed5ddf2044eda`.

Update this document as each item is implemented and verified. Mark an item complete only when its tests and evidence exist; a design note alone is not implementation.


## Verified execution update — atomic verification foundation

- Added migration `0009_atomic_verification_consumption.sql` with a unique per-consumption event marker.
- Added `recordVerificationAtomically` to the D1 store. It requires an in-process verifier-created evidence object, verifies tenant/subject/purpose/challenge binding and evidence expiry, derives the decision server-side, then batches challenge consumption, verification insertion and audit insertion.
- Added `tests/atomic-verification.mjs`: successful approval path, replay rejection, audit-trigger failure rollback, and manual-review outcome.
- Added the new test and migration-chain assertion to the CI scripts.
- Exact retries of the same committed verification return the original result only when the decision and audit metadata match; a conflicting payload cannot reuse the same idempotency identity.
- The public verification endpoint remains fail-closed. This store primitive is not proof of production readiness; concurrent D1 integration tests, trusted inference, private media, privacy/legal approvals and independent review remain outstanding.

- GitHub Actions run #152 passed syntax checks and the full test suite for the initial atomic verification primitive. The follow-up challenge/evidence time-window hardening is being validated in the next CI run.

- GitHub Actions run #158 passed the full suite for the atomic persistence/idempotency changes. Trusted inference key-registry implementation and tests are now added; their CI run is pending.

- GitHub Actions run #162 passed syntax checks and the full Node.js 22 suite, including trusted inference key registry and rotation tests, at commit `5d83180fe46cb3b3e8c70f318b0e56e8dc763626`.


## Verified execution update — inference transport contract

- Added `server/inference-adapter.mjs` as a provider-neutral server-to-server transport primitive. It requires HTTPS, server-held bearer credentials, opaque request context and a bounded timeout; it makes one request only and never retries automatically.
- Response parsing is streamed and capped at 16 KiB. The envelope must contain exactly `keyId`, `signedPayload` and `signature`; the result remains `unverified` until the separate trusted-key verifier validates it.
- Signed evidence validation now requires exact model provenance claims: artifact ID/digest, model version, preprocessing, liveness method, face comparison, threshold policy and evaluation report versions. Missing or malformed provenance fails closed; the evaluator returns provenance metadata for audit/policy layers.
- Timeout covers both response headers and body consumption. Provider errors and exception text are replaced with generic fail-closed outcomes.
- Added synthetic tests for successful envelope transport, no retry, timeout, network failure, non-2xx, content-type, malformed/extra/oversized response and invalid configuration.
- This transport is not wired to the public Worker route. No inference provider, secret, signer, model or media storage is configured. A shared/durable circuit breaker, signed model provenance and independent model evaluation remain pending.


## Verified execution update — Node.js server SDK

- Added `sdk/node-client.mjs` with challenge creation and tenant/subject-scoped verification-status reads.
- Added `tests/node-client.mjs` covering request headers and payload, subject/purpose validation, HTTPS enforcement, status reads and fail-closed no-retry behavior.
- Added `docs/node-sdk.md` with server-only credential handling and the current API limitations.
- GitHub Actions run [#178](https://github.com/Atici69/hero-trust/actions/runs/48875819912) passed syntax checks and the complete test suite at commit `153dfabbad84f6a85ae6c11c3881f0544526ce53`.
- This SDK is a reusable integration component, not a live Hero Taksi connection. No tenant key, deployed endpoint or production integration is configured.


## Verified integration discovery — HeroTaksi

- Confirmed the current HeroTaksi code repository as `Atici69/hoptaksi`; its README identifies the passenger app, driver app and shared Worker.
- Reviewed the existing identity path in `server/worker.js`: authenticated driver selfie submission, AES-GCM encryption, seven-day cleanup, driver status and administrator manual review routes.
- Confirmed the current HeroTaksi flow is manual review; it does not perform automatic liveness detection or face matching.
- Added `docs/hero-taksi-integration.md` with route mapping, server-only credential boundary, opaque subject requirements, migration sequence and release safeguards.
- No live HERO TRUST endpoint, tenant credential, private media pipeline or inference provider is configured. Therefore the application code has not yet been connected and existing manual review must remain in place.

# HERO TRUST — Threat model and privacy engineering baseline

**Status:** engineering baseline; not a legal assessment, privacy impact assessment, penetration test, or production approval.  
**Scope:** current Worker API, tenant credentials, operator access, D1 persistence and the future biometric-verification boundary.

## 1. Security objectives

1. A tenant can access only resources belonging to its authenticated tenant context.
2. A tenant can read or create only records bound to the subject asserted by its own authenticated backend.
3. Operator actions require Cloudflare Access authentication and an explicit server-side permission.
4. Challenges are short-lived, tenant/subject/purpose-bound and single-use.
5. Audit writes must not claim a mutation that did not commit.
6. Untrusted clients cannot submit model scores, pass/fail claims, or identity decisions.
7. No biometric media is accepted until private storage, processing, deletion, notice and retention controls are approved and tested.
8. Unavailable dependencies fail closed; no availability fallback may silently approve a person.

## 2. Assets and data classification

| Asset | Current location | Classification | Current handling |
|---|---|---|---|
| Tenant API key plaintext | Issuance response only | Secret credential | Returned once; must remain on tenant server |
| Tenant API key digest and scopes | D1 | Security-sensitive metadata | Digest only; scope, expiry and revocation checked |
| Cloudflare Access JWT | Request header | Secret credential | Signature and claims verified by Worker; never persist |
| Operator subject | Access claims / audit | Pseudonymous identifier | Permission checked server-side; audit attribution retained |
| End-user subject reference | Trusted backend header and D1 rows | Pseudonymous, linkable personal data; treat as personal data | Opaque, tenant-scoped stable reference only; never a name, phone, email, national ID or other direct identifier |
| Challenge identifier | Client response; SHA-256 digest in D1 | Short-lived bearer-like security token | Return only to the authorized integration; never log or place in analytics; only digest persisted |
| Verification status/reason | D1 | Sensitive decision metadata | Tenant and subject scoped |
| Biometric media and derived templates | Not currently accepted or stored | Highly sensitive biometric data | Ingestion remains disabled |
| Inference signing key | Future private inference service | Critical secret | Not implemented; must never be in Worker client code or mobile apps |

Pseudonymous subject references remain linkable data. They must not be treated as anonymous merely because they are not names or national identity numbers. The current schema stores the opaque subject reference in D1 for tenant/subject scoping; this is still personal data and requires access control and approved retention.

### Logging minimization

- The Worker currently does not write request bodies, authorization headers, tenant API keys, Access JWTs, subject references, challenge IDs, inference evidence or media to application logs. Keep this as a deliberate no-request-logging default.
- Preserve that default. Operational telemetry may contain only a fixed event name, route template, HTTP status, elapsed-time bucket, and a randomly generated correlation ID.
- Never log full URLs with query strings, request/response bodies, headers, exception messages from untrusted input, raw database rows, cursor payloads, or user-supplied identifiers.
- Do not include raw subject references or tenant API-key identifiers in metric labels; high-cardinality identifiers can also expose relationships.
- If diagnostics are introduced, redact by construction using an allowlist of fields, not a denylist of sensitive fields.

## 3. Trust boundaries

1. **Passenger/driver app → integrating backend:** the app is untrusted. It may request an operation but cannot establish tenant identity, subject ownership, model outcome or operator authority.
2. **Integrating backend → HERO TRUST Worker:** tenant API key authenticates the integration. The backend sets `X-Hero-Trust-Subject` only after authenticating the end user. Never forward a subject value chosen directly by the client.
3. **Operator browser → Worker:** Cloudflare Access protects the operator route; the Worker independently verifies the Access JWT and maps the verified subject to server-side permissions.
4. **Worker → D1:** all tenant and subject filters are derived from authenticated server context. D1 is private service storage, not a client-accessible API.
5. **Worker → future inference service:** not implemented. It must be private, authenticated service-to-service traffic with signed, audience- and request-bound evidence.
6. **Future media client → private object storage:** not implemented. Public bucket access must be denied; upload authorization must be short-lived and bound to tenant, subject, challenge, purpose, size and expiry.

## 4. Threat scenarios and required controls

| Threat | Potential impact | Current controls | Residual work |
|---|---|---|---|
| Stolen tenant API key | Unauthorized API use within that tenant's scopes | High-entropy key, digest-only storage, scopes, expiry, revocation, tenant suspension | Secret manager, alerting, incident rotation runbook, key-use monitoring |
| Client forges another subject | Cross-account verification or status disclosure | Backend-asserted subject contract; tenant/subject-scoped reads | Verify every integration binds authenticated account IDs server-side |
| Cross-tenant identifier guessing | Data disclosure or mutation | Tenant predicates on reads; operator-only tenant lifecycle | Continue route-by-route negative tests and external review |
| Challenge replay or concurrent consumption | Duplicate or reused verification attempt | Short expiry, tenant/subject/purpose binding, atomic conditional consume, unique challenge hash | End-to-end verification workflow must atomically link consume, decision and audit |
| Audit write failure | Untracked challenge issuance or misleading audit | Challenge and audit now use one D1 batch; rollback failure-injection test | Extend transactional pattern to all future verification state changes |
| Challenge flooding | Resource exhaustion | Per-subject and per-tenant rate limits; keyed HMAC subject digest; fail-closed storage | Edge-level limits, abuse alerting, capacity tests |
| Malformed or oversized JSON | Parser/resource exhaustion | Streaming body byte limit, fatal UTF-8 decoding, object-only JSON, strict media type | Add fuzzing and route-level content-length/stream edge cases |
| Stolen operator Access token | Privileged tenant/key actions | JWT signature, issuer, audience, time and subject allowlist checks; permission map; audit | MFA/device posture and access review policy in Cloudflare; alert on sensitive actions |
| Compromised inference signer | False or manipulated verification evidence | Ed25519 evidence verification and issuer/audience/subject/challenge binding primitives | Key custody, rotation, revocation, independent model service review |
| Public or misconfigured media bucket | Biometric data exposure | No media pipeline exists; ingestion disabled | Private storage, encryption, scoped uploads, deletion tests and configuration audit |
| Insider or overbroad operator access | Unnecessary access to tenant/subject metadata | Least-privilege permission mapping; metadata-only key listing; operator audit | Access recertification, audit retention, export controls and independent review |
| Dependency or database outage | Inconsistent or unsafe decisions | Fail-closed API behavior; no automatic fallback approval | Retry/idempotency policy, monitoring, recovery and disaster-recovery tests |

## 5. Privacy engineering requirements

These are release requirements, not claims that the current system is compliant. Track decisions and approvals in [`docs/data-retention-register.md`](data-retention-register.md); that register is a template and currently has no approved periods.

- Document the specific purpose and lawful basis for each personal-data field before enabling collection.
- Keep subject references opaque and scoped; avoid national identity numbers, names, phone numbers or email addresses in subject IDs, challenge IDs, audit reason codes and logs.
- Define retention periods separately for challenges, verification metadata, operator audit records, future media, derived templates, backups and security logs.
- Define deletion triggers and prove deletion from primary storage, replicas, backups and abandoned-upload areas before collecting real biometric media.
- Record controller/processor roles, subprocessors, processing regions, cross-border transfers, notices, data-subject rights and incident responsibilities with qualified privacy/legal review.
- Assess biometric processing and model error impacts before any live liveness or face-comparison use.
- Provide human review, correction/appeal and a safe path for uncertain or inaccessible capture outcomes.
- Do not use production customer or driver biometric data as development fixtures. Use synthetic or lawfully approved test data only.

## 6. Known gaps in the current baseline

- No private media upload/storage pipeline or deletion worker exists; the provider-neutral design is documented but not implemented.
- No trusted inference runtime or signing service is configured; `POST /v1/verifications` intentionally returns `503 inference_not_configured`. A verifier-side pinned Ed25519 key registry exists, but no production key or signer is configured.
- Public Worker database failures now return generic non-cacheable 503 responses; regression tests verify SQL details are not exposed.
- Manual-review and appeal guardrails are drafted in `docs/manual-review-policy.md`; no review queue or appeal UI is implemented.
- The verifier-side trusted-key registry fails closed on unknown, duplicate, malformed, private-key-bearing and inactive keys; it supports explicit old/new public-key overlap for rotation. Configuration integrity and signer key custody remain operational responsibilities.
- No operator console, monitoring/alerting, external penetration test or production deployment is claimed complete.
- Retention schedules, backup expiry, deletion evidence, incident runbooks and privacy/legal approvals are not yet established.
- Challenge cleanup is configurable and opt-in through `CHALLENGE_RETENTION_MS`; no retention period is assumed. It deletes only expired challenges without dependent verification rows. The organization still must approve the duration, and audit, backup and future media deletion remain separate.
- Subject references are stored in D1 as opaque identifiers, so they remain linkable and require access and retention controls. The API validates their character set but cannot determine whether an integration has incorrectly supplied direct personal information; each integration must enforce opaque subject mapping.
- Challenge issuance plus audit is transactional, but a future verification decision must atomically coordinate challenge consumption, decision persistence, status history and audit.

## 7. Release gates

Do not enable real biometric uploads, inference decisions or automatic approvals until all of the following have evidence:

1. Threat model reviewed by an independent security reviewer.
2. Privacy impact and lawful-basis decisions approved by the responsible organization and qualified counsel.
3. Retention/deletion and backup-expiry procedures tested end to end.
4. Private media storage and upload authorization pass cross-tenant, replay, expiry and deletion tests.
5. Inference signing-key custody, rotation and revocation are operational.
6. Model evaluation, demographic performance, false-accept/false-reject analysis and manual-review policy are documented.
7. External penetration-test critical/high findings are resolved.
8. Monitoring, incident response, recovery and rollback have been exercised.
9. Product owners explicitly authorize a staged production release.

**Current decision:** remain in development mode. Keep biometric ingestion and verification submission fail-closed.

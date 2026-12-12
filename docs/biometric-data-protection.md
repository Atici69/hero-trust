# HERO TRUST — Biometric data protection and retention gates

## Status and boundary

This is an engineering control specification, not a legal opinion or a declaration of KVKK compliance. No biometric media-upload endpoint or inference adapter is enabled in the current Worker. `POST /v1/verifications` must continue to fail closed with `503 inference_not_configured` until the controls below are designed, implemented, independently tested, and reviewed by qualified privacy/legal and security specialists.

HERO TRUST must not collect a face image, video, voice sample, identity document, or biometric template merely because a tenant has an API key. Collection requires a defined purpose, an approved lawful basis and notice/consent flow where applicable, data minimization, and a documented retention schedule.

## Data classes

| Class | Examples | Required handling |
|---|---|---|
| Tenant credentials | API-key plaintext, key hashes | Plaintext once at issuance only; hash-only persistence; server-side secret storage; immediate revocation support |
| Pseudonymous identifiers | Tenant ID, subject reference, challenge ID/hash | Opaque values; restrict access; avoid putting direct identifiers in logs |
| Verification metadata | Status, reason code, timestamps, model version | Store only fields required for the service and audit; tenant/subject scoped access |
| Raw capture media | Short video, still frames, document images | Not accepted by the current API; future pipeline must use private, isolated object storage and short-lived access |
| Biometric templates/features | Face embeddings or derived biometric vectors | Not accepted or stored by the current API; separate explicit design and legal/security approval required |
| Operator audit | Actor subject, action, resource ID, timestamp | Append-only metadata; never include secrets, raw media, templates, or unnecessary personal data |

## Mandatory design controls before any media ingestion

1. **Purpose limitation:** define a specific verification purpose per tenant and request. Reject unrecognized or overbroad purposes.
2. **Data minimization:** capture only the minimum media and metadata needed for the approved check. Do not collect media for analytics, model training, or product improvement by default.
3. **Transparency and choice:** provide a clear, accessible notice before capture. Record the applicable notice/consent or other approved authorization evidence without treating a checkbox alone as proof of legal compliance.
4. **Private transport and storage:** require TLS; use private object storage with no public bucket, short-lived narrowly scoped upload/download authorization, strict content-type and byte limits, malware/content validation, and tenant isolation.
5. **No durable media URLs:** never return public object URLs. Do not place media, signed URLs, or upload tokens in application logs, analytics, crash reports, or audit events.
6. **Deletion by design:** implement deletion on success, failure, timeout, cancellation, and abandoned upload. Use a bounded TTL as a backstop and verify deletion through integration tests. Define how backups and replicas expire.
7. **Separation:** keep raw media, derived biometric features, verification metadata, and tenant credentials in separate security boundaries. Do not use a subject identifier as a storage object name.
8. **Access control:** only the narrowly scoped inference service may read an upload. Operators should see status and metadata, not raw media by default. Log privileged access without copying media or secrets into logs.
9. **Inference integrity:** accept decisions only from the separately authenticated inference service, with signed evidence, bounded validity, replay protection, model/version identifiers, and server-side policy evaluation.
10. **Human review and contestability:** define manual-review paths, correction/appeal handling, and safe behavior for uncertain or unavailable results. A model score alone must not silently become a final adverse decision.
11. **Security operations:** define key rotation, incident response, breach triage, access reviews, monitoring, and periodic deletion verification.
12. **Vendor and transfer review:** document processors, hosting regions, subprocessors, cross-border transfers, and contractual safeguards before production processing.

## Retention schedule — decisions still required

No production retention periods are approved by this document. Before enabling uploads, the product owner and qualified counsel must approve a purpose-specific schedule covering:

- raw capture media;
- temporary upload fragments and failed/abandoned uploads;
- derived biometric features/templates, if any are ever justified;
- verification outcomes and reason codes;
- operator and security audit records;
- backups, replicas, and disaster-recovery copies.

Engineering default: do not enable media ingestion while any required retention period, deletion trigger, responsible owner, or backup-expiry behavior remains undecided. Prefer deletion of raw capture immediately after the approved inference/review step; any exception must be justified, time-bounded, access-restricted, and explicitly approved. A TTL alone is not proof of deletion.

## Required verification tests

Before a media endpoint can be enabled, add automated tests proving:

- unauthenticated, cross-tenant, and cross-subject reads are denied;
- upload authorization expires and cannot be reused outside its scope;
- byte limits and content validation are enforced server-side;
- public object access is impossible;
- media is deleted after success, failure, timeout, cancellation, and expiry;
- cleanup failures are observable and retried safely without exposing media;
- media and biometric features never appear in logs, audit records, API responses, or test artifacts;
- retention settings cannot be lengthened by tenant request data;
- inference evidence is signature-verified, time-bounded, challenge-bound, tenant-bound, and replay-resistant;
- operator routes expose metadata only and do not provide media download capability.

## Release gate

Until the above design, tests, non-production integration checks, threat model, privacy impact assessment where applicable, and qualified KVKK/legal review are complete:

- keep `POST /v1/verifications` fail-closed;
- do not accept real biometric media;
- do not create biometric templates;
- do not use outputs for real-world identity, employment, transport, financial, or access decisions;
- do not describe HERO TRUST as KVKK-compliant or production-ready.

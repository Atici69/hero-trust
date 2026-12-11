# HERO TRUST — Private media pipeline design (proposal only)

**Status:** design artifact. No upload endpoint, object bucket, presigned URL, media processor or deletion worker is implemented. This document does not authorize collection of real biometric media.

## 1. Non-negotiable boundaries

- Keep `POST /v1/verifications` fail-closed and do not accept media through the public Worker.
- Do not store source media, face crops, embeddings, templates or model payloads in D1, public web storage, GitHub artifacts, analytics or application logs.
- Use synthetic fixtures only. Do not test with real passengers, drivers or other people.
- A tenant API key is server-to-server only. It must never be sent to a passenger/driver app or browser.
- The integrating backend authenticates the end user and supplies the trusted subject reference. The app cannot choose the tenant or subject binding.
- Do not enable this design until lawful basis, notice, purpose, retention, deletion, processor and region decisions are approved and recorded in `data-retention-register.md`.

## 2. Proposed trust flow

1. The integrating backend authenticates the end user and calls HERO TRUST to request a media-upload session for an existing, valid challenge.
2. HERO TRUST verifies tenant scope, trusted subject, challenge ownership, purpose, expiry and unused state.
3. HERO TRUST creates a random upload-session ID and a random object key with no tenant name, subject ID, email, phone or challenge ID embedded in the key.
4. The backend receives a short-lived upload capability restricted to one object, one method, one content policy, a strict byte ceiling and a short expiry.
5. The backend passes that capability to the capture client only after its own authenticated session checks. The client never receives the tenant API key.
6. The client uploads directly to private object storage over TLS. Public reads and bucket listing remain disabled.
7. A trusted completion callback or backend call asks HERO TRUST to verify the uploaded object metadata and byte count. Client-provided completion claims are not trusted.
8. A private processor validates and normalizes the media, strips metadata, and sends only the minimum necessary input to the isolated inference service.
9. The object is deleted on success, failure, timeout, cancellation and abandoned-session expiry. A scheduled sweeper is a backstop, not the primary deletion guarantee.
10. HERO TRUST persists only minimum decision metadata in D1. The verification workflow must atomically coordinate challenge consumption, decision state and audit before any decision endpoint is enabled.

## 3. Upload authorization contract

An upload session must be bound server-side to:

- tenant ID from authenticated tenant credentials;
- opaque subject reference from the trusted integrating backend;
- challenge hash and challenge purpose;
- one generated upload-session ID and one random object key;
- one exact HTTP method and one storage object;
- approved media format(s), maximum byte length and optional dimensions/pixel ceiling;
- issued-at and expiry timestamps;
- one-time completion state and replay protection.

Capabilities must be short-lived, single-object and single-method. They must not permit list, read, overwrite, delete, bucket administration or access to any other tenant object. Never place capabilities in query strings that are captured by analytics or access logs unless the storage provider requires it and logging is demonstrably redacted.

## 4. Object storage requirements

The provider selection is intentionally unresolved until region, processor/subprocessor, contractual and transfer review is complete.

Required controls:

- Private bucket/container; anonymous access, public ACLs, directory listing and public website hosting disabled.
- Encryption in transit and at rest; documented key ownership, rotation and access boundaries.
- A region and processing location approved by the responsible privacy/legal owner.
- Separate development and production accounts/buckets with independent credentials.
- Random, non-semantic object keys; tenant/subject/challenge values belong in access-controlled metadata only if strictly necessary.
- Least-privilege service identity: upload signer may authorize one constrained write; processor may read only assigned objects; deletion worker may delete only the intended namespace.
- Object versioning/replication must be disabled or included in deletion and backup-expiry guarantees. Soft-delete retention must be known and approved.
- Storage access logs must exclude authorization query strings and sensitive object metadata.
- No object URL may be returned in verification status, operator audit or general tenant listings.

## 5. Content validation and processing

- Enforce byte ceilings at the storage authorization boundary and again while reading the object.
- Verify actual file signatures; do not trust filename extensions or client-supplied Content-Type.
- Allow only formats explicitly approved and supported by the isolated decoder. Reject SVG, HTML, archives, documents, video and unknown formats unless separately threat-modelled.
- Decode in a resource-limited, network-isolated processor. Enforce pixel/dimension limits to mitigate decompression and memory exhaustion.
- Re-encode to a canonical format, strip EXIF/GPS and other unnecessary metadata, and discard the original as soon as the approved workflow permits.
- Never execute, render as HTML, or serve uploaded content inline from the application origin.
- Treat decoder/parser failures as rejection and deletion, not as a reason to bypass validation.
- Do not generate or retain face embeddings/templates unless their separate purpose, lawful basis, retention and access policy are explicitly approved.

## 6. Lifecycle state machine

Proposed states:

`created → uploaded → validated → processing → deleted`

Terminal alternatives:

`rejected`, `expired`, `cancelled`, `failed`

- State changes must be conditional and idempotent.
- A session can be completed at most once.
- Repeated completion requests return the same safe state without starting duplicate inference.
- Expired, cancelled, rejected and failed sessions trigger deletion.
- If deletion fails, mark a deletion-pending state, emit a metadata-only alert and retry with bounded backoff. Do not mark the media deleted until storage confirms deletion.
- The sweeper identifies abandoned sessions by server-side expiry, not by client claims.
- Record deletion evidence using a random session ID and outcome only; do not retain media bytes, object URLs or biometric-derived content in the evidence.

## 7. Required security and privacy tests

Before a non-production media pipeline can pass:

1. Tenant A capability cannot write, read, overwrite or delete Tenant B objects.
2. A capability cannot be reused after expiry or successful completion.
3. Capability cannot be used with another method, object key, content type or size.
4. Public unauthenticated reads and bucket listing are denied.
5. Forged completion claims and mismatched object metadata are rejected.
6. Missing, truncated, oversized, malformed and unsupported content is rejected.
7. Concurrent completion produces one processing job only.
8. Failure at each processing stage causes eventual deletion and never an approval.
9. Cancellation, timeout and abandoned-session cleanup are verified against storage, including versioning/replicas.
10. Logs, traces, audit records, error responses and test artifacts contain no media, object URLs, upload capabilities, raw subject values or credentials.
11. Retention and deletion are tested against the provider's actual versioning, replication, backup and soft-delete behavior.
12. All tests run with synthetic fixtures in a disposable non-production account.

## 8. Release blockers

- Provider and region selection with processor/subprocessor and transfer review.
- Approved purpose, lawful basis, notice, retention and deletion schedule.
- Threat-model review and security architecture approval.
- Private storage configuration and independent public-access verification.
- Upload signing service and key rotation.
- Isolated decoder/normalizer and private inference contract.
- Atomic verification state machine and idempotency design.
- Deletion worker, sweeper, alerting and evidence.
- External security review and staged non-production test report.

**Decision:** design only. No implementation or data collection is authorized by this document.

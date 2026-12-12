# Private media lifecycle foundation

This change adds a metadata-only lifecycle state machine and a storage-adapter deletion gate. It does NOT add an upload route, object-storage binding, signed URL/capability, media decoder, inference connection, or production deletion worker.

## Safety boundary

- Use synthetic fixtures only. Do not upload real driver/passenger images or other biometric media.
- The session record contains opaque IDs, tenant scope, timestamps and lifecycle state only.
- Never place raw subject identifiers, names, filenames, media bytes, object URLs, upload capabilities, biometric templates/results, or credentials in session metadata, logs, audit events, or test output.
- sessionId and objectKey are generated inside the module using Web Crypto secure randomness. Callers cannot supply semantic IDs. The IDs must never encode tenant, subject, challenge, filename, or other personal/business meaning.
- Object storage must remain private. Public reads/listing and application-origin media serving are prohibited.
- Public state transitions cannot set deleted. The dedicated deletion operation invokes the trusted storage adapter and accepts confirmation only when the adapter confirms deletion of the exact objectKey. A failed or mismatched deletion remains deletion_pending; it must never be reported as deleted.
- The storage adapter is a trusted server-side boundary. Never expose adapter methods or deletion confirmation data to an untrusted HTTP caller.

## State flow

Normal path: created -> uploaded -> validated -> processing -> deletion_pending -> deleted.

Failure/cancellation/expiry/rejection from active states must enter deletion_pending with a controlled reason, then reach deleted only after confirmed deletion. Expired sessions cannot continue through upload, validation, or processing transitions. Transition timestamps must be monotonic.

The deletion adapter contract is deleteObject(objectKey) -> { confirmed: true, objectKey }. The production adapter must verify provider-side deletion semantics and return this result only after successful deletion (including a verified not-found result where appropriate). The current tests use synthetic adapters only; no real storage provider is connected.

## Still required before any non-production storage test

1. Select a provider and processing region after privacy/legal review.
2. Configure a disposable non-production private bucket with public access disabled.
3. Implement and review a least-privilege storage adapter and short-lived, single-object, single-method upload authorization.
4. Verify content signatures, byte limits and isolated decoding before processing.
5. Implement idempotent deletion, retry/sweeper and metadata-only deletion evidence.
6. Test cross-tenant isolation, expiry, replay, overwrite prevention, public access denial, failed deletion and provider versioning/replica behavior using synthetic fixtures.
7. Complete security and privacy review before considering any real biometric data.

Cloudflare account setup, D1 binding, bucket provisioning and deployment are out of scope for this branch until the owner completes the account setup and approves the environment.

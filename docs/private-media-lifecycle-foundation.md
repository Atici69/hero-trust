# Private media lifecycle foundation

This change adds a metadata-only state machine and tenant-scoped D1 session/cleanup-queue persistence (`0010_private_media_sessions.sql`). It does NOT add an upload route,
object-storage binding, signed URL/capability, media decoder, inference connection,
or production deletion worker.

## Safety boundary

- Use synthetic fixtures only. Do not upload real driver/passenger images or other biometric media.
- The session record contains opaque IDs, tenant scope, timestamps and lifecycle state only.
- Never place raw subject identifiers, names, filenames, media bytes, object URLs,
  upload capabilities, biometric templates/results, or credentials in session metadata,
  logs, audit events, or test output.
- objectKey and sessionId must be independently generated using a cryptographically
  secure random generator. They must not encode tenant, subject, challenge, filename,
  or other personal/business meaning.
- Object storage must remain private. Public reads/listing and application-origin media
  serving are prohibited.
- The deleted state is valid only after the storage adapter confirms deletion.
  A failed deletion remains deletion_pending; it must never be reported as deleted.

## State flow

Normal path: created -> uploaded -> validated -> processing -> deletion_pending -> deleted.

Failure/cancellation/expiry/rejection from pre-processing states must enter
deletion_pending with a controlled reason, then reach deleted only after confirmed deletion.
The state machine is intentionally not wired to HTTP routes.

## Still required before any non-production storage test

1. Select a provider and processing region after privacy/legal review.
2. Configure a disposable non-production private bucket with public access disabled.
3. Implement a least-privilege storage adapter and short-lived, single-object,
   single-method upload authorization.
4. Verify content signatures, byte limits and isolated decoding before processing.
5. The scheduled sweeper is implemented but dormant until a private R2 bucket binding exists.\n   Configure and test the binding in a disposable environment; then complete provider-side\n   idempotent deletion and metadata-only deletion evidence.
6. Test cross-tenant isolation, expiry, replay, overwrite prevention, public access denial,
   failed deletion and provider versioning/replica behavior using synthetic fixtures.
7. Complete security and privacy review before considering any real biometric data.

Cloudflare account setup, D1 binding, bucket provisioning and deployment are out of scope
for this branch until the owner completes the account setup and approves the environment.

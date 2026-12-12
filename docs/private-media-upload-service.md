# Private media upload service

The authenticated Worker calls this service only after tenant API-key authentication and trusted subject assertion.

## Flow

1. Create an upload capability for a still-valid, unconsumed challenge belonging to the exact tenant, subject and purpose.
2. Store only the SHA-256 capability digest in D1.
3. Return an opaque media session ID and one-time capability to the authenticated integrating backend.
4. Accept a bounded binary upload; validate JPEG/PNG/WebP signatures and the 8 MiB limit.
5. Write bytes to a private R2 bucket under a random server-generated object key.
6. Advance the D1 row from created to uploaded with a conditional update.
7. If the update loses a race, compensate by deleting the just-written R2 object; expiry cleanup remains a backstop.

The browser/mobile app must not receive tenant API credentials. The integrating backend owns the trusted subject assertion and upload capability. Never expose R2 object keys.

## Important limitation

This phase validates file signature and size, not decoded dimensions, frame count, image metadata, face count or video container safety. Those checks must happen in a hardened decoder before the media can transition to validated/processing or be passed to the inference service. This phase does not enable verification.


## Single-use processing claim and deletion

The private processing service can now call the internal module functions in `server/private-media-consume-service.mjs`:

- `consumePrivateMediaForProcessing(db, bucket, context)` checks tenant, subject, purpose, challenge validity, expiry and stored object metadata, then uses a conditional D1 update to move exactly one upload from `uploaded` to `processing`. Only the winning caller receives the bounded bytes.
- A replay or concurrent second consumer is rejected. A missing, mismatched or malformed R2 object is moved to `deletion_pending`; it is never returned for inference.
- `deleteConsumedPrivateMedia(db, bucket, context)` moves a claimed object into the deletion queue, calls R2 delete, and marks the row `deleted` only after the delete call resolves. A storage failure leaves the row pending for the existing scheduled sweeper.

This is a private server-side module, not a public HTTP endpoint. It does not yet decode image dimensions, create a multi-frame capture bundle, call the Python service, or enable `POST /v1/verifications`. The public verification endpoint remains fail-closed.

## Challenge-bound multi-frame capture bundles

Migration `0012_private_media_bundles.sql` adds a bundle record and binds each child upload session to a role:

- Exactly one `reference` image.
- Between 8 and 40 `frame` images, with unique contiguous indices starting at zero.
- Every child upload must reach `uploaded` before the bundle can move from `created` to `ready`.
- The bundle, child sessions and challenge must share the same tenant, trusted subject, purpose and expiry boundary.
- Session creation and upload are conditional on the bundle remaining `created`; completion is a conditional D1 update. Late uploads cannot silently enter a completed bundle.

### Backend API

- `POST /v1/media-bundles` with `{ "challenge_id": "...", "purpose": "driver_onboarding" }` creates a short-lived bundle.
- `POST /v1/media-bundles/{bundle_id}/media-sessions` with `challenge_id`, `purpose`, `media_role` and (for frames) `frame_index` creates a one-use upload capability for one JPEG/PNG/WebP object.
- Upload each object using the existing `PUT /v1/media-sessions/{media_session_id}/content` route.
- `POST /v1/media-bundles/{bundle_id}/complete` with an empty JSON object freezes the bundle only when the full reference-plus-frame set is present and uploaded.

This is capture storage, not liveness verification. The Python inference service is not yet connected to bundle consumption; the existing verification route remains fail-closed. Do not use real biometric media until the approved privacy, retention and deployment gates are satisfied.
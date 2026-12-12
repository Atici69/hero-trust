# Private media upload implementation — phase 1

This change adds the data contract and validation primitives for a future authenticated upload route. It does not enable public biometric capture or claim a complete R2 upload pipeline.

## Capability contract

- Generate 256-bit random one-time upload capabilities.
- Persist only the SHA-256 digest in D1.
- Bind each session to authenticated tenant, trusted subject, challenge hash and one of the supported verification purposes.
- Capability expiry is at most five minutes.
- Accept only JPEG, PNG and WebP after checking both declared type and file signature.
- Maximum accepted payload is 8 MiB.
- Keep object keys random and non-semantic; never return them to clients.

## Migration

Migration 0011 adds nullable context and upload metadata columns to preserve compatibility with existing metadata-only lifecycle rows. New upload code must populate the context fields and capability digest before accepting bytes.

## Not yet enabled

The Worker route, R2 put/read resolver, upload completion transaction, media frame decoder, atomic consume operation, Python resolver integration and disposable Cloudflare R2/D1 integration tests remain required. The public verification endpoint must remain fail-closed. Do not upload real people's biometric data.


## Authenticated Worker routes

- `POST /v1/media-sessions` — tenant-authenticated backend request with trusted `X-Hero-Trust-Subject` and JSON `{ "challenge_id": "...", "purpose": "driver_onboarding" }`. Returns a one-time `upload_token` and opaque `media_session_id`.
- `PUT /v1/media-sessions/{media_session_id}/content` — tenant-authenticated backend request with the same trusted subject, `X-Hero-Trust-Upload-Token`, a binary request body, and a supported image content type.

The integrating backend must keep the tenant API key and upload token server-side. Do not send either credential to an untrusted browser or mobile app. The Worker requires a configured private R2 binding named `PRIVATE_MEDIA_BUCKET`; absent that binding, upload fails closed.

These routes only store bounded image bytes and advance the lifecycle to `uploaded`. They do not perform image decoding, face detection, PAD, challenge-motion verification, face matching or biometric approval. The existing verification endpoint remains fail-closed.

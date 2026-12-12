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

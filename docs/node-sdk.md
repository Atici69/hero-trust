# HERO TRUST Node.js server client

This package-local client is a thin server-to-server helper for the existing API contract.

## Security requirements

- Use only in a trusted backend (Node.js 22.5+). Never bundle it into a browser app or APK.
- Keep the tenant API key in server-side secret storage. Never return it to the passenger/driver client.
- Authenticate the passenger/driver in the integrating backend first. Derive an opaque tenant-scoped subject reference from that authenticated session; never accept a raw name, phone, email or national ID as the subject reference.
- The API currently supports challenge creation and tenant/subject-scoped status reads. Verification submission deliberately remains unavailable until private media and trusted inference are implemented.
- The client has bounded timeouts, no automatic retries, HTTPS-only non-local origins, bounded JSON responses and sanitized errors.

## Example

```js
import { HeroTrustClient } from "./sdk/node-client.mjs";

const trust = new HeroTrustClient({
  baseUrl: process.env.HERO_TRUST_API_URL,
  apiKey: process.env.HERO_TRUST_TENANT_API_KEY
});

// Run this only after your backend authenticates the driver.
const subjectRef = deriveOpaqueTenantScopedSubject(authenticatedDriver);
const challenge = await trust.createChallenge({
  subjectRef,
  purpose: "driver_onboarding"
});
```

The example's `deriveOpaqueTenantScopedSubject` is an application-owned function, not provided by this SDK. Use a stable, non-reversible, tenant-scoped pseudonymous identifier and document its privacy properties.

## Current limitation

The documented production hostname is a plan only; no HERO TRUST production endpoint is deployed. Use a disposable non-production environment after it is provisioned. A successful challenge response is not a successful identity verification.

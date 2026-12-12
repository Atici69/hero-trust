# HERO TRUST — Biometric integration acceptance checklist

This checklist is the implementation and release gate for the first real biometric provider integration. It is intentionally not a claim that the integration is complete.

## Provider and account

- [ ] Azure Face access approved for the HERO TRUST subscription.
- [ ] Liveness SDK and backend API entitlement verified in the selected region.
- [ ] Region, residency, subprocessors, data-transfer and contract terms approved.
- [ ] Sandbox credentials created; production credentials kept separate.
- [ ] Provider outage, throttling, timeout and account suspension behavior tested.

## Capture client

- [ ] Official supported client SDK used; no DIY video upload protocol.
- [ ] Session capability is short-lived, single-use, purpose-bound and scoped to one session.
- [ ] Tenant API key and provider secret never reach browser/mobile client.
- [ ] Camera permission, device compatibility, accessibility and retry UX tested.
- [ ] No camera stream, image, video, frame or face feature written to app logs, analytics or crash reports.
- [ ] Non-biometric alternative is available and does not unfairly block service access.

## Backend and trust

- [ ] Session creation requires authenticated tenant + trusted backend subject + active challenge.
- [ ] Provider session ID is opaque and bound server-side to tenant, subject, purpose and challenge.
- [ ] Client cannot submit a result, score, model version, key ID or final status.
- [ ] Provider result is fetched server-side and parsed with strict schema/size/time bounds.
- [ ] Signed evidence binds issuer, audience, tenant, subject, challenge, provider session, timestamps and immutable model/method provenance.
- [ ] Signature, key status, expiry, replay and challenge binding are checked before decision persistence.
- [ ] Challenge consumption, result metadata and audit event are atomic.
- [ ] Unknown, low-confidence, unavailable, malformed or unsigned outcomes fail closed or enter manual review; never pass by default.

## Privacy and security

- [ ] Purpose and lawful basis documented before capture.
- [ ] Pre-capture notice and authorization evidence implemented.
- [ ] Data minimization and retention schedule approved.
- [ ] No persistent biometric template/face collection unless separately approved.
- [ ] Provider-side and customer-side retention/deletion behavior verified.
- [ ] Data deletion after success, failure, timeout, cancellation and abandoned session verified.
- [ ] Cross-tenant and cross-subject access denied in integration tests.
- [ ] Secrets, signing keys, KMS/HSM controls, rotation and incident response reviewed.
- [ ] KVKK and international-transfer review signed off by qualified specialists.

## Model evaluation and operational readiness

- [ ] Independent PAD/liveness evaluation and attack coverage reviewed.
- [ ] Face-match false-accept and false-reject rates evaluated at the proposed threshold.
- [ ] Demographic, age, skin-tone, accessibility, device and lighting performance assessed.
- [ ] Thresholds are use-case-specific, documented and versioned.
- [ ] Manual review, appeal and correction workflow tested.
- [ ] Monitoring uses minimal metadata; no raw biometric payloads or secrets.
- [ ] End-to-end sandbox test and controlled pilot approved.

## Current release status

**NOT READY FOR REAL-PERSON PRODUCTION USE.** The repository currently has a provider-neutral transport contract and trusted-evidence building blocks, but no approved provider account, capture SDK, provider session adapter, private media ingestion, production signer, or real model integration. Keep `POST /v1/verifications` fail-closed until every applicable gate above is complete.

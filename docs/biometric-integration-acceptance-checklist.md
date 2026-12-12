# HERO TRUST — Native biometric engine acceptance checklist

This checklist tracks first-party engine completion. It is not a claim that production biometric verification is complete.

## Native inference runtime

- [x] Provider-independent Python runtime added.
- [x] ONNX Runtime execution contracts defined for detector, liveness/PAD, embedding and pose/eye models.
- [x] One-face-only processing and bounded in-memory image decoding.
- [x] Multi-frame liveness and two-action challenge policy.
- [x] 1:1 face embedding comparison.
- [x] Model SHA-256 manifest pinning.
- [x] Ed25519 signed evidence envelope.
- [x] Startup fails closed until independent evaluation is approved.
- [ ] Compatible, licensed model artifacts produced and digest-pinned.
- [ ] Independent PAD and face-match evaluation approved.

## Capture, media and backend integration

- [ ] Private capture-media resolver with strict ownership, expiry and deletion evidence.
- [ ] Authenticated private inference transport connected to the Worker adapter.
- [ ] Trusted public signing key registered in Worker configuration.
- [ ] Capture client obtains only a short-lived, scoped session capability.
- [ ] Tenant API keys and signing secrets never reach client devices.
- [ ] Raw frames excluded from logs, analytics, D1 and public storage.
- [ ] Challenge, tenant, subject and purpose binding tested end to end.

## Security, privacy and model quality

- [ ] Replay, screen replay, mask, virtual-camera and injection attack testing.
- [ ] False-accept/false-reject and demographic/device/lighting evaluation.
- [ ] Threshold policy approved from independent evaluation, not sample defaults.
- [ ] KVKK lawful basis, necessity, notice, rights and data-flow review signed off.
- [ ] Retention schedule, deletion and backup expiry verified.
- [ ] Human review, appeal and accessible non-biometric alternative implemented.
- [ ] Key management, rotation, incident response and operational monitoring reviewed.

## Current release status

**NOT READY FOR REAL-PERSON PRODUCTION USE.** The first-party inference runtime code exists, but trained model artifacts, independent evaluation, media ingestion, Worker integration, production signing-key operations and legal/security approval are not complete. Keep `POST /v1/verifications` fail-closed until all applicable gates pass.

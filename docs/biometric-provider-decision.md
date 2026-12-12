# HERO TRUST — Biometric provider decision record

**Date:** 2026-12-12  
**Status:** Superseded by first-party engine direction; no third-party biometric provider selected.

## Product decision

HERO TRUST will develop and operate its own biometric inference runtime. Azure Face, AWS Rekognition and FaceTec are optional future reference points only; none is a required provider or dependency.

The first-party runtime is implemented under `biometric-engine/`. It executes locally supplied ONNX face-detection, presentation-attack/liveness, face-embedding and pose/eye-state models, applies challenge and comparison policy, and signs evidence for the existing Worker trust boundary.

## Important distinction

Owning the runtime does not automatically mean owning trained model weights. Model training, lawful datasets, artifact provenance and independent evaluation are separate work. No model weights are currently included, so this is not yet a functioning or production-approved identity verifier.

## Release policy

Keep the public verification endpoint fail-closed. Do not send real people's biometric data to an unapproved service or use unvalidated model outputs to approve access. Complete the model, security, privacy, KVKK, retention, deletion and human-review gates in [native biometric engine implementation](native-biometric-engine.md) before production.

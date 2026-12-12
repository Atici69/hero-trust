# HERO TRUST Native Biometric Engine

**Status:** First-party inference runtime foundation implemented; trained model artifacts and production integration remain blocked.

## Product decision

HERO TRUST will own its inference runtime and decision boundary. Azure Face, AWS Rekognition and FaceTec are not required providers. Open-source libraries such as ONNX Runtime and OpenCV are local runtime dependencies, not hosted identity-verification services.

## Runtime

- `biometric-engine/`: private Python inference package.
- `server/hero-trust.mjs`: existing challenge and signed-evidence verification boundary.
- `server/inference-adapter.mjs`: existing bounded server-to-server transport contract.
- `server/private-media-*.mjs`: existing private-media lifecycle primitives.

The runtime supports four local ONNX artifacts: face detector, presentation-attack/liveness classifier, face embedding model and pose/eye-state model. It enforces one-face capture, multi-frame liveness, two-action challenge, 1:1 comparison, model digest pinning and Ed25519 evidence signing.

## Why weights are not committed

A model requires a compatible tensor contract, provenance, licensing review, representative lawful training/evaluation data, measured false-accept/false-reject rates and presentation-attack testing. Committing unreviewed weights or choosing a generic similarity threshold would create a false sense of security. The runtime refuses to start unless all artifacts match the manifest and independent evaluation is explicitly approved.

## Integration boundary

The package is not wired to a public Worker route. Capture/media pipeline and private service transport must be completed first. Raw biometric media must never be logged, stored in D1, exposed to a browser, or placed in a public object bucket. The Worker must continue to fail closed until trusted evidence is configured.

## Completion criteria

- [ ] Four compatible, licensed and digest-pinned model artifacts produced.
- [ ] Independent PAD/liveness and face-match evaluation approved.
- [ ] Challenge tested against replay, screen replay, masks, virtual cameras and injection attacks.
- [ ] Private media resolver, expiry and deletion evidence implemented.
- [ ] Ed25519 key stored in secret manager/HSM and public key registered with Worker.
- [ ] Authenticated private inference transport integrated.
- [ ] Capture client and accessible non-biometric alternative completed.
- [ ] KVKK and security review signed off.
- [ ] End-to-end sandbox and controlled pilot pass.

No claim of live biometric verification or production readiness is made.

## Dataset and training pipeline

The research pipeline in `biometric-engine/tools/` now validates consent and provenance metadata, blocks identity leakage across train/validation/test splits, trains a small PyTorch PAD baseline for ONNX export, and computes APCER/BPCER or FAR/FRR operating points from held-out score files. It does not supply training data or certify model quality. The dataset must be lawfully sourced, and raw biometrics stay outside Git.

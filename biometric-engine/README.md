# HERO TRUST Native Biometric Engine

**Status: executable inference runtime foundation; NOT a trained or production-approved biometric system.**

This is first-party HERO TRUST code. It does not call Azure Face, AWS Rekognition, FaceTec, or another hosted biometric verification API. It loads locally supplied ONNX artifacts and runs inference in a private Python process.

## Implemented

- CPU ONNX execution for face detection, presentation-attack/liveness classification, face embeddings and pose/eye-state estimation.
- Strict one-face-only processing and bounded in-memory image decoding.
- Multi-frame liveness evaluation plus a server-issued two-action challenge.
- 1:1 reference-to-capture embedding comparison.
- SHA-256 model artifact pinning against a manifest.
- Ed25519 signed evidence bound to tenant, subject, challenge and purpose.
- Fail-closed startup until independent model evaluation is explicitly approved.

## Model artifacts are not included

Four compatible trained ONNX artifacts must be produced, licensed and evaluated before this runtime can make meaningful decisions:

| Artifact | Required output |
|---|---|
| Face detector | rows `[x1,y1,x2,y2,confidence,class]`, face class 0 |
| Liveness/PAD | two logits `[spoof,bona_fide]` per frame |
| Face embedding | one finite embedding vector per aligned face |
| Pose/eye state | `[yaw,pitch,roll,eye_aspect_ratio]` |

All models must follow the preprocessing contract in `src/hero_trust_engine/engine.py`. Do not substitute arbitrary models with different tensor shapes or semantics.

## Configuration and safety

`EngineConfig.evaluation_approved` must remain false until an independent evaluation report is reviewed. Thresholds must come from that report, not copied defaults. The Ed25519 private key belongs in a secret manager/HSM-backed deployment, never Git, a container image, APK or browser.

This package has no public HTTP endpoint and is not connected to the Cloudflare Worker. Raw media must remain in a private inference boundary. A private media resolver, authenticated internal transport, trusted-key registration and deletion verification are required before API integration.

## Local development

Python 3.11+:

```powershell
py -3.11 -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -e ".[test]"
pytest
```

Tests verify safety gates only. They do not measure biometric accuracy or spoof resistance.

## Remaining gates

1. Produce compatible, licensed model artifacts using lawfully sourced and representative data.
2. Independently evaluate PAD/liveness and face-match false-accept/false-reject rates.
3. Test replay, screen replay, masks, virtual cameras and injection attacks.
4. Implement private media resolution and verifiable deletion.
5. Add authenticated private transport and register only the public Ed25519 key with Worker.
6. Complete capture client, accessibility and a non-biometric alternative.
7. Complete KVKK, retention, security, human-review and appeal reviews.

**Do not use this runtime to approve real people until every gate is complete.**

# HERO TRUST — Biometric provider decision record

**Date:** 2026-12-12  
**Status:** Conditional recommendation; production provider NOT approved  
**Scope:** Face liveness and 1:1 face verification for an explicitly approved identity-verification purpose.

## Decision

Use **Azure AI Face Liveness with optional face verification** as the first provider to evaluate in a controlled, non-production proof of integration. This is a conditional technical preference, not a vendor contract, legal approval, or production authorization.

Why it is the first candidate:

- Azure documents a combined liveness + face verification flow.
- Azure states that images and videos from a liveness session are not retained by the Face Liveness service after the session ends. If HERO TRUST chooses to retain a session image for a separately approved review purpose, that is a distinct data-controller decision and must be disabled by default.
- Azure's liveness result is a real/spoof decision, and the app server controls session creation and result retrieval.

Hard blockers:

- Face service access is limited to eligible Microsoft-managed customers and partners. HERO TRUST must obtain explicit access and confirm the exact API/SDK entitlement before implementation.
- The exact service region, data residency, processing locations, subprocessors, transfer mechanism, retention and contractual terms must be verified for the intended Azure subscription before any real biometric data is sent.
- A qualified Turkish privacy/legal review must document the applicable KVKK Article 6 processing condition, necessity/proportionality, notices, data-subject rights, retention/deletion, processor terms and any international transfer requirements.
- Independent performance and presentation-attack testing must be reviewed for the actual user population, devices, lighting and use case. A vendor's generic claims are not an acceptance test.

## Alternative

Amazon Rekognition Face Liveness is a technically viable alternative:

- It provides a liveness confidence score, reference image and audit images; the reference image can be used for face comparison.
- Its documented regions include Europe (Ireland) and selected Asia-Pacific regions, but not Türkiye.
- Its workflow requires the Amplify FaceLivenessDetector client SDK.
- AWS documentation says Face Liveness session data is encrypted at rest and supports a customer KMS key; the FAQ also describes an opt-out for use of image/video inputs to improve AWS AI services. These controls and the exact retention/data-transfer terms must be verified before any pilot.

AWS is not selected as the default because the current privacy and regional constraints need a separate review; do not treat encryption or opt-out as a substitute for a lawful transfer assessment.

## HERO TRUST integration boundary

Keep the existing provider-neutral inference transport and signed-evidence verification boundary. Do not let a provider SDK or mobile client decide the final HERO TRUST status.

The intended flow is:

1. An authenticated integrating backend establishes the end-user identity and supplies an opaque subject reference. A mobile/browser client must never receive a tenant API key.
2. HERO TRUST creates a short-lived, single-use verification session bound to tenant, subject, purpose and challenge.
3. A provider-specific session adapter creates the provider session server-side. Only the short-lived, narrowly scoped client session capability is returned to the capture client.
4. The capture client streams directly through the provider's supported SDK. Raw media must not pass through Worker memory or be placed in D1, logs, analytics, GitHub artifacts or public storage.
5. The provider result is retrieved server-side and mapped into a strict provider-neutral result schema.
6. The trusted inference service signs claims that bind issuer, audience, tenant, subject, challenge, issue/expiry, provider session, model/method versions and evaluation evidence.
7. HERO TRUST verifies the signature and all bindings, applies the approved policy, atomically consumes the challenge and writes minimal metadata/audit.
8. Temporary provider data and any optional customer-held media are deleted according to the approved schedule, with deletion evidence.

## Decision policy

- Never equate a liveness pass with identity proof. Liveness and 1:1 face match are separate checks.
- Never use a generic similarity threshold copied from a sample. Establish thresholds using documented false-accept/false-reject trade-offs and independent evaluation.
- A low-quality, unavailable, ambiguous, expired, unsigned or unverifiable result is not a pass.
- Do not automatically make a consequential adverse decision from a model score alone. Provide manual review, an appeal/correction route and an accessible non-biometric alternative where appropriate.
- Do not create persistent face collections, embeddings or templates unless a separately approved necessity and retention design explicitly requires them.
- Do not enable real-person capture during development. Use synthetic fixtures and provider sandbox/test mode only.

## Release gates

Production remains blocked until all are true:

- [ ] Provider access and service entitlement confirmed.
- [ ] Approved region and all data-flow locations documented.
- [ ] Processor terms, security terms and international-transfer assessment approved.
- [ ] KVKK Article 6 condition and necessity/proportionality documented by qualified counsel.
- [ ] Clear pre-capture notice, rights, contact route and suitable alternative implemented.
- [ ] Retention schedule, deletion triggers, backup expiry and deletion verification approved.
- [ ] Threat model, access control, key rotation, incident response and audit controls reviewed.
- [ ] Independent liveness/PAD and face-match evaluation reviewed for the deployment population and devices.
- [ ] Threshold policy and human-review/appeal workflow approved.
- [ ] End-to-end tests prove tenant/subject/challenge binding, replay resistance, signature validation, fail-closed behavior and deletion.
- [ ] Production secrets and provider resources configured outside source control.
- [ ] Controlled pilot approved by product owner, security and privacy/legal reviewers.

Until then, `POST /v1/verifications` must remain fail-closed with `503 inference_not_configured`. Do not claim live biometric verification, official identity verification, KVKK compliance or production readiness.

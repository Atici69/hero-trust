# HERO TRUST — Manual review, appeal and uncertain-outcome policy

**Status:** product-policy proposal. No operator review queue or appeal workflow is implemented. This document is not a legal determination or authorization to process biometric data.

## 1. Purpose and limits

HERO TRUST is a technical evidence and workflow service. A liveness or face-comparison result is not, by itself, proof of legal identity, eligibility, trustworthiness or entitlement. A successful technical match must not be represented as government identity verification.

The current public verification-submission route remains unavailable with `503 inference_not_configured`. This policy is a prerequisite for a future workflow, not a switch that enables it.

## 2. Proposed outcome states

| State | Meaning | Permitted next step |
|---|---|---|
| `unavailable` | Required service, evidence or storage dependency is unavailable | Retry safely or use a separately approved alternative process; never infer approval |
| `pending_review` | Evidence is missing, invalid, expired, untrusted or incomplete | Request a new valid attempt or route to an authorized reviewer |
| `manual_review` | Automated evidence is uncertain, conflicting or below policy confidence | Human review under a documented procedure |
| `approved` | A permitted workflow has completed its approved checks | Return only the scoped result; do not claim legal identity certainty |
| `rejected` | A documented policy reason supports a negative outcome after required review | Explain the reviewable reason and provide correction/appeal path |

An outage, timeout, malformed payload, unsupported device, inaccessible capture or missing evidence must never be mapped to `approved`.

## 3. Human review requirements

Before any real review queue is enabled:

- Define which evidence a reviewer may see and why access is necessary.
- Apply least-privilege roles, per-tenant scoping and audited access.
- Separate the person who performs a review from the person who changes tenant policy or grants operator access where practical.
- Require a reviewer to record a fixed reason code and a concise rationale; do not permit arbitrary sensitive notes by default.
- Do not expose raw media to general tenant operators. If review genuinely requires media, use a separately approved, short-lived, access-controlled viewer with no public URL, download by default, or uncontrolled screenshot/export path.
- Make reviewer identity, action, timestamp, policy version and prior/new state auditable.
- Require a second reviewer for policy-defined high-impact or disputed cases.
- Provide a safe fallback for users whose disability, device, environment, connectivity or appearance makes the capture flow inaccessible or unreliable.
- Never infer intent, honesty, criminality, character or legal identity from a model score.

## 4. Correction and appeal

A future integration must provide a clear way to:

1. Tell the affected person that a review is pending or that the technical check could not complete.
2. Explain the outcome in plain language using an approved, non-sensitive reason code.
3. Request a fresh capture where appropriate, without repeatedly penalizing the person for technical failures.
4. Request human reconsideration by someone other than the original automated process where practical.
5. Correct inaccurate account-binding information through the integrating service.
6. Track the appeal status and communicate the final outcome.
7. Escalate unresolved disputes to the responsible organization through a published contact channel.

Appeal handling must not require the person to disclose unnecessary additional identity documents or sensitive information.

## 5. Automatic approval guardrails

Automatic approval must remain disabled until all release gates in the master roadmap are independently evidenced and explicitly authorized by the responsible product, security and privacy owners.

At minimum:

- Model evaluation covers false accepts, false rejects, demographic performance, device/capture conditions and known limitations.
- Confidence thresholds and uncertain-result handling are versioned, documented and monitored.
- The organization has approved the purpose, lawful basis, notice, retention and processor arrangements.
- Human review and appeal are operational, not merely documented.
- An independent security review and external penetration test have no unresolved critical/high findings.
- A staged rollout and tested rollback exist.
- The API response and user-facing product language do not claim that a biometric match proves legal identity.

A code path that can calculate an `approved` status is not authorization to use automatic approval in production.

## 6. Audit and data minimization

Audit records should contain only what is needed to reconstruct the decision workflow:

- random event and verification IDs;
- tenant-scoped opaque subject reference, only where strictly necessary;
- prior and new status;
- fixed reason code and policy/model version;
- reviewer reference and timestamp, when human review occurs.

Do not store media, embeddings, full inference payloads, access tokens, upload capabilities, direct identity attributes or unrestricted reviewer notes in audit records.

Retention, access and deletion for decision/audit metadata must be defined in `data-retention-register.md` and approved before production.

## 7. Current implementation status

- No live inference service or media pipeline is configured.
- No operator review queue, appeal UI or reviewer permission set is implemented.
- `POST /v1/verifications` remains fail-closed.
- Existing `evaluateEvidence` is a low-level evidence-policy primitive; it is not a production approval policy and must not be wired to a live product flow without the guardrails above.

**Decision:** no production identity decision or automatic approval is authorized.

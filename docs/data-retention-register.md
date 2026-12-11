# HERO TRUST — Data retention and deletion register

**Status:** template only. No retention period, lawful basis, controller/processor allocation or legal approval is established by this file.

This register must be completed by the responsible organization with qualified privacy/legal input before any real personal or biometric data is processed. Do not infer a duration from challenge expiry, a test fixture, or a software default.

## Decision register

| Data category | Current system use | Storage | Retention duration | Deletion trigger | Backup expiry | Approval owner/status |
|---|---|---|---|---|---|---|
| Tenant API-key digest and scope metadata | Authenticate server-to-server integration | D1 | TBD | Key revocation / tenant closure policy | TBD | Security owner — pending |
| Operator identity reference and action audit | Attribute privileged operations | D1 | TBD | Approved audit-retention policy | TBD | Security + privacy owner — pending |
| Opaque end-user subject reference | Bind challenge and verification to authenticated account | D1 | Pseudonymous, linkable personal data; never direct identifiers | TBD | Account deletion / tenant contract / legal hold policy | TBD | Product + privacy owner — pending |
| Challenge hash and purpose | Prevent replay and bind capture attempt | D1 | Short-lived security metadata; cleanup is configurable but approved duration is not set | Expiry plus approved retention period, if no dependent verification exists | TBD | Privacy owner — pending |
| Verification status and reason code | Return scoped verification state | D1 | TBD | Approved account/verification retention policy | TBD | Product + privacy owner — pending |
| Biometric source media | Not accepted by current API | Not configured | Prohibited until approved | Must define before ingestion | Must define before ingestion | Privacy/legal + security — blocking |
| Derived biometric templates/features | Not implemented | Not configured | Prohibited until approved | Must define before inference | Must define before inference | Privacy/legal + security — blocking |
| Security and operational logs | Platform/runtime dependent; no retention claim made here | Cloudflare/platform | TBD | Platform log-retention and incident policy | TBD | Operations + privacy owner — pending |

## Required decisions before production

1. Identify the controller, processors, subprocessors and responsible owners for each data category.
2. Document the purpose and lawful basis for each field and processing operation.
3. Set separate durations for active records, audit history, logs, media, derived features, backups and legal holds.
4. Define deletion propagation across D1, object storage, replicas, backups, exports, caches and vendor systems.
5. Define how deletion requests, tenant closure, contract termination, revoked credentials and security incidents affect retention.
6. Define the evidence needed to prove deletion completed, without copying deleted personal data into the evidence.
7. Define who may pause deletion for a documented legal hold and how that exception is reviewed.
8. Approve the policy and record the approval date, owner and review date.

## Existing technical behavior

- Challenge issuance stores a SHA-256 challenge hash and opaque subject reference; it does not store biometric media.
- The scheduled handler always removes expired rate-limit counters.
- Challenge cleanup is opt-in through `CHALLENGE_RETENTION_MS`. If unset, no challenge deletion occurs. If set, only expired challenge rows with no dependent verification row are removed.
- The cleanup variable must remain unset until an approved retention period is recorded here.
- Audit rows and verification-linked challenge rows are not deleted by this cleanup.
- There is no complete account-deletion, audit-retention, backup-expiry or biometric-media deletion workflow yet.

## Approval record

| Field | Value |
|---|---|
| Policy owner | Pending |
| Privacy/legal reviewer | Pending |
| Security reviewer | Pending |
| Approval date | Not approved |
| Next review date | Not scheduled |
| Production use authorized | No |

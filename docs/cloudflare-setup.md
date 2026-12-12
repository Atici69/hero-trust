# HERO TRUST — Cloudflare setup and deployment

This is an operator checklist, not evidence of a live deployment. The repository has no Cloudflare account binding, D1 database ID, production hostname, Access application, or production secrets. Do not deploy until the values below are created in the intended account.

## 1. Create the D1 database

Copy `wrangler.toml.example` to `wrangler.toml`, then create the database:

```sh
npx wrangler d1 create hero-trust-prod
```

Copy the returned database ID into `wrangler.toml`. Keep the D1 binding name exactly `DB`.

Apply all ten migrations to a disposable non-production database first:

```sh
npx wrangler d1 migrations apply hero-trust-prod --remote
```

Verify that the migration history includes `0001` through `0010`, including `0009_atomic_verification_consumption.sql` and `0010_private_media_sessions.sql`. Run the D1-specific concurrency, replay and rollback checks against that disposable database before considering any production environment. Migration `0010` stores only opaque media-session lifecycle metadata and deletion retry scheduling; it does not create a bucket or enable media upload. Do not apply migrations to a production database until the database has been backed up and the target account has been verified.

## 2. Configure Cloudflare Access

Create a Cloudflare Access self-hosted application for the intended operator hostname/path and allow only the approved operator identities. Configure the Worker environment with the exact Access team domain and application audience tag.

Set these values as Worker secrets (do not commit them):

- `ACCESS_TEAM_DOMAIN` — team domain only, e.g. `your-team.cloudflareaccess.com`.
- `ACCESS_AUD` — the Access application audience tag.
- `OPERATOR_SUBJECTS` — comma-separated exact JWT `sub` values.
- `OPERATOR_PERMISSIONS` — JSON map of verified subject IDs to permission arrays.
- `RATE_LIMIT_HMAC_KEY` — 32-byte random key encoded as 64 lowercase hexadecimal characters; protects stored subject digests.

Example permission map:

```json
{
  "replace-with-approved-subject": [
    "tenant:read",
    "tenant:manage",
    "tenant:key:issue",
    "tenant:key:revoke",
    "audit:read"
  ]
}
```

Example secret setup (enter each value interactively when prompted):

```sh
npx wrangler secret put ACCESS_TEAM_DOMAIN
npx wrangler secret put ACCESS_AUD
npx wrangler secret put OPERATOR_SUBJECTS
npx wrangler secret put OPERATOR_PERMISSIONS
# Linux/macOS:
openssl rand -hex 32
# Windows PowerShell alternative:
$bytes = New-Object byte[] 32
[Security.Cryptography.RandomNumberGenerator]::Fill($bytes)
($bytes | ForEach-Object { $_.ToString("x2") }) -join ""
# Copy the 64-character output, then:
npx wrangler secret put RATE_LIMIT_HMAC_KEY
```

Never paste live values into GitHub issues, source files, chat logs, APKs, or browser bundles. Tenant API keys are server-to-server credentials and must remain on the integrating backend.

## 3. Rate-limit cleanup

The example config registers a 15-minute Cron Trigger. Confirm that the trigger is visible in the Cloudflare Worker settings after deployment. The scheduled handler deletes expired rate-limit counters; without the trigger, counters still roll over but old rows accumulate.

## 4. Challenge retention policy

The scheduled handler supports an optional Worker variable named `CHALLENGE_RETENTION_MS`. It must be a positive integer duration in milliseconds and is intentionally not assigned a default.

- Leave it unset until the responsible organization and qualified privacy/legal reviewers approve the challenge-record retention period.
- When configured, cleanup deletes only expired challenge rows older than that period that have no verification row depending on them.
- Verification-linked challenge records are retained; operator and end-user audit retention is a separate policy and is not changed by this setting.
- This is not a complete data-subject deletion workflow and does not delete audit history, backups, future media or derived templates.

Do not choose a retention duration merely to make the cleanup test pass. Record the approved value and its owner in [`docs/data-retention-register.md`](data-retention-register.md) before configuring the Worker. The repository register is a template, not an approval.

## 5. Pre-deployment checks

```sh
npm run check
npm test
```

Then verify in a non-production Cloudflare Access application and disposable D1 database:
- Requests without Access JWT, with invalid JWT, wrong audience, expired token, or non-allowlisted subject are rejected.
- A read-only operator cannot create tenants or issue/revoke keys.
- Tenant API keys cannot access operator routes.
- Tenant and subject challenge rate limits return HTTP 429.
- Key plaintext is returned only during issuance and only its hash is stored.
- Tenant/key mutations and audit rows commit atomically.
- Challenge consumption and verification/audit persistence roll back together on injected failure.
- Concurrent use and replay of one challenge cannot create multiple verification decisions.
- Cron cleanup removes expired rate-limit rows; challenge cleanup remains disabled until an approved `CHALLENGE_RETENTION_MS` is configured.

Only after those checks should the production hostname and production D1 be configured. No deployment is performed by this template.


## Optional private R2 bucket (not provisioned)
- No R2 bucket is currently configured. Do not create or bind one until purpose, lawful basis, notice, retention/deletion, processor and region decisions are approved.
- When approved, create a private bucket in the intended account/region. Keep public access and public custom domains disabled.
- Add the commented `PRIVATE_MEDIA_BUCKET` binding from `wrangler.toml.example` only after the bucket exists.
- The scheduled deletion sweeper runs only when this binding exists. Without it, the D1 queue is not processed and no record is marked deleted.
- There is still no upload endpoint or signed upload capability. The binding alone does not enable media collection.

> **Archived 2026-09-19.** Historical record only; superseded by the Project Book (`Docs/Project_Book/`, Hebrew edition in `Docs/Project_Book_Hebrew/`). Do not implement, plan or cite current behaviour from this document.
> **הועבר לארכיב ב־19.09.2026.** מסמך היסטורי בלבד; ספר הפרויקט (`Docs/Project_Book/`, ובעברית `Docs/Project_Book_Hebrew/`) מחליף אותו. אין לממש, לתכנן או לצטט ממנו התנהגות נוכחית.

# Accounts Database Baseline

The hosted EditorLM database (Supabase project `kggaqypblwbpttlovtns`, PostgreSQL 17)
runs the consolidated Accounts baseline installed on 2026-09-05. This document
describes that baseline, the tooling that assembles and checks it, and the
Supabase Auth configuration that belongs to it. The one-time replacement of the
old invite-only schema is complete; **its reset and replacement scripts must not
be run again.** Since the first installer was handed to a tester, every schema
change goes through reviewed migration, backup and restore discipline.

## The baseline

The eight ordered modules under `gateway/supabase/baseline/`:

| Module | Contents |
| --- | --- |
| `001_accounts.sql` | Accounts (`auth_user_id`), pending/active provisioning on Auth insert and e-mail verification, the credit ledger and single posting path, entitlements as the ledger's cache, exactly-once signup grant. |
| `002_requests.sql` | Worker-only embedding request accounting: attempt UUIDs, exact reservations, settlement, release, uncharged HMAC-bound recovery, anomaly records. |
| `003_account_actions.sql` | Administrator operations (grants, removals, pauses, skill control), credit requests, confirmed closure, audit. |
| `004_managed_access.sql` | Capability catalog, immutable signed releases, account capability entitlements, transport authorization, activation trigger, `TRUNCATE` guard. |
| `005_account_web.sql` | The account service's encrypted flow/session store and its restricted role `editorlm_account_web`. |
| `006_manual_retention.sql` | Legal holds, retention preview, confirmed closed-account purge, bounded operational cleanup. |
| `007_operations.sql` | Operator configuration, first-administrator bootstrap, provider pause/resume, optional spend caps, recovery-anomaly records. |
| `008_direct_alerts.sql` | Incident claims and direct-alert delivery status for the Edge Function. |

Installation checks: zero accounts, administrators and ledger entries; the
2,000,000-token signup grant; signup, grants and checkout disabled; both caps
`NULL`; no administrator assigned. The private receipt
`editorlm_private.baseline_installation` records the source fingerprint and
installation time.

Historical migration files under `gateway/supabase/migrations/` are test inputs
for the replacement rehearsal only. They are not deployment steps and must never
be replayed against this database; in particular the old unconditional
one-million allowance assignment must never run.

## Assembling and checking the artifact

`scripts/prepare-accounts-baseline.cjs` combines the eight modules, the five
signed capability releases at 1.4.0 (core, Codex, Claude Code, medical
expertise, French OCR) and fresh-install guards into one transaction. The
existing publication verifier checks Ed25519 signatures and every asset's size
and hash; the assembler refuses omitted or new modules, unreviewed package
versions and identity mismatches, and never re-signs anything.

```powershell
npm.cmd run prepare:accounts-baseline -- .test-runtime/accounts-deployment-<date>
node scripts/prepare-accounts-baseline.cjs --check .test-runtime/accounts-deployment-<date>
```

The first command writes `accounts-baseline.sql` and
`accounts-baseline.manifest.json` into a **new** directory; the second recomputes
signatures, asset hashes, source fingerprints and SQL bytes. Neither connects to
a database. The manifest records canonical-LF module hashes, generator hashes,
trusted-key configuration hash, signed-release identities and the final SQL
SHA-256. Both real-database test suites execute this same assembled artifact.

The assembled transaction serializes concurrent installation attempts, refuses
any existing Auth user, EditorLM schema or non-extension application object,
creates all modules and publications together, and rolls everything back on
error. A second run refuses the installed schema without resetting anything.

`scripts/prepare-accounts-beta-reset.cjs` is the historical exact-target
replacement wrapper for the inspected old schema; `npm run test:accounts-reset`
keeps it rehearsed against a disposable copy. It has run once on the hosted
database and is refused by the new schema.

## Installed receipts

| Receipt | Value |
| --- | --- |
| Baseline source fingerprint | `c9cc3290a82636ba2d5d518616ac3a89b9f86156add2c64aa820027088ea617a` |
| Replacement handoff source / SQL | `5b06e2583efde789112e4d3c083d066969aad9be6cea6a5ee7e0bcd048cd4612` / `54d5ff620af388cc3c056c4a6edfcf1fc292dceed27ea07c91996fa5d8a28cfc` |
| Capability releases | Five at 1.4.0, status `published`, `published_at` 2026-09-04T14:47:37Z, whole-envelope JSONB fingerprints matching the local baseline |

Read-only inspection scripts: `scripts/accounts-reset-state-check.sql` (schema,
triggers and receipts) and `scripts/accounts-reset-verification.sql` (receipt
fingerprints, empty-account checks, signed releases, beta defaults).
`scripts/accounts-deployment-inventory.sql` and
`scripts/accounts-legacy-data-check.sql` were the pre-replacement inventories.

## Supabase Auth configuration for the account website

- Site URL: `https://app.editorlm.com`.
- General redirect URL: `https://app.editorlm.com/auth/complete` (exact). The
  former general redirect `vscode://editorlm.editorlm/auth-callback` has been
  removed; the desktop receives its callback from the account website, not from
  Auth directly. Do not add wildcard redirects.
- OAuth Server: enabled, authorization path `/oauth/consent`, dynamic client
  registration off.
- Confidential OAuth client **EditorLM Account**: Public Client off, exact
  redirect `https://app.editorlm.com/auth/browser-complete`, token authentication
  `client_secret_basic` (form-encoded grants with Basic authentication), scope
  `email profile`. Its ID and one-time secret live only in Render's
  `EDITORLM_ACCOUNT_OAUTH_CLIENT_ID` / `EDITORLM_ACCOUNT_OAUTH_CLIENT_SECRET`.
  Do not create a second client.
- Custom SMTP: see [Beta Operating Controls](06_Beta_Operations.md#e-mail-service).
- Supabase currently labels OAuth Server a beta feature; the adapter depends on
  its documented contract only.

## Restricted database login

`editorlm_account_web_login` inherits `editorlm_account_web`. It was created
once by the operator SQL from `scripts/account-service-setup.cjs`, which checks
the baseline receipt, rejects an existing login and rolls back unsafe inherited
permissions. The account service verifies at startup that this login has
exactly its expected authority. Do not recreate the login or replace its
password to repair a deployment.

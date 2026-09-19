> **Archived 2026-09-19.** Historical record only; superseded by the Project Book (`Docs/Project_Book/`, Hebrew edition in `Docs/Project_Book_Hebrew/`). Do not implement, plan or cite current behaviour from this document.
> **הועבר לארכיב ב־19.09.2026.** מסמך היסטורי בלבד; ספר הפרויקט (`Docs/Project_Book/`, ובעברית `Docs/Project_Book_Hebrew/`) מחליף אותו. אין לממש, לתכנן או לצטט ממנו התנהגות נוכחית.

# Accounts and Billing — Verification Record

This document lists the automated coverage for the accounts track and the deployed revisions and receipts that have been verified. It is the current record, not a work log; the dated narrative of how the 2026-09-05/06 implementation and rollout proceeded is archived in [Accounts and Billing Execution Evidence](../Archive/Accounts_and_Billing_Execution_Evidence_2026-09-05_06.md). Checks that have not yet been performed are listed in [Future Plans](Future_Plans.md).

## Test suites

| Suite | Command | What it covers | Latest recorded result |
| --- | --- | --- | --- |
| Accounts database | `npm run test:accounts-db` | Real isolated PostgreSQL 17 (portable, loopback, disposable database): the assembled eight-module baseline, exactly-once signup grant, worker-only accounting, concurrency, uncharged recovery, above-reservation and unknown-usage anomalies, closure, legal holds, manual retention, operations/caps, first-activation script, direct-alert claims, restricted role privileges, and an isolated `pg_dump`/`pg_restore` rehearsal with fingerprint comparison (`scripts/accounts-restore-fingerprint.sql`). | 81 checks passed |
| Accounts Auth/HTTP | `npm run test:accounts-auth` | Real upstream GoTrue v2.196.0, PostgREST 16.2, loopback SMTP sink, the product FastAPI service and PostgreSQL: e-mail PKCE, window-routed callback, browser handoff, independent OAuth sessions with `client_secret_basic`, TOTP admin MFA, manual grants, credit requests, closure, operator Auth cleanup, restricted-login SQL, smoke-session adapter and the activation script before signup. | 19 scenarios passed |
| Beta-reset rehearsal | `npm run test:accounts-reset` | The one-time replacement wrapper against a disposable copy of the old schema: exact-state refusal, late-failure rollback, concurrency, preserved signed releases, diagnostic queries. Historical; the hosted replacement is complete. | 22 checks passed |
| Baseline assembler | (part of `npm test`) | Reproducible handoff, overwrite refusal, tampering, missing modules/packages, corrupt signatures, line endings. | 10 checks passed |
| Account service (Python) | `python -m unittest` in `gateway/account-service` with `.test-runtime/Scripts/python.exe` | Routes, security headers, CSRF/origin policy, lifecycle, MFA limits, browser recovery, callback routing, completion-page script. | 81 tests passed |
| Managed service (Python) | `gateway/skill-service` suite (also run inside `npm test`) | Capability routes, managed content, smoke checker, deployment guard/snapshot/render adapter, publisher. | 103 tests passed |
| Edge gateway (Deno) | `deno test --no-config --no-npm --no-remote gateway/supabase/functions/embedding-gateway/handler_test.ts` | Exact counting with the real WASM, transport failures, oversized responses, metadata injection, fixed recipients, background alert completion. | 24 tests passed |
| Full Node suite | `npm test` (serial, with `EDITORLM_TEST_SERVICE_PYTHON` pointing at `.test-runtime/Scripts/python.exe`) | Client, bridge, capability, installer, usage and all of the above where embedded; two optional skips (deployed database integration, installed Word rendering). | 465 passed, 0 failed, 2 optional skips (release 2.0.20) |
| Windows publisher | (part of `npm test` on Windows) | Fourteen isolated Git-remote scenarios for the skill-wording publisher. | 14 passed |

The three Windows DPAPI tests require a normal Windows user context; they fail only inside the restricted tool sandbox.

## Continuous integration

- `.github/workflows/accounts-billing.yml` — source parity, client/Edge contracts, reproducible handoff, the real PostgreSQL/Auth suites on a fresh cluster without Docker, account-service tests, and a Windows setup-secrets job. It deploys nothing.
- `.github/workflows/skill-service.yml` — managed-service tests, production container build and the Windows publisher tests; its deployment job is disabled (`EDITORLM_MANAGED_DEPLOY_ENABLED` is not set).

## Verified hosted state

| Item | Verified value |
| --- | --- |
| Database baseline receipt | Source fingerprint `c9cc3290a82636ba2d5d518616ac3a89b9f86156add2c64aa820027088ea617a`; replacement handoff source `5b06e2583efde789112e4d3c083d066969aad9be6cea6a5ee7e0bcd048cd4612`, SQL `54d5ff620af388cc3c056c4a6edfcf1fc292dceed27ea07c91996fa5d8a28cfc`. `scripts/accounts-reset-verification.sql` returned `verified`. |
| Signed capability releases | Five releases at 1.4.0 (`editorlm.core`, `provider.codex`, `provider.claude-code`, `medical.il-disability`, `ocr.fra`), all `published`, original `published_at` 2026-09-04T14:47:37Z; whole-envelope JSONB fingerprints match the local baseline. |
| First activation | `scripts/accounts-enable-beta-signup.sql` executed once (file SHA-256 `6e65475bb03ac9b96b092cd2b0e98527634b5d9792f03a1b012e59e74335766f`); receipt `beta-first-signup:v1`; signup and grants true, checkout false, 2,000,000-token grant, both caps `NULL`. |
| Edge Function | `embedding-gateway` version 13, `verify_jwt=true`; six runtime files match local hashes; secrets present by name: `OPENAI_API_KEY`, `EDITORLM_INPUT_HMAC_ACTIVE_KEY`, `EDITORLM_INPUT_HMAC_KEYS`, `EDITORLM_ALERT_RESEND_KEY`, `EDITORLM_ALERT_FROM`, `EDITORLM_ALERT_RECIPIENT`, `EDITORLM_ALERT_REPLY_TO`. |
| Managed service | Render deployment `dep-dae7asou01pc73dct2h0` Live at `558c1a4`; `/healthz` reports `skillCatalogRevision 25`, dataset `1.0.0`; unauthenticated requests answer 401. |
| Account service | Render deployment `dep-daeg1m1t0dsc73a2t630` Live at `b306231`; `https://app.editorlm.com/healthz` returns `{"status":"ok","service":"editorlm-account"}` with `Referrer-Policy: strict-origin` and `Cache-Control: no-store`; signed-out `/account` and `/admin` return 401 with next-action pages, `/auth/complete` without proof returns 410, `/docs` 404. |
| DNS and TLS | Cloudflare CNAME `app` → `editorlm-account-service.onrender.com` (DNS only); public and local resolvers agree; ordinary certificate validation passes; Render domain status Verified. |
| Supabase Auth | Site URL `https://app.editorlm.com`; general redirect `https://app.editorlm.com/auth/complete`; the old `vscode://…/auth-callback` general redirect removed; OAuth Server enabled with dynamic registration off; SMTP saved as EditorLM `<signin@notify.editorlm.com>` via `smtp.resend.com:465`. |
| Resend | Domain `notify.editorlm.com` Verified (DKIM TXT, `send.notify` SPF TXT, bounce MX), region `ap-northeast-1`. |
| Hosted signup and grant | A real owner registration produced one verified active account with exactly one 2,000,000-token grant (mail received; the Chromium `Origin: null` form defect was fixed server-side and redeployed). The owner's test identities were subsequently closed and deleted through the guarded reset; closure and ledger history are retained. |

## Verified client releases

Hashes and sizes of every packaged 2.0.x release are recorded in [Release Readiness](../Operations/Release_Readiness.md) and the [Implementation Log](../Implementation/ImplementationLog.md). Only the latest verified pair (VSIX 2.0.23, EXE 2.0.22) remains in `release/`, together with `capabilities-1.4.0`.

## Boundaries of this evidence

Local suites use synthetic accounts, a loopback mail sink and disposable databases; they prove control flow and contracts, not delivery to a real inbox, a real provider settlement or behaviour inside an installed VS Code. Hosted health checks prove that services started with correct authority, not authenticated end-to-end flows. The checks that remain to be performed on the hosted services and on an installed Windows host are listed in [Future Plans](Future_Plans.md).

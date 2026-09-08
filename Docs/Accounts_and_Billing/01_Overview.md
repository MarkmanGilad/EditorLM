# Accounts and Billing — Overview

This folder describes the EditorLM account, credit and hosted-operations layer **as it is deployed and used today** for the free Windows beta. Work that is not done — remaining acceptance checks, payments, company accounts, operations at scale — is kept out of these documents and collected in [Future Plans](Future_Plans.md). The dated implementation and deployment record for 2026-09-05 and 2026-09-06 is archived in [Accounts and Billing Execution Evidence](../Archive/Accounts_and_Billing_Execution_Evidence_2026-09-05_06.md); it is history, not an instruction.

This track is Stage 22 in the implementation sequence ([pointer](../Implementation/22_Accounts_and_Billing.md)). It does not renumber the original project stages.

## What the beta is

- A **free Windows x64 beta** distributed by the owner sending installer links to chosen testers. There is no store listing and no public download page; the installer link is the distribution control.
- Free self-signup by email inside the EditorLM client. Every eligible verified signup receives **2,000,000 embedding tokens**. Unused tokens carry forward without expiry; there is **no daily or weekly cap** and no automatic refill. An exhausted tester requests more tokens from My Account and the owner grants them manually in the administration page.
- Users pay for Codex and/or Claude directly to those providers. EditorLM collects no payments; checkout is disabled and there are no payment or subscription controls in the UI.
- Exact embedding tokens are displayed everywhere; no priced credit unit is used.

## Documents in this folder

| Document | What it describes now |
| --- | --- |
| [00 — Accounts, Signup and Billing Policy](00_Accounts_Signup_and_Billing_Plan.md) | The settled product policy and the implemented contracts: grants, credit accounting invariants, ledger, authentication, administrator policy, retention and closure, privacy boundaries. |
| [02 — Free Signup and Credit Management](02_Free_Signup_and_Credits.md) | How signup, the ledger, embedding accounting, the account website, the administrator page and closure work in the deployed system. |
| [04 — Verification Record](04_Execution_Evidence.md) | The test suites that cover this track, their latest results, and the deployed revisions and receipts that were verified. |
| [05 — Manual Retention](05_Manual_Retention.md) | The operator procedure for legal holds, closed-account purge and expired-record cleanup, and the current backup position. |
| [06 — Beta Operating Controls](06_Beta_Operations.md) | The operator runbook: service configuration state, first-administrator assignment, pause/resume, alerts, email, hosting and credential setup. |
| [07 — Accounts Database Baseline](07_Fresh_Database_Deployment.md) | The installed consolidated database baseline, the tooling that assembles and checks it, and the Supabase Auth configuration that goes with it. |
| [14 — Production Deployment and Operations](14_Production_Deployment_and_Operations.md) | What is deployed where, the outage message the client shows, and the deployment rules that stay gated by a person. |
| [Future Plans](Future_Plans.md) | Everything in this track that is not implemented or not yet accepted: remaining beta acceptance checks, Track B payments, company accounts, the deferred operations machinery. |

Related documents outside this folder: [Managed Service Deployment](../Operations/Managed_Service_Deployment.md), [Release Readiness](../Operations/Release_Readiness.md), [Windows Installer](../Operations/Windows_Installer.md), the [Supabase deployment entry point](../../gateway/supabase/README.md) and the [managed-service entry point](../../gateway/skill-service/README.md).

## Deployed components

| Component | Where | State |
| --- | --- | --- |
| Accounts database | Supabase project `kggaqypblwbpttlovtns`, PostgreSQL 17 | Consolidated eight-module baseline installed (see 07). Signup and grants enabled, checkout disabled, both optional spend caps `NULL`, signup grant 2,000,000 tokens, provider not paused. Five signed capability releases at 1.4.0 preserved. |
| Embedding gateway | Supabase Edge Function `embedding-gateway`, version 13, JWT verification on | Exact `cl100k_base` counting, worker-only accounting, input-fingerprint HMAC keyring and direct incident e-mail configured. |
| Account website | Render Free service `editorlm-account-service` (native Python 3.12, `render-accounts.yaml`, Blueprint `editorlm-accounts`), `https://app.editorlm.com` | Live at commit `b306231`. Serves the sign-in completion page, browser handoff, My Account, usage history, credit requests, administrator/MFA pages and account closure. Auto-Deploy off, Blueprint Auto Sync off. |
| Managed skill and schedule service | Render Docker service `editorlm-managed-service` (`0.5c-512mb`, Frankfurt), `https://skills.editorlm.com` | Live at commit `558c1a4`, catalog revision 25, dataset 1.0.0. Auto-Deploy off, Blueprint Auto Sync off. |
| Transactional e-mail | Resend Free, verified domain `notify.editorlm.com` | Supabase Auth SMTP sends sign-in mail as **EditorLM** `<signin@notify.editorlm.com>`; the Edge Function sends incident alerts from `alerts@notify.editorlm.com` over the Resend HTTPS API. |
| Windows client | `release/` | Latest verified VSIX 2.0.23 and EXE 2.0.22; signed capability packages remain 1.4.0. Unsigned installer. |

The three service origins are pinned in the client (`transportPolicy.ts`, machine-scoped settings); no workspace setting can redirect them.

## Standing rules

- The database is no longer disposable: since the first installer was handed to a tester, every schema or accounting change goes through reviewed migration, backup and restore discipline. The one-time fresh replacement recorded in 07 must not be repeated.
- No balance changes outside the ledger. Every grant, debit, adjustment and closure is a ledger entry posted by a restricted server-side function.
- Signup, grants and checkout are independent flags. Disabling new grants never erases balances or interrupts settlement of already-dispatched work.
- Never search the web, install packages, rotate or reveal credentials, change hosting plans or trigger deployments without the owner's explicit approval. Deployment triggers on both Render services are off; publication is a manual, approved action.
- Client releases increment the package version; only the latest verified installer pair is kept in `release/` together with `capabilities-1.4.0`.

# Release Readiness

## Current Windows test candidate — 1.4.3, 2026-09-05

The user approved packaging the reviewed corrections for local testing. Matching
VSIX and EXE files are built in `release/`. The complete release run passed 298
Node tests, with 2 optional tests skipped (300 total), and all 48 Python service
tests. Package exclusion checks, isolated extension loading, tokenizer/WASM
execution, Windows PowerShell parsing and Inno Setup compilation passed. Hashes
are recorded in the implementation log. No installer was run in this release task.

**Live testing is blocked by coordinated deployment.** The public service still
reports catalog 21 (local catalog 25), and a read-only REST check reports
`PGRST202` for `authorize_capability_transport_request`. Migration `202609040002`
requires separate approval and verification before the main-branch push triggers
the CI-gated Render update. No production database change was made by packaging.
Clients below 1.4.0 are intentionally unsupported. Verify state-query preservation
in the account redirect allowlist and real email sign-in before distribution.
Native host, French OCR, accessibility and uninstall checks remain open; macOS is
deferred. Independent managed body signatures remain a separate decision, not an
implemented security claim. Older candidate entries below are historical.

## Historical correction candidate — 1.4.2

The user-trial duplicate core-skill failure and the plan's three code-level review
findings are corrected. Final automated result: 256 Node passed, 2 skipped (258 total),
41 Python service tests passed. VSIX inspection/loading and Windows EXE packaging
passed. Local browser preview verified Hebrew switching, included OCR cards and
inline confirmation/cancellation. Native signed-in setup, French OCR and full
uninstall/reinstall remain release-evaluation gates. Visible custom skills and
project-independent onboarding remain planned work. Older status entries below are
historical; the production capability catalog is already published at 1.4.0.

## 1.4.0 preparation — 2026-09-04

The Windows VSIX and EXE are built, not distributed. Signed core/provider/medical/French
releases and publication SQL are prepared. Automated checks: 253 Node passed, 2 skipped;
41 Python service tests passed. The VSIX passed isolated loading and installation into
a separate VS Code profile; both agent extensions remained absent until user selection.
The local non-root read-only service image passed offline health and asset checks.
Still required: approved production capability migration, deployed catalog/assets/service,
authenticated end-to-end setup with each host selection, French scan OCR, and native
uninstall/reinstall evidence. Mac is deferred. See the implementation log for hashes.

## Purpose

The standing release gate for EditorLM. Implementation completeness is tracked in the
[implementation completion register](../Implementation/00_Overview.md); this document lists what must be
*verified* before a release is offered beyond the closed beta, and what is deliberately out of scope.

Detailed evaluation procedures live in [Stage 12 — Evaluation, Privacy, and Packaging](12_Evaluation_Privacy_and_Packaging.md).
Installer specifics live in [Windows Installer](Windows_Installer.md) and [macOS Installer](macOS_Installer.md).
Service deployment lives in [Managed Service Deployment](Managed_Service_Deployment.md).

This document replaces the evaluation half of the former Stage 15 tracker, which is archived.

## Current gate status

Current distribution targets Windows x64. The user deferred macOS because no test
machine is available; Mac requirements below are future gates, not Windows gates.
The production signing key, five immutable 1.4.0 capability packages and first
capability migration are already published/applied. That migration repaired
managed-skill entitlement provisioning. Remaining live prerequisites are the
second migration, updated service, real sign-in and installed-host evaluations
listed above; the local test results do not close these gates.

## Consolidated release evaluations

These checks validate finished implementation; they are not additional user-facing workflow stages:

1. Run Project Definition from a clear user description after source registration; confirm immediate `work/PROJECT_SUBJECT.md` draft creation, file review, direct revision, agreement marking, and no redundant ask-before-drafting step. Confirm that a direct later-action request receives one brief recommendation and proceeds in the same response, Plan creation has no second approval marker, a user-supplied exact evidence-packet page list is not presented again for approval, and a user can end incremental document-edit approvals and request all remaining changes at once. Then run reproducible real-session source processing across readable and complex formats, including approval behavior, difficult CSV/HTML cases, and a long-document scenario above 30,000 tokens; verify exact coverage, source preservation, summaries, and fresh-task navigation.
2. Run the representative selectable/OCR/agent-vision corpus across supported platforms, including mixed Hebrew/English pages, rotation, columns, poor scans, interruption/resume, page provenance, and measured accuracy/cost/latency.
3. Measure page-aware retrieval on a human-labelled corpus, including coherent cross-page chunks and candidate-page recall.
4. Run reproducible DOCX/PPTX creation from starters and examples, source/reference verification, template preservation, rendered inspection, and proof that writing artifacts never enter the corpus. In the installed VSIX, click several links to different pages of the same short and long Unicode-named PDF in changing order; confirm each opens the exact requested page and that the local PDF-navigation channel records matching requested/applied page values.
5. Test evidence-PDF copying with scanned Hebrew/English pages, rotation, annotations, forms, layers, and digital signatures; compare every output page visually with its original.
6. Verify current VSIX-only setup, upgrade, uninstall, MCP cleanup, privacy, allowance, lost-response, and representative performance behavior. Run the canonical single-window Windows installer through fresh-install, existing-profile, runtime-only, controlled-failure (including useful-log and pre-log failure messages), prominent in-window Restricted Mode approval, EditorLM email send/receipt/link/callback registration (including Spam/Junk and resend guidance), Codex sign-in guidance, folder selection, automatic EditorLM-panel opening/focus, English/Hebrew selection, project creation from a folder without `.vscode/`, and existing-project upgrade cases. Confirm no startup mutation or registry error occurs in an uninitialized folder, no Command Prompt or Windows Terminal window appears or remains, and the English-only PowerShell payload parses under Windows PowerShell 5.1.
7. Run the unsigned single-window macOS installer on a clean Apple-silicon Mac and later an Intel Mac, covering activation receipt routing, checklist refresh, exactly one intended window, update/failure behavior, complete onboarding, and permissions. Complete [Stage 23 — macOS Feature Parity](../Implementation/23_macOS_Feature_Parity.md) as part of this gate: the provisioned native OCR runtime and the Word automation path must both pass on a clean Mac. macOS parity is a committed release requirement, not an optional extension.

8. Execute the gateway database suites against a real database before any further gateway migration is deployed: `gateway/supabase/tests/embedding_gateway_hardening.sql` (pgTAP — reservation lifecycle, duplicate rejection, settlement cap, the 30-per-minute limit) and `test/gatewayDatabaseIntegration.test.ts` (two concurrent RPC calls with one request ID, proving the row-lock fix). Both read as correct but have never been run: this workspace has no local Postgres and the Node test is gated on `EDITORLM_TEST_SUPABASE_*`. Run them with `supabase test db` locally or against the hosted project.

## Work intentionally outside the closed beta

- Stage 11 authenticated retrieval from third-party sites.
- Stage 13 hosted deployment and behavioral/security evaluation.
- Stage 19 hosted impairment-schedule lookup and optional local law-text extraction; all schedule JSON is server-only.
- Encrypted evidence-PDF input and generated evidence-packet index pages.
- Payment collection, subscriptions, Stripe, taxes, and paid top-ups. Access, credit
  accounting, and payment are now planned in
  [Accounts, Self-Signup, and Billing Plan](../Accounts_and_Billing/00_Accounts_Signup_and_Billing_Plan.md);
  its Phase A (free self-signup with a credit ledger and manual grants) is intended to
  replace invite-only access before the beta widens, and its Phase B remains outside the
  closed beta.
- Automatic translation of managed default skills into arbitrary selected conversation languages.
- Standalone Code - OSS application.
- Production signing, notarization, custom SMTP, observability, formal support, and public distribution operations.

## Not gates — housekeeping

These are opportunities, not release blockers. Nothing here can fail a release.

- **Replace the bundled PDF viewer.** EditorLM ships its own corrected Apache-2.0 viewer and copied PDF.js assets because the upstream extension mishandled exact-page links. [mathematic-inc/vscode-pdf PR #61](https://github.com/mathematic-inc/vscode-pdf/pull/61) merged on 2026-08-27 with commit `5eb70112a54b89644704579d6993d32cbefee053`, after v0.2.1 was published. As of 2026-09-04 no upstream release contains it. When one does, install it, verify EditorLM's exact-page links against it, and if it passes, remove the bundled viewer and its copied assets.

## Adding to this list

An item belongs here only if it verifies delivered behaviour before release. Unfinished *implementation*
belongs in a stage document; unplanned work belongs in `Docs/Future_Plans/`. Remove an item when it passes,
recording the result in the [Implementation Log](../Implementation/ImplementationLog.md).

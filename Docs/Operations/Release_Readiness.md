# Release Readiness

## Purpose

The standing release gate for EditorLM. Implementation completeness is tracked in the
[implementation completion register](../Implementation/00_Overview.md); this document lists what must be
*verified* before a release is offered beyond the closed beta, and what is deliberately out of scope.

Detailed evaluation procedures live in [Stage 12 — Evaluation, Privacy, and Packaging](12_Evaluation_Privacy_and_Packaging.md).
Installer specifics live in [Windows Installer](Windows_Installer.md) and [macOS Installer](macOS_Installer.md).
Service deployment lives in [Managed Service Deployment](Managed_Service_Deployment.md).

This document replaces the evaluation half of the former Stage 15 tracker, which is archived.

## Current gate status

As of 2026-09-04, none of the consolidated evaluations below are recorded as run. The managed skill and
impairment-schedule service is deployed and healthy, so the evaluations for Stages 13 and 19 are now
executable rather than blocked. Account provisioning for new accounts is broken (see the known open defect
in the completion register), which blocks any evaluation that depends on a newly registered account.

## Consolidated release evaluations

These checks validate finished implementation; they are not additional user-facing workflow stages:

1. Run Project Definition from a clear user description after source registration; confirm immediate `work/PROJECT_SUBJECT.md` draft creation, file review, direct revision, agreement marking, and no redundant ask-before-drafting step. Confirm that a direct later-action request receives one brief recommendation and proceeds in the same response, Plan creation has no second approval marker, a user-supplied exact evidence-packet page list is not presented again for approval, and a user can end incremental document-edit approvals and request all remaining changes at once. Then run reproducible real-session source processing across readable and complex formats, including approval behavior, difficult CSV/HTML cases, and a long-document scenario above 30,000 tokens; verify exact coverage, source preservation, summaries, and fresh-task navigation.
2. Run the representative selectable/OCR/agent-vision corpus across supported platforms, including mixed Hebrew/English pages, rotation, columns, poor scans, interruption/resume, page provenance, and measured accuracy/cost/latency.
3. Measure page-aware retrieval on a human-labelled corpus, including coherent cross-page chunks and candidate-page recall.
4. Run reproducible DOCX/PPTX creation from starters and examples, source/reference verification, template preservation, rendered inspection, and proof that writing artifacts never enter the corpus. In the installed VSIX, click several links to different pages of the same short and long Unicode-named PDF in changing order; confirm each opens the exact requested page and that the local PDF-navigation channel records matching requested/applied page values.
5. Test evidence-PDF copying with scanned Hebrew/English pages, rotation, annotations, forms, layers, and digital signatures; compare every output page visually with its original.
6. Verify current VSIX-only setup, upgrade, uninstall, MCP cleanup, privacy, allowance, lost-response, and representative performance behavior. Run the canonical single-window Windows installer through fresh-install, existing-profile, runtime-only, controlled-failure (including useful-log and pre-log failure messages), prominent in-window Restricted Mode approval, EditorLM email send/receipt/link/callback registration (including Spam/Junk and resend guidance), Codex sign-in guidance, folder selection, automatic EditorLM-panel opening/focus, English/Hebrew selection, project creation from a folder without `.vscode/`, and existing-project upgrade cases. Confirm no startup mutation or registry error occurs in an uninitialized folder, no Command Prompt or Windows Terminal window appears or remains, and the English-only PowerShell payload parses under Windows PowerShell 5.1.
7. Run the unsigned single-window macOS installer on a clean Apple-silicon Mac and later an Intel Mac, covering activation receipt routing, checklist refresh, exactly one intended window, update/failure behavior, complete onboarding, and permissions. Add and validate native macOS OCR only before advertising OCR support on macOS.
8. [mathematic-inc/vscode-pdf PR #61](https://github.com/mathematic-inc/vscode-pdf/pull/61) was merged on 2026-08-27 after v0.2.1 was published. Recheck the next Marketplace/Open VSX release; once it includes merge commit `5eb70112a54b89644704579d6993d32cbefee053`, install and verify that official version against EditorLM's exact-page links. If it passes, replace and remove EditorLM's bundled PDF viewer and its copied PDF.js assets.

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

## Adding to this list

An item belongs here only if it verifies delivered behaviour before release. Unfinished *implementation*
belongs in a stage document; unplanned work belongs in `Docs/Future_Plans/`. Remove an item when it passes,
recording the result in the [Implementation Log](../Implementation/ImplementationLog.md).

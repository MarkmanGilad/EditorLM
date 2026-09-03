# Stage 15 — Remaining Implementation and Release Work

**Status:** Active consolidated tracker. This is the only implementation-stage document that lists work intentionally left for later. Earlier stage documents retain their technical specifications but do not maintain separate deferred-work lists.

## Completion ledger

| Stage | Implementation status | Work still required |
| --- | --- | --- |
| 1 — Project Setup | **Finished and packaged in version 0.2.9** | None for the implemented beta scope. |
| 1A — Project File Visibility Toggle | **Finished** | None. |
| 2 — Project Subject | **Finished** | None. |
| 3 — Add Sources | **Finished** | None. |
| 4 — Source Registration and Status | **Finished** | None. |
| 5 — Processing Readable Text Sources | **Finished** | Real-user behavioral validation belongs to the Stage 12 release evaluation, not implementation. |
| 6 — Format Processing and Source Locations | **Finished** | Complex-format behavioral validation belongs to the Stage 12 release evaluation. |
| 7 — Account and Embedding Gateway | **Finished** | The beta gateway is deployed and live-verified. Production email and operations belong to Stage 14. |
| 8 — Embeddings and Semantic Retrieval | **Finished** | Representative recall, performance, privacy, update/uninstall, and VSIX-only fallback evaluations remain release gates. Payment collection is not part of the free beta. |
| 9 — Planning, Drafting, Verification, and Delivery | **Finished** | Exact-page links and the corrected Apache-2.0 PDF viewer are packaged by EditorLM. Run the packaged click test plus complex-PDF copied-page fidelity and reproducible real-project DOCX/PPTX evaluations as release gates. |
| 10 — OCR and Agent-Reviewed Text | **Finished and packaged in version 0.2.8** | Before advertising macOS OCR support, add a verified redistributable native OCR runtime and run a clean-Mac test. Representative mixed-language accuracy, routing, cost, latency, and escalation evaluation remains required. |
| 11 — Directed Document Retrieval | **Not implemented; outside the current beta** | Run the authenticated-browser capability/authorization spike; if approved, implement constrained staging under `work/retrieved/`, consent, download-to-corpus approvals, and security tests. |
| 12 — Evaluation, Privacy, and Packaging | **Not finished** | Run the consolidated release evaluations below. Signing/notarization is required before broader trusted distribution, not for the current unsigned closed beta. |
| 13 — Server Skills and Protected Hosted Assets | **Implemented in the 1.2.0 codebase; not deployed** | Fix first: `on_auth_user_created` never inserts a `skill_entitlements` row, and migration `202609030001` backfilled only accounts existing at that time, so every account created after 2026-09-03 gets `entitlement_required` from `authorize_skill_request`. Extend the trigger and backfill. Then deploy and configure the Python skill service, and run paired full-local versus server-body Codex evaluation, compaction/reload tests, disclosure-resistance tests, and installed new/migrated-project checks. Claude remains a later separately evaluated adapter. |
| 14 — Production Deployment and Operations | **Partially implemented** | The embedding gateway is deployed. Production readiness still needs a domain/auth completion page, custom SMTP, signed distribution, monitoring, incident response, rollback, support ownership, and an approved payment model before paid service. |
| 17 — Managed Skill Assets and Project Guidance | **Implemented baseline; delivery superseded by Stage 13 in 1.2.0** | Verify the packaged VSIX on a new project and a migrated existing project; native managed envelopes replace local bodies while user skills and project settings remain preserved. |
| 19 — Server Impairment Schedule and On-Demand Local Law Text | **Implemented in the 1.3.0 codebase; not deployed** | Deploy and configure the managed Python service, then run installed authenticated parity, privacy, latency, migration, rollback, disclosure-resistance, and failure-mode evaluations. FastAPI endpoint tests also remain to be executed in an environment with the service dependencies installed. |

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
  [Accounts, Self-Signup, and Billing Plan](../Accounts_Signup_and_Billing_Plan.md);
  its Phase A (free self-signup with a credit ledger and manual grants) is intended to
  replace invite-only access before the beta widens, and its Phase B remains outside the
  closed beta.
- Automatic translation of managed default skills into arbitrary selected conversation languages.
- Standalone Code - OSS application.
- Production signing, notarization, custom SMTP, observability, formal support, and public distribution operations.

## When the roadmap is fully finished

The current codebase is packaged as version 1.3.0, including authenticated server-skill delivery and server-only impairment-schedule data with on-demand local law-text extraction, subject to the undeployed-service and Stage 12 release gates recorded above. The full roadmap is not complete until Stages 11, 13, 14, and 19 are either completed or explicitly removed from product scope, and Stage 12's required release evaluations pass.

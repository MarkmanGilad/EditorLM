# EditorLM Implementation Stages

## Purpose

This folder holds the delivered implementation stages, the plan currently being executed, and the pointer to the next track. Each stage is a separate document so it can be reviewed, approved, implemented, and verified independently.

This document is the authoritative completion register. It replaces the former Stage 15 ledger, which is archived.

## How this folder is organized

- **Stage numbers are permanent identifiers.** A stage keeps its number wherever the file lives, because roughly 370 references across the documentation name stages by number.
- **This folder contains delivered work only**, with two exceptions: the active plan, currently Stage 21, and Stage 22's pointer to the Accounts and Billing track. Everything else planned, deferred, superseded, or operational lives elsewhere, and every gap in the numbering is listed below.
- **The next track after Stage 21 is [Stage 22 — Accounts and Billing](22_Accounts_and_Billing.md)**, whose specifications live in [`Docs/Accounts_and_Billing/`](../Accounts_and_Billing/01_Overview.md). New implementation work that is not part of that track takes the next free stage number here.

### Where the missing numbers went

| Stage | Now at | Why |
| --- | --- | --- |
| 1A — Project File Visibility Toggle | [Archive](../Archive/01A_Project_File_Visibility_Toggle.md) | Delivered, then superseded: Stage 21 removes the selector and migrates projects to clean view. |
| 11 — Directed Document Retrieval | [Future Plans](../Future_Plans/11_Directed_Document_Retrieval_for_Evidence_Gaps.md) | Never implemented and deliberately outside current scope. |
| 12 — Evaluation, Privacy, and Packaging | [Operations](../Operations/12_Evaluation_Privacy_and_Packaging.md) | A standing release-gate procedure, not a stage that completes. |
| 14 — Production Deployment and Operations | [Accounts and Billing](../Accounts_and_Billing/14_Production_Deployment_and_Operations.md) | Merged into the account, billing, and operations track. |
| 15 — Remaining Implementation and Release Work | [Archive](../Archive/15_Remaining_Implementation_and_Release_Work.md) | Split: its ledger became this register, its evaluation list became [Release Readiness](../Operations/Release_Readiness.md). |
| 16 — Impairment Schedule Navigation | [Archive](../Archive/16_Impairment_Schedule_Navigation.md) | Delivered locally, then superseded by Stage 19's server lookup. |
| 17 — Managed Skill Assets | [Archive](../Archive/17_Managed_Skill_Assets.md) | Delivered, then superseded by Stage 13's authenticated server delivery. |

## Core cross-stage specification

[Corpus Navigation and Knowledge Architecture](../Architecture/Corpus_Navigation_and_Knowledge_Architecture.md) is the cross-stage specification for EditorLM's most important product advantage: helping the agent navigate a large corpus efficiently instead of reading every source. It defines the Level A–D knowledge hierarchy, progressive overview scaling, source-to-artifact links, and required reading order. Stages 5, 6, 8, and 10 implement this design; they may not introduce incompatible generated artifacts or a competing navigation route.

## Completion register

Verified against the 1.3.21 working tree and the live managed service on 2026-09-04.

| Stage | Delivered | State | Still open |
| --- | --- | --- | --- |
| [1 — Project Setup](01_Project_Setup.md) | 0.2.9 | Delivered | None. |
| [2 — Project Subject](02_Project_Subject.md) | — | Delivered | None. |
| [3 — Add Sources](03_Add_Sources.md) | — | Delivered | None. |
| [4 — Source Registration and Status](04_Source_Discovery_and_Status.md) | — | Delivered | None. |
| [5 — Processing Readable Text Sources](05_Basic_Source_Processing.md) | — | Delivered | Behavioural validation is a release gate, not implementation work. |
| [6 — Format Processing and Source Locations](06_Format_Processing_and_Source_Locations.md) | — | Delivered | Complex-format validation is a release gate. |
| [7 — Account and Embedding Gateway](07_EditorLM_Account_and_Gateway.md) | — | Delivered; gateway deployed and live-verified | Production email and operations belong to the Accounts and Billing track. |
| [8 — Embeddings and Semantic Retrieval](08_Embeddings_and_Semantic_Retrieval.md) | — | Delivered | Recall, performance, and privacy evaluations are release gates. |
| [9 — Planning, Drafting, Verification, and Delivery](09_Planning_Drafting_Verification_and_Delivery.md) | — | Delivered | Exact-page-link and evidence-packet fidelity checks are release gates. |
| [10 — OCR and Agent-Reviewed Text](10_OCR_and_Agent_Reviewed_Text.md) | 0.2.8 | Delivered on Windows | macOS OCR needs a redistributable native runtime and a clean-Mac test, or an explicit decision to drop macOS OCR from scope. |
| [13 — Server Skills and Protected Hosted Assets](13_Server_Skills_and_Protected_Hosted_Assets.md) | 1.3.2 | Delivered **and deployed** | Paired local-versus-server parity, compaction/reload, and disclosure-resistance evaluation. |
| [18 — Word HTML Finalization](18_Word_HTML_Finalization.md) | — | Delivered on Windows and in regular use | The macOS real-Word path is not complete. Until it is, macOS DOCX finalization relies on the Pandoc fallback. |
| [19 — Server Impairment Schedule and On-Demand Law Text](19_Server_Impairment_Schedule_and_On_Demand_Law_Text.md) | 1.3.1 | Delivered **and deployed** | Installed authenticated parity, latency, migration, rollback, and failure-mode evaluation. |
| [20 — Managed Local Operations through MCP](20_MCP_Managed_Local_Operations.md) | — | Delivered | Its own completion criterion is met: the protected tool guide contains no direct `.editorlm/tools/` invocation. Installed-VSIX acceptance evidence is not recorded anywhere. |
| [21 — Capability Packages and Agent Selection](21_Capability_Packages_and_Agent_Selection.md) | — | **Active plan; not implemented** | The whole stage. Step 0 verification of Claude Code discovery and configuration is the entry prerequisite. |
| [22 — Accounts and Billing](22_Accounts_and_Billing.md) | — | **Planned; follows Stage 21** | A pointer only. Its specifications and execution order live in [`Docs/Accounts_and_Billing/`](../Accounts_and_Billing/01_Overview.md). Task A0H is the one part that does not wait for Stage 21. |

### Deployment status

The managed skill and impairment-schedule service is live: `editorlm.skillServiceUrl` defaults to `https://skills.editorlm.com`, and its health endpoint reports `catalogVersion 21`, `datasetVersion 1.0.0`. Stages 13 and 19 are therefore past the undeployed state their earlier status lines described. What remains for both is installed behavioural evaluation, tracked in [Release Readiness](../Operations/Release_Readiness.md).

### Known open defect

`create_editorlm_account_for_user()` inserts rows into `editorlm_accounts` and `embedding_entitlements` but not into `skill_entitlements`; migration `202609030001` performs a one-time backfill only. Every account created after 2026-09-03 therefore receives `entitlement_required` from `authorize_skill_request` and gets no managed skills from a live service. This is owned by Accounts and Billing track [A0H](../Accounts_and_Billing/01_Overview.md), and it blocks self-signup.

## Decisions still needed

These are unfinished items that may be worth dropping rather than doing. They need an explicit answer, not silent carry-forward.

1. **macOS OCR (Stage 10).** Either fund a redistributable native OCR runtime and a clean-Mac test, or drop macOS OCR from the supported scope and say so in the product documentation.
2. **macOS Word finalization (Stage 18).** Same shape: complete the real-Word path on macOS, or state that macOS uses the Pandoc fallback by design.
3. **Upstream PDF viewer replacement.** The recheck of the merged `mathematic-inc/vscode-pdf` fix is housekeeping, not a release gate; consider tracking it outside the release list.
4. **Stage 11.** Confirm it stays unplanned. It is now in Future Plans and no other document depends on it.

## Stage rules

- Implement one approved stage at a time.
- Each stage needs a narrow scope, acceptance criteria, tests, documentation updates, and human approval before the next stage starts.
- Reuse the agent host, VS Code, and Git capabilities rather than duplicating them.
- Do not silently process sources, send provider requests, or apply file changes outside the user-approval boundaries.
- A stage moves into this folder's register only when its implementation is delivered. Plans that are not being executed belong in Future Plans; superseded plans belong in Archive.
- Update this register in the same change that finishes or supersedes a stage.

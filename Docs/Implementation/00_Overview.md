# EditorLM Implementation Stages

**Windows test candidate 1.4.3 (2026-09-05):** capability review corrections are
implemented and tracked by topic, including
account/transport security, installation transactions, explicit project/host state,
OCR integrity, safe MCP errors and dual-host runtime reconciliation. Managed asset
backups are path-confined under `.editorlm/state/`; lock and refresh races recover
safely; core managed content no longer depends on an exact core-release authorization;
and dropped optional capability context is visible to the agent. The clean-folder
capability setup blocker is fixed and covered without an implicit agent selection.
The canonical user-skill folder is visible in Explorer and synchronizes separate owned
discovery stubs for Codex and Claude Code. Language, agent and optional-capability
choices precede project folder selection and resume safely in the selected folder.
Cross-window account refresh now uses a full 12-second request bound after lock
acquisition and actionable contention/timeout messages; invalid pre-release registration
state fails closed with preservation/support guidance rather than legacy migration code.
Chronological registration/setup simulations pass, and Windows bootstrap no longer
requires Codex before agent selection. Setup now uses plain-language choices, inline
consent and expandable technical details; local browser previews cover English/Hebrew
and narrow screens. Compile and tests: 298 Node passed, 2 skipped
(300 total, including Windows DPAPI in the full release run); all 48 Python service
tests passed without skips. Native/live release gates remain.
Matching 1.4.3 VSIX and Windows EXE files are built and package-verified. Native Windows evaluation remains open; Mac is
deferred. A read-only production check confirms the required capability-transport RPC
is missing; separate approval for migration `202609040002` is pending. Hold the
main-branch push that triggers deployment until the migration is applied and verified.
Coordinated context-aware service/client deployment and native sign-in
evaluation are still required; independent body signatures require a separate
decision under track 13's accepted trust model. This supersedes older status below.

**1.4.0 preparation (2026-09-04):** five packages signed and verified; Windows VSIX/EXE
built; VSIX installed in an isolated profile; local read-only service image checks passed.
253 Node tests passed (2 skipped), 41 Python service tests passed. Production capability
migration/publication and native agent/OCR evaluation remain incomplete. This is not
a release-completion claim; Mac is deferred. See track 21 and the implementation log.

## Purpose

Current additional development work: [Local Project Token Usage](24_Local_Project_Token_Usage.md)
adds account-page token summaries and local-only collection. It is packaged in verified
Windows test candidate 2.0.19, not installed; verification details are kept with that
document and the implementation log.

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

[Corpus Navigation and Knowledge Architecture](../Architecture/Corpus_Navigation_and_Knowledge_Architecture.md) is the cross-stage specification for EditorLM's most important product advantage: helping the agent navigate a large corpus efficiently instead of reading every source. It defines the Level B–D knowledge hierarchy, source-to-artifact links, and required reading order. Stages 5, 6, 8, and 10 implement this design; they may not introduce incompatible generated artifacts or a competing navigation route.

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
| [10 — OCR and Agent-Reviewed Text](10_OCR_and_Agent_Reviewed_Text.md) | 0.2.8 | Delivered on Windows | macOS OCR is committed work in [Stage 23](23_macOS_Feature_Parity.md). |
| [13 — Server Skills and Protected Hosted Assets](13_Server_Skills_and_Protected_Hosted_Assets.md) | 1.3.2 | Delivered **and deployed** | Paired local-versus-server parity, compaction/reload, and disclosure-resistance evaluation. |
| [18 — Word HTML Finalization](18_Word_HTML_Finalization.md) | — | Delivered on Windows and in regular use | The macOS real-Word path is committed work in [Stage 23](23_macOS_Feature_Parity.md). Until it lands, macOS DOCX finalization uses the Pandoc fallback. |
| [19 — Server Impairment Schedule and On-Demand Law Text](19_Server_Impairment_Schedule_and_On_Demand_Law_Text.md) | 1.3.1 | Delivered **and deployed** | Installed authenticated parity, latency, migration, rollback, and failure-mode evaluation. |
| [20 — Managed Local Operations through MCP](20_MCP_Managed_Local_Operations.md) | — | Delivered | Its own completion criterion is met: the protected tool guide contains no direct `.editorlm/tools/` invocation. Installed-VSIX acceptance evidence is not recorded anywhere. |
| [21 — Capability Packages and Agent Selection](21_Capability_Packages_and_Agent_Selection.md) | 1.4.2 source | **Code complete; not release-verified** | Includes chronological simulations, simplified setup, agent-neutral bootstrap and clear handoffs in all 14 managed skills. 298 Node passed, 2 skipped; all 48 Python service tests passed without skips. Existing binaries and deployed service predate the latest changes; coordinated deployment and native host/OCR/lifecycle evaluation remain. Mac deferred. |
| [22 — Accounts and Billing](22_Accounts_and_Billing.md) | — | **Planned; follows Stage 21** | A pointer only. Its specifications and execution order live in [`Docs/Accounts_and_Billing/`](../Accounts_and_Billing/01_Overview.md). Task A0H is the one part that does not wait for Stage 21. |
| [23 — macOS Feature Parity](23_macOS_Feature_Parity.md) | — | **Deferred by user; not release-blocking** | No Mac test machine is available. Native OCR and Word automation remain future work; current release scope is Windows. |

### Deployment status

The managed skill and impairment-schedule service is live: `editorlm.skillServiceUrl` defaults to `https://skills.editorlm.com`, and its health endpoint reports `catalogVersion 21`, `datasetVersion 1.0.0`. Stages 13 and 19 are therefore past the undeployed state their earlier status lines described. What remains for both is installed behavioural evaluation, tracked in [Release Readiness](../Operations/Release_Readiness.md).

### Known open defect

The source migration now provisions skill entitlements for new active accounts, but that correction has not been deployed. Until the paired database/service deployment is approved and completed, the current live environment may still exhibit the earlier post-migration signup defect. This remains a release gate owned with Accounts and Billing track [A0H](../Accounts_and_Billing/01_Overview.md).

## Decisions still needed

None. Every item carried into 2026-09-04 was answered; the decisions are recorded below. New open items belong here, not buried in a stage document.
### Decided on 2026-09-04

- **Windows-first; Mac deferred.** The user superseded the earlier parity requirement on 2026-09-04 because no Mac test machine is available. [Stage 23](23_macOS_Feature_Parity.md) retains the future Mac scope but does not block Windows release.
- **Request-time payload assembly is the approved design.** Stage 13's implementation map and Phase 1 are amended to match the service as built. Accepted consequences: the response digest proves transport integrity only, and skill content cannot be rolled back independently of a service deployment. The Python 3.12 minimum still needs stating in the service README.
- **`GENERAL_SUMMARY.md` has a defined shape.** Required coverage and a proportional length rule were added to the managed `source-processing` skill; the architecture document now defers to it.
- **The upstream PDF-viewer recheck is housekeeping, not a release gate.** Moved out of the numbered evaluations into the housekeeping note in [Release Readiness](../Operations/Release_Readiness.md). No upstream release contains the merged fix as of 2026-09-04.
- **Stage 11 stays unplanned.** It remains in [Future Plans](../Future_Plans/11_Directed_Document_Retrieval_for_Evidence_Gaps.md). If revived it returns here keeping stage number 11, and starts with the authenticated-browser capability and authorization spike its own document specifies.
- **Level A is removed from the corpus architecture.** `CORPUS_OVERVIEW.md` was never implemented and `CORPUS_MAP.md` plus semantic retrieval cover its purpose.

## Stage rules

- Implement one approved stage at a time.
- Each stage needs a narrow scope, acceptance criteria, tests, documentation updates, and human approval before the next stage starts.
- Reuse the agent host, VS Code, and Git capabilities rather than duplicating them.
- Do not silently process sources, send provider requests, or apply file changes outside the user-approval boundaries.
- A stage moves into this folder's register only when its implementation is delivered. Plans that are not being executed belong in Future Plans; superseded plans belong in Archive.
- Update this register in the same change that finishes or supersedes a stage.

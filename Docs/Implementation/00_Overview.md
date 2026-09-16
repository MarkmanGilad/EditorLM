# EditorLM Implementation Stages

Document-development [plan 15](../Document_plan/implementation/15_Draft_Readiness_Gate.md) is implemented and deployed in catalog 62 at `7e2c399` (2026-09-14): request-level source readiness, outline scope, deferred actions and review completion checks through existing tools. All 123 service tests and TypeScript compilation passed. CI, public health and unauthenticated rejection passed; authenticated read-back and real Codex/Claude behavioral acceptance remain open. No client build.

This folder holds the delivered implementation stages and the pointer to the Accounts and Billing track. Each stage is a separate document so it can be reviewed, approved, implemented and verified independently. This document is the authoritative completion register; it replaced the former Stage 15 ledger, which is archived.

Latest packaged and locally verified Windows release candidate: **2.2.10**, with Office 0.86.5 and verified existing RTF 3.3.5. See [Release 2.2.10](../Operations/Release_2.2.10.md). The full automated gate passed (604 passed, four optional skips), including packaged Office browser verification. Installation and VS Code tab-restoration acceptance remain pending; no service deployment or remote publication accompanied this build. [Release Readiness](../Operations/Release_Readiness.md) holds the remaining gates.

Document-development [stage 09](../Document_plan/implementation/09_Workflow_Approval_Boundaries.md) now has local workflow/skill approval boundaries and loading tests. Behavioral acceptance and service deployment remain open; client 2.1.9 packages the corresponding project-map clarification; hosted guidance remains undeployed.

Release **2.1.11** implements [document-development stage 10](../Document_plan/implementation/10_Summary_Waiver_Policy.md), including all implementation-review fixes and catalog 54. Full release verification: 578 Node tests passed, 4 optional skips, zero failures, including 111 Python service tests. Earlier DPAPI/httpx environment blockers are resolved with the correct test environment. VSIX, Windows EXE and macOS ZIP were packaged and verified; installed behavioral acceptance, including stage 9, remains open.


Approved source-workflow fixes released as [2.2.4](../Operations/Release_2.2.4.md) on 2026-09-10 (server deployed; installers verified; user installation pending): parent-title regulation search and technical reference validation from medical progress metadata. TypeScript compilation, 15 reference tests and 7 schedule-store tests passed; 5 API tests skipped. See [medical organization development record](../Document_plan/implementation/05_Medical_Organization.md) and [Osmo8 feasibility evidence](../Document_plan/implementation/13_Codex_Feasibility_Report.md).

## How this folder is organized

- **Stage numbers are permanent identifiers.** A stage keeps its number wherever the file lives, because roughly 370 references across the documentation name stages by number.
- **This folder contains delivered work only**, plus Stage 22's pointer to the Accounts and Billing track and Stage 23's retained (deferred) scope. Planned, deferred, superseded and operational documents live elsewhere, and every gap in the numbering is listed below.
- New implementation work that is not part of the Accounts and Billing track takes the next free stage number here (25 is next).

### Where the missing numbers went

| Stage | Now at | Why |
| --- | --- | --- |
| 1A — Project File Visibility Toggle | [Archive](../Archive/01A_Project_File_Visibility_Toggle.md) | Delivered, then superseded: Stage 21 removed the selector; managed paths are hidden in Explorer. |
| 11 — Directed Document Retrieval | [Future Plans](../Future_Plans/11_Directed_Document_Retrieval_for_Evidence_Gaps.md) | Never implemented and deliberately outside current scope. |
| 12 — Evaluation, Privacy, and Packaging | [Operations](../Operations/12_Evaluation_Privacy_and_Packaging.md) | A standing release-gate procedure, not a stage that completes. |
| 14 — Production Deployment and Operations | [Accounts and Billing](../Accounts_and_Billing/14_Production_Deployment_and_Operations.md) | Delivered within the account, billing and operations track. |
| 15 — Remaining Implementation and Release Work | [Archive](../Archive/15_Remaining_Implementation_and_Release_Work.md) | Split: its ledger became this register, its evaluation list became [Release Readiness](../Operations/Release_Readiness.md). |
| 16 — Impairment Schedule Navigation | [Archive](../Archive/16_Impairment_Schedule_Navigation.md) | Delivered locally, then superseded by Stage 19's server lookup. |
| 17 — Managed Skill Assets | [Archive](../Archive/17_Managed_Skill_Assets.md) | Delivered, then superseded by Stage 13's authenticated server delivery. |

## Core cross-stage specification

[Corpus Navigation and Knowledge Architecture](../Document_plan/Corpus_Navigation_and_Knowledge_Architecture.md) is the cross-stage specification for EditorLM's most important product advantage: helping the agent navigate a large corpus efficiently instead of reading every source. It defines the Level B–D knowledge hierarchy, source-to-artifact links and required reading order. Stages 5, 6, 8 and 10 implement this design; they may not introduce incompatible generated artifacts or a competing navigation route.

## Completion register

| Stage | Delivered | State | Still open |
| --- | --- | --- | --- |
| [1 — Project Setup](01_Project_Setup.md) | 0.2.9 | Delivered | None. |
| [2 — Project Subject](02_Project_Subject.md) | — | Delivered | None. |
| [3 — Add Sources](03_Add_Sources.md) | — | Delivered | None. |
| [4 — Source Registration and Status](04_Source_Discovery_and_Status.md) | — | Delivered | None. |
| [5 — Processing Readable Text Sources](05_Basic_Source_Processing.md) | — | Delivered | Behavioural validation is a release gate. |
| [6 — Format Processing and Source Locations](06_Format_Processing_and_Source_Locations.md) | — | Delivered | Complex-format validation is a release gate. |
| [7 — Account and Embedding Gateway](07_EditorLM_Account_and_Gateway.md) | — | Delivered (invite-only beta), superseded in production by the Accounts and Billing baseline | None; the current account/gateway contract is in the [Accounts and Billing policy](../Accounts_and_Billing/00_Accounts_Signup_and_Billing_Plan.md). |
| [8 — Embeddings and Semantic Retrieval](08_Embeddings_and_Semantic_Retrieval.md) | — | Delivered | Recall, performance and privacy evaluations are release gates. |
| [9 — Planning, Drafting, Verification, and Delivery](09_Planning_Drafting_Verification_and_Delivery.md) | — | Delivered | Exact-page-link and evidence-packet fidelity checks are release gates. |
| [10 — OCR and Agent-Reviewed Text](10_OCR_and_Agent_Reviewed_Text.md) | 0.2.8 / 1.1.2 | Delivered on Windows | macOS OCR is Stage 23. |
| [13 — Server Skills and Protected Hosted Assets](13_Server_Skills_and_Protected_Hosted_Assets.md) | 1.3.2 | Delivered and deployed | Paired local-versus-server parity, compaction/reload and disclosure-resistance evaluation are release gates. |
| [18 — Word HTML Finalization](18_Word_HTML_Finalization.md) | — | Delivered on Windows and in regular use | The macOS Word path is Stage 23. |
| [19 — Server Impairment Schedule and On-Demand Law Text](19_Server_Impairment_Schedule_and_On_Demand_Law_Text.md) | 1.3.1 | Delivered and deployed (dataset 1.0.0) | Installed authenticated parity, latency, migration, rollback and failure-mode evaluation are release gates. |
| [20 — Managed Local Operations through MCP](20_MCP_Managed_Local_Operations.md) | — | Delivered | Installed-VSIX acceptance evidence is a release gate. |
| [21 — Capability Packages and Agent Selection](21_Capability_Packages_and_Agent_Selection.md) | 2.0.x (capability packages 1.4.0) | Delivered and deployed: signed catalog published, capability schema in the production baseline, context-aware managed service Live, Windows client shipping since 2.0.0 | Installed-host evaluation and the native wizard review are release gates ([Release Readiness](../Operations/Release_Readiness.md) item 7). macOS deferred. |
| [22 — Accounts and Billing](22_Accounts_and_Billing.md) | 2.0.x | Delivered as the free Windows beta: fresh database baseline, account website, Edge gateway v13, signup and 2M grant enabled | Hosted authenticated acceptance and the open operational items are in [Accounts and Billing — Future Plans](../Accounts_and_Billing/Future_Plans.md). Payments are deferred. |
| [23 — macOS Feature Parity](23_macOS_Feature_Parity.md) | — | **Deferred by the owner; not release-blocking for Windows** | No Mac test machine. Native OCR and Word automation remain future work. |
| [24 — Local Project Token Usage](24_Local_Project_Token_Usage.md) | 2.0.19–2.0.22 | Delivered | Native installed-VS Code visual acceptance is a release gate. |

## Deployment status

- Managed skill and impairment-schedule service: `https://skills.editorlm.com`, catalog revision 58, dataset 1.0.0.
- Accounts database, account website (`https://app.editorlm.com`) and embedding Edge Function v13: deployed; signup and the 2,000,000-token grant enabled, checkout disabled.
- Details and receipts: [Accounts and Billing — Overview](../Accounts_and_Billing/01_Overview.md) and [Managed Service Deployment](../Operations/Managed_Service_Deployment.md).

## Stage rules

- Implement one approved stage at a time.
- Each stage needs a narrow scope, acceptance criteria, tests, documentation updates and human approval before the next stage starts.
- Reuse the agent host, VS Code and Git capabilities rather than duplicating them.
- Do not silently process sources, send provider requests or apply file changes outside the user-approval boundaries.
- A stage moves into this folder's register only when its implementation is delivered. Plans that are not being executed belong in Future Plans; superseded plans belong in Archive.
- Update this register in the same change that finishes or supersedes a stage. Record decisions in the [Implementation Log](ImplementationLog.md); open decisions belong in [Open Technical Decisions](../Future_Plans/Open_Technical_Decisions.md), not in a stage document.

## Local document-system update

- [Text and Locations](../Document_plan/implementation/02_Text_and_Locations.md): implemented locally, not released. Versioned focused reading/search, direct-text corrections and OCR user-completion provenance; After review corrections: consistent physical lines, preserved superseded corrections and no migration. TypeScript compilation, 178 focused tests and 9 skill-store tests passed.

- [Source Summaries](../Document_plan/implementation/03_Source_Summaries.md): implemented locally, not released. Combined initial summary with description, bounded references and source-specific paths; independent later contexts, progress/context guidance and unified readiness. TypeScript compilation, 187 focused tests and 9 skill-store tests passed. No migration or deployment.

- [Writing and Verification](../Document_plan/implementation/04_Writing_and_Verification.md): implemented locally, not released. Technical reference checker, shared Markdown parsing, NFC physical-path resolution, schema-4 physical page counts and separate delivery-input guards; concise shared writing guidance. TypeScript compilation, 207 focused tests and 9 skill-store tests passed; one optional installed-Word test skipped. Real macOS and agent-led rendered-delivery acceptance remain open. No migration or deployment.

- Writing/reference review fixes: indented-list citations remain active, path listings are cached within a read operation, source-name collisions are exposed during discovery, Word input matches the delivery contract, and summaries register their path before reference checks. Compilation, 192 focused tests and 9 skill-store tests passed; not released.

- [Medical Organization](../Document_plan/implementation/05_Medical_Organization.md): implemented locally, not released. Both corpus writers use Unicode code-point ordering and exact duplicate-path hints; medical skills define approved scope, resumable coverage, stable anchors and delivery handling. TypeScript compilation, 193 focused Node tests and 10 skill-store tests passed; all 96 project-workflow tests also passed after extending initialization/preservation coverage. Human medical-workflow acceptance remains after the evidence-packet work. No installer, service deployment or migration.

- Medical-organization review corrections: duplicate hints now accept valid observed hashes after conversion failure or before OCR unless a recorded processed-source hash conflicts. Failed text validation retains the observed hash; transient read/hash failures retain the last observed hash (corrected in the follow-up below). Repository workflow blocks were deduplicated and medical coverage rules aligned; corpus guidance documents duplicate hints and ASCII context IDs. Compilation, 196 focused Node tests and 10 skill-store tests passed. Catalog 34; no release. See [Medical Organization](../Document_plan/implementation/05_Medical_Organization.md).

- Medical-registration follow-up: transient stat/hash failures preserve the last observed source hash and completed navigation; successful registration restores complete status without a new summary report. AGENTS status guidance now matches the registry-based CLAUDE guidance. TypeScript compilation and all 58 focused registry, source-text and embedding tests passed; simulated sharing failure only, no deployment.

- PDF/OCR recovery correction: the post-hash unchanged-source shortcut now accepts a previously failed attempt, restores its status and preserves published canonical/OCR products. Synthetic PDF registration tests cover stat/hash failure, retained products/navigation/map links, and genuine byte changes. Compilation and all 59 focused registry, source-text and embedding tests passed; no deployment.

- [Visual Reading Aids](../Document_plan/implementation/06_Visual_Reading_Aids.md): implemented locally, not released. Version-aware PDF/image region rendering, OCR snapshots, absolute rotation, bounded leased cache and numbered navigation sheets; MCP and managed guidance updated. TypeScript compilation, 180 focused Node tests (including 22 renderer Python cases) and 10 skill-store tests passed. Synthetic page/crop/sheet visual checks passed; installed-MCP and macOS acceptance remain open. Broader server deployment tests could not load without httpx; no dependency installation or deployment.

- [Managed Skill Guidance Cleanup](../Document_plan/implementation/12_Managed_Skill_Guidance_Cleanup.md): catalog 58 is Live from commit `4e377a7c0a6e531f6a209489fd485d2019178e6a`. Removed agent-method guidance and tool-schema duplication while preserving approval, result, version, cost and progressive-review contracts; corrected the DOCX managed-validation instruction. All 120 service tests, TypeScript compilation, 114 focused Node tests, CI and public health passed. Authenticated read-back and behavioral acceptance in Codex and Claude Code remain open.

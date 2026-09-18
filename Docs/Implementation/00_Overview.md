# EditorLM Implementation Stages

Current client 2.2.48 is locally installed after isolated package verification and 694 passing regression tests (zero failures, one optional live-accounting skip). Reverse content-version compatibility is fixed; installed code rejects obsolete guidance and accepts matching bodies in controlled transport tests. Actual host conversations with catalog 112 remain unverified: the last public health check returned live catalog 68, and service publication is not authorized. Earlier versions/results below are historical.

Approved installation update: 2.2.47 and required Office viewer 0.86.5 installed and package bytes verified. Installed-code smoke passed. Live catalog is 68, while local guidance is 112; reverse managed-content compatibility was found incomplete and is reopened for implementation. Actual agent acceptance remains unproven. See the current Acceptance_Audit update before interpreting earlier local-closure entries.

Current authoritative local result: 2.2.47/112 passed the full regression outside the sandbox with optional Word/evidence rendering enabled — 689 passed, zero failed, one optional deployed-accounting test skipped; 137 service tests passed. Log: `.test-runtime/rearrange-host-regression.log`. Installed-host acceptance of the new client/catalog and release gates remain open; older restricted-run DPAPI failures below are historical.

Overall local acceptance is summarized in [Rearange tools acceptance audit](<../Rearange tools/Acceptance_Audit.md>). Final regression: 690 tests, 683 passed, three DPAPI failures, four skips; 137 service tests passed. Both optional evidence-packet render tests subsequently ran and passed. Word and deployed-accounting checks, installed-host acceptance and release gates remain unverified. No full-goal completion claim.

Group 13 PDF is now locally accepted, with its requirement/evidence matrix in `Docs/Rearange tools/13_PDF_Visual_Tools.md`. The full-run exceptions and 116 passing post-fix integration checks are recorded separately. Host acceptance and release gates remain open; the overall Rearange tools audit is next. Earlier progress entries below are historical.

Latest group-13 fix: accepted physical-page text alternatives now satisfy queue transcription only with current whole-scope text coverage and publication provenance. Active OCR review and independent appearance obligations remain open. Compilation and 28 focused checks passed, followed by all 116 PDF/OCR/source-workflow checks with no failures or skips. No group closure yet.

Current regression at 2.2.47/112: 689 tests, 682 passed, three existing DPAPI failures and four skipped; all 137 service tests passed (`.test-runtime/group13-pdf3-regression.log`). This is not an all-green run. Group-13 and overall requirement audits remain open.

Latest group-13 evidence: PDF coverage `pdf:3` retains uninterpreted content separately from page appearance. Client 2.2.47/catalog 112; compilation and 32 focused checks passed. Physical-page/crop/sheet rendering was inspected; the current fixture pipeline reached one embedding input with no provider calls. Requirement audit and release gates remain open; older increments below are historical.

Current PDF public integration: unified physical-page queue, original_pdf appearance submissions, completion gates and appearance retention during OCR publication are connected. Client 2.2.46/catalog 111; compile, 64 core checks and nine affected PDF reruns passed; 137 service tests passed in the preceding wider run. Legacy OCR compatibility was repaired without rewriting state. Group 13 remains open for rendered-fixture inspection, requirement audit and final acceptance; earlier internal-only notes below are historical.

Current PDF review increment: internal one-row-per-page obligation projection and atomic appearance publication implemented and tested. Unpublished/stale decisions are rejected; unrelated canonical results survive review replacement and coverage ranges are remapped or reopened. Compilation, 15 focused checks and eight affected PDF reruns passed. Public routing, OCR completion coordination and group-13 acceptance remain open; no new public capability/version beyond 2.2.45/110.

PDF regression update: full run 673/681 passed, four failures and four skips; 137 service tests passed. Fixed the one new failure, a real PDF page lacking `/Contents`; 76 affected checks then passed. The other three failures are known DPAPI failures. Full suite is not recorded as green; group 13 remains open for unified appearance queue/publication.

**Current group-13 increment:** installed PDF extraction now publishes physical-page inventory. PDF coverage adapter 2 separates OCR transcription approval from appearance coverage and preserves missing-page text/attachment gaps. Client 2.2.45/catalog 110; compilation and 31 focused checks passed, including six Python cases. Unified appearance queue/publication and full PDF acceptance remain open. Earlier increments below are historical.

**Current Rearange tools work:** group 13 PDF is in progress: read-only physical inventory and mixed PDF fixture, including repeated Forms and catalog attachment gaps. Five Python cases and 13 focused Node checks passed. Inventory is not yet installed; active extraction/review/publication and group acceptance remain open. Client 2.2.44/catalog 109 unchanged. Group 12 remains locally accepted; earlier entries below are historical.

**Current Rearange tools status:** group 12 XLSX passed local acceptance after aligning Calc/inventory Fallback selection and invalidating old derivative policy identities. Fresh inspected rendering and the complete source-to-embedding-input fixture passed without provider calls. Client 2.2.44/catalog 109: compilation, 20 focused Node tests, managed Python asset installation and 137 service tests passed. Latest full run before the final policy increment: 672/679 passed, three known DPAPI failures and four skips; affected paths rerun after the increment. No release/installed-host acceptance. Group 13 PDF is next; earlier progress entries are historical.

Group-12 acceptance progress: the inspected workbook completed visual decisions, independent original-cell checks, alternative text, coverage and summary, yielding one embedding input without provider calls. Unsupported grouped charts and uncertain anchors remain unresolved. Full rerun: 679 tests, 672 passed, three known DPAPI failures and four skips; the new LF asset failure was fixed. Group 12 remains open for Calc AlternateContent branch alignment and final audit; no release.

Current group-12 increment: legacy XLSX completion is invalid without the current inventory/processor binding, using source paths in readiness, corpus and embedding checks. Status reads remain read-only and direct re-extraction; XLS is unchanged. Coverage cannot renew an obsolete record. Review publication failures preserve the prior registry. Client 2.2.43/catalog 108; compilation, 84 regression tests, then 26 focused and 137 service tests passed. Full group acceptance remains open; no release.

Current group-12 increment: Calc derivative viewing and mapped chart/image publication are connected, with source/environment identities, durable evidence and stale-review checks. The real inspected chart pipeline passed without changing the original; three image occurrences remain pending. Client 2.2.42/catalog 107: compilation, 59 focused Node tests (including Python wrappers) and 137 service tests passed. Legacy XLSX handling and full group acceptance remain open; no release. Earlier entries are historical.

Group-12 Calc experiment: a private frozen-results workbook produced two inspected pages with chart 12/7 and deliberately stale stored result 0.875; source unchanged, hidden-sheet cell clipping recorded. Compilation, nine focused Node tests (including Python wrappers) and 11 Writer preparation tests passed; three Calc preparation tests also passed after extra formula-context rejection. This renderer is not yet connected to viewing/submission. Group 12 remains open.

Current group-12 increment: eligible plain XLSX images support occurrence-bound embedded-image mapping and canonical review publication. Charts and transformed/unsupported images remain unresolved; other coverage gaps are independent. Client 2.2.41/catalog 106, XLSX processor 2; compilation, 51 Node, 30 renderer and 137 service tests passed. Chart rendering, legacy records and full group acceptance remain open. Earlier increments below are historical.

Current group-12 increment: XLSX pending/unresolved queue and shared original-image viewing are connected. Viewing reports occurrence locations and explicitly leaves mapping unresolved; chart XML is not a rendered chart. Client 2.2.40/catalog 105: compilation, 28 Node, 30 renderer and 137 service tests passed. Resolved mapping, charts and legacy-record acceptance remain open; no release. Earlier entries are historical.

Group-12 active extraction increment: XLSX now publishes validated inventory, shared image assets, per-occurrence markers and pending visual readiness under schema 7. Coverage text alone cannot close a pending chart. Compilation and 20 focused checks passed after updating the old chart-completion expectation. Queue/view/submission integration and legacy-record handling remain open; no group acceptance or release.

Group-12 increment: an uninstalled XLSX occurrence inventory now preserves sheet/drawing/anchor identities and conservative chart dependencies. Four Python cases and eight focused Node tests passed with compilation. Product integration and group-12 acceptance remain open.

Group 12 started on 2026-09-18 with a controlled XLSX fixture and pre-schema occurrence/review contract. Compilation and three fixture/tabular Node tests passed. OOXML inventory and visual product integration are next; XLSX visual support is not yet implemented.

**Current Rearange tools status, 2026-09-18:** group 11 passed local DOCX acceptance with the explicitly bounded direct-image/Writer mapping routes and unresolved-content handling. Measured current-contract visual pipeline passed; full regression: 664 passed, 3 known DPAPI failures, 4 skipped, including 137 passing service tests. This is not a passed release gate or installed-host acceptance. Group 12 XLSX is next. Earlier group-11 progress paragraphs below are historical.

Group-11 status correction: read-only readiness now checks canonical evidence even before navigation completion; stale DOCX review evidence cannot be reported as canonically complete. Compilation and 89 focused tests passed; group 11 remains open.

Group-11 guidance follow-up: local catalog 104 / Resolve Unclear Sources 1.0.16 now covers page and visual gaps with aggregate readiness before embedding. All 137 service tests passed. Group 11 remains open; no release or deployment.

Document-development [plan 20 — source coverage](../Document_plan/implementation/20_Source_Coverage_and_Fallback.md) is implemented locally in client 2.2.11/catalog 72: shared coverage, opaque registration, alternative-result publication and the approved HTML correction in section 13 (html:4, bounded coverage inventories validated on the real statute, DOM preservation, per-object coverage and safe extractor retirement). Compilation and full regression passed: 618 tests, four optional skips, including 127 service tests and seven HTML Python checks; the real-statute and 600-paragraph acceptance cases passed. Packaging, deployment and Codex/Claude installed-host acceptance remain pending. The tool-consolidation follow-up is now [00 master requirements (former plan 21)](<../Rearange tools/00_Tool_Changes_Explained.md>), renamed from 21A; its consolidations and policy changes remain unimplemented.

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

Tool reorganization is planned in [13 tool-group documents](<../Rearange tools/README.md>). These are specifications only; no stage is completed by the act of writing the plan.

Tool reorganization group 03 is in progress: mode/identity repair passed local compilation, six new state tests and 13 selected OCR/vision workflow regressions. Queue consolidation and full group acceptance remain pending; no rollout. See [group 03](<../Rearange tools/03_Page_Review_Tools.md>).

Tool reorganization group 03 now passes local acceptance: unified pending/unresolved/all queue, mode-aware identity checks, client 2.2.12/catalog 73. Compilation, 171 focused Node regressions (26 rechecked after schema assertion), 25 skill-store and eight service-context tests passed without skips in their selected environments. Installed-host acceptance and release gates remain open; next is group 01.

Tool group 01 passed local acceptance: unified page/sheet rendering, client 2.2.13/catalog 74. Compilation, 44 Node tests (including 27 Python renderer cases) and 34 service tests passed without skips. Host/upgrade/release gates remain open. Next: group 02.

Tool group 02 passed local acceptance: unified estimate/quote modes with total/changed token semantics and no index/account access for estimates. Client 2.2.14/catalog 75. Compilation, 77 Node tests, 21 coverage/waiver rechecks and 35 service tests passed without skips; providers mocked. Host/upgrade/release gates remain open. Next: group 04.

Group 04 is in progress: shared read-only readiness projection and explicit locked refresh pass 73 regressions plus one no-write/equivalence test. Existing sourceComplete remains refreshing. Unified status/record API, guidance migration and group acceptance remain open.

Group 04 passed local acceptance: unified status/record detail with read-only default and explicit readiness refresh; OCR completion retains explicit refresh through the internal adapter. Client 2.2.15/catalog 76. Compilation, 207 Node regressions and 36 service tests passed without skips. Installed-host/upgrade/release gates remain open. Next: group 05.

Group 05 passed local code/guidance acceptance: shared valid-passages policy, seven affected skill bodies/references, guide and repository AGENTS aligned. No weakening of sourceText provenance or embedding gates. Client 2.2.15/catalog 77; compilation, 81 Node and 37 service tests passed. Live-host behavioral matrix and group 08 mixed-scope integration remain open. Next: group 06.

Group 06 is in progress: type/status queue adapters, paging and history pass compilation and 34 focused tests. Submission/batch/caller migration and full group acceptance remain pending.

Group 06 passed local acceptance for existing page/PPTX/notebook routes: unified type/status/history queue and page/visual submissions, atomic visual batches and retained OCR completion gate. Client 2.2.16/catalog 78; compilation, 163 Node tests and 38 service tests passed without skips. Installed-host/upgrade/release gates and new-format groups remain open. Next: group 07.

Group 07 is in progress: CSV Unicode/record fidelity and old-coverage rejection plus binary XLS coverage/publication/embedding-input acceptance passed locally (client 2.2.17/catalog 79). Compilation, 15 coverage tests, four tabular Python checks and 38 service tests passed. The existing RTF parser loses destinations and the available converter corrupts cp1255 Hebrew; the plan-required route decision is pending. Group 07 and subsequent groups remain open; no rollout.

Group 07 passed local acceptance after the user-approved RTF extractor repair: retained text destinations, logical/byte provenance, strict encoding and old-adapter rejection, plus CSV/XLS acceptance. Client 2.2.18/catalog 80. Compilation, 163 focused Node tests, 133 service tests and two final RTF publication rechecks passed without skips. Unsupported RTF domains still require explicit review; installed-host/release gates remain open. Next: group 08.

Group 08 passed local acceptance: per-source search eligibility, pre-limit and post-query provenance checks, structured exclusions and no-provider empty results. Strict search error propagation preserves ordinary embedding gates. Client 2.2.19/catalog 81; compilation, 125 Node tests and 134 service tests passed without skips. Group 05 mixed-scope integration passed; live-host/release gates remain open. Next: group 09.

Group 09 passed local checks: DOCX/HTML/PDF validation, bounded project-local cross-document links, available-generator guidance and hash-only legacy retirement. Client 2.2.24/catalog 87; 127 focused Node tests and 136 service tests passed, with one live-Word skip. Evidence/selection/opening regression added 10 passes and two optional renderer skips. Unsupported links remain unchecked; live Word/isolated HTML visual checks and shared host/release-package gates remain open.

Group 10 took the approved retain branch: a live alternative was not accepted in both hosts, so both opening tools remain. All 25 PDF navigation/Word opening/MCP regressions passed; no code/version change. Catalog stays 29 tools including optional medical, 28 core. Next: group 11 DOCX source inventory and Writer mapping gate.

Group 11 is in progress: a controlled DOCX fixture and real Writer experiment exposed omitted VML/header/footer text. Its occurrence inventory test passed and both derivative pages were inspected. Shared image hashes are ambiguous across repeated occurrences; product mapping remains unresolved. Inventory implementation and full mapping/review/coverage acceptance remain open.

Development docx_source.py inventory retains part/path/story identity, VML/header/footer and referenced-note text, chart/SmartArt stored labels, and visual dependency hashes. Nested alternate branches use the selected view; repeated chart labels retain occurrence-specific identities. Scoped logical paragraph/table/cell/visual locations now preserve empty paragraphs and nested physical cells. Nine Python tests and 17 Node inventory/coverage checks passed, with compilation. It is now installed and connected to approved extraction (2.2.25/catalog 88), with docxInventory in the map, attributed labels and cell locations. Coverage adapter docx:3 invalidates prior approvals while keeping all domains pending. 136 service tests passed; Node run 114/115 followed by successful DOCX/PPTX rerun after correcting only a test expectation. Inventory publication and coverage submission now require structural validation; readiness checks require matching source/canonical/map bindings in both runtimes (24 focused Node checks passed). Component completeness, mapping and visual review integration remain open.

DocumentRenderer now provides isolated Writer derivatives with source/PDF/font identity and unresolved mapping. Real LibreOffice 26.8.0.3 two-page fixture was rendered and visually inspected; exact provenance is recorded in group 11. Two process-contract tests cover isolation, stale output and external dependencies. DOCX viewing/review integration and general mapping acceptance remain open.

DOCX Writer page/sheet viewing is now connected to the existing tool with explicit derivative identity and unresolved mapping (2.2.26/catalog 89). Real page/sheet calls reused one derivative; sheet inspected. Compilation, 28 Python render tests, 23 MCP/inventory Node tests and 136 service tests passed. Component-to-derivative submissions and DOCX visual queue remain open.

DOCX/schema-6 candidates now enter the unified visual queue; completeness requires visualCoverage and unresolved submissions preserve inventory bindings (2.2.27/catalog 90). Compilation, 29 Node tests and 136 service tests passed. Reviewed/not-material decisions are temporarily blocked pending verified derivative-mapping submission; group 11 remains unfinished.

DOCX resolved visual submissions now require derivative identity, inspected pages and an occurrence-identification basis; immutable PDF/manifest snapshots survive cache eviction and their hashes are checked by queue/canonical readiness (2.2.28/catalog 91). 39 focused Node tests, added snapshot-corruption regression and 136 service tests passed. Real visual-to-embedding acceptance, paired mapping validation and remaining Plan 19 cases are still open.

Paired DOCX mapping validation is implemented and tested. A two-phase real Writer experiment, with actual page-image inspection, submitted five visual occurrences and reached embedding inputs after coverage/summary completion. Corrupted derivative snapshots blocked readiness; restoring bytes required explicit completion renewal. No provider called. Remaining Plan 19 cases and larger DOCX batch/failure acceptance keep group 11 open.

DOCX 40/50-item batches and injected map/source/snapshot failures now pass (27 combined Node tests). Final snapshot hashes are rechecked before registry publication; prior state survives rejection. Remaining component and renderer-fidelity cases keep group 11 open.

DOCX inventory now records every package member, explicit unknown-part/namespace gaps, orphan media exclusion and visual alt/geometry metadata. Ten Python inventory tests and 23 focused Node tests passed with compilation. Mandatory package-inventory contract/version enforcement and remaining renderer/component fidelity cases still keep group 11 open.

DOCX inventory/binding v2 and docx:4 coverage now mandate complete package-part records and cross-check referenced media hashes (2.2.29/catalog 92). Legacy inventory requires approved re-extraction. Compilation, 23 focused Node tests and 136 service tests passed. Media/marker publication and remaining component/renderer cases keep group 11 open; final end-to-end acceptance must use the finished contract.

DOCX embedded PNG/JPEG assets now publish with per-occurrence image markers; complex components retain visual markers. Raw asset viewing bypasses Writer and retains an explicit context limitation (2.2.30/catalog 93). Compilation, 27 combined Node tests and 136 service tests passed, with 11 Python inventory and 29 viewing tests included. Direct-image-only completion and remaining component/renderer cases keep group 11 open.

DOCX direct-image review is now available for eligible plain inline pictures, with explicit context judgment and retained image identity (2.2.31/catalog 94). A visually inspected hybrid fixture used three direct-image and two Writer decisions and reached embedding inputs; corruption blocked readiness. Compilation, 56 Node tests, a three-test late-mutation rerun and 136 service tests passed. Remaining Plan 19 component/story and renderer-fidelity cases keep group 11 open.

Writer now accepts passive Word hyperlinks by stripping external destinations only in the private input, recording copy provenance and retaining displayed text (2.2.32/catalog 95, Writer cache identity v2). A real two-page fixture was inspected; active references and unevaluated field instructions remain blocked. Compilation, 107 Node tests and 136 service tests passed. Group 11 remains open for field-result rendering and other Plan 19 component/story, revision and renderer-fidelity cases.

Writer field rendering now freezes stored simple/complex results, removes instructions and records original field locations; malformed or missing results remain blocked (2.2.33/catalog 96, Writer cache v3). Both pages of a real fixture were inspected, preserving cached PAGE=77 on derivative page 2 and nested/styled results. Six Writer tests, compilation, 28 Node tests and 136 service tests passed. Extraction alignment for nested instruction results and remaining story/revision/renderer acceptance keep group 11 open.

Nested field-instruction results now stay out of canonical DOCX body text and visual/note queues, while actual result locations are preserved. Field state spans paragraphs but is isolated at stories/text boxes; malformed boundaries stay explicit gaps. Fifteen Python fixtures, compilation and 24 Node tests passed. Remaining Word story/component, revision and renderer-fidelity acceptance keep group 11 open.

DOCX section inheritance now has distinct header/footer default/first/even contexts and explicit inactive variants; eligibility never claims physical page occurrence. Inventory/binding v3 and docx:5 reject legacy completeness (2.2.34/catalog 97). All four pages of a three-section portrait/landscape fixture were inspected. Compilation, 28 Node tests and 136 service tests passed. Remaining component/revision/renderer cases and final current-contract acceptance keep group 11 open.

Supported Word revisions/comments now render from a private current-content copy while preserving original field addresses; structural revision exceptions remain explicit failures (2.2.35/catalog 98, Writer cache v4). Both pages of the actual revision fixture were inspected. Seventeen inventory fixtures, eight Writer tests, compilation, 28 Node tests and 136 service tests passed. Remaining component census, ambiguity, renderer-environment invalidation and final current-contract acceptance keep group 11 open.

Writer cache v5 additionally fingerprints installation file metadata and detects same-version library/resource changes; source/PDF/font content hashes remain. Persisted Writer mappings now use a read-only isolated environment probe at submission/readiness, with pending queue projection after environment changes and a final publication recheck (2.2.36/catalog 99). Compilation, 30 focused Node tests and 136 service tests passed. The installed Python probe read 13,850 renderer files and 634 fonts. Component census, ambiguous mappings and final current-contract acceptance still keep group 11 open.

DOCX unknown Word components outside runs now remain explicit gaps while readable descendants survive; property roots require semantic/appearance review. Inventory/binding v4, docx:6 and processor revision 3 reject previous approvals (2.2.37/catalog 100). Eighteen Python inventory fixtures, focused Node checks and 136 service tests passed; remaining component/render fidelity, ambiguity and final current-contract acceptance keep group 11 open.

Current-contract DOCX end-to-end acceptance passed in `.test-runtime/group11-current-contract-acceptance`: five visual decisions reached one local embedding input, and corrupt evidence blocked readiness. Both pages and two original images were inspected. A separate real chart/workbook fixture rendered three inspected pages with Alpha 12/Beta 7 matching workbook cells; dependency mutation invalidates its candidate hash. Nineteen Python inventory tests and 26 focused Node tests passed. SmartArt/ambiguous multipage mapping and remaining gates keep group 11 open.

Multipage DOCX mapping acceptance inspected three actual pages: a single paragraph starts on page 1 while its floating image appears on page 2; a single table spans pages 2–3 with identical captions/images. Exact line spacing clips the repeated images, so layout-sensitive content remains unresolved. A new integration test preserves independent decisions and blocks readiness/embedding for ambiguous items. Compilation and four DOCX integration tests passed; SmartArt and the remaining group-11 audit remain open.

SmartArt/chart label extraction now selects only the supported AlternateContent fallback; inactive labels are excluded and missing fallback is an explicit gap. A failing regression drove the correction. Current inventory/binding v5, docx:7 and processor revision 4 reject older approvals (2.2.38/catalog 101). Twenty Python inventory fixtures, focused Node checks and 136 service tests passed. Actual SmartArt rendering, remaining requirement audit and final current-contract acceptance still keep group 11 open.

Writer private-copy preparation now selects the same single AlternateContent fallback as extraction, rejecting missing/ambiguous fallback. Cache/persisted mapping identity v6 rejects old policy (2.2.39/catalog 102). Both actual pages were inspected with only fallback text visible and original bytes preserved. Ten Writer tests, 15 focused Node checks and 136 service tests passed. Full SmartArt layout acceptance and the remaining group-11 audit remain open.

A controlled diagram fixture now covers five-part dependency identity and distinct data/cached-drawing labels. Its actual three-page Writer output omitted the diagram, so it remains unresolved; handcrafted fixture schema/Word interoperability is not independently established. This is negative acceptance, not a general SmartArt failure claim. Installed extraction/queue tests preserve the gap and reject completion; compilation and ten focused Node tests passed, including 21 inventory fixtures. Positive representative diagram/fallback acceptance and the group-11 audit remain open.

Stored diagram fallback acceptance now shows two labeled boxes and their connecting arrow on three inspected Writer pages; native SmartArt layout fidelity remains unclaimed. Compilation and ten focused Node tests passed, including 22 inventory fixtures. Both project-book catalogs match the 29 server tool names. A focused DOCX managed reference replaces accumulated format guidance (catalog 103/source-processing 1.0.72, minimum 2.2.39). Remaining group-11 audit and current-contract full regression stay open.

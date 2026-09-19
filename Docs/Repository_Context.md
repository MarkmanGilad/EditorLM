- **Approved automatic deployment:** [managed-service policy](Operations/Managed_Service_Deployment.md) now specifies native Render deployment from main after CI passes, with development branches merged through PRs. The independent CI controller and Blueprint Auto Sync remain off. Live setting saved and verified as After CI Checks Pass.

<!-- Current release entry supersedes historical pending-approval notes below. -->
- [Release 2.2.48](Operations/Release_2.2.48.md): owner approved publication/deployment and waived old-client rollout concerns. Branch build, verified VSIX and Windows EXE are ready; publication/deployment receipts pending. Automatic deployment remains disabled.

# EditorLM Repository Context

- **Plan 14 agent acceptance, 2026-09-19:** [Host acceptance evidence](<Rearange tools/14_Host_Acceptance_2026-09-19.md>) records real Codex and native Claude Code behavior over controlled local MCP: two writing requests with pending-review notices, mandatory OCR/image review, optional-vector deferral and retained Word evidence viewing. A Claude structured-content guidance defect was fixed and tested. Local version 2.3.1/catalog 130 prevents released 2.3.0 from receiving incompatible guidance. No installer, deployment, migration or Osmo 13 changes. Review fixes passed the exact staged-code regression: 770 passes, zero failures, four environment skips; 142 service tests passed on Python 3.12.10. Actual Codex review of five mandatory pages in a 111-page scanned PDF passed without appearance obligations on the remaining 106. Earlier open behavioral gates below are historical; installed-host/live-service release gates remain separate.
- **Plan 14 implementation review:** [Review findings and implementer response](<Rearange tools/14_Implementation_Review_2026-09-19.md>) preserves the original review and records accepted corrections, partial agreements, verification and scope boundaries.

- **Deployment preflight only:** acceptance audit now records the clean-main/protected-CI deployment requirement and the old-client rollout impact of catalog 112. The limited wording publisher is unsuitable for this mixed, already-versioned change set. No deployment, staging, commit, merge or push was performed; live publication approval remains pending.

- **Current installed client 2.2.48:** reverse managed-body compatibility is implemented and verified. Full host-session regression: 694 passed, zero failed, one optional deployed-accounting skip (695 total); 137 service tests passed. Verified VSIX installed under existing approval; installed-code PDF/MCP and obsolete-guide rejection/matching-guide acceptance passed in a controlled project. Live catalog remains last observed at 68 versus local 112, so actual agent acceptance awaits a matching authorized service deployment. No service publication occurred.

- **Reverse managed-content compatibility fix:** local client 2.2.48 adds known-body version floors to skill, workflow and tool-guide responses, preserving hash/expiry/origin and minimum-client checks. Old content is rejected with `managed_service_update_required`; newer compatible bodies are allowed. Compilation and ten focused tests passed; full regression and the approved local installation update are pending. Service catalog 112 bodies are unchanged, and live catalog 68 was not published over.

- **Approved local installation completed:** client 2.2.47 and Office viewer 0.86.5 are installed. The VSIX passed isolated loading and all 612 installed files matched; installed-code PDF/status/queue and both MCP host modes passed synthetic checks. Public service health still reports catalog 68, versus local 112. The overall audit reopened reverse compatibility: current clients check the server's minimum client version but do not yet reject obsolete managed-body versions. Fix and test this before claiming live-agent acceptance; no service publication was authorized or performed.

- **Installed-host acceptance prepared:** the [acceptance audit](<Rearange tools/Acceptance_Audit.md>) now contains a concrete nine-case Codex/Claude protocol and before/after artifact checks. Cached vsce 3.9.2 was found, so no packaging-tool download is currently needed. Read-only capability metadata and VSIX file-list checks ran; no VSIX was created or installed. Installation approval remains pending.

- **Final local regression, 2.2.47/112:** outside the sandbox, all 689 enabled tests passed (690 total, one optional deployed-accounting check skipped), including installed Word rendering, evidence rendering and DPAPI; all 137 service tests passed. See [acceptance audit](<Rearange tools/Acceptance_Audit.md>). Local implementation is ready for installed-host acceptance; packaging/installation and a matching catalog require the separate approved action specified in the plan. Earlier failure entries describe restricted-run history.

- **Windows acceptance clarification:** installed Word rendering and all 11 key-protection/setup tests passed outside the sandbox, without policy changes or installation. Sandbox Word COM failed with logon-session error `0x80070520`; prior DPAPI failures also did not recur outside it. Full regression with Word/evidence rendering enabled is being checked in `rearrange-host-regression.log`. Installed EditorLM is still 2.2.9, so this is not installed acceptance of client 2.2.47.

- **Rearrange tools acceptance audit:** [Acceptance_Audit.md](<Rearange tools/Acceptance_Audit.md>) maps all 35 tool requirements to the 13 locally accepted groups and identifies unverified installed-host, release, rollback and environment gates. Final regression: 690 tests, 683 passed, three DPAPI failures, four skips; 137 service tests passed. Overall completion remains unproven.

- **PDF local acceptance:** [group 13](<Rearange tools/13_PDF_Visual_Tools.md>) now records a requirement-by-requirement evidence matrix and local closure. Inventory, physical rendering, independent OCR/appearance review, retained publication, fallback text and coverage gates are covered. DPAPI exceptions and host/release acceptance remain open. Overall Rearange tools completion is not yet claimed; older entries below are historical.

- **PDF fallback review consistency:** group 13 now recognizes accepted page-located alternative text in its transcription projection, requiring current whole-scope text coverage and a publication receipt. Reopened coverage revokes that claim; active OCR remains mandatory. Compilation and 28 PDF/coverage checks passed; the integration rerun is recorded in the group plan. No package release.

- **Current regression:** `.test-runtime/group13-pdf3-regression.log` finished with 689 tests: 682 passed, three existing DPAPI failures, four skipped. All 137 managed-service tests passed. No environment-policy bypass, installation or release was performed. Full PDF and program requirement audits remain open.

- **Plan 14 current implementation:** Canonical text and explicitly scoped embedding are independent of unfinished review/summary; OCR publishes before review with mandatory reasons retained. PDF attachment scanning and retained DOCX/XLSX evidence viewing are implemented locally. Index schema 6 separates exact text/model vector receipts from guarded source-occurrence publication, reuses unchanged inputs after location/version changes and preserves a newer index against late responses. Local catalog 123 aligns text eligibility and the once-per-writing-request mandatory-review notice. The previous vector-cache baseline passed 715 tests (four skips); 42 focused embedding and 141 service checks passed. Registry schema 2 is now partially integrated across registration, Python/TypeScript publication, status and embedding, with stable identity/content revisions, four domains, preserved history and rejection of stale or unsupported-registry writes. The registry integration baseline passed 721 tests (four skips). Corrections, navigation, coverage and visual-review writes now require the complete identity/version/canonical-revision binding, including idempotent coverage receipts; 142 focused tests, eight registry integration tests and 141 service tests pass. OCR processor 8 also binds manifests, queues, correction decisions and snapshots to identity/content version; page submissions require the current canonical and queue revision under the registry lock. OCR artifacts are separated by identity/version/runtime while compatible page outputs remain reusable. The OCR binding baseline passed 725 tests, zero failures and four skips (plan14-ocr-binding-regression2.log), with 141 service checks passing. Explicit approval reports now retain exact scopes and immutable request IDs without inferring consent; record detail exposes maintenance scopes and bounded-scope mapping requirements. Combined-summary completion is independently version/hash-bound and survives pending mandatory review in both writers; read-only status detects changed summaries. These changes passed 73 focused checks, 141 service checks and the full regression: 728 passes, zero failures and four skips (plan14-summary-regression.log). `src/sources/sourceIdentity.ts` now reconciles settled source inventories: unique same-content moves/restores preserve identity, approvals, summary paths and canonical revision; ambiguous matches remain unregistered and visible, while excluded copies are ignored. New map/OCR metadata snapshots preserve old artifacts and review decisions. Watcher reconciliation uses a one-minute settling interval instead of event order. The initial identity regression passed 733 tests, zero failures and four skips (plan14-identity-regression2.log); 141 service tests passed. Explicit identity decisions now use the inquiry revision plus a quoted user decision through the existing record tool; stale choices are rejected and separate identities inherit no permissions. Changed content after a committed deletion also requires a choice. Relocation retains identity when canonical artifacts are missing, exposes a scoped recovery action and leaves valid text usable when only OCR review metadata is missing. CSV re-extraction recovery and missing-queue text usability have focused coverage. The current full regression passed 738 tests, zero failures and four skips (plan14-identity-recovery-regression.log), with 141 service checks passing; OCR processor 9 now preserves immutable metadata generations and the latest review decisions, hashes page artifacts, reconstructs only missing render/recognition outputs, retains same-source corrected transcriptions across runtime changes and retains confirmation only for matching raw text. Sixteen Python recovery tests cover queue/map/text/image/TSV loss, orientation, repeated runs and missing decision safeguards. The OCR recovery regression passed 738 tests, zero failures and four skips (plan14-ocr-recovery-regression2.log), plus 141 service tests. Irrecoverable decision or separate visual-evidence loss is reported without replacing known canonical text. Identity-bound PDF links and canonical-reference checking now resolve current paths without rewriting work documents, reject deleted/ambiguous targets and report stale versions. Path-only evidence links disclose their verification limit. Local catalog 124 and guide 1.0.69 document the contract; 42 focused checks and 141 service tests passed. The final regression passed 744 tests, zero failures and four skips (plan14-evidence-links-regression2.log); compilation and diff checks passed. Index schema 7 now persists source identity/version/revision with stable occurrence IDs and fingerprints across renames. Registration refreshes publish current paths under the registry lock; read-only projection handles interrupted path publication without rewriting index metadata during status/search. Copies remain distinct and stale versions are excluded; status does not create an absent index. Local catalog 125/guide 1.0.70/embedding 1.0.11 document this. The final index-identity regression passed 747 tests, zero failures and four skips (plan14-index-identity-regression.log); 141 service tests, compilation and diff checks passed. Domain/maintenance transitions, all-format images and integrated host acceptance remain open. Application only; no Osmo 13 changes, migrations or release. See [plan 14](<Rearange tools/14_Corrections_Implementation_Plan.md>).
- **Plan 14 linked images:** `src/shared/markdownImages.ts` inventories original Markdown image occurrences without loading resources; `src/sources/linkedImageReview.ts` exposes them and HTML DOM images through the existing review queue. Coverage publication retains visual evidence and replaces revised occurrence readings. RTF v4 also exposes separately located pictures, including shape/fallback groups, through this coverage-review route. Current local evidence: 756 Node tests and 142 service tests passed; four Node tests skipped. Actual visual inspection/publication passed for DOCX (5 occurrences), XLSX (4), and Markdown/HTML/RTF (4). Retained Office views reproduced identical pixels without Office discovery or the old render cache; unavailable evidence downgrades only dependent occurrences. Catalog 128 is not deployed. Two-host agent behavioral acceptance remains open. Reproducible acceptance probes and local receipts are listed in Plan 14. The user authorized the implementation commit.

- **Latest PDF acceptance evidence:** [group 13](<Rearange tools/13_PDF_Visual_Tools.md>) now uses coverage `pdf:3`, preserving uninterpreted content independently of page appearance. Client 2.2.47/catalog 112; compilation and 32 focused checks passed. The physical-page/crop/sheet render fixture was inspected and the current source-to-embedding-input probe passed without provider calls. Full requirement audit and release gates remain open. Older progress entries below are historical.

- **Current PDF public integration:** [group 13](<Rearange tools/13_PDF_Visual_Tools.md>) connects one-row-per-page review, original-PDF appearance submission and same-source decision retention across OCR completion. PDF inventory-bound visual counts now gate completion; attachments/text remain independent. Legacy OCR pointer compatibility was preserved. Client 2.2.46/catalog 111; compilation and 64 core checks passed, then nine affected PDF checks passed after history/unresolved projection refinements. The earlier wider run passed 137 service tests. Rendered-fixture inspection, full requirement audit and group/release acceptance remain open; earlier increments below are historical.

- **Current PDF review implementation:** [group 13](<Rearange tools/13_PDF_Visual_Tools.md>) now has internal physical-page projection and an immutable appearance publisher. OCR transcription and appearance remain independent obligations in one page row. The loader rejects unpublished/stale decisions; publication retains unrelated text/results and remaps or invalidates affected coverage ranges. Compilation and 15 focused checks passed, then eight affected PDF checks passed after range handling. These components are not yet publicly routed; OCR completion integration, public contracts/guidance and end-to-end acceptance remain open. Versions remain 2.2.45/110; prior regression evidence below remains historical.

- **PDF regression evidence:** full extraction-increment run: 673/681 passed, four failures and four skips; 137 service tests passed. Three failures are known DPAPI failures. The fourth exposed a real blank PDF page without `/Contents`; extraction now preserves that page in inventory without invoking layout text parsing. All 76 affected extraction/reference/coverage/registry/OCR checks passed after the fix. Full-suite/release gates remain open; PDF appearance queue/publication is still next.

- **Current group-13 increment:** [PDF extraction](<Rearange tools/13_PDF_Visual_Tools.md>) installs `pdf_source.py` and publishes physical inventory alongside selectable text. `pdf:2` coverage leaves appearance pending after OCR transcription approval, keeps blank-extraction pages as text gaps and records catalog attachment declarations separately. Installed-extractor and embedding-rejection acceptance passed; 31 focused Node checks include six Python checks. Client 2.2.45/catalog 110; compilation passed. Unified PDF appearance queue/publication and group acceptance remain open. Earlier increments below are historical.

- **Current Rearange tools work:** [group 13 PDF](<Rearange tools/13_PDF_Visual_Tools.md>) is in progress. An uninstalled read-only inventory preserves physical pages and repeated image/Form occurrences, leaves whole-page appearance pending and records catalog attachments as separate gaps. Five Python cases and 13 focused Node checks (including that Python suite, OCR identity/mode and PDF navigation) passed. Active extraction, unified queue/publication, coverage, guidance and end-to-end acceptance remain open. Client/catalog remain 2.2.44/109. Earlier group-12 entries below are historical; group 12 remains locally accepted.

- **Current Rearange tools acceptance:** [group 12 XLSX](<Rearange tools/12_XLSX_Visual_Tools.md>) passed local acceptance with explicit fidelity limits. Calc and inventory now select identical Fallback branches; old Calc policy identities require renewed viewing. The current real workbook pipeline produced one embedding input with no provider call. Client 2.2.44/catalog 109; affected tests and 137 service tests passed. Full-suite known DPAPI failures/skips and host/release gates remain open. Group 13 PDF is next; earlier group-12 entries are historical.

- [Group 12 XLSX](<Rearange tools/12_XLSX_Visual_Tools.md>): controlled workbook passed the full visual/coverage/summary path to one local embedding input, with no provider call and unchanged source. Grouped charts remain unsupported and absolute anchors retain uncertainty. Full rerun: 672/679 passed, three known DPAPI failures and four skips; LF asset regression fixed. Group remains open for explicit Calc/OOXML AlternateContent branch alignment and final fidelity audit.

- [Group 12 XLSX](<Rearange tools/12_XLSX_Visual_Tools.md>): path-aware readiness now rejects legacy XLSX records without the current inventory and directs re-extraction, including corpus maps and embedding gates; XLS remains unchanged. Coverage resubmission cannot bypass migration. Injected review-write/source-change failures preserve the prior registry. Client 2.2.43/catalog 108; compilation, 84 regression tests, then 26 focused tests and 137 service tests passed. Full group acceptance remains open.

- [Group 12 XLSX](<Rearange tools/12_XLSX_Visual_Tools.md>): active Calc page/sheet viewing and occurrence-bound derivative submissions are integrated. A real inspected chart passed view → mapping → canonical text → durable snapshot, leaving three image occurrences pending. Client 2.2.42/catalog 107; compilation, 59 Node tests with Python wrappers and 137 service tests passed. Legacy records and full group acceptance remain open; earlier entries are historical.

- [Group 12 XLSX](<Rearange tools/12_XLSX_Visual_Tools.md>): controlled existing-Calc experiment rendered chart values 12/7, stored formula result 0.875 without recalculation, and hidden-sheet images from a private prepared copy. Source unchanged; clipped cell display is documented. Renderer preparation tests and Writer regressions passed. Calc viewing/mapping integration and full group acceptance remain open.

- [Group 12 XLSX](<Rearange tools/12_XLSX_Visual_Tools.md>): current local direct-image route supports eligible plain-image occurrence mapping and canonical publication. Shared-asset decisions remain independent; stale/corrupt evidence is rejected. Client 2.2.41/catalog 106; compilation, 51 Node, 30 renderer and 137 service tests passed. Chart rendering, legacy records and full acceptance remain open; earlier entries below are historical.

- [Group 12 XLSX](<Rearange tools/12_XLSX_Visual_Tools.md>): current local increment supports extraction, unified pending/unresolved queue and original shared-image viewing with occurrence locations. Resolved mapping, chart rendering and legacy-record readiness remain open. Client 2.2.40/catalog 105; compilation, 28 Node, 30 renderer and 137 service tests passed. Earlier progress entries below are historical.

- [Group 12 XLSX](<Rearange tools/12_XLSX_Visual_Tools.md>): active extraction now installs the inventory/contract modules and publishes schema-7 markers/assets with binding and pending visual gates. Queue/view/submission integration and legacy records remain unfinished; earlier entries below record development history.

- [Group 12 XLSX](<Rearange tools/12_XLSX_Visual_Tools.md>): started with a controlled workbook, independent OOXML checks and a pre-schema occurrence/location/review contract. Repeated image assets, a chart, cached formula, percent format, comment, hidden sheet and passive external link are present. Product integration remains pending.

- **Current Rearange tools acceptance (2026-09-18):** [group 11](<Rearange tools/11_DOCX_Visual_Tools.md>) passed local DOCX acceptance; current-contract measured pipeline and surrounding regressions are recorded there. Full-suite DPAPI failures/skips and installed-host/release gates remain open. Group 12 is next; earlier group-11 progress entries below are historical.

- [Format processing, DOCX](Implementation/06_Format_Processing_and_Source_Locations.md): updated to the local OOXML inventory and visual-review implementation. [Plan 19](Document_plan/implementation/19_DOCX_Visual_Coverage.md) remains the binding specification; its historical baseline is distinguished from ongoing group-11 acceptance.

- [Resolve Unclear Sources](../gateway/skill-service/skills/resolve-unclear-sources/SKILL.md): local catalog 115 routes unresolved pages and visual items through the unified queue and preserves original logical locations. Source completion remains separate from explicitly scoped use or embedding of current canonical text with review qualifications. Plan-14 integrated acceptance remains open; no deployment.

- [Plans 15–17 verification](Document_plan/implementation/16_17_Local_Implementation_Verification.md): coordinated catalog-68 route-neutral guidance published from 8aa5030; compatible client 2.2.9 candidate, static behavioral walkthrough and pending authenticated read-back/live-host acceptance. [Deployment receipt](Operations/Managed_Service_Deployment.md) records successful CI, exact-commit deployment and public checks.

- [Release 2.2.6](Operations/Release_2.2.6.md): actionable local processing errors, bounded registry replacement recovery, package verification and installed-project recovery checks.

- [15 — Draft Readiness Gate](Document_plan/implementation/15_Draft_Readiness_Gate.md): catalog 62 deployed at 7e2c399; core authenticated read-back passed in both host contexts; real host behavior remains unverified. Added planned PPTX integration with 16 and corrected the local-reference loading note; the local 2.2.7 candidate also blocks PPTX completion pending renderer fidelity acceptance. Deployment receipts are in Operations/Managed_Service_Deployment.md.
- [16 — PPTX Source Processing](Document_plan/implementation/16_PPTX_Source_Processing.md): joint implementation with 17: one visual contract, client and catalog; notebook extraction first, then PPTX/rendering and shared completion. Includes legacy readiness, file-only citations, installer-version acceptance and a conditional notebook release if Impress fails. Plan-15 follow-ups are implemented with 16; publish guidance-only interim protection after authenticated catalog-62 read-back, before the client. Shared guidance stays in visual-sources.md with explicit payload budgets.
- [17 — Jupyter/Colab Notebooks](Document_plan/implementation/17_Jupyter_Colab_Notebooks.md): joint round with 16; notebook reference within Source Processing, bounded decoded text outputs with visible truncation markers that do not block completion or embedding; no omission-approval mechanism, shared Draw experiment for SVG and file-only cell citations. Local notebooks and direct Colab do not wait for GitHub integration.
- [18 — GitHub Projects](Document_plan/implementation/18_GitHub_Projects.md): separate repository-reading/acquisition skill release after the narrow acquisition-provenance client extension in 16+17; explicit host-network acceptance, downstream readiness and no duplicate format processing.
- [Colab Notebook Agent Access](Future_Plans/Colab_Notebook_Agent_Access.md): retained experiment and script reference; product notebook integration is in plan 17.

- [PPTX source procedure](../gateway/skill-service/skills/source-processing/references/pptx-sources.md): catalog 68 replaces the catalog-63 interim blanket partial rule with managed visual processing and computed coverage. Requires the compatible 2.2.9 client; authenticated delivery and dedicated-project acceptance remain pending.

- [Release 2.2.3](Operations/Release_2.2.3.md): publish and register the installed medical regulations under sources; repair existing projects without overwriting sources.
- [Release 2.2.2](Operations/Release_2.2.2.md): full installers require Office Viewer 0.86.4; version-check regressions and release verification. Catalog 55 deployed at 3c720a0; public health/auth rejection verified, full authenticated smoke and behavioral acceptance open.

- [Release 2.2.1](Operations/Release_2.2.1.md): Office Viewer 0.86.4 parser-asset loading fix; reproduced worker HTTP failure, browser regression, packaging checks and installer hashes.

- [Release 2.2.0](Operations/Release_2.2.0.md): medical gap-review continuation fix, packaging verification and artifact hashes; catalog 55 subsequently deployed at 3c720a0, behavioral acceptance remains open.

- [Release 2.1.11](Operations/Release_2.1.11.md): summary policy and review fixes; verified VSIX, Windows EXE and macOS ZIP, full passing Node/Python release checks and artifact hashes. Historical deployment of catalog 54; superseded by catalog 55 at 3c720a0.

- [Release 2.1.10](Operations/Release_2.1.10.md): verified candidate with corrected installer order, one shared extension build, no medical-index migration, regression tests and SHA-256 hashes. No installation or hosted deployment.

- [Medical Evidence Integration — stage 08](Document_plan/implementation/08_Medical_Evidence_Integration.md): local integration and review fixes for PDF, Word and RTF; existing 2.1.8/2.1.9 packages are superseded as acceptance candidates and 2.1.10 is built and verified locally. Conflict-copy integration and the generated blank-navigation-page defect are fixed. User-run application acceptance and separately approved service deployment remain open.

- [Release 2.1.8](Operations/Release_2.1.8.md): restored active integration, protected packaging and blank-page regression fix; final automatic checks, artifact hashes and user acceptance checklist.

- [Release 2.1.6](Operations/Release_2.1.6.md): maintained Office viewer, schema-4 PDF navigation, integration lock fixes, local packages and verification; repository recovery/commit and deployment gates recorded separately.

- [Release 2.1.4](Operations/Release_2.1.4.md): visible medical evidence migration, readable references, RTF anchor navigation, metadata preservation and external-edit protection; local candidate, server deployment and live acceptance pending.

- [Release 2.1.3](Operations/Release_2.1.3.md): interrupted capability-setup rollback/retry recovery, targeted environment reruns, package verification, and remaining installed-host acceptance.

- Medical evidence visibility: the working index belongs in `work/MEDICAL_REFERENCES_BY_IMPAIRMENT.md`; managed guidance includes mandatory original PDF page links alongside line citations, with explicit limits on link verification, readable headings, selected-provision HTML links, and document/page labels with validated hidden source-line references (requires client 2.1.3; unreleased). Implemented locally, not yet published; see [Medical Organization](Document_plan/implementation/05_Medical_Organization.md).

- [Summary Waiver Policy](Document_plan/implementation/10_Summary_Waiver_Policy.md): packaged as 2.1.11 with catalog 54. Content-bound policies, signed managed identity, atomic completion, Node-only reconciliation, retired summaries, map parity and all five review fixes. Release checks: 578 Node passed, 4 optional skips, 111 Python passed; earlier environment blockers resolved. Server deployed at 36511c8; full authenticated smoke and installed behavioral acceptance remain open. New modules: `src/sources/summaryPolicy.ts`, `src/capabilities/managedSourceIdentities.ts`; coverage in `test/summaryWaiver.test.ts` and `test/regulationsProcessing.test.ts`.

- [Release 2.1.2](Operations/Release_2.1.2.md): resilient shared registry locks, dedicated busy errors, automatic helper refresh, and HTML viewer defaults.
- [Release 2.1.1](Operations/Release_2.1.1.md): correct metadata-only PDF readiness and actionable extraction/schedule errors from the Osmo 6 user test.

- [Release 2.1.0](Operations/Release_2.1.0.md): Windows development user-test candidate, signed capability packages, verification and remaining acceptance.

- [Managed skills consolidation audit](Document_plan/Skills_Consolidation_Audit.md): canonical rule destinations, per-file removed-sentence accounting and local validation for the 2026-09-08 skill wording update.

## Assistant sidebar restoration 2.0.28

- [Release 2.0.28](Operations/Release_2.0.28.md): restores the shared assistant sidebar and corrects the earlier Copilot visibility claim.

## Source-review release 2.0.24

- [Release 2.0.24](Operations/Release_2.0.24.md): focused OCR review recovery, handwriting guidance, verification and installer evidence.
- [Handwriting Transcription](../gateway/skill-service/skills/handwriting-transcription/SKILL.md): standalone English source-reading skill, included whole by Source Processing, Review and Resolve Unclear Sources; user completion documents remain in the general resolution workflow.

## Markdown editor release 2.0.25

- [Release 2.0.25](Operations/Release_2.0.25.md): maintained RTF editor distribution, default associations, installer integration and verification.
- [RTF Editor Pilot](Operations/RTF_Editor_Pilot.md): link recovery and Hebrew editor regression history.

## Copilot and assistant visibility release 2.0.26

- [Release 2.0.26](Operations/Release_2.0.26.md): existing-profile Copilot migration, assistant-management links and the audit of previously omitted changes.

## Markdown save controls 2.0.27

- [Release 2.0.27](Operations/Release_2.0.27.md): explicit Save button, Hebrew shortcut handling and VS Code dirty-state synchronization.

## Purpose

- [RTF Editor Pilot](Operations/RTF_Editor_Pilot.md): Hebrew WYSIWYG link fixes, separate PDF tabs, regression evidence, and pending installer integration.

This is the navigation index for EditorLM's documentation. Every Markdown document under `Docs/` is listed here with its role. Read the linked document before making a related decision, and update this index in the same change that adds, moves, renames, or retires a document.

Stage numbers are permanent identifiers: a stage keeps its number wherever its file lives, so a gap in `Docs/Implementation/` means the file moved, not that the stage vanished.

## How the folders are organized

| Folder | Holds | Rule |
| --- | --- | --- |
| `Docs/Product/` | The enduring product definition | Changes rarely; not a status record. |
| `Docs/Architecture/` | How the system is designed and built | Describes the system as it is, not a plan. |
| `Docs/Project_Book/` | Maintainer-oriented current-state product and technical book | Reconciles documentation with code; use its numbered contents for onboarding and maintenance. |
| `Docs/Project_Book_Hebrew/` | Complete Hebrew edition of the project book | Mirrors all eleven numbered chapters in RTL Markdown, with right-aligned tables and wider explanation columns. |
| `Docs/Implementation/` | Delivered stages, the pointer to the accounts track, the retained macOS scope, and the work log | Only delivered work lives here (Stage 23 is the retained deferred scope). |
| `Docs/Operations/` | Installing, deploying, and releasing | Standing procedures and gates, never "finished". |
| `Docs/Accounts_and_Billing/` | The deployed account, credit and hosted-operations layer | Current state only; its open items are in its own `Future_Plans.md`. |
| `Docs/Document_plan/` | Source-document system redesign: proposals and retained architecture references | File status remains explicit; relocation does not approve or implement a proposal. |
| `Docs/Document_plan/implementation/` | Redesign overview, stage index and seven implementation stages | Stages 1–4 are implemented locally, not released; stages 5–7 remain planned. See the per-stage validation and publication status. |
| `Docs/Future_Plans/` | Specified but not planned, and open decisions | Nothing here may be treated as committed work. |
| `Docs/Archive/` | Delivered-then-superseded plans, dated audits and logs | Read-only history. Never implement from a document in this folder. |

Every current-state document describes the system after all corrections to date; dated narrative, resolved review threads and superseded release notes live in `Docs/Archive/`. Work that is not done lives in `Docs/Document_plan/`, `Docs/Future_Plans/` or in `Docs/Accounts_and_Billing/Future_Plans.md`.

## Current position

Source version **2.1.10** (verified local Windows EXE/VSIX and macOS bundle; RTF 3.3.5 and Office 0.86.3. User application acceptance and managed-service deployment remain separate; see [Release 2.1.10](Operations/Release_2.1.10.md)). Stages 1–10, 13, 18–22 and 24 are delivered; Stage 23 (macOS) is deferred; Stage 11 is unplanned. The free Windows beta is live: e-mail self-signup with a 2,000,000-token grant per verified account, the account website at `app.editorlm.com`, the managed service at `skills.editorlm.com` and the embedding Edge Function are deployed. Remaining installed-host and hosted acceptance checks are release gates in [Release Readiness](Operations/Release_Readiness.md) and [Accounts and Billing — Future Plans](Accounts_and_Billing/Future_Plans.md). The dated work record is the [Implementation Log](Implementation/ImplementationLog.md).
| `Docs/Document_plan/Automatic_Parsing/` | Approved plan for automatic local registration, parsing, OCR readiness and embedding flow | Planning documents only until each numbered implementation stage is separately approved and delivered. |

Project layout in a user project: `sources/`, `work/`, a visible root-level `user Skills/`, and hidden `.editorlm/`, `.agents/` and `.claude/` trees; `sources/excluded/`, `starter/`, `examples/` and `templates/` are optional reserved subtrees outside the corpus. The Getting Started guide opens after setup and from the panel's Help icon. See [Project Lifecycle](Product/Project_Lifecycle.md).

## Product

| Document | Purpose |
| --- | --- |
| [README](../README.md) | Short public-facing introduction packaged with the extension. |
| [EditorLM Project Summary](Product/EditorLM_Project_Summary.md) | The enduring product vision, core differentiation, workflow, and principles. |
| [MVP Scope](Product/MVP_Scope.md) | Target user, minimum outcome, and the boundaries of the first release. |
| [Project Lifecycle](Product/Project_Lifecycle.md) | Project states, setup, the agent-led workflow and the visible project layout. |
| [Glossary](Product/Glossary.md) | Shared vocabulary. Use these terms in documents, UI text, and managed skills. |
| [Planning Outline](Product/Planning_Outline.md) | The enduring product direction and the ordered planning decisions behind it. |

## Architecture

| Document | Purpose |
| --- | --- |
| [Project Map File Design](Architecture/Project_Context_File_Design.md) | The layout and contents of the generated project map and routers. |
| [Semantic Retrieval Design](Architecture/Semantic_Retrieval_Design.md) | Local embedding and retrieval, and the boundary between EditorLM and the agent. |
| [Architecture](Architecture/Architecture.md) | The system's components and the boundary between EditorLM, the agent host, VS Code and the hosted services. |
| [Codebase Architecture Guide](Architecture/Codebase_Architecture_Guide.md) | Developer guide to activation, project shell, capability packages and hosts, gateways, modules, build and release; includes locally implemented registry/corpus writers, generation and readiness, with their unreleased status explicit. |

## Project book

| Document | Purpose |
| --- | --- |
| [Project Book Contents](Project_Book/00_README.md) | Entry point, source-of-truth policy, scope, and complete chapter navigation. |
| [1 — Product Overview](Project_Book/01_Product_Overview.md) | Non-technical product idea, NotebookLM distinction, local-first boundary, agent accounts, and embedding-cost model. |
| [2 — User Workflow](Project_Book/02_User_Workflow.md) | Non-technical end-to-end workflow from installation and source registration through delivery. |
| [3 — Technical Architecture and Repository Structure](Project_Book/03_Technical_Architecture_and_Repository.md) | Runtime topology, repository/project layouts, data contracts, capabilities, locking, and invariants. |
| [4 — Managed Skills and Agent Hosts](Project_Book/04_Managed_Skills_and_Agent_Hosts.md) | Codex/Claude integration, managed guidance delivery, every current skill, user skills, and implementation files. |
| [5 — VS Code Extension](Project_Book/05_VS_Code_Extension.md) | Extension lifecycle, UI, setup, source/embedding/account behavior, and complete TypeScript source map. |
| [6 — MCP and Local Tools](Project_Book/06_MCP_and_Local_Tools.md) | Bridge design, complete MCP catalog, managed Python tools, processing, delivery, safety, and maintenance. |
| [7 — Hosted Services, Authentication, and Data](Project_Book/07_Hosted_Services_Auth_and_Data.md) | Account service, Supabase/Auth/database, embedding Edge Function, managed service, deployment, and file maps. |
| [8 — Testing, Build, Installation, and Operations](Project_Book/08_Testing_Build_Installation_and_Operations.md) | Test/CI architecture, installers, packaging, release safety, and complete script/installer maps. |
| [9 — Future Planning and Known Gaps](Project_Book/09_Future_Planning_and_Known_Gaps.md) | Consolidated acceptance work, deferred features, evidence-driven decisions, and non-goals. |
| [10 — File Catalog](Project_Book/10_File_Catalog.md) | Repository-wide code, test, documentation, resource, generated-file, and hygiene inventory. |
| [11 — Current-State Verification](Project_Book/11_Current_State_Verification.md) | Requirement matrix, code/document reconciliation, file-coverage audit, build/test evidence, and resolved working-tree contract checks. |

## Hebrew project book

| Document | Purpose |
| --- | --- |
| [Hebrew Project Book Contents](Project_Book_Hebrew/00_README.md) | RTL entry point and complete navigation for the translated edition. |
| [1 — Product Overview (Hebrew)](Project_Book_Hebrew/01_סקירת_המוצר.md) | RTL Hebrew translation of the non-technical product overview. |
| [2 — User Workflow (Hebrew)](Project_Book_Hebrew/02_תהליך_העבודה_של_המשתמש.md) | RTL Hebrew translation of the end-to-end user workflow. |
| [3 — Technical Architecture and Repository Structure (Hebrew)](Project_Book_Hebrew/03_הארכיטקטורה_הטכנית_ומבנה_המאגר.md) | RTL Hebrew translation of the architecture, repository, and local-data chapter. |
| [4 — Managed Skills and Agent Hosts (Hebrew)](Project_Book_Hebrew/04_מיומנויות_מנוהלות_ומארחי_סוכנים.md) | RTL Hebrew translation of agent-host integration and managed Skills. |
| [5 — VS Code Extension (Hebrew)](Project_Book_Hebrew/05_הרחבת_VS_Code.md) | RTL Hebrew translation of the extension lifecycle and source-file map. |
| [6 — MCP and Local Tools (Hebrew)](Project_Book_Hebrew/06_MCP_וכלים_מקומיים.md) | RTL Hebrew translation of the MCP surface and managed local tools. |
| [7 — Hosted Services, Authentication, and Data (Hebrew)](Project_Book_Hebrew/07_שירותים_מתארחים_אימות_ונתונים.md) | RTL Hebrew translation of hosted-service, account, authentication, and database boundaries. |
| [8 — Testing, Build, Installation, and Operations (Hebrew)](Project_Book_Hebrew/08_בדיקות_בנייה_התקנה_ותפעול.md) | RTL Hebrew translation of testing, packaging, installation, release, and operations. |
| [9 — Future Planning and Known Gaps (Hebrew)](Project_Book_Hebrew/09_תכנון_עתידי_ופערים_ידועים.md) | RTL Hebrew translation of deferred work, acceptance gates, and evidence-driven decisions. |
| [10 — File Catalog (Hebrew)](Project_Book_Hebrew/10_קטלוג_הקבצים.md) | RTL Hebrew translation of the repository-wide file and ownership catalog. |
| [11 — Current-State Verification (Hebrew)](Project_Book_Hebrew/11_אימות_המצב_הנוכחי.md) | RTL Hebrew translation of the verification, reconciliation, and coverage record. |

## Implementation

[Implementation Stages and Completion Register](Implementation/00_Overview.md) is the authoritative status record.

| Stage | State |
| --- | --- |
| [1 — Project Setup](Implementation/01_Project_Setup.md) | Delivered. |
| [2 — Project Subject](Implementation/02_Project_Subject.md) | Delivered. |
| [3 — Add Sources](Implementation/03_Add_Sources.md) | Delivered. |
| [4 — Source Registration and Status](Implementation/04_Source_Discovery_and_Status.md) | Delivered registration baseline; updated for the local registry/corpus implementation, navigation fields, fingerprints, rotating backup and automatic map refresh. The update is not yet released. |
| [5 — Processing Readable Text Sources](Implementation/05_Basic_Source_Processing.md) | Delivered. |
| [6 — Format Processing and Source Locations](Implementation/06_Format_Processing_and_Source_Locations.md) | Delivered. |
| [7 — Account and Embedding Gateway](Implementation/07_EditorLM_Account_and_Gateway.md) | Delivered for the original invite-only beta; superseded in production by the Accounts and Billing baseline. |
| [8 — Embeddings and Semantic Retrieval](Implementation/08_Embeddings_and_Semantic_Retrieval.md) | Delivered. |
| [9 — Planning, Drafting, Verification, and Delivery](Implementation/09_Planning_Drafting_Verification_and_Delivery.md) | Delivered. |
| [10 — OCR and Agent-Reviewed Text](Implementation/10_OCR_and_Agent_Reviewed_Text.md) | Delivered on Windows. |
| [13 — Server Skills and Protected Hosted Assets](Implementation/13_Server_Skills_and_Protected_Hosted_Assets.md) | Delivered and deployed. |
| [18 — Word HTML Finalization](Implementation/18_Word_HTML_Finalization.md) | Delivered on Windows. |
| [19 — Server Impairment Schedule and On-Demand Law Text](Implementation/19_Server_Impairment_Schedule_and_On_Demand_Law_Text.md) | Delivered and deployed. |
| [20 — Managed Local Operations through MCP](Implementation/20_MCP_Managed_Local_Operations.md) | Delivered. |
| [21 — Capability Packages and Agent Selection](Implementation/21_Capability_Packages_and_Agent_Selection.md) | Delivered and deployed in the 2.0.x client; installed-host evaluation is a release gate. |
| [22 — Accounts and Billing](Implementation/22_Accounts_and_Billing.md) | Delivered as the free Windows beta; pointer to the accounts track. |
| [23 — macOS Feature Parity](Implementation/23_macOS_Feature_Parity.md) | Deferred by the owner; retained scope. |
| [24 — Local Project Token Usage](Implementation/24_Local_Project_Token_Usage.md) | Delivered (2.0.19–2.0.22). |
| [Implementation Log](Implementation/ImplementationLog.md) | Dated record of implemented work, decisions, verification results and releases. |

## Operations

| Document | Purpose |
| --- | --- |
| [Release 2.1.9](Operations/Release_2.1.9.md) | Historical approval-boundary release and hashes; superseded as an acceptance candidate because its packages predate the review fixes and removal of migration. Superseded by the verified local 2.1.10 candidate. |
| [Release Readiness](Operations/Release_Readiness.md) | Current release artifacts, standing evaluations and pending document-workflow runtime, publication and packaging checks. |
| [Stage 12 — Evaluation, Privacy, and Packaging](Operations/12_Evaluation_Privacy_and_Packaging.md) | The detailed evaluation procedures behind the release gate. |
| [Windows Installer](Operations/Windows_Installer.md) | The canonical Windows installer: product flow, prerequisites, safety, packaging, uninstall, the clean-machine Sandbox harness, signing key and publication tooling. |
| [Windows Beta Handoff](Operations/Windows_Beta_Handoff.md) | Tester notes to send with the installer: scope, sign-in steps, privacy, support. |
| [macOS Installer](Operations/macOS_Installer.md) | The deferred, unverified macOS bundle and what Stage 23 must do before a Mac release. |
| [Managed Service Deployment](Operations/Managed_Service_Deployment.md) | Catalog 60 deployed Live from release 2.2.5 commit `68cafb3e022e76fbfb578baeb3164c1c72c33d5e` after CI and client packaging passed; public health and unauthenticated 401 verified. Authenticated smoke remains pending. Manual deployment, wording publisher, rollback and disabled controller procedures are retained. |

## Accounts and Billing

The deployed account, credit and hosted-operations layer of the free beta.

| Document | Purpose |
| --- | --- |
| [Overview](Accounts_and_Billing/01_Overview.md) | What the beta is, what is deployed where, and the standing rules. Start here. |
| [Accounts, Signup and Billing Policy](Accounts_and_Billing/00_Accounts_Signup_and_Billing_Plan.md) | The policy and contracts in force: grants, credit accounting, authentication, administration, retention, privacy. |
| [Free Signup and Credit Management](Accounts_and_Billing/02_Free_Signup_and_Credits.md) | How signup, the ledger, embedding accounting, the account website, administration and closure work. |
| [Verification Record](Accounts_and_Billing/04_Execution_Evidence.md) | Test suites, CI, and the verified hosted state and receipts. |
| [Manual Retention](Accounts_and_Billing/05_Manual_Retention.md) | Operator procedure for legal holds, purge and cleanup; current backup position. |
| [Beta Operating Controls](Accounts_and_Billing/06_Beta_Operations.md) | Operator runbook: configuration state, first administrator, pause/resume, alerts, e-mail, hosting, credential helpers, owner test reset. |
| [Accounts Database Baseline](Accounts_and_Billing/07_Fresh_Database_Deployment.md) | The installed consolidated baseline, its assembly tooling, receipts and the Supabase Auth configuration. |
| [Stage 14 — Production Deployment and Operations](Accounts_and_Billing/14_Production_Deployment_and_Operations.md) | What is deployed where, the outage message, and the deployment rules. |
| [Future Plans](Accounts_and_Billing/Future_Plans.md) | Remaining acceptance checks, open operational items, Track B payments and company accounts. |
| [Supabase deployment entry point](../gateway/supabase/README.md) | Baseline rollout, Edge key/alert inventory and isolated Accounts tests. |
| [Managed-service entry point](../gateway/skill-service/README.md) | Capability/runtime contracts and links to deployment evidence. |

## Document system planning

[Document planning index](Document_plan/README.md) groups the redesign proposals, existing architecture references and supporting implementation documents. The [implementation index](Document_plan/implementation/README.md) tracks the overview and the fourteen stages listed below. Moving these documents does not change their implementation or approval status.

| Document | Purpose |
| --- | --- |
| [Corpus Navigation and Knowledge Architecture](Document_plan/Corpus_Navigation_and_Knowledge_Architecture.md) | The cross-stage specification for corpus navigation: the knowledge hierarchy, source-to-artifact links, and required reading order. |
| [Source Processing Design](Document_plan/Source_Processing_Design.md) | How approved sources are converted, summarized, and recorded. |
| [Source-Based Artifacts List](Document_plan/Source_Based_Artifacts_List.md) | Inventory of proposed source-dependent outputs for general writing and medical-committee work, excluding system setup assets. |
| [Corpus and Source Summaries Update](Document_plan/implementation/00_Corpus_and_Source_Summaries_Update.md) | Fourteen-section overview with skills and tools: project subject, source artifacts, user completion of unclear text, scoped evidence review, planning, writing, user-requested verification, delivery and additional medical organization by impairment. Optional documents group source-based research and evidence-page packets outside the regular workflow. Stages 1–6 are implemented locally; stage 6 retains installed-viewer acceptance and stage 7 remains planned. |
| [Trial Project Script Audit](Document_plan/Trial_Project_Script_Audit.md) | Read-only audit across eight trial projects: missing tools, overlap with existing capabilities, conflicting legacy guidance and proposed improvements to agent tool selection. |
| [Parallel Visual Review](Document_plan/Parallel_Visual_Review.md) | Historical performance proposal, superseded by stages 13–14; section files and section summaries are not part of current planning. |
| [Document implementation index](Document_plan/implementation/README.md) | Fourteen bounded development documents: stages 1–7 implemented locally with remaining acceptance gates; stage 8 locally complete; stages 9–10 implemented locally; stages 11–12 are deployed in catalog 58 with authenticated read-back and behavioral gates still open; stages 13–14 cover delegation and model routing. Dependencies, completion checks and automatic corpus refresh. Beta planning adds no general legacy migration requirement. |
| [Registry and Corpus](Document_plan/implementation/01_Registry_and_Corpus.md) | Implemented local per-source MCP tools, content fingerprints, generated corpus and registry-based readiness for new projects, without legacy migration; validation and release boundary. |
| [Text and Locations](Document_plan/implementation/02_Text_and_Locations.md) | Local implementation of bounded, versioned source reading and search, exact locations, derived direct-text correction and qualified user transcription publication; reviewed line consistency, retained superseded corrections, tests and release boundary. |
| [Source Summaries](Document_plan/implementation/03_Source_Summaries.md) | Implemented locally: combined and later-context summaries, strict source-specific paths, line-reference validation, progress and context guidance, independent staleness and unified readiness. Includes verification results and deferred medical/reference scope. No migration or deployment. |
| [Writing and Verification](Document_plan/implementation/04_Writing_and_Verification.md) | Implemented locally, not released: source/version-aware Markdown checker, registered-summary inference, NFC path identity, schema-4 page counts, explicit anchors and separate delivery Markdown guards. Acceptance limitations are recorded in the stage document. |
| [Medical Organization](Document_plan/implementation/05_Medical_Organization.md) | Implemented locally, not released: deterministic duplicate hints (including failed conversion with nonconflicting observed hashes), Unicode corpus ordering, approved medical scope and resumable skill-owned coverage. Review corrections preserve summaries across transient read failures, align repository status guidance and document ASCII context IDs. Technical tests pass; human acceptance remains after stage 7. |
| [Visual Reading Aids](Document_plan/implementation/06_Visual_Reading_Aids.md) | Implemented locally: on-demand PDF/image crops, absolute rotation, version-bound OCR viewing, leased bounded cache and numbered contact sheets. Focused tests and synthetic visual checks passed; installed-MCP/macOS acceptance and release remain open; unrelated server deployment tests lack httpx. |
| [Evidence Packets](Document_plan/implementation/07_Evidence_Packets.md) | Schema 4 document navigation, including separate rows sharing source pages without within-section copies; numeric links, repeated headers and intact rows; legacy schema 3 retained. Local verification and coordinated client/service release requirements. |
| [Workflow Approval Boundaries](Document_plan/implementation/09_Workflow_Approval_Boundaries.md) | Stage 9: medical processing includes the evidence index, while impairment-summary creation or updating requires a separate explicit request or approval. Recommends requested gap review before the summary; preserves direct writing requests and includes behavioral acceptance cases. Guidance and loading tests implemented locally; behavioral acceptance and deployment remain open. |
| [Parallel OCR suggestion](Document_plan/implementation/11_Parallel_OCR.md) | Deployed in catalog 58: background OCR may overlap for separate approved sources. The agent retains scheduling and native delegation judgment; EditorLM adds no cap, queue, job manager, client/tool change or delegation runtime. Local tests and public health passed; authenticated read-back remains open. |
| [Managed Skill Guidance Cleanup](Document_plan/implementation/12_Managed_Skill_Guidance_Cleanup.md) | Catalog 59 is Live from `6b348e93dde4a020f100f0b84d77c352f2d8608d`: Source Processing 1.0.39 and Medical Evidence Classification 1.1.21 clarify complete distinct evidence, event-level chronology, substantive index saves after summarized ranges and summary-to-index reconciliation, in short focused bullets. Existing scope/embedding/writing boundaries remain. All 120 service tests, skill validation, TypeScript and release CI pass; public health/401 verified. Authenticated read-back and five behavioral acceptance scenarios remain pending. |
| [Subagents in Source Processing](Document_plan/implementation/13_Subagents_and_Parallel_Processing.md) | Approved stage 13 plan and synthetic Codex feasibility scope: whole-document agents with explicit history-free creation, per-source medical classification, main-agent integration and progress markers. Initial host checks completed; managed-project checks remain blocked by the current bridge binding. No code or skill implementation. |
| [Codex Feasibility Report](Document_plan/implementation/13_Codex_Feasibility_Report.md) | Synthetic feasibility and installed 2.2.4 verification, followed by the authorized two-document benchmark. The historical comparison shows shorter elapsed processing but higher total model cost and incomplete provision matching. Log analysis identifies parent-mediated location mapping, coordination, revised canonical versions and inconsistent classification-completion decisions; proposed improvements remain unimplemented. No independent quality equivalence or technical write isolation is established. |
| [Osmo 9 Terra Comparison](Document_plan/Osmo9_Terra_Comparison.md) | Log-verified serial Terra timing and usage against Osmo 7/8; corrects the reported 16-minute runtime, identifies filtered reading and discarded continuation content, and records a six-page quality sample. Lower cost is not quality-equivalent savings; clinical details remain in local test sources. |
| [Osmo 10 Sol High Comparison](Document_plan/Osmo10_Sol_High_Comparison.md) | Audit of Sol high's initial run: timings, tokens, historical cost, reading and seven-page quality sample. Comparison of Astra/Osmo 7 and initial Sol/Osmo 10 impairment indices maps 30/16 topics and 240/38 bullets, identifies 13 omitted topics, lost chronology and qualifications, and differing candidate provisions. |
| [Osmo 7–12 Consolidated Comparison](Document_plan/Osmo7_10_Consolidated_Comparison.md) | Six-experiment timing, token, historical-price and quality report. Adds Osmo 12 Astra's initial-index/full-turn cutoffs, four-page quality sample, wider topic coverage but incomplete visit-level chronology, lost measurements and late substantive index writing. Retains Osmo 10 expansion and Osmo 11 Sol/Astra boundary; corrects prior OCR-savings claim to observed overlap without a controlled serial counterfactual. Links the detailed Osmo 12 report in that project's work folder. |
| [Astra Text-Only Trial](Document_plan/Astra_Text_Only_Trial.md) | Single fresh-context Astra medium run in Osmo 10: roughly 500 words of public regulations to a 97-word summary, 7.49 seconds, 19,711 input/222 output tokens, $0.090706 at historical baseline rates. Includes exact excerpt, output, context-overhead limits and receipts; no OCR, vision, tools, or managed source-processing workflow. |
| [Astra Long-Text Cache Trial](Document_plan/Astra_Long_Text_Cache_Trial.md) | Two-turn Astra medium test on 5,000 words of public regulations: summary then coverage self-review in the same session. Cache rose from 43.0% to 94.5%; historical costs $0.252556/$0.126858. Includes receipts, both outputs, no-cache arithmetic counterfactual, per-page normalization and limits on attribution, latency and quality. |
| [Osmo 7 Codex Timing and Cost Baseline](Document_plan/Osmo7_Codex_Timing_and_Cost_Baseline.md) | Dated baseline for stages 13–14 from the Codex logs of the Osmo 7 trial (111+185 pages, single agent): time, tokens and API-price cost per stage, processing breakdown, and repricing for GPT-5.6 Sol/Terra/Luna. Measurement only; no product change. |
| [Model Routing](Document_plan/implementation/14_Model_Routing.md) | Stage 14 proposal limited to delegated source-processing tasks: advisory model policy constrained by host availability, cache/fallback behavior and open decisions on settings, service scope and accounting. Not implemented. |
| [Medical Evidence Integration](Document_plan/implementation/08_Medical_Evidence_Integration.md) | Stage 8: review fixes verified locally, medical-index migration removed; 2.1.8/2.1.9 packages are unsuitable for current acceptance. 2.1.10 has been built and verified; hashes are in its release report. User application acceptance and service deployment remain separate. |
| [Evidence Packet Implementation Verification](Document_plan/Evidence_Packet_Implementation_Verification.md) | Local implementation acceptance and 2026-09-12 shared-page correction: schema/failure tests, real Windows Hebrew rendering, shared link targets, visual inspection, timing and remaining coordinated release gates. |
| [Evidence Packet Rendering Trial](Document_plan/Evidence_Packet_Rendering_Trial.md) | Dated local Windows feasibility results: URI/import-filter matrix, Hebrew A4 layout, repeated 11/113-page assembly, reopened GoTo/outline and printed-number checks, timings, selected defaults and remaining product acceptance limits. |

## Future Plans



Specified but not planned. Nothing here is committed work.

| Document | Purpose |
| --- | --- |
## Automatic Parsing plan

| Document | Purpose |
| --- | --- |
| [00 — Automatic Parsing Overview](Document_plan/Automatic_Parsing/00_Overview.md) | Approved high-level processing order: automatic registration, local parsing and OCR; usable unreviewed canonical text; user-approved completion and embedding; unchanged summary and medical workflows. |

| [Open Technical Decisions](Future_Plans/Open_Technical_Decisions.md) | Evaluation-driven and product decisions not settled by the delivered stages, including validation of upstream RTF fixes before returning to its official Marketplace package. |
| [Stage 11 — Directed Document Retrieval for Evidence Gaps](Future_Plans/11_Directed_Document_Retrieval_for_Evidence_Gaps.md) | Retrieving a specific named missing document from an approved site through the user's own authenticated browser session. |
- [EditorLM Update Management](Future_Plans/EditorLM_Update_Management.md): requested goal only; detailed planning is deferred until the current corrections finish.


| [Accounts — Operations at Scale](Future_Plans/Accounts_Operations_At_Scale.md) | Dashboard, digest, outbox, monitoring, repeat-grant prevention, administrator protections and retention automation, deferred while the beta is distributed to chosen users. |

## Archive

Delivered-then-superseded plans, dated audits and logs. Read-only history; never implement from these.

| Document | Superseded by |
| --- | --- |
| [Stage 1A — Project File Visibility Toggle](Archive/01A_Project_File_Visibility_Toggle.md) | Stage 21, which removed the selector. |
| [Stage 15 — Remaining Implementation and Release Work](Archive/15_Remaining_Implementation_and_Release_Work.md) | The completion register and Release Readiness. |
| [Stage 16 — Impairment Schedule Navigation](Archive/16_Impairment_Schedule_Navigation.md) | Stage 19's server lookup. |
| [Stage 17 — Managed Skill Assets](Archive/17_Managed_Skill_Assets.md) | Stage 13's authenticated server delivery. |
| [Managed Asset Relocation Plan](Archive/Managed_Asset_Relocation_Plan.md) | Stage 13. |
| [OCR Accuracy Upgrade Plan](Archive/OCR_Accuracy_Upgrade_Plan.md) | Implemented in 1.1.3; current behaviour is in Stage 10. |
| [Managed Skills and MCP Migration Audit, 2026-09-03](Archive/Managed_Skills_MCP_Migration_Audit_2026-09-03.md) | A dated audit; findings resolved. |
| [Code and Guidance Review](Archive/Code_and_Guidance_Review.md) | A dated review snapshot after 1.2.1. |
| [Stage 21 review history, 2026-09-04](Archive/21_Capability_Packages_review_history_2026-09-04.md) | Stage 21's current-state document. |
| [Stage 21 dry run and corrections, 2026-09-05](Archive/21_Capability_Packages_dry_run_and_corrections_2026-09-05.md) | Stage 21's current-state document and Release Readiness item 7. |
| [Accounts and Billing Execution Evidence, 2026-09-05/06](Archive/Accounts_and_Billing_Execution_Evidence_2026-09-05_06.md) | The Verification Record and Future Plans in the accounts track. |
| [Accounts Track B Payments Plan](Archive/Accounts_Track_B_Payments_Plan.md) | Accounts and Billing — Future Plans, section 4. |
| [Release History 2.0.x, 2026-09-05/06](Archive/Release_History_2.0.x_2026-09-05_06.md) | Release Readiness and Windows Installer. |
| [Release notes 2.0.0](Archive/Release_Notes_2.0.0.md), [2.0.1](Archive/Release_Notes_2.0.1.md) | Windows Beta Handoff. |

## Maintaining this index

- Adding a document means adding a row here in the same change.
- A current-state document describes the system as it is; do not add status notes, pending items or dated narrative to it. Put open work in the relevant Future Plans document and dated records in the Implementation Log or the Archive.
- A document that no longer describes something true belongs in `Docs/Archive/` with a banner naming its successor, not in place with a stale status line.

- [Shared working references and delivery](../gateway/skill-service/skills/draft/references/source-references.md): concise served contract for source/version citations, cross-file anchors, requested artifacts and separate delivery Markdown; included by writing, review, research, source-processing and medical skills. Coverage remains skill-owned.

- Historical remote records retained during the release merge: [summary-waiver proposal](Document_plan/Summary_Waiver_Policy.md), superseded by [stage 10](Document_plan/implementation/10_Summary_Waiver_Policy.md); [former integration location](Implementation/Medical_Evidence_Changes_Summary_2026-09-10.md), which redirects to [stage 08](Document_plan/implementation/08_Medical_Evidence_Integration.md). The duplicate unnumbered medical integration summary was removed; stage 08 is the maintained record.

- [Medical Evidence Integration](Document_plan/implementation/08_Medical_Evidence_Integration.md), section 11: user decision on 2026-09-10 removes medical-index migration because the app has not shipped. Map refresh only advertises the visible index path; migration code, warnings, compatibility tests and managed migration instructions were removed. Local catalog 52 changes are not deployed.

- [Release 2.2.4](Operations/Release_2.2.4.md): parent-title regulation search and partial medical-index reference validation; verification, packaging and deployment record.
- [Release 2.2.5](Operations/Release_2.2.5.md): shared-page evidence rows and section-specific links; verified packages, 585 passing release tests, green hosted CI and exact-commit Render deployment Live on catalog 60. Installation and authenticated smoke remain separate.

- [Local notebook/visual implementation verification](Document_plan/implementation/16_17_Local_Implementation_Verification.md): verified local VSIX client 2.2.9 and unpublished local catalog 67. Limited Impress theme repair, coverage-based completion, notebook unsupported-output gaps and atomic batch review. Records the actual real-deck pending gate; host acceptance and publication remain open.
- [Notebook source reference](../gateway/skill-service/skills/source-processing/references/notebook-sources.md): short Source Processing reference for stored notebook cells, bounded text outputs, registered assets and approved public Colab acquisition; local candidate, not published yet.
- [GitHub activation envelope](../resources/project-shell/skills/stubs/github-projects/SKILL.md): prebundled client asset, hidden until a signed core release declares it; authenticated body and activation remain in plan 18.

- [PPTX limited Impress rendering](Document_plan/implementation/16_PPTX_Source_Processing.md), sections 4 and 6–9: scoped Latin-theme repair on temporary copies and coverage-based completion; PowerPoint deferred. Grouped layout candidates, SmartArt text and bounded batch review are implemented locally; installed-host acceptance remains pending.

- [Release 2.2.9](Operations/Release_2.2.9.md): verified Windows EXE/VSIX packaging and local installation receipt; clean-install, authenticated service and two-host acceptance remain pending.

- [GitHub Projects managed skill](../gateway/skill-service/skills/github-projects/SKILL.md): concise public-repository inspection and pinned acquisition workflow; local catalog 69, awaiting coordinated signed-capability publication and live-host acceptance. [Plan 18](Document_plan/implementation/18_GitHub_Projects.md) records fixtures, verification and pending release steps.

- [Release 2.2.10](Operations/Release_2.2.10.md): Office Viewer 0.86.5 tab-restoration fix, packaged-asset verification and Windows build/acceptance record.

- [Plan 19 — DOCX Visual Coverage](Document_plan/implementation/19_DOCX_Visual_Coverage.md): proposed source-processing extension for explicit OOXML inventory, shape/textbox text, visual assets, Writer derivative mapping, shared review and truthful completion. Planning only; implementation, rendering feasibility and release remain pending.

- [Plan 20 — Source Coverage and Fallback](Document_plan/implementation/20_Source_Coverage_and_Fallback.md): local client 2.2.11/catalog 72 candidate. HTML :4 uses bounded presentation/resource summaries with map-only inventory detail, per-occurrence objects, uninterrupted prose and table rows. Real-statute coverage is valid with nine rows; old oversized reports direct re-extraction. Three historical extractor hashes retire safely; bytecode is excluded and rejected by package verification. Full regression: 618 passed, four optional skips, including seven HTML Python checks. DOCX/RTF retain :2 safety blocks; packaging/deployment/live-host acceptance remain pending.

- [Historical tool capability audit — former plan 21](Archive/21_Tool_Capability_Audit_2026-09-16.md): archived September 16 evidence, synthetic probes, reproduction environment and technical analysis; unique follow-up requirements incorporated into the tool-reorganization master document (00).
- [Tool reorganization — 00 master requirements](<Rearange tools/00_Tool_Changes_Explained.md>): follow-up requirements in the `Rearange tools/` folder, renamed from 21A with all 34 numbered sections and RTL layout preserved. Incorporates audit contracts, tests, rollout and evidence limits within the relevant sections; accounts for locally implemented coverage and the 35th tool. Review corrections specify mode-sensitive OCR/agent-vision resolution, explicit invalid-identity errors and visual-queue format expansion; section 35 precedes closing sections. The tool-group plan is now documented; implementation remains pending. Consolidations and policy changes remain unimplemented.

- [Tool reorganization implementation map](<Rearange tools/README.md>): 13 tool-based work groups with all dependent-tool, skill and test changes completed within each group; full 35-tool coverage, open decisions and common rollout gates. Planning only.
- [Release 2.3.0](Operations/Release_2.3.0.md): requested version milestone, packaging verification and manual VSIX upgrade instructions; branch commit/push is separate from release publication.

> Rearange tools status, 2026-09-18: groups 01–13, README and Acceptance_Audit now mark the Claude review as closed, preserve original comments and identify historical development states. Release 2.2.49/catalog 113 is published; remaining agent/clean-host acceptance and documented platform limitations stay open. See [current acceptance](<Rearange tools/Acceptance_Audit.md>) and [VSIX upgrade instructions](Operations/Release_2.2.49.md#manual-testing-upgrade-from-2248).

- [Tool group 01 — כלי הצגת מקור: תמונה ודף ניווט](<Rearange tools/01_Rendering_Tools.md>): end-to-end tool changes, dependent tools/skills, acceptance and completion checklist. Passed local acceptance; installed-host/release gates remain open.
- [Tool group 02 — כלי אומדן, הצעה וביצוע הטמעה](<Rearange tools/02_Embedding_Tools.md>): end-to-end tool changes, dependent tools/skills, acceptance and completion checklist. Passed local acceptance; installed-host/release gates remain open.
- [Tool group 03 — כלי תור עמודים, הגשה וסיום סקירה](<Rearange tools/03_Page_Review_Tools.md>): end-to-end tool changes, dependent tools/skills, acceptance and completion checklist. Passed local acceptance; installed-host/release gates remain open.
- [Tool group 04 — כלי מצב מקור ורשומה](<Rearange tools/04_Source_Status_Tools.md>): end-to-end tool changes, dependent tools/skills, acceptance and completion checklist. Passed local acceptance; installed-host/release gates remain open.
- [Tool group 05 — קריאת מקור, עדכון ואימות לצורך כתיבה](<Rearange tools/05_Evidence_Use_Tools.md>): end-to-end tool changes, dependent tools/skills, acceptance and completion checklist. Passed local acceptance; installed-host/release gates remain open.
- [Tool group 06 — איחוד סקירה חזותית בפורמטים הקיימים](<Rearange tools/06_Visual_Review_Tools.md>): end-to-end tool changes, dependent tools/skills, acceptance and completion checklist. Passed local acceptance for existing OCR/PPTX/notebook routes; new formats and host/release gates remain open.
- [Tool group 07 — כלי חילוץ, תיקון וכיסוי מקור](<Rearange tools/07_Extraction_and_Coverage_Tools.md>): end-to-end tool changes, dependent tools/skills, acceptance and completion checklist. Passed local CSV/RTF extraction and binary XLS coverage/publication/embedding-input acceptance (2.2.18/catalog 80). Includes reproducible RTF converter comparison and logical/byte provenance; unsupported content remains an explicit gap. Installed-host/release gates remain open.
- [Tool group 08 — כלי חיפוש וסינון תוצאות תקפות](<Rearange tools/08_Search_Tools.md>): end-to-end tool changes, dependent tools/skills, acceptance and completion checklist. Passed local eligibility/ranking and group-05 integration acceptance (2.2.19/catalog 81); structured exclusions, provenance rechecks and strict operational-error handling. Host/release gates remain open.
- [Tool group 09 — כלי מסירה וחבילת ראיות](<Rearange tools/09_Delivery_Tools.md>): local acceptance of DOCX/HTML/PDF validation, bounded cross-document links, available-generator guidance and hash-only legacy retirement (2.2.24/catalog 87). Unsupported reference cases and outstanding visual/host/package acceptance remain explicit; next is group 10's decision gate.
- [Tool group 10 — כלי פתיחת קובץ ועמוד מקור](<Rearange tools/10_Opening_Tools.md>): approved retain branch taken; no proven live two-host replacement, so both opening tools remain. All 25 navigation/opening/MCP regressions passed. Catalog stays 29/28 with/without optional medical; proceed to group 11.
- [Tool group 11 — כלי חילוץ, רינדור וסקירה של DOCX](<Rearange tools/11_DOCX_Visual_Tools.md>): in progress. Real Writer fixture inspected; inventory retains VML/header/footer text, referenced notes and occurrence-specific chart/SmartArt labels. Selected alternate branches govern image/dependency scans. Logical locations preserve empty paragraphs and nested physical cells. Nine Python inventory tests and 17 Node checks pass. The module is installed and connected to approved extraction in 2.2.25/catalog 88; docx:3 coverage retains pending gaps. Inventory validation and publication-hash bindings now gate coverage submission/readiness in both runtimes. DocumentRenderer now emits isolated Writer derivatives with source/PDF/font provenance; a real two-page fixture was inspected. DOCX page/sheet viewing now returns explicit Writer derivative identity (2.2.26/catalog 89); real shared-derivative viewing checked. DOCX/schema-6 candidates now enter the unified visual queue (2.2.27/catalog 90); unresolved notes work. Resolved mapping submissions now retain source/occurrence-bound derivative snapshots (2.2.28/catalog 91); synthetic atomicity/staleness checks pass. Paired mapping validators now pass; a real five-occurrence fixture reached embedding inputs after actual visual inspection and rejected a corrupted snapshot. 40/50-item DOCX batches and publication-failure injection now pass, including a final snapshot hash check. Package parts, orphan media, unknown namespaces and visual alt/geometry metadata are now inventoried. Inventory/binding v2 and docx:4 coverage now mandate package-part identity/hash checks (2.2.29/catalog 92). Embedded PNG/JPEG assets and occurrence markers now publish and can be viewed directly (2.2.30/catalog 93). Direct embedded-image review now binds plain inline occurrences to retained image evidence (2.2.31/catalog 94); three direct and two Writer decisions passed a visually inspected fixture through embedding inputs, including image-corruption rejection. Writer now neutralizes passive Word hyperlinks only in its private copy, preserving visible text; active links and unevaluated field instructions stay blocked (2.2.32/catalog 95). A real two-page link fixture was inspected, with 107 Node and 136 service tests passing. Writer now freezes stored simple/complex field results in the private copy (2.2.33/catalog 96, cache v3), with explicit cached-content limitations. A real two-page field fixture was inspected; six Writer tests, 28 Node tests and 136 service tests passed. Nested field-instruction results are now excluded from canonical text, with scope isolation and explicit gaps; 15 Python fixtures and 24 Node tests passed. Section-specific inherited header/footer variants now require inventory/binding v3 and docx:5 (2.2.34/catalog 97). A four-page, three-section portrait/landscape fixture was inspected; 28 Node and 136 service tests passed. Supported revisions/comments now use an explicit private current-content view with original field addresses (2.2.35/catalog 98, Writer cache v4); a real two-page fixture was inspected. Structural revision exceptions remain blocked. Seventeen inventory fixtures, eight Writer tests, 28 Node and 136 service tests passed. Writer cache v5 now includes a bounded installation-metadata fingerprint and rejects changes during conversion; nine focused Node tests passed. Persisted-review/readiness environment checks are still unfinished, as are remaining component/ambiguity and final current-contract acceptance.
  Current update: 2.2.36/catalog 99 validates persisted Writer mappings against a fresh read-only environment probe; stale decisions become pending in queue projections without file writes. Publication/readiness reject changed environments. Thirty focused Node tests and 136 service tests passed. Remaining component/ambiguity and final current-contract acceptance gates stay open.
  Latest extraction contract: unknown Word blocks (including empty objects) and property roots produce explicit review gaps; descendant text is preserved. Inventory/binding v4, docx:6 and processor revision 3 invalidate older approvals (2.2.37/catalog 100). Group 11 remains open for remaining fidelity/ambiguity and final acceptance.
  Current-contract acceptance now covers the full five-occurrence baseline through summary and local embedding input, plus corrupt-evidence rejection. A separately inspected real chart agrees with its embedded workbook; workbook mutation changes the candidate identity. SmartArt and ambiguous/multipage cases remain open. Evidence lives under `.test-runtime/group11-current-contract-acceptance` and `group11-chart-acceptance`; 19 Python inventory and 26 focused Node tests passed.
  Multipage mapping evidence: `.test-runtime/group11-mapping-acceptance` records three inspected pages, a floating image on the later page of its paragraph, a table spanning pages and clipped repeated images. A new contract test prevents a decision on one image from resolving its twin and keeps ambiguous items out of embedding. SmartArt and remaining group-11 acceptance are still open.
  Latest contract: SmartArt/chart stored labels select only supported fallback branches and report missing fallback gaps. Inventory/binding v5, docx:7, processor 4 (2.2.38/catalog 101); 20 Python inventory fixtures and coverage/service checks passed. Actual SmartArt render acceptance and the final current-contract audit remain open.
  Writer now enforces the same AlternateContent fallback as extraction in its private copy; missing/ambiguous fallback is blocked. Cache/mapping identity v6 (2.2.39/catalog 102); two inspected pages in `.test-runtime/group11-alternate-view-acceptance` confirm agreement. Full SmartArt layout acceptance and remaining group-11 audit stay open.
  Diagram negative acceptance: the controlled five-part fixture in `test/docx_smartart_fixture.py` preserves label/dependency identity, but `.test-runtime/group11-smartart-acceptance` shows no visible diagram. Its schema/Word interoperability is unverified; no positive fidelity claim is made. Integration retains unresolved status and blocks embedding. A positive representative case and final audit remain open.
  Positive stored-diagram fallback acceptance: three inspected pages in `.test-runtime/group11-diagram-fallback-acceptance` show two labeled boxes and their arrow; native SmartArt layout fidelity remains unclaimed. Both project-book catalogs now match all 29 current server names and describe current DOCX/delivery contracts. [DOCX source processing reference](../gateway/skill-service/skills/source-processing/references/docx-sources.md) consolidates inventory, viewing, mapping, freshness and completion guidance; Convertible sources routes here (catalog 103/source-processing 1.0.72). Remaining group-11 audit and final current-contract regression are open.
- [Tool group 12 — כלי חילוץ, רינדור וסקירה של XLSX](<Rearange tools/12_XLSX_Visual_Tools.md>): independent format extraction/rendering/review stage after group 06 closes; own acceptance and completion, planning only.
- [Tool group 13 — כלי חילוץ, רינדור וסקירה של PDF](<Rearange tools/13_PDF_Visual_Tools.md>): independent format extraction/rendering/review stage after group 06 closes; own acceptance and completion, planning only.

Tool-plan review corrections: baseline 2.2.11/catalog 71 and completed HTML integration; planned retirement of unused build_hebrew_docx.py; retained estimate scope rules; two confirmed semantic-search fixes; start with group 03 mode/identity repair. Product code remains unchanged by this review.

- [Valid portions of sources policy](../gateway/skill-service/workflow/WORKFLOW.md): group 05 separates current passage usability from whole-source completion and embedding. Composed writing/medical guidance and repository AGENTS follow the shared policy; local code/contract tests passed, live-host behavioral acceptance remains pending.

- `gateway/skill-service/skills/source-processing/references/xlsx-sources.md`: canonical XLSX processing, occurrence mapping and Calc limitations; automatically included in the served Source Processing body.
- `Docs/Operations/Release_2.2.49.md`: review-correction validation, Windows package hashes and local installation; GitHub publication pending.

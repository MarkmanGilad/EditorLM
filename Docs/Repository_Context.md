# EditorLM Repository Context

This is the navigation index for EditorLM's documentation. Update it in the same change that adds, moves, renames, or retires a document under `Docs/`.

## How `Docs/` is organized

| Folder | Holds | Rule |
| --- | --- | --- |
| `Docs/Project_Book/` | The complete current-state description of the application (English, 12 chapters). | The only living description of the product, architecture, tools, services, build and operations. When work finishes, describe the result here; never add status notes or dated narrative. |
| `Docs/Project_Book_Hebrew/` | The complete Hebrew edition of the project book. | Mirrors all 12 chapters; update it in the same change as the English chapter. |
| `Docs/Future_Plans/` | Unimplemented plans, deferred scope and open decisions. | Nothing here is committed work. When a plan is implemented, fold the result into the book and move the plan to `Docs/Archive/Future_Plans/`. |
| `Docs/Corrections/` | Open correction work: overview and bilingual Correction 11. | Completed plans, evidence and approved snapshots live in `Docs/Archive/Corrections/`; unresolved acceptance stays explicit in the overview. |
| `Docs/Installation/` | Partially implemented Windows installer repairs and the implemented Hyper-V pilot/helpers, with remaining native acceptance. | Separate delivered behavior from open work; verified results go to Project Book chapters 8 and 11. |
| `Docs/Archive/` | Every former planning, implementation, operations and release document, kept read-only by origin folder. | History only. Never implement from a document in this folder; the book supersedes it. |

The code is the final authority when a document and the code disagree.

Implementation evidence for the approved skill delivery/content replacement is tracked in [06 implementation verification](Archive/Corrections/06_Implementation_Verification.md). It records acceptance scope and limitations; it does not supersede either approved plan. The replacement production Markdown now lives in `gateway/skill-service/skills/` (14 cores), `gateway/skill-service/shared-references/` and the three single-consumer reference directories (eight references total after Correction 10). Retired Tool Guide, Research, standalone unclear/handwriting skills and source-format reference files are replaced according to the approved 06 catalog; the English/Hebrew book now describes the replacement contracts; client 2.5.1 is published and user-installed with original catalog 160/dataset 1.0.1 and signed capabilities 2.2.0. Authenticated installed-client core/reference and regulatory navigation/full/source checks passed, and the six-model comparison is complete with recorded quality failures. The native setup transaction still reports a pending host reload; UI completion is not claimed. The user additionally requested private Osmo quality comparison against early evidence documents; private material and transcripts remain outside Git.

## Project book

| Chapter | Purpose |
| --- | --- |
| [Contents and policy](Project_Book/00_README.md) | Entry point, how to use the book, source-of-truth policy, scope. |
| [1 — Product Overview](Project_Book/01_Product_Overview.md) | The idea, users, principles, local-first boundary, cost model, lifecycle, packaging, non-goals, what a project produces. |
| [2 — User Workflow](Project_Book/02_User_Workflow.md) | Installation, sign-in, project creation, automatic source intake, Project Subject, completion and Source Summary, embedding, Evidence Assessment, optional planning with explicit approval before plan creation, Document Review, Finalize, approved packet contents, medical classification/summary, acquisition and approvals. |
| [3 — Technical Architecture and Repository Structure](Project_Book/03_Technical_Architecture_and_Repository.md) | Runtime topology, boundaries, repository and user-project layouts, registry schema 2 and source identity, canonical text and locations, coverage, selected summaries, approval-bound publication, embedding index, capabilities, locking and recovery, invariants. |
| [4 — Managed Skills and Agent Hosts](Project_Book/04_Managed_Skills_and_Agent_Hosts.md) | Codex and Claude Code integration, exact core-only delivery, the 14 managed skills and eight explicit references, per-core version binding, user skills and release maintenance. The English and Hebrew chapters describe the implemented 06 contract; the joint release and authenticated installed-client technical checks are complete; quality limitations remain in the verification record. |
| [5 — VS Code Extension](Project_Book/05_VS_Code_Extension.md) | Activation, panel and UI, project assets, source registration and automatic extraction queue, capabilities, embedding client, account clients, usage display, complete source-file map. |
| [6 — MCP and Local Tools](Project_Book/06_MCP_and_Local_Tools.md) | Bridge and MCP server, 29 base tools plus the medical lookup, explicit references, retired names, the 25 managed Python tools, per-format processing, processing queue, OCR and visual review, delivery, safety. |
| [7 — Hosted Services, Authentication, and Data](Project_Book/07_Hosted_Services_Auth_and_Data.md) | Account website, accounts policy, Supabase Auth and database, embedding gateway, managed service, capability publication, operator runbook, retention, deployment rules and outage messages. |
| [8 — Testing, Build, Installation, and Operations](Project_Book/08_Testing_Build_Installation_and_Operations.md) | Build scripts, test layers, CI, Windows installer and Sandbox harness, tester notes, macOS bundle, managed-service deployment, release procedure and checklist, script and installer maps, maintainer runbook and automatic private installer-only GitHub uploads. |
| [9 — Future Planning and Known Gaps](Project_Book/09_Future_Planning_and_Known_Gaps.md) | Standing evaluations, open decisions, delegation and model policy, platform, payments and operations at scale, viewer dependencies, non-goals; links to `Docs/Future_Plans/`. |
| [10 — File Catalog](Project_Book/10_File_Catalog.md) | Every tracked file: source, tests, documentation, resources, generated material, hygiene items. |
| [11 — Verification and History](Project_Book/11_Current_State_Verification.md) | Verified snapshot, requirement matrix, code-to-book reconciliation, verification commands, delivered-stages register and release history. |
| [12 — Glossary](Project_Book/12_Glossary.md) | Product, source, agent and account vocabulary. |

## Hebrew project book

| Chapter | Purpose |
| --- | --- |
| [תוכן העניינים](Project_Book_Hebrew/00_README.md) | Entry point and navigation of the Hebrew edition. |
| [1 — סקירת המוצר](Project_Book_Hebrew/01_סקירת_המוצר.md) | Hebrew edition of chapter 1. |
| [2 — תהליך העבודה של המשתמש](Project_Book_Hebrew/02_תהליך_העבודה_של_המשתמש.md) | Hebrew edition of chapter 2. |
| [3 — הארכיטקטורה הטכנית ומבנה המאגר](Project_Book_Hebrew/03_הארכיטקטורה_הטכנית_ומבנה_המאגר.md) | Hebrew edition of chapter 3. |
| [4 — מיומנויות מנוהלות ומארחי סוכנים](Project_Book_Hebrew/04_מיומנויות_מנוהלות_ומארחי_סוכנים.md) | Hebrew edition of chapter 4. |
| [5 — הרחבת VS Code](Project_Book_Hebrew/05_הרחבת_VS_Code.md) | Hebrew edition of chapter 5. |
| [6 — MCP וכלים מקומיים](Project_Book_Hebrew/06_MCP_וכלים_מקומיים.md) | Hebrew edition of chapter 6. |
| [7 — שירותים מתארחים, אימות ונתונים](Project_Book_Hebrew/07_שירותים_מתארחים_אימות_ונתונים.md) | Hebrew edition of chapter 7. |
| [8 — בדיקות, בנייה, התקנה ותפעול](Project_Book_Hebrew/08_בדיקות_בנייה_התקנה_ותפעול.md) | Hebrew edition of chapter 8. |
| [9 — תכנון עתידי ופערים ידועים](Project_Book_Hebrew/09_תכנון_עתידי_ופערים_ידועים.md) | Hebrew edition of chapter 9. |
| [10 — קטלוג הקבצים](Project_Book_Hebrew/10_קטלוג_הקבצים.md) | Hebrew edition of chapter 10. |
| [11 — אימות והיסטוריה](Project_Book_Hebrew/11_אימות_המצב_הנוכחי.md) | Hebrew edition of chapter 11. |
| [12 — מילון מונחים](Project_Book_Hebrew/12_מילון_מונחים.md) | Hebrew edition of chapter 12. |

## Future plans

[Future plans index](Future_Plans/README.md) lists every document with its status. Nothing here is committed work.

| Document | Status |
| --- | --- |
| [Open Technical Decisions](Future_Plans/Open_Technical_Decisions.md) | Open decisions: broader retrieval evaluation beyond the delivered defaults, update management, user-level skill library, viewer upstream returns, OCR path length. |
| [macOS Feature Parity](Future_Plans/23_macOS_Feature_Parity.md) | Remaining macOS OCR/Word parity, signing and native acceptance; implemented core/provider preparation and publication is recorded in Project Book chapter 8. |
| [Accounts and Billing — Future Plans](Future_Plans/Accounts_and_Billing_Future_Plans.md) | Hosted evaluation checklist, operational items, Track B payments, company accounts. |
| [Single Active Computer per Account](Future_Plans/Single_Active_Computer_Per_Account.md) | Approved plan, not implemented. |
| [Accounts — Operations at Scale](Future_Plans/Accounts_Operations_At_Scale.md) | Deferred operational machinery and its triggers. |
| [Skills Improvement — Requires Review](Future_Plans/Skills_Improvement_Requires_Review.md) | Full skill/reference inventory, shortening and policy questions; verified corrections are separated into the approval document. |
| `Future_Plans/AI_Tools_Data_Security_Plan.docx` | External Word document. |

## Corrections

- [Active correction overview](Corrections/00_Repair_Overview.md): remaining development, quality limitations and native acceptance.
- [11 — Separate and bounded tool outputs](Corrections/11_Tool_Result_Aggregation_Plan.md), with [Hebrew copy](Corrections/11_Tool_Result_Aggregation_Plan_HE.md): unimplemented startup-output rule and bounded status/reference-check responses.
- [Archived correction index](Archive/Corrections/README.md): complete file catalog for delivered plans 01–08, 10 and 12, completed experiment/verification records, retired Tool Guide and byte-preserved approved skill snapshots. Regression tests reference the archived snapshots; production bodies remain in `gateway/skill-service/`.

## Installation

[Windows installer repair plan](Installation/00_Windows_Installer_Repair_Plan.md) records the 2.5.13 installer review and proposed repairs. The second review distinguishes code findings from native hypotheses; adds truthful progress, run/version-bound activation, safe window handoff, UAC lifecycle and existing sign-in security constraints; splits native acceptance into Stage 1 (Windows Sandbox, no browser, now) and deferred Stage 2 (browser-dependent sign-in, agent/project and normal-UAC checks); and keeps paired Windows/macOS release gates. D5 estimated progress shipped in 2.5.20; agent-setup fixes shipped in 2.5.16. Other repair proposals and native acceptance remain open unless supported by the verification record.

[Hyper-V clean-install test environment plan](Installation/01_HyperV_Clean_Install_Test_Plan.md) — **active again (23 September 2026)** after another Sandbox crash; Phase 0/1 tooling in `scripts/hyperv/` — proposes a separate Windows VM for browser-dependent clean-install tests after recorded Sandbox crashes. Includes prerequisite/approval gates, a repeatable manual pilot, identified clean checkpoints, guarded reset and file delivery, evidence preservation, automated/native acceptance and licensing decisions. Crash causality and current external issue status remain unverified. Hyper-V setup, a Pre-EditorLM checkpoint and delivery/reset helpers were implemented. The owner reported successful 2.5.16 installation, in-guest sign-in and first project; sustained browsing was not tested.

[Windows installer baseline verification](Archive/Installation/02_Windows_Installer_Baseline_Verification.md) records the 23 September 2026 run: successful compilation and 31 selected local tests, exact 2.5.13 artifact hashes, one completed isolated Sandbox installation with user Trust and successful window handoffs, observed quiet phases and clipped LibreOffice instructions, the repeated user-reported Sandbox crash after disabling Edge graphics acceleration, and the remaining native acceptance gaps. No repair implementation or release completion is claimed.

## Archive

Read-only history, grouped by the folder the documents came from. Every file carries an archive banner naming the book as its successor.

| Folder | Contents |
| --- | --- |
| `Archive/Product/` | Former product definition documents (summary, MVP scope, lifecycle, glossary, planning outline). |
| `Archive/Architecture/` | Former architecture documents (architecture, codebase guide, project map design, semantic retrieval design). |
| `Archive/Implementation/` | Delivered stage documents 01–24 (except 23, now in Future_Plans), the completion register, the implementation log and the medical-integration summary. |
| `Archive/Corrections/` | Completed correction plans, experiment evidence, verification records and approved snapshots; [full index](Archive/Corrections/README.md). |
| `Archive/Installation/` | Historical installer baseline verification; active repair and Hyper-V plans remain under `Docs/Installation/`. |
| `Archive/Operations/` | Release records 2.0.24–2.3.0, release readiness, Windows installer and beta handoff, macOS installer, managed-service deployment, evaluation/privacy/packaging, RTF editor pilot. |
| `Archive/Accounts_and_Billing/` | Accounts policy, overview, signup and credits, verification record, retention, beta operations, database baseline, production deployment. |
| `Archive/Document_plan/` | Corpus navigation, source processing design, artifacts list, summary waiver proposal, evidence packet trial and verification, parallel visual review, Osmo/Astra experiment reports, script and skills audits, the planning index. |
| `Archive/Document_plan/Automatic_Parsing/` | The Automatic Parsing plan, documents 00–07 (archived 2026-09-20 after implementation); the book describes the delivered behavior, and the dated run history is in the implementation log below. |
| `Archive/Document_plan/implementation/` | Corpus and summaries redesign stages 00–12, Codex feasibility report, model routing proposal, draft-readiness gate, PPTX, notebooks, GitHub, DOCX coverage and source coverage plans, verification records. |
| `Archive/Rearange_tools/` | Tool consolidation master document, tool groups 01–13, acceptance and logic audits, the Corrections Implementation Plan (14) with its review and host-acceptance records (archived 2026-09-20 after implementation). |
| `Archive/Future_Plans/` | Withdrawn or folded plans (Colab notebook agent access, update management, directed document retrieval). |
| `Archive/` (root) | Earlier archived documents: stage 1A, 15–17, stage 21 reviews and audits, accounts execution evidence, Track B plan, release history 2.0.x and release notes 2.0.0/2.0.1, migration audit, code and guidance review, OCR accuracy plan, managed asset relocation plan, the rejected work-document semantic index. |

[Automatic Parsing — archived implementation log](Archive/Document_plan/Automatic_Parsing_Implementation_Log.md) preserves dated execution and acceptance history moved out of plans 02–07. The remaining OCR artifact path-length consideration is recorded in [Open Technical Decisions](Future_Plans/Open_Technical_Decisions.md).

## Maintaining this index

- Adding a document means adding a row here in the same change.
- The book describes the system as it is; do not add status notes, pending items or dated narrative to it. Open work belongs in `Docs/Future_Plans/`; finished work is described in the book and its plan is archived.
- A document that no longer describes something true belongs in `Docs/Archive/` under its origin folder, with the archive banner, not in place with a stale status line.

The 14 approved skill corrections were implemented and checked for 2.4.1; see the [archived approval and execution record](Archive/Future_Plans/Skills_Corrections_For_Approval.md). Other skill improvements remain unimplemented.

[08B — Osmo tool-contract comparison](Archive/Corrections/08B_Osmo_Comparison.md) records the verified 2.5.15 release, matched 13-source parallel evaluation setup, final historical baseline token/error accounting, and separate skill/tool/source-output clipping checks. The run completed: failures 13.25% to 0.76%, total tokens +4.39%; all checked guidance bodies intact but 13 data/catalog outputs clipped. Missing verification artifacts and a failed config-invariance postcheck limit acceptance. Private source material and transcripts remain outside Git.

[08C — Osmo direct RAG writing experiment](Archive/Corrections/08C_Osmo_Direct_RAG_Experiment.md) records the authorized single-agent Astra Low test: fresh extraction and real embedding of the two full documents, then direct committee-letter writing without source summaries or a classification artifact. Completed: one direct letter, no summaries/classification, 20m05s writing and 13.55 million model tokens. Regulations were included in real RAG; five regulation searches occurred. Reference checks passed, while OCR review, semantic-quality equivalence and harness limitations remain explicit. A retrospective comparison now records historical-rate costs, actual letter-quality strengths and coverage gaps, with private evidence kept outside Git.

[Retrieval preflight experiment](Archive/Corrections/Retrieval_Preflight_Experiment.md) records the authorized fixed-canonical-text Osmo comparison after the 10B visual reviews and the completed September 24 extension with three English academic papers and twelve separate regulation queries in two scopes. It compares single and dual chunk sizes, full text, vector/lexical/union ranking and carry-over; records the PDF line-extraction repair, verified source preservation, measured token usage, category scores and limitations; and applies the predeclared gates to Correction 12. The initial scope was one 3,000/3,500-character index; later equal-budget experiments and user approval superseded it with 1,500/1,800, without carry-over or general union search. A follow-up fusion diagnosis traces complementary targets pushed to ranks 9–14, tests local ranking alternatives, and distinguishes ranking-budget losses from containment removal. A subsequent pure global-cosine experiment compares all size pairs and all three sizes, documents mixed gains and regressions, and measures sensitivity to containment over all versus the top 50 candidates. A further completed experiment adds 4,000 and 5,000 character chunks paired with 1,500, compares larger-wins versus smaller-wins containment, and reports both top-eight and equal 8,000 text-token budgets. An equal-character follow-up uses a primary 24,000-character cap with 12,000/40,000 sensitivity and records winners by corpus, actual text utilization and result counts. A frozen follow-up with 24 new queries compares 1,500 alone to the leading pairs at the same cap, finds no dual-size advantage, and records limitations of the paired same-corpus evaluation. A 2,000-character single-index follow-up reuses all 92 scope evaluations at the same character cap, reproduces the 1,500 baseline, and records changed findings without an overall advantage for 2,000. A cached top-12 versus top-16 comparison finds equal follow-up recall, two lost original-set successes, and fewer text-token overflows; serialized-response and agent-continuation checks remain required. A subsequent cached 1,500/3,000 paging simulation applies the product serialization-budget formula per call and equal cumulative caps, records target differences and metadata overhead, and finds no overall 3,000 advantage; live paging and agent stopping behavior remain unverified. Raw evidence stays in ignored local test files; no product implementation or migration is included.

[10 — Optional summaries and source-based workflow plan](Archive/Corrections/10_Optional_Summaries_Workflow_Plan.md) is the authoritative English plan; its [Hebrew copy](Archive/Corrections/10_Optional_Summaries_Workflow_Plan_HE.md) mirrors it. It specifies approval-domain summary selection, retirement of active waiver decisions, optional medical outputs, grounded descriptions during completion and one shared regulation reference. Multiple recommendations remain allowed in the user-selected order. This is a product decision informed by experiment 08C, not a claim of equivalent completeness. Implementation was explicitly approved and applied locally; automated checks passed (one Windows cleanup retry), with Osmo and all four small-file route experiments complete; measured comparisons and the retained Osmo coverage limitation are recorded in 10B. Number 09 is intentionally skipped.

[10A — Exact managed-guidance changes](Archive/Corrections/10A_Exact_Managed_Skill_Changes.md) gives the exact proposed English before/after text for Workflow, affected skills/references, the new shared medical regulation reference and manifest declarations. It records baseline hashes and explicit unchanged entries. Its 36 replacements, shared reference and manifest declarations were applied locally and checked against the approved before/after text; output aggregation remains separate in 11.

[10B — Implementation verification](Archive/Corrections/10B_Implementation_Verification.md) records local implementation scope, automated-test evidence, the Osmo comparison and the requested four-case small-file matrix. All experiments are complete. It also records the verified catalog 164/client 2.5.17 release, private paired-installer publication, compatibility floor, live content checks and platform/quality limitations.

The shared [medical regulation matching reference](../gateway/skill-service/shared-references/medical-regulation-matching.md) is loaded by both medical classification and committee writing; Correction 10 replaces their duplicated procedure with this single source.


[11 — Separate tool outputs and bounded status/reference-check responses](Corrections/11_Tool_Result_Aggregation_Plan.md), with a matching [Hebrew copy](Corrections/11_Tool_Result_Aggregation_Plan_HE.md), owns the unimplemented separate-output startup-router rule transferred from closed plan 08, including recovery of clipped content and associated acceptance checks. It also covers bounded editorlm_get_source_processing_status responses (primarily all-source listing) and reference-check responses, grounded in 08B/08C evidence; editorlm_project_status remains outside the change scope. It maps consumers and preserved summaryPaths, keeps continuation mechanics in tool metadata/results, and specifies separate Codex exec calls and Claude file-backed recovery; it corrects the scope of the existing 9,500-token budget and defines automated checks plus live-host acceptance environments and pass criteria. Revised after user review; no implementation yet.

[12 — Retrieval precision](Archive/Corrections/12_Retrieval_Precision_Plan.md), with a [Hebrew plan](Archive/Corrections/12_Retrieval_Precision_Plan_HE.md), implements the approved 1,500-character target, 12-result default and agent-controlled paging under a per-response 9,500-token cap. [Experiment report](Archive/Corrections/Retrieval_Preflight_Experiment.md) records the frozen corpus and size/budget comparisons; [implementation verification](Archive/Corrections/12_Implementation_Verification.md) tracks tests, compiled-product evaluation and the 2.5.19 release. No FTS or dual-size index is included.

The [managed-service README](../gateway/skill-service/README.md) records the catalog 164/client 2.5.17 compatibility floor and current-body delivery policy.

- [Evidence packet explicit page membership — completed plan and verification (Hebrew)](Archive/Evidence_Packet_Noncontiguous_Document_Pages_Plan_HE.md): Local 2.5.25 candidate; schema 5 replaces 4, shared/noncontiguous document pages, exact segment navigation, deterministic tests and one verified Sol packet. Windows/macOS packaged; not published; native Mac unchecked.

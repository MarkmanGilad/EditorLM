# EditorLM Repository Context

This is the navigation index for EditorLM's documentation. Update it in the same change that adds, moves, renames, or retires a document under `Docs/`.

## How `Docs/` is organized

| Folder | Holds | Rule |
| --- | --- | --- |
| `Docs/Project_Book/` | The complete current-state description of the application (English, 12 chapters). | The only living description of the product, architecture, tools, services, build and operations. When work finishes, describe the result here; never add status notes or dated narrative. |
| `Docs/Project_Book_Hebrew/` | The complete Hebrew edition of the project book. | Mirrors all 12 chapters; update it in the same change as the English chapter. |
| `Docs/Future_Plans/` | Unimplemented plans, deferred scope and open decisions. | Nothing here is committed work. When a plan is implemented, fold the result into the book and move the plan to `Docs/Archive/Future_Plans/`. |
| `Docs/Corrections/` | Active repair discussions and supporting diagnostic evidence. | Begin with the short overview; unresolved proposals are not approved implementation. Verified product changes must later be reflected in the book. |
| `Docs/Archive/` | Every former planning, implementation, operations and release document, kept read-only by origin folder. | History only. Never implement from a document in this folder; the book supersedes it. |

The code is the final authority when a document and the code disagree.

## Project book

| Chapter | Purpose |
| --- | --- |
| [Contents and policy](Project_Book/00_README.md) | Entry point, how to use the book, source-of-truth policy, scope. |
| [1 — Product Overview](Project_Book/01_Product_Overview.md) | The idea, users, principles, local-first boundary, cost model, lifecycle, packaging, non-goals, what a project produces. |
| [2 — User Workflow](Project_Book/02_User_Workflow.md) | Installation, sign-in, project creation, automatic source intake, Project Subject, completion and review, summaries, embedding, evidence review, plan/draft/review/finalize, delivery, optional workflows, approval model. |
| [3 — Technical Architecture and Repository Structure](Project_Book/03_Technical_Architecture_and_Repository.md) | Runtime topology, boundaries, repository and user-project layouts, registry schema 2 and source identity, canonical text and locations, coverage, summaries, waivers, embedding index, capabilities, locking and recovery, invariants. |
| [4 — Managed Skills and Agent Hosts](Project_Book/04_Managed_Skills_and_Agent_Hosts.md) | Codex and Claude Code integration, guidance layers, protection model, the 16 managed skills, references, user skills, maintenance. |
| [5 — VS Code Extension](Project_Book/05_VS_Code_Extension.md) | Activation, panel and UI, project assets, source registration and automatic extraction queue, capabilities, embedding client, account clients, usage display, complete source-file map. |
| [6 — MCP and Local Tools](Project_Book/06_MCP_and_Local_Tools.md) | Bridge and MCP server, the 29-tool catalog, retired names, the 25 managed Python tools, per-format processing, processing queue, OCR and visual review, delivery, safety. |
| [7 — Hosted Services, Authentication, and Data](Project_Book/07_Hosted_Services_Auth_and_Data.md) | Account website, accounts policy, Supabase Auth and database, embedding gateway, managed service, capability publication, operator runbook, retention, deployment rules and outage messages. |
| [8 — Testing, Build, Installation, and Operations](Project_Book/08_Testing_Build_Installation_and_Operations.md) | Build scripts, test layers, CI, Windows installer and Sandbox harness, tester notes, macOS bundle, managed-service deployment, release procedure and checklist, script and installer maps, maintainer runbook. |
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
| [Open Technical Decisions](Future_Plans/Open_Technical_Decisions.md) | Open decisions: retrieval defaults and evaluation corpus, update management, user-level skill library, viewer upstream returns, OCR path length. |
| [macOS Feature Parity](Future_Plans/23_macOS_Feature_Parity.md) | Deferred scope, including the macOS bundle as built. |
| [Accounts and Billing — Future Plans](Future_Plans/Accounts_and_Billing_Future_Plans.md) | Hosted evaluation checklist, operational items, Track B payments, company accounts. |
| [Single Active Computer per Account](Future_Plans/Single_Active_Computer_Per_Account.md) | Approved plan, not implemented. |
| [Accounts — Operations at Scale](Future_Plans/Accounts_Operations_At_Scale.md) | Deferred operational machinery and its triggers. |
| [Skills Improvement — Requires Review](Future_Plans/Skills_Improvement_Requires_Review.md) | Full skill/reference inventory, shortening and policy questions; verified corrections are separated into the approval document. |
| `Future_Plans/AI_Tools_Data_Security_Plan.docx` | External Word document. |

## Corrections

Current size measurements: [Skills and references — word and character inventory](Corrections/Skills_Size_Inventory.md) lists all 16 local managed skills, every attached reference, per-file counts and per-skill totals for catalog 149. Shared guides and deduplicated inventory totals are separate; service wrappers and token estimates are excluded.

| Document | Status |
| --- | --- |
| [00 — Repair map and remaining design](Corrections/00_Repair_Overview.md) | Topics 1–4 link to detailed plans; topics 5–7 retain their design here. Plans 01–03 are implemented and verified, including synthetic model-bound delivery through Codex CLI 0.151.0 exec. Plan 04 and topics 5–7 were not implemented. No Osmo 13 recovery, migration, packaging or installation. |
| [01 — Scan classification implementation plan](Corrections/01_Scan_Classification_Implementation.md) | Implemented PDF inventory v3 / pdf:5: one full-page raster base plus contained ImageMask occurrences, preserving OCR and independent-image obligations and the documented multi-raster/SMask MRC limitation. Actual OCR of isolated 111- and 185-page Osmo copies returned 11 and 14 text-review pages and zero appearance obligations. See the joint verification report. |
| [02 — Canonical text preservation implementation plan](Corrections/02_Canonical_Text_Preservation_Implementation.md) | Implemented pre-write rejection of unsafe page-route changes, native-text provenance exception, and a hash-verified empty/undecided vision-to-OCR exception added after review. Existing diagnostic/queue/status integration preserves page details in summary and record views. Verified with synthetic regressions, real workers, isolated Osmo copies and read-only checks of 25 historical OCR pages. No general cross-route decision transfer or recovery of Osmo 13. |
| [03 — MCP response envelope implementation plan](Corrections/03_MCP_Response_Envelope_Implementation.md) | Implemented and verified compact, single-body generic Codex responses; preserves Claude structured content and dedicated guidance/image/error envelopes. Dual-host stdio tests and actual post-change Codex CLI 0.151.0 exec delivery pass. Claude delivery relies on the user-reported 2.1.278 experiment. No token-limit or compact-text-format change. |
| [Implementation 01–03 verification](Corrections/Implementation_01_03_Verification.md) | Initial local implementation/verification plus review follow-up: isolated Osmo OCR and preservation, historical 25-page checks, actual Codex delivery, empty vision recovery and status-page regressions. Records later Tool Guide JSON-order failure and concurrent source-text build changes separately from passing route/PDF/worker checks; no current whole-worktree green claim. No release/install in this work. |
| [04 — Compact source text implementation plan](Corrections/04_Compact_Source_Text_Implementation.md) | Proposed compact `editorlm_read_source_text` contract: one numbered text string with source/version header once, a compact review summary and a short in-bracket qualification marker only for registered text reservations. A new `editorlm_get_source_line_metadata` accepts a version and up to 20 ranges covering 500 lines, returns identity-bound metadata once per mapping entry and, when the requested version is old, adds current line text and both versions for comparison within a separate 100-line cap. Adds a single shared response-budget module (9,500 tokens; max of o200k_base count and UTF-8 bytes/4 pending calibration), explicit continuation, schema/registration changes and targeted guidance fixes. No canonical text, map, index, coverage ledger or cross-version mapping changes. Awaiting approval. |
| [05 — Tool guide implementation record](Corrections/05_Tool_Guide_Implementation.md) | Implemented Tool Policy and Topic Index: optional `topic` on `get_project_tool_guide`, six versioned per-action guides, service/client validation, health/smoke coverage and re-pointed tests. |
| [06A — Skill delivery contract](Corrections/06A_Skill_Delivery_Contract.md) | Proposed, not implemented: manifest-bound, version-preserving separate delivery of a skill core and one declared reference; includes service/MCP contract and acceptance checks. |
| [06B — Skill content replacement and release](Corrections/06B_Skill_Content_Replacement_and_Release.md) | Proposed, not implemented: approval, replacement, regression and release plan for the compact 16-skill/14-reference set. |
| [06 — Skill delivery replacement set](Corrections/06_Skill_Delivery/README.md) | Proposed replacement wording: complete 16-skill/14-reference set, compact cores, workflow and reference catalog. It changes no production asset or runtime code. |
| [Tool guide rationale](Corrections/Tool_Guide/README.md) | Concise rationale for retaining procedural topic guides while removing MCP-schema duplication; the served assets are under `gateway/skill-service/tool-guide/`. |
| [Acceptance tests — temporary reference](Corrections/Acceptance_Tests_Reference.md) | Acceptance-test sections moved from 00, retaining topic numbering, and expanded for bounded delivery, host envelopes, token-budget calibration and no replay of mutations. Temporary holding document, not an approved implementation plan; tests will be incorporated into detailed implementation stages. |
| [Targeted Visual Review and Approved Work Continuity](Corrections/Targeted_Visual_Review_and_Approved_Work_Continuity.md) | Supporting diagnosis, Osmo 6–13 comparison and proposed remedies; moved from Future Plans. Now holds the detailed configuration experiments, source measurements, historical skill sizes, log evidence and proposed Osmo 14 outline transferred from stage 00, plus the 59-line/1,679-text-character response audit and explicitly superseded coverage-control proposals. Latest scope excludes new runtime-use guidance or a forced-presentation mechanism. Includes a 2026-09-20 per-call skill-delivery audit of five Osmo 13 sessions and the Astra Osmo 12 session, distinguishing service responses, host truncation and stored-but-undisplayed instructions. Supplemental local audit verifies duplicate generic MCP payloads, serialization savings, UTF-8-byte/4 numeric agreement with two historical truncation counts, and stops after complete WORKFLOW display. These are measured observations, not proof of host internals or causality. The independent-image review rule was confirmed on 2026-09-20; alternatives here are not a binding spec. |

## Archive

Read-only history, grouped by the folder the documents came from. Every file carries an archive banner naming the book as its successor.

| Folder | Contents |
| --- | --- |
| `Archive/Product/` | Former product definition documents (summary, MVP scope, lifecycle, glossary, planning outline). |
| `Archive/Architecture/` | Former architecture documents (architecture, codebase guide, project map design, semantic retrieval design). |
| `Archive/Implementation/` | Delivered stage documents 01–24 (except 23, now in Future_Plans), the completion register, the implementation log and the medical-integration summary. |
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

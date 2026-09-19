# EditorLM Repository Context

This is the navigation index for EditorLM's documentation. Update it in the same change that adds, moves, renames, or retires a document under `Docs/`.

## How `Docs/` is organized

| Folder | Holds | Rule |
| --- | --- | --- |
| `Docs/Project_Book/` | The complete current-state description of the application (English, 12 chapters). | The only living description of the product, architecture, tools, services, build and operations. When work finishes, describe the result here; never add status notes or dated narrative. |
| `Docs/Project_Book_Hebrew/` | The complete Hebrew edition of the project book. | Mirrors all 12 chapters; update it in the same change as the English chapter. |
| `Docs/Future_Plans/` | Unimplemented plans, deferred scope and open decisions. | Nothing here is committed work. When a plan is implemented, fold the result into the book and move the plan to `Docs/Archive/Future_Plans/`. |
| `Docs/Document_plan/Automatic_Parsing/` | The automatic-parsing implementation plan (documents 00–07 plus its dated integration reviews), kept while its implementation is completed. | Local implementation and acceptance are recorded in document 06; document 08 tracks integration-review dispositions. The book describes current behavior; detailed run history is archived. |
| `Docs/Rearange tools/` | `14_Corrections_Implementation_Plan.md` only — the corrections plan kept while its implementation is completed. | Temporary; archive it under `Docs/Archive/Rearange_tools/` when closed. |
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
| [Open Technical Decisions](Future_Plans/Open_Technical_Decisions.md) | Open decisions: evaluation-driven retrieval choices, model routing, update management, remote notebook retrieval, viewer dependencies, distribution. |
| [Directed Document Retrieval for Evidence Gaps](Future_Plans/11_Directed_Document_Retrieval_for_Evidence_Gaps.md) | Unimplemented plan. |
| [Subagents and Parallel Processing](Future_Plans/13_Subagents_and_Parallel_Processing.md) | Approved plan, not implemented; includes the feasibility and experiment evidence. |
| [macOS Feature Parity](Future_Plans/23_macOS_Feature_Parity.md) | Deferred scope, including the macOS bundle as built. |
| [Accounts and Billing — Future Plans](Future_Plans/Accounts_and_Billing_Future_Plans.md) | Hosted evaluation checklist, operational items, Track B payments, company accounts. |
| [Single Active Computer per Account](Future_Plans/Single_Active_Computer_Per_Account.md) | Approved plan, not implemented. |
| [Accounts — Operations at Scale](Future_Plans/Accounts_Operations_At_Scale.md) | Deferred operational machinery and its triggers. |
| [Skills Improvement Review](Future_Plans/Skills_Improvement_Review.md) | Hebrew review of the managed skills with per-file improvement proposals; nothing applied. |
| `Future_Plans/AI_Tools_Data_Security_Plan.docx` | External Word document. |

## Temporary implementation plans

| Document | Purpose |
| --- | --- |
| [Automatic Parsing 00 — Overview](Document_plan/Automatic_Parsing/00_Overview.md) and the later documents in the same folder (01–07 and dated integration reviews) | Automatic local registration, extraction and OCR, usable unreviewed text, approved completion and embedding, identity and updates, skills guidance. Local implementation and acceptance completed; integration-review follow-up is in document 08. |
| [Corrections Implementation Plan (14)](<Rearange tools/14_Corrections_Implementation_Plan.md>) | Source identity, text readiness, targeted review and early publication corrections. Implementation in progress; the book describes the target behavior as current. |
| [Automatic Parsing 08 — Integration Review](Document_plan/Automatic_Parsing/08_Integration_Review_2026-09-20.md) | Integration findings, current dispositions and verification evidence after the documentation reorganization. |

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
| `Archive/Document_plan/implementation/` | Corpus and summaries redesign stages 00–12, Codex feasibility report, model routing proposal, draft-readiness gate, PPTX, notebooks, GitHub, DOCX coverage and source coverage plans, verification records. |
| `Archive/Rearange_tools/` | Tool consolidation master document, tool groups 01–13, acceptance and logic audits, plan 14 review and host-acceptance records. |
| `Archive/Future_Plans/` | Plans folded into Open Technical Decisions (Colab notebook agent access, update management). |
| `Archive/` (root) | Earlier archived documents: stage 1A, 15–17, stage 21 reviews and audits, accounts execution evidence, Track B plan, release history 2.0.x and release notes 2.0.0/2.0.1, migration audit, code and guidance review, OCR accuracy plan, managed asset relocation plan, the rejected work-document semantic index. |

[Automatic Parsing — archived implementation log](Archive/Document_plan/Automatic_Parsing_Implementation_Log.md) preserves dated execution and acceptance history moved out of plans 02–07.

## Maintaining this index

- Adding a document means adding a row here in the same change.
- The book describes the system as it is; do not add status notes, pending items or dated narrative to it. Open work belongs in `Docs/Future_Plans/`; finished work is described in the book and its plan is archived.
- A document that no longer describes something true belongs in `Docs/Archive/` under its origin folder, with the archive banner, not in place with a stale status line.

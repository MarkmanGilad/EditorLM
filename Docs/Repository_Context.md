# EditorLM Repository Context

## Purpose

This is the navigation index for the repository. It lists every Markdown document currently kept in the project, explains its role, and is maintained alongside documentation changes. Read the linked product documents before making a related planning decision.

Packaging context: the project-setup and packaging documents now cover the Windows setup executable, unsigned macOS beta bundle, isolated `EditorLM` VS Code Profile, and verified per-user private Python runtime. Remaining packaging work concerns platform execution testing, signing/notarization, distribution, and release evaluation.

## Product documentation

| Document | Purpose |
| --- | --- |
| [README](../README.md) | Short public-facing introduction, benefits, and author information packaged with the EditorLM extension. |
| [EditorLM Project Summary](EditorLM_Project_Summary.md) | The enduring product vision, core differentiation, workflow, and principles. |
| [Planning Outline](Planning_Outline.md) | Ordered planning work, approved decisions, and the remaining planning sequence. |
| [Implementation Stages](Implementation/00_Overview.md) | Numbered implementation-stage documents, with completion status and all unfinished work consolidated in Stage 15. |
| [Stage 1 — Project Setup](Implementation/01_Project_Setup.md) | Implemented and packaged in 0.2.9: visible `sources/` and `work/`, hidden `.editorlm/`, reserved non-evidence source-material subtrees, collision-safe legacy migration, account/language setup, managed skills/tools, and automatic source registration. |
| [Stage 1A — Project File Visibility Toggle](Implementation/01A_Project_File_Visibility_Toggle.md) | Implemented initialized-panel selector that switches the native Explorer between a clean view and visible EditorLM project-shell files while preserving user settings and all project contents. |
| [Stage 2 — Project Subject](Implementation/02_Project_Subject.md) | Implemented immediate draft creation, user review, and agreement on the active Project Subject after local source registration and before AI source processing. |
| [Stage 3 — Add Sources](Implementation/03_Add_Sources.md) | Implemented pre-subject source collection using normal Windows or VS Code file operations, automatic local registration, and placement warnings. |
| [Stage 4 — Source Registration and Status](Implementation/04_Source_Discovery_and_Status.md) | Implemented VS Code discovery, local registry records for every supported source, direct-text validation for documents, source code, and text configuration, visible status, and placement alerts. |
| [Implementation Log](Implementation/ImplementationLog.md) | Implemented work, deliberate deferrals, and verification results by stage. |
| [Codebase Architecture Guide](Codebase_Architecture_Guide.md) | Detailed developer guide to the repository structure, VS Code extension lifecycle and events, local project flow, source modules, and Supabase embedding gateway. |
| [Code and Guidance Review](Code_and_Guidance_Review.md) | Validated maintainability review with concrete decisions for dead exports, path validation, embedding allowance policy, managed guidance, Python tool assets, and extension decomposition. |
| [Managed Asset Relocation Plan](Managed_Asset_Relocation_Plan.md) | Superseded historical analysis of per-machine asset relocation; the active managed-skill direction is the complete authenticated server-skill design in Stage 13. |
| [Stage 5 — Processing Readable Text Sources](Implementation/05_Basic_Source_Processing.md) | Finished Codex-led summaries and corpus navigation for approved readable or converted sources. |
| [Stage 6 — Format Processing and Source Locations](Implementation/06_Format_Processing_and_Source_Locations.md) | Finished local extraction and source-location handling for supported special formats and non-text visual routing. |
| [Stage 7 — EditorLM Account and Embedding Gateway](Implementation/07_EditorLM_Account_and_Gateway.md) | Finished, deployed, and live-verified invite-only-beta account and embedding gateway. |
| [Stage 8 — Embeddings and Semantic Retrieval](Implementation/08_Embeddings_and_Semantic_Retrieval.md) | Finished local embedding, SQLite retrieval, MCP tools, consent, recovery, and typed page-span results. |
| [Stage 9 — Planning, Drafting, Verification, and Delivery](Implementation/09_Planning_Drafting_Verification_and_Delivery.md) | Finished writing flow, DOCX/PPTX/PDF/HTML delivery guidance, Hebrew DOCX tooling, and sectioned original-page evidence packets with verified cover pages. |
| [Stage 10 — OCR and Agent-Reviewed Text](Implementation/10_OCR_and_Agent_Reviewed_Text.md) | Finished page-aware readable text and per-page selectable/OCR/vision routing, packaged in EditorLM 0.2.8. |
| [OCR Review-Triage Upgrade Plan](OCR_Accuracy_Upgrade_Plan.md) | Implemented simplified OCR review policy: visually review the small above-threshold set after OCR, let the agent request additional review when relevant text is materially illogical or unclear, and visibly record completed page reviews to prevent repetition. Packaged in version 1.1.2. |
| [Stage 11 — Directed Document Retrieval for Evidence Gaps](Implementation/11_Directed_Document_Retrieval_for_Evidence_Gaps.md) | Not implemented and outside the current beta; retained as a possible post-beta specification. |
| [Stage 12 — Evaluation, Privacy, and Packaging](Implementation/12_Evaluation_Privacy_and_Packaging.md) | Not finished; contains detailed release-evaluation procedures while Stage 15 holds the status checklist. |
| [Windows Installer](Implementation/Windows_Installer.md) | Canonical single-window Windows setup flow, safety behavior, packaging structure, adoption record, and remaining clean-machine evaluation. |
| [macOS Installer](Implementation/macOS_Installer.md) | macOS single-window setup and verified activation design, Windows-host static checks, and the deferred clean-Mac evaluation matrix. |
| [Stage 13 — Server Skills and Protected Hosted Assets](Implementation/13_Server_Skills_and_Protected_Hosted_Assets.md) | Implemented in the 1.2.0 codebase: meaningful `editorlm-*` native envelopes, concise catalog-free `AGENTS.md`, one generic MCP loader, and a separate authenticated Python service returning unchanged complete skill files with a protection wrapper. Deployment and Codex parity/security evaluation remain. |
| [Stage 14 — Production Deployment and Operations](Implementation/14_Production_Deployment_and_Operations.md) | Partially implemented: beta gateway deployed; public production operations remain. |
| [Stage 15 — Remaining Implementation and Release Work](Implementation/15_Remaining_Implementation_and_Release_Work.md) | Single authoritative ledger for unfinished implementation, release evaluations, optional post-beta features, and full-roadmap completion. |
| [Stage 16 — Impairment Schedule Navigation](Implementation/16_Impairment_Schedule_Navigation.md) | Historical local baseline for Israeli impairment-schedule navigation and impairment-first medical-evidence guidance; structured delivery is superseded by Stage 19 in 1.3.0. |
| [Server Skill Files](../gateway/skill-service/skills/) | Server-only unchanged complete workflow skill files and references; excluded from the extension package. |
| [Evidence Selection Schema](../gateway/skill-service/skills/evidence-packet/references/selection-schema.md) | Exact evidence-packet fields, section covers, and validation recovery. |
| [Skill Service Deployment](../gateway/skill-service/README.md) | Python service configuration, deployment boundary, privacy rules, and verification commands. |
| [Managed Service Deployment](Managed_Service_Deployment.md) | One-time Render Blueprint setup, GitHub-gated automatic deployment, authenticated smoke testing, rollback, and the one-task workflow for publishing future server-skill wording updates. |
| [Stage 17 — Managed Skill Assets and Project Guidance](Implementation/17_Managed_Skill_Assets.md) | Historical packaged-Markdown baseline. Stage 13 now packages native envelopes and keeps complete standalone skill bodies in the server source tree while preserving the static router, managed tools, project settings, and user skills. |
| [Stage 18 — Word HTML Finalization](Implementation/18_Word_HTML_Finalization.md) | Partially implemented deterministic Markdown/HTML-to-DOCX delivery through local Word automation, template markers, automatic saving, Hebrew defaults, and a truthful non-Word fallback; Word visual evaluation remains. |
| [Stage 19 — Server Impairment Schedule and On-Demand Local Law Text](Implementation/19_Server_Impairment_Schedule_and_On_Demand_Law_Text.md) | Implemented in the 1.3.0 codebase: all schedule JSON and deterministic lookup are server-only, while exact original-law text remains local and is extracted only when Codex requests `source` or `both` for one provision; deployment and installed evaluation remain. |
| [Stage 20 — Managed Local Operations through MCP](Implementation/20_MCP_Managed_Local_Operations.md) | Implemented task-level MCP boundary for source conversion, OCR review, evidence packets, finalization, exact PDF-page opening, and source state; managed Python scripts remain private-runtime implementation details. |
| [Managed Skills and MCP Migration Audit](Managed_Skills_MCP_Migration_Audit_2026-09-03.md) | Full audit of every managed skill, activation envelope, and migrated MCP boundary; records corrected OCR, review-state, path, workflow, and finalization defects. |
| [Glossary](Glossary.md) | Shared terms and definitions for the product and its workflows. |
| [MVP Scope](MVP_Scope.md) | MVP users, workflows, in-scope capabilities, non-goals, and acceptance criteria. |
| [Project Lifecycle](Project_Lifecycle.md) | How the application initializes/registers an EditorLM project and Codex guides all later source-grounded work. |
| [Architecture](Architecture.md) | The technical and UI-responsibility boundary between the initialization-only EditorLM application surface, Codex, VS Code, Git, and external services. |
| [Semantic Retrieval Design](Semantic_Retrieval_Design.md) | The boundary, local data design, and pending decisions for EditorLM's semantic retrieval capability. |
| [EditorLM Account and Embedding Gateway](EditorLM_Account_and_Gateway.md) | The minimal hosted account and embedding-service boundary that protects EditorLM-owned API keys. |
| [Accounts, Self-Signup, and Billing Plan](Accounts_Signup_and_Billing_Plan.md) | The plan for replacing invite-only access with free self-signup and later paid access: the Render/Supabase/Stripe split under one `app.editorlm.com` surface, and the credit ledger that becomes the source of truth for grants, usage, top-ups, and expiry. |
| [Supabase Gateway Deployment](../gateway/supabase/README.md) | Deployment order for invite-only account records, embedding calls, and skill-service entitlement/rate-limit authorization. |
| [Source Processing Design](Source_Processing_Design.md) | User-approved source processing and local retrieval, including optional disability-regulations processing proposed from the Project Subject or a later need. |
| [Corpus Navigation and Knowledge Architecture](Corpus_Navigation_and_Knowledge_Architecture.md) | Draft complete artifact hierarchy and Codex reading strategy for navigating a large source corpus. |
| [Project Map File Design](Project_Context_File_Design.md) | The hidden `.editorlm/PROJECT_MAP.md` navigation entry point for `sources/`, `work/`, local knowledge, and managed/user skills. |
| [Repository Context](Repository_Context.md) | This index of repository documentation. |
| [Project Guide](../AGENTS.md) | Repository-wide working rules for people and agents. |

## Local Codex skills

| Skill | Purpose |
| --- | --- |
| [grill-me](../skills/grill-me/SKILL.md) | Clarify a genuinely new product or feature idea before planning it. |
| [plan-review](../skills/plan-review/SKILL.md) | Conduct a read-only review of a plan before approval. |
| [stage-review](../skills/stage-review/SKILL.md) | Conduct a read-only review before implementation-stage sign-off. |
| [tdd-stage](../skills/tdd-stage/SKILL.md) | Implement an approved behavior-changing stage through test-driven development. |
| [ubiquitous-language](../skills/ubiquitous-language/SKILL.md) | Establish and maintain the product glossary and shared language. |

## Maintenance rule

When a Markdown document is added, deleted, renamed, or materially repurposed, update this index in the same change. Update the description when the document's purpose changes.

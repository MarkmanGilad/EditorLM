# EditorLM Repository Context

## Purpose

This is the navigation index for the repository. It lists every Markdown document currently kept in the project and explains its role. Read the linked product documents before making a related planning decision.

Packaging context: the project-setup and packaging documents now cover the Windows setup executable, unsigned macOS beta bundle, isolated `EditorLM` VS Code Profile, and verified per-user private Python runtime. Remaining packaging work concerns platform execution testing, signing/notarization, distribution, and release evaluation.

## Product documentation

| Document | Purpose |
| --- | --- |
| [README](../README.md) | Short public-facing introduction, benefits, and author information packaged with the EditorLM extension. |
| [EditorLM Project Summary](EditorLM_Project_Summary.md) | The enduring product vision, core differentiation, workflow, and principles. |
| [Planning Outline](Planning_Outline.md) | Ordered planning work, approved decisions, and the remaining planning sequence. |
| [Implementation Stages](Implementation/00_Overview.md) | Numbered implementation-stage documents, with Stages 1–7 implemented for the invite-only beta and later stages planned. |
| [Stage 1 — Project Setup](Implementation/01_Project_Setup.md) | Implemented compact workspace layout: consistently enforced EditorLM account gate, folder/language initialization, hidden and Git-ignored `.editorlm/` area, managed skills/tools, automatic source registration, initialization-only panel/welcome surfaces, and local VSIX update workflow. |
| [Stage 1A — Project File Visibility Toggle](Implementation/01A_Project_File_Visibility_Toggle.md) | Implemented initialized-panel selector that switches the native Explorer between a clean view and visible EditorLM project-shell files while preserving user settings and all project contents. |
| [Stage 2 — Project Subject](Implementation/02_Project_Subject.md) | Implemented user-and-Codex agreement on the active Project Subject after local source registration and before AI source processing. |
| [Stage 3 — Add Sources](Implementation/03_Add_Sources.md) | Implemented pre-subject source collection using normal Windows or VS Code file operations, automatic local registration, and placement warnings. |
| [Stage 4 — Source Registration and Status](Implementation/04_Source_Discovery_and_Status.md) | Implemented VS Code discovery, local registry records for every supported source, direct-text validation for documents, source code, and text configuration, visible status, and placement alerts. |
| [Implementation Log](Implementation/ImplementationLog.md) | Implemented work, deliberate deferrals, and verification results by stage. |
| [Codebase Architecture Guide](Codebase_Architecture_Guide.md) | Detailed developer guide to the repository structure, VS Code extension lifecycle and events, local project flow, source modules, and Supabase embedding gateway. |
| [Stage 5 — Processing Readable Text Sources](Implementation/05_Basic_Source_Processing.md) | Guidance implemented for proposed corpus scopes and direct named-source requests, producing Codex-led summaries and corpus-navigation artifacts from readable or converted registered sources. |
| [Stage 6 — Format Processing and Source Locations](Implementation/06_Format_Processing_and_Source_Locations.md) | Implemented local extraction and source-location artifacts for HTML, RTF, CSV, Excel, selectable-text PDF, DOCX, and PPTX; includes approval-gated vision guidance while Stage 10 owns planned OCR. |
| [Stage 7 — EditorLM Account and Embedding Gateway](Implementation/07_EditorLM_Account_and_Gateway.md) | Implemented invite-only-beta account and embedding gateway, with locally tested retry, multilingual allowance, settlement, rate-limit, and client-latency hardening pending coordinated deployment. |
| [Stage 8 — Embeddings and Semantic Retrieval](Implementation/08_Embeddings_and_Semantic_Retrieval.md) | Core MVP implementation for two-part installation consent, secure MCP bridging, automatic internal quotes, allowance warnings and recovery, incremental local SQLite vectors, and exact semantic retrieval; deployment acceptance remains. |
| [Stage 9 — Planning, Drafting, Verification, and Delivery](Implementation/09_Planning_Drafting_Verification_and_Delivery.md) | Implemented recommended four-action workflow with user override, short managed skills, and protected non-source artifact roles; DOCX/PPTX capability is manually verified, with reproducible real-project evidence deferred to Stage 12. |
| [Stage 10 — OCR and Agent-Reviewed Text](Implementation/10_OCR_and_Agent_Reviewed_Text.md) | Planned local OCR for scanned PDFs and text-heavy images, followed by Codex review of uncertain regions against the original before normal summaries and embedding. |
| [Stage 11 — Directed Document Retrieval for Evidence Gaps](Implementation/11_Directed_Document_Retrieval_for_Evidence_Gaps.md) | Planned narrow, gap-triggered document search and download using the user's own authenticated browser session; documents only, never synthesized knowledge, blocked on a capability/authorization spike. |
| [Stage 12 — Evaluation, Privacy, and Packaging](Implementation/12_Evaluation_Privacy_and_Packaging.md) | In-progress installer, privacy, and release-readiness work, including deferred real-project long-document, OCR, and rendered-deliverable evaluations. |
| [Stage 13 — Protected Workflow Policy Service](Implementation/13_Protected_Workflow_Policy_Service.md) | Planned authenticated service boundary for stable proprietary workflow decisions; it improves copying resistance while preserving local-first documents and retrieval. |
| [Stage 14 — Production Deployment and Operations](Implementation/14_Production_Deployment_and_Operations.md) | Planned deployment of the EditorLM gateway and publication, monitoring, rollback, and support of production releases. |
| [Glossary](Glossary.md) | Shared terms and definitions for the product and its workflows. |
| [MVP Scope](MVP_Scope.md) | MVP users, workflows, in-scope capabilities, non-goals, and acceptance criteria. |
| [Project Lifecycle](Project_Lifecycle.md) | How the application initializes/registers an EditorLM project and Codex guides all later source-grounded work. |
| [Architecture](Architecture.md) | The technical and UI-responsibility boundary between the initialization-only EditorLM application surface, Codex, VS Code, Git, and external services. |
| [Semantic Retrieval Design](Semantic_Retrieval_Design.md) | The boundary, local data design, and pending decisions for EditorLM's semantic retrieval capability. |
| [EditorLM Account and Embedding Gateway](EditorLM_Account_and_Gateway.md) | The minimal hosted account and embedding-service boundary that protects EditorLM-owned API keys. |
| [Supabase Gateway Deployment](../gateway/supabase/README.md) | Deployment order for the invite-only beta account records and the narrow server-side embedding gateway. |
| [Source Processing Design](Source_Processing_Design.md) | The user-controlled flow for turning sources into context-directed knowledge artifacts and local semantic retrieval data. |
| [Corpus Navigation and Knowledge Architecture](Corpus_Navigation_and_Knowledge_Architecture.md) | Draft complete artifact hierarchy and Codex reading strategy for navigating a large source corpus. |
| [Project Map File Design](Project_Context_File_Design.md) | The hidden `.editorlm/PROJECT_MAP.md` navigation entry point, including optional base, example, draft, and deliverable links. |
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

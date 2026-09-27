# 1. Product Overview

## Contents

- [What EditorLM is](#what-editorlm-is)
- [The problem it solves](#the-problem-it-solves)
- [Who it is for](#who-it-is-for)
- [Product principles](#product-principles)
- [How it differs from NotebookLM](#how-it-differs-from-notebooklm)
- [A worked example](#a-worked-example)
- [The project lifecycle](#the-project-lifecycle)
- [The local-first promise](#the-local-first-promise)
- [Why it uses Codex and Claude Code](#why-it-uses-codex-and-claude-code)
- [Who pays for what](#who-pays-for-what)
- [Packaging](#packaging)
- [What the product deliberately does not build](#what-the-product-deliberately-does-not-build)
- [What a project produces](#what-a-project-produces)
- [Current product status](#current-product-status)
- [Product implementation anchors](#product-implementation-anchors)

## What EditorLM is

EditorLM is an **IDE for source-grounded documents**. It brings the project-based working style used by software developers—files, explicit plans, inspectable intermediate artifacts, version control, specialized workflows, review, and final validation—to research-intensive writing: legal petitions, case summaries, academic papers, research reports, medical-committee submissions.

The user works in an ordinary local folder opened in VS Code. Original material is placed under `sources/`; drafts and deliverables live under `work/`. Codex, Claude Code, or both act as the reasoning and writing engine. EditorLM adds the differentiated layer and nothing else:

- fast local source discovery and readiness records;
- automatic local extraction and OCR of every supported source, followed by agent-completed Source Processing, corpus navigation and summaries within a user-approved scope;
- user-selected local semantic retrieval;
- curated, editable workflow skills that guide the user through a good writing process.

The formula is deliberately simple: **VS Code** supplies the editor and file environment, the **agent host** supplies reasoning, **semantic retrieval** supplies persistent knowledge of the complete collection, and **EditorLM** supplies Source Processing, source management and optional workflow guidance. EditorLM is not another retrieval chatbot. Its two connected value parts are Source Processing (preparing the corpus) and workflow guidance (managed skills plus project artifacts).

The intended result is not a one-shot answer. It is a document project that can be inspected, corrected, resumed, reviewed, maintained, and delivered.

## The problem it solves

General chat tools are convenient for isolated questions, but long document projects need durable structure. Source collections change. Long documents exceed a single prompt. Drafts require planning, traceable evidence, repeated revision, and reliable export. Users also need to see what the system created and retain control over every file.

EditorLM addresses that by making the local project folder the durable workspace:

- original evidence remains available as normal files and is never modified;
- canonical text, location maps, summaries, and semantic vectors can be rebuilt and checked;
- plans, drafts, review records, and deliverables remain visible artifacts;
- the agent resumes from project state instead of relying on one chat session;
- Git and VS Code remain available for history, comparison, and recovery.

## Who it is for

The first target user is a student, academic, researcher or industry professional preparing a source-based paper or report. The core outcome for that user is a source-grounded plan for a defined question and continued work with the agent on the drafts that follow.

Later users are professionals with evidence-heavy files: lawyers preparing pleadings from large collections of judgments and exhibits, and representatives preparing Israeli medical-committee or insurance submissions, for whom the optional medical capability organizes evidence by impairment against the impairment schedule.

## Product principles

- **Reuse first.** Before adding a feature, EditorLM uses the existing agent host, VS Code or Git capability. It builds no second chat, planner, artifact editor, file explorer, skill runtime or general file-reading tool.
- **Local conversion is EditorLM's; understanding is the agent's.** Deterministic local extraction (PDF, DOCX, PPTX, XLSX, HTML, RTF, CSV, notebooks, images through OCR) runs automatically without an agent. Judgement—visual review of doubtful pages, corrections, descriptions, summaries—is done by the agent within a scope the user approved.
- **Usable before verified.** As soon as current canonical text exists, a source can be read, quoted, summarized, embedded and searched. Usable is a rule, not a stage; it is never presented as "completed" or "verified", and a mandatory review stays open until it is actually performed.
- **Guidance is optional.** The writing path is deliberately short—**Plan, Draft, Review and Verify, Finalize**—and Review and source verification are one action. Each skill stays compact, the agent asks only the questions needed for a material decision, and the user may always use the agent freely. A direct request for a later step is the user's choice to proceed; the agent notes the omitted recommendation once and continues.
- **Context matters.** A case file processed for a defendant is not the same as for a plaintiff. The combined summary of a source therefore reflects every context known during initial processing, while originals remain available for verification.
- **Approvals are recorded, not inferred.** Anything that consumes agent work or embedding budget on the user's behalf—completion scopes, summaries, embedding selection—rests on a recorded user decision with its request quote. Approvals that include maintenance follow the source through later versions so the user is not asked twice for the same scope.
- **Concise replies and one next action.** Agent replies are minimal by default and every reply in an initialized project ends with one clear next action. Internal stage numbers never appear in user-facing text; the user-facing vocabulary is *source processing*, *local source conversion*, *visual description*, *summarization* and *embedding*.
- **Three-column working surface.** Explorer (with the EditorLM section below the native file tree), the document editor, and the agent chat on the right. EditorLM never adds controls to the agent's own view.
- **Extensible by skills.** Because the agent hosts support skills, EditorLM grows through managed and user-authored skills (formats, connectors, citation practices, domain workflows) without changing the core idea.

## How it differs from NotebookLM

NotebookLM is a notebook-oriented hosted research experience centered on uploading sources and conversing with a service. Its result is typically one large generated text that is hard to edit, restructure and continue. EditorLM keeps work in normal files, separates planning from drafting, and lets the user revise any intermediate artifact before the agent continues—the software-engineering logic of *understand, inspect, plan, expose the plan, then implement*.

| Dimension | EditorLM | Notebook-style application |
| --- | --- | --- |
| Primary workspace | A local VS Code project and normal files | A hosted notebook/application |
| Writing model | A staged, agentic document-development workflow | Primarily source Q&A and generated outputs |
| Intermediate work | Explicit files for Project Subject, summaries, plans, drafts, reviews, and delivery | Mostly application-managed state |
| File handling | Direct access to the user's local project tree | Sources are generally imported or uploaded into the service |
| Semantic index | SQLite index and vectors stored locally | Service-managed index |
| Agent | The user's existing Codex or Claude Code account | The application's own model experience |
| Extensibility | Managed and user-authored skills, MCP tools, VS Code, Git, and ordinary code/document tools | Product-defined notebook features |
| User control | Files can be edited, compared, committed, copied, or processed with ordinary tools | Control is mediated by the hosted product UI |

EditorLM's advantage is therefore not merely privacy. Local files make large, evolving projects easier to organize and maintain, while the developer-style workflow makes complex writing more deliberate and reviewable.

## A worked example

A lawyer places eighty judgments under `sources/`. EditorLM registers them and extracts their text locally while the lawyer is still copying files. With the agent, the lawyer writes a four-sentence Project Subject: a response to a pending motion, the position to defend, the audience.

The lawyer says: *"Prepare a plan for a response to the motion; do not draft yet."* The agent proposes the smallest useful set of judgments to complete, the lawyer approves, the agent reviews the doubtful scanned pages, describes and summarizes each judgment with searchable headings and line references, and proposes which sources to embed. The lawyer approves the embedding scope; from then on those judgments stay indexed automatically when they change. The agent writes `work/response.PLAN.md`.

The lawyer says: *"Plan section 4 paragraph by paragraph and identify the sources."* The plan gains paragraphs 21–24, each naming the judgments and passages that support it. Only then does the lawyer ask for a draft. The draft cites exact source locations; Review and Verify checks each cited passage against the original; Finalize produces the Word file under `work/`, with a rendered visual check of every page. Every intermediate artifact was a file the lawyer could read, edit and commit before the next step.

## The project lifecycle

A project passes through named states. They are not a forced linear sequence: the user may ask for a later action directly.

| State | Meaning |
| --- | --- |
| Normal folder | Any local folder before EditorLM touches it. |
| Usage consent accepted | The two acknowledgements (EditorLM local tools including embedding and semantic search; EditorLM token consumption) accepted once per installation; the per-host account acknowledgement is added during capability setup. They authorize no purchase. |
| EditorLM account active | Passwordless e-mail sign-in completed; the free grant of 2,000,000 embedding tokens is posted. |
| Initialized project | The layout, native skill envelopes, host routers, managed tools and hidden state exist. |
| Sources ready | Supported files under `sources/` are registered and their canonical text is extracted locally. |
| Subject ready | `work/PROJECT_SUBJECT.md` exists and the user has reviewed it. |
| Processed source scope | The agent completed the approved completion and summary scope; the user selected an embedding scope. |
| Research and writing | Evidence review, plan, draft, review and verify, finalize. |

Responsibilities are split deliberately:

| Responsibility | Owner |
| --- | --- |
| Folder and file editing | VS Code and the user |
| Version history, comparison, recovery | Git and VS Code Source Control (optional; EditorLM never initializes Git, commits or reverts without an explicit request) |
| Chat, threads, model choice, edit proposals, approvals | The agent host (Codex or Claude Code) |
| Initialization, registration, automatic local extraction and OCR, readiness records, retrieval index, knowledge artifacts | EditorLM |
| Visual review, corrections, descriptions, summaries, writing | The agent, through EditorLM's managed tools, within an approved scope |

## The local-first promise

The product's durable project content remains local:

- original sources;
- canonical text and location maps (page, slide, paragraph, row, cell, line);
- source summaries and the corpus map;
- plans, drafts, review records, delivery copies and deliverables;
- the SQLite semantic index and returned embedding vectors;
- project capability state, source identities, approvals and processing state.

There are three narrow hosted boundaries. Chunk text and focused semantic queries are sent through the **embedding gateway** (an Edge Function) to create vectors. Managed workflow instructions, capability metadata and signed capability packages, and the optional Israeli impairment-schedule lookup are delivered by the **managed service** (`skills.editorlm.com`). Account, allowance and usage records are held by the hosted account layer with its **account website** (`app.editorlm.com`). None of them receives source paths, filenames, plans, summaries, conversations, patient narratives or local vectors, and none becomes a hosted project store.

"Local-first" does not mean the language model runs locally. Codex and Claude Code use their own provider services under the user's account. It means the project, processing artifacts, and vector store are local, and the network interfaces are intentionally narrow.

## Why it uses Codex and Claude Code

EditorLM does not build a second AI chat. It reuses mature agent hosts because they already provide conversation, model choice, file reading, editing, approvals, tool use, and task continuity.

The user selects Codex, Claude Code, or both during setup and signs in directly with the selected provider. EditorLM does not receive or manage the user's ChatGPT or Anthropic credentials. It installs or verifies the selected host through signed capability packages, registers the local EditorLM MCP server, and creates the host-specific routing and skill-discovery files (`AGENTS.md` and `.agents/skills/` for Codex; `CLAUDE.md`, `.mcp.json` and `.claude/skills/` for Claude Code).

This arrangement lets EditorLM focus on document-specific infrastructure rather than duplicating an agent platform. Everywhere this book says "the agent", either host is meant.

## Who pays for what

The user is responsible for the Codex and/or Claude account and its model usage. EditorLM does not proxy those model calls and does not pay for general drafting, reasoning, or agent conversation.

EditorLM operates the embedding path with the model `text-embedding-3-large` behind its gateway. Each eligible verified EditorLM account receives 2,000,000 embedding tokens; unused tokens carry forward without expiry and there is no daily or weekly cap. Exact embedding input is counted locally with `cl100k_base`, reserved and settled through the hosted ledger, and the returned vectors are stored locally. Additional tokens are requested through **My Account** and granted manually by the administrator. There is no checkout, subscription, card collection or priced credit unit.

Embedding is cheap relative to agent work. On a measured baseline project—two scanned files of 111 and 185 pages plus the full impairment regulations—embedding everything cost 598,572 tokens, about $0.08, while local Tesseract OCR ran at roughly two seconds per page and consumed no tokens at all. The agent's own processing of the same material dominated the cost at tens of dollars under the provider's list prices, paid by the user to the provider. The regulations alone are about 230,000 tokens of canonical text, structured lookup, text search and embeddings provide navigation, and a summary is produced when selected.

In AI-provider terms, embeddings are the only model calls paid for by EditorLM. EditorLM also bears its service-hosting and account-infrastructure costs, but it neither funds nor proxies the user's Codex/ChatGPT or Claude reasoning and writing calls.

## Packaging

EditorLM is packaged at two levels. The first is the VS Code extension itself (the `editorlm-<version>.vsix`). The second is the guided installer: on Windows, a single setup executable that accepts the two acknowledgements, installs a private Python, Node, Tesseract, Pandoc and LibreOffice runtime, the supporting viewer and editor extensions and the EditorLM extension into a dedicated VS Code profile, and hands over to in-product onboarding. A branded standalone Code-OSS desktop application is future work described in [Chapter 9](09_Future_Planning_and_Known_Gaps.md).

## What the product deliberately does not build

EditorLM is not:

- a custom chat application, model provider, or model router;
- a replacement for VS Code's editor, Explorer, or Source Control, or a Markdown diff or version database;
- a replacement for Git;
- a hosted source repository or hosted vector database;
- a general file manager, keyword index, or duplicate file-search UI;
- a set of wrappers around ordinary agent file operations (read a file, open a location, get a summary, list files, get status);
- a second planning or task system, or a background agent runner;
- a general-purpose web research platform;
- a payment platform.

These boundaries keep the product centered on its unique value: making local source collections usable for sustained, agent-led writing.

## What a project produces

Every artifact a project can hold, and when it appears:

| Artifact | Location | When it exists |
| --- | --- | --- |
| Source registry (schema 2) | `.editorlm/state/source-registry.json` | Always; one per project; identities, versions, domain states, approvals, descriptions |
| Corpus map | `.editorlm/knowledge/corpus/CORPUS_MAP.md` | Generated from the registry after every saved change |
| Project Subject | `work/PROJECT_SUBJECT.md` | When the user defines the direction with the agent |
| Canonical text and location map | `.editorlm/processed/<slug>--<12hex>/parsed-text.txt`, `location-map.json` | Automatically, for every source that needs conversion or OCR |
| Combined summary | `.editorlm/knowledge/documents/<slug>--<12hex>/GENERAL_SUMMARY.md` | For the source scope explicitly selected for summarization |
| Later-context summary | `.editorlm/knowledge/documents/<slug>--<12hex>/contexts/<context-id>.md` | Only for a context introduced after initial processing, with approval |
| Semantic index | `.editorlm/index.sqlite` | For the user-selected embedding scope |
| Evidence assessment | `work/EVIDENCE_GAPS.md` | When assessment finds material open gaps; remove resolved entries |
| Plan | `work/<document-id>.PLAN.md` | only for explicitly requested or approved planning |
| Working document | `work/<document-id>.md` | The draft itself |
| Verification record | `work/<document-id>.VERIFICATION.md` | Only for a requested full review |
| Delivery copy and deliverable | `work/<document-id>.delivery.md`, `.docx`, `.pdf`, `.html`, `.pptx` | On Finalize |
| Unreadable pages | `work/UNREADABLE_PAGES.md` | Created by Resolve Unclear Sources for user completion |
| Research findings | `work/<name>.md` or a chat answer | On request |
| Evidence packet | `work/<name>.CONTENTS.md`, `.pdf`, and a manifest under `.editorlm/knowledge/evidence/` | Approve linked Markdown contents before generation; retain it |
| Medical classification | `work/MEDICAL_EVIDENCE.md` | Approved medical task, grouped as the user chooses |
| Medical summary | `work/MEDICAL_SUMMARY.md` (+ `.delivery.md` for export) | When selected; may use checked evidence before classification is complete |
| Work log | `.editorlm/WORK_LOG.md` | Concise handoff record; never authoritative for status |

Source descriptions are registry fields shown in the corpus map, not files. The semantic index is state, not a document.

## Current product status

The checked-out version is recorded in `package.json`; [Chapter 11](11_Current_State_Verification.md) distinguishes released verification from development work. EditorLM is a **free Windows x64 beta**; the owner is the only user. The Windows installer, the extension, the managed service, the account website, the hosted account and ledger layer and the embedding gateway are implemented. Source intake is automatic: registration, local extraction and OCR run without agent involvement, and the agent's work begins only where judgement is needed.

A macOS installer bundle exists but macOS support is deferred: it is unsigned, has not been exercised on a Mac, predates capability setup and must not be described as supported. Broader distribution, code signing and notarization, paid accounts, company accounts, automated operations at scale, a standalone Code-OSS application and third-party evidence retrieval are future work ([Chapter 9](09_Future_Planning_and_Known_Gaps.md)).

## Product implementation anchors

The product description above is reflected in these current files; later chapters provide the exhaustive per-file maps.

| File | What it implements and how |
| --- | --- |
| `package.json` | Declares the EditorLM extension, Activity Bar panel, commands, configuration, supported VS Code version, build commands, and the product version. |
| `src/extension.ts` | Composes the extension's account, project, source, capability, usage, bridge, and UI services and wakes automatic source work on project open and after registration. |
| `src/ui/panel.ts` | Renders the deliberately narrow account/registration-count panel and hands workflow decisions to the agent. |
| `src/sources/sourceDiscovery.ts`, `src/sources/sourceReconciliation.ts` | Discover local evidence, exclude reserved trees, batch watcher events and reconcile the settled inventory. |
| `src/sources/sourceRegistry.ts`, `src/sources/sourceIdentity.ts` | Maintain the schema-2 registry with stable source identities, content versions, four work domains and recorded approvals; generate the corpus map. |
| `src/sources/automaticSourceExtraction.ts`, `src/sources/sourceProcessingQueue.ts` | Queue and run local extraction and OCR automatically for every registered source that lacks canonical text. |
| `src/sources/canonicalTextReadiness.ts` | Decide, from current bytes alone, whether a source's canonical text is usable for reading, summarizing, embedding and search. |
| `src/embedding/embeddingService.ts`, `src/embedding/sourceEmbeddingMaintenance.ts` | Quote, embed and automatically refresh the user-selected scope; rank semantic results locally. |
| `src/embedding/indexStore.ts` | Store chunks, provenance, vectors, quotes and scopes in the project-local SQLite index. |
| `src/integrations/editorLmBridge.ts` | Connect the chosen agent's MCP process to the trusted local project and to the narrow authenticated EditorLM services. |
| `src/capabilities/manager.ts` | Install signed modular capabilities transactionally while preserving user-owned files. |
| `resources/project-shell/` | Supply the project map template, host router, managed Python tools and native skill envelope stubs. |
| `gateway/skill-service/` | Deliver managed workflow guidance (`WORKFLOW.md`, whole skill cores and explicit references) and signed capabilities without receiving the project corpus. |
| `gateway/account-service/` | Implement the independent EditorLM identity, account, allowance, admin and browser flows. |
| `gateway/supabase/functions/embedding-gateway/` | Implement the only provider-facing source-text boundary: authenticated, metered embedding calls with no project store. |

See [Chapter 2](02_User_Workflow.md) for the end-to-end workflow, [Chapter 3](03_Technical_Architecture_and_Repository.md) for the architecture, and [Chapters 5–8](05_VS_Code_Extension.md) and the [Chapter 10](10_File_Catalog.md) catalog before modifying any of these implementation areas.

## Copilot candidate — not released

The local implementation adds optional GitHub Copilot as an experimental third host on Windows. EditorLM does not choose or recommend a model; production availability still depends on native acceptance and service publication.

[Implementation status and evidence](../Copilot/04_Copilot_Implementation_Verification_HE.md).

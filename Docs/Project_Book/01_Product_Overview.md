# 1. Product Overview

**Active delivery policy — 2026-10-08:** EditorLM is cloud-only in the browser on Azure. The owner confirmed that desktop installations have only been used for testing and retired Windows/macOS development and distribution. Desktop installation/release/parity text below is retained historical material, not a supported product or active acceptance requirement. “Local” processing and project storage in the current product mean the personal Azure workspace. Company-owned Azure deployment is a discussion only, not implemented self-hosted support. See [the approved decision](../Implementation_Plans/Cloud_Only_Product_Decision_2026-10-08_HE.md).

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

The primary experience is a personal cloud workspace opened in the browser through code-server; Windows and macOS remain desktop alternatives. In both editions, the user works with ordinary project files in VS Code. See [Cloud Edition](13_Cloud_Edition.md). Original material is placed under `sources/`; drafts and deliverables live under `work/`. Codex, Claude Code, GitHub Copilot, or a user-selected combination act as the reasoning and writing engine. EditorLM adds the differentiated layer and nothing else:

- fast local source discovery and readiness records;
- automatic local extraction and OCR of every supported source, followed by agent-completed Source Processing, corpus navigation within a user-approved scope;
- automatic embedding of usable canonical sources and workspace-local semantic retrieval;
- curated managed workflow skills and separately editable user skills that guide the user through a good writing process.

The formula is deliberately simple: **VS Code** supplies the editor and file environment, the **agent host** supplies reasoning, **semantic retrieval** supplies persistent knowledge of the complete collection, and **EditorLM** supplies Source Processing, source management and optional workflow guidance. EditorLM is not another retrieval chatbot. Its two connected value parts are Source Processing (preparing the corpus) and workflow guidance (managed skills plus project artifacts).

The intended result is not a one-shot answer. It is a document project that can be inspected, corrected, resumed, reviewed, maintained, and delivered.

## The problem it solves

General chat tools are convenient for isolated questions, but long document projects need durable structure. Source collections change. Long documents exceed a single prompt. Drafts require planning, traceable evidence, repeated revision, and reliable export. Users also need to see what the system created and retain control over every file.

EditorLM addresses that by making the local project folder the durable workspace:

- original evidence remains available as normal files and is never modified;
- canonical text, location maps and semantic vectors can be rebuilt and checked;
- plans, drafts, review records, and deliverables remain visible artifacts;
- the agent resumes from project state instead of relying on one chat session;
- Git and VS Code remain available for history, comparison, and recovery.

## Who it is for

The first target user is a student, academic, researcher or industry professional preparing a source-based paper or report. The core outcome for that user is a source-grounded plan for a defined question and continued work with the agent on the drafts that follow.

Later users are professionals with evidence-heavy files: lawyers preparing pleadings from large collections of judgments and exhibits, and representatives preparing Israeli medical-committee or insurance submissions, for whom the optional medical capability organizes evidence by impairment against the impairment schedule.

## Product principles

- **Reuse first.** Before adding a feature, EditorLM uses the existing agent host, VS Code or Git capability. It builds no second chat, planner, artifact editor, file explorer, skill runtime or general file-reading tool.
- **Local conversion is EditorLM's; understanding is the agent's.** Deterministic local extraction (PDF, DOCX, PPTX, XLSX, HTML, RTF, CSV, notebooks, images through OCR) runs automatically without an agent. Judgement—visual review of doubtful pages, corrections and descriptions—is done by the agent within a scope the user approved.
- **Usable before verified.** As soon as current canonical text exists, a source can be read, quoted, summarized, embedded and searched. Usable is a rule, not a stage; it is never presented as "completed" or "verified", and a mandatory review stays open until it is actually performed.
- **Guidance is optional.** The writing path is deliberately short—**Plan, Draft, Review and Verify, Finalize**—and Review and source verification are one action. Each skill stays compact, the agent asks only the questions needed for a material decision, and the user may always use the agent freely. A direct request for a later step is the user's choice to proceed; the agent notes the omitted recommendation once and continues.
- **Context matters.** The current request and any applicable document plan direct the work; originals remain the evidence.
- **Approvals are recorded, not inferred.** Anything that consumes agent work or embedding budget on the user's behalf—completion scopes and embedding selection—rests on a recorded user decision with its request quote. Approvals that include maintenance follow the source through later versions so the user is not asked twice for the same scope.
- **Concise replies and one next action.** Agent replies are minimal by default and every reply in an initialized project ends with one clear next action. Internal stage numbers never appear in user-facing text; the user-facing vocabulary is *source processing*, *local source conversion*, *visual description* and *embedding*.
- **Three-column working surface.** Explorer (with the EditorLM section below the native file tree), the document editor, and the agent chat on the right. EditorLM never adds controls to the agent's own view.
- **Extensible by skills.** Because the agent hosts support skills, EditorLM grows through managed and user-authored skills (formats, connectors, citation practices, domain workflows) without changing the core idea.

## How it differs from NotebookLM

NotebookLM is a notebook-oriented hosted research experience centered on uploading sources and conversing with a service. Its result is typically one large generated text that is hard to edit, restructure and continue. EditorLM keeps work in normal files, separates planning from drafting, and lets the user revise any intermediate artifact before the agent continues—the software-engineering logic of *understand, inspect, plan, expose the plan, then implement*.

| Dimension | EditorLM | Notebook-style application |
| --- | --- | --- |
| Primary workspace | A local VS Code project and normal files | A hosted notebook/application |
| Writing model | A staged, agentic document-development workflow | Primarily source Q&A and generated outputs |
| Intermediate work | Explicit files for plans, drafts, reviews, and delivery | Mostly application-managed state |
| File handling | Direct access to the user's local project tree | Sources are generally imported or uploaded into the service |
| Semantic index | SQLite index and vectors stored locally | Service-managed index |
| Agent | The user's existing Codex or Claude Code account | The application's own model experience |
| Extensibility | Managed and user-authored skills, MCP tools, VS Code, Git, and ordinary code/document tools | Product-defined notebook features |
| User control | Files can be edited, compared, committed, copied, or processed with ordinary tools | Control is mediated by the hosted product UI |

EditorLM's advantage is therefore not merely privacy. Local files make large, evolving projects easier to organize and maintain, while the developer-style workflow makes complex writing more deliberate and reviewable.

## A worked example

A lawyer places eighty judgments under `sources/`. EditorLM registers them and extracts their text locally while the lawyer is still copying files. The lawyer asks the agent to prepare a response to a pending motion, stating the position to defend and the audience.

The lawyer says: *"Prepare a plan for a response to the motion; do not draft yet."* The agent proposes the smallest useful set of judgments to complete, the lawyer approves, the agent reviews the doubtful scanned pages, records a concise description of each judgment, while EditorLM automatically embeds all usable canonical sources and refreshes corrected text, independently of those checks. The agent writes `work/response.PLAN.md`.

The lawyer says: *"Plan section 4 paragraph by paragraph and identify the sources."* The plan gains paragraphs 21–24, each naming the judgments and passages that support it. Only then does the lawyer ask for a draft. The draft cites exact source locations; Review and Verify checks each cited passage against the original; Finalize produces the Word file under `work/`, with a rendered visual check of every page. Every intermediate artifact was a file the lawyer could read, edit and commit before the next step.

## The project lifecycle

A project passes through named states. They are not a forced linear sequence: the user may ask for a later action directly.

| State | Meaning |
| --- | --- |
| Normal folder | Any local folder before EditorLM touches it. |
| Usage consent accepted | The two acknowledgements (EditorLM local tools including embedding and semantic search; EditorLM token consumption) accepted once per installation; the per-host account acknowledgement is added during capability setup. They authorize no purchase. |
| EditorLM account active | Passwordless e-mail sign-in completed; the active plan determines account access and allocation. |
| Initialized project | The layout, native skill envelopes, host routers, managed tools and hidden state exist. |
| Sources ready | Supported files under `sources/` are registered and their canonical text is extracted locally. |
| Processed source scope | The agent completed the approved checks; all usable canonical sources are embedded automatically under installation consent. |
| Research and writing | Evidence review, plan, draft, review and verify, finalize. |

Responsibilities are split deliberately:

| Responsibility | Owner |
| --- | --- |
| Folder and file editing | VS Code and the user |
| Version history, comparison, recovery | Git and VS Code Source Control (optional; EditorLM never initializes Git, commits or reverts without an explicit request) |
| Chat, threads, model choice, edit proposals, approvals | The agent host (Codex or Claude Code) |
| Initialization, registration, automatic local extraction and OCR, readiness records, retrieval index, knowledge artifacts | EditorLM |
| Visual review, corrections and descriptions, writing | The agent, through EditorLM's managed tools, within an approved scope |

## The local-first promise

Project files remain authoritative in the user's workspace: originals, canonical text and locations, corpus navigation, drafts, deliverables, review state and `.editorlm/index.sqlite`. In the primary cloud edition this workspace is stored on the user's persistent Azure environment; on desktop it is on the user's computer. “Local” describes the runtime boundary, not a promise that cloud documents remain on the browser's computer.

The account and managed-skill services are not project stores. Selected chunks and semantic queries cross the approved embedding gateway; the chosen agent separately sends conversation/evidence to its provider under the user's account and permissions. Provider credentials are personal profile state, never shared image assets. [Chapter 13](13_Cloud_Edition.md) describes cloud storage, identity, persistence and the remaining backup/isolation acceptance.

## Why it uses Codex and Claude Code

EditorLM reuses Codex, Claude Code and GitHub Copilot for conversation, model choice, file operations, approvals and task continuity. No host or model is selected by default. Cloud agents are preinstalled; the user chooses which integrations to enable and signs in with each provider. Desktop setup follows the selected host's installation and consent requirements.

Codex and Copilot share native `AGENTS.md`/`.agents/skills` assets without deleting the other's files when one is disabled; Claude uses its native integration and authenticated dynamic skill loading. EditorLM owns source preparation and managed document workflows, not the host's chat or model routing.

## Who pays for what

The user is responsible for the selected Codex, Claude and/or Copilot account and its model usage. EditorLM does not proxy those model calls and does not pay for general drafting, reasoning, or agent conversation.

EditorLM operates the embedding path with the model `text-embedding-3-large` behind its gateway. Eligibility, free/trial allocations and expiry follow the active plan and account policy described in Chapter 7; a historic free grant is not a universal entitlement. Exact embedding input is counted locally with `cl100k_base`, reserved and settled through the hosted ledger, and the returned vectors are stored locally. Additional tokens are requested through **My Account** and granted manually by the administrator. There is no checkout, subscription, card collection or priced credit unit.

Embedding is cheap relative to agent work. On a measured baseline project—two scanned files of 111 and 185 pages plus the full impairment regulations—embedding everything cost 598,572 tokens, about $0.08, while local Tesseract OCR ran at roughly two seconds per page and consumed no tokens at all. The agent's own processing of the same material dominated the cost at tens of dollars under the provider's list prices, paid by the user to the provider. The regulations alone are about 230,000 tokens of canonical text, structured lookup, text search and embeddings provide navigation.

In AI-provider terms, embeddings are the only model calls paid for by EditorLM. EditorLM also bears its cloud compute, storage, networking, service-hosting and account-infrastructure costs, but it neither funds nor proxies the user's Codex/ChatGPT or Claude reasoning and writing calls.

## Packaging

The primary edition is a maintained Linux workspace in Azure, delivered through a credential-free runtime image plus verified product overlays and accessed in the browser. Its deployment and acceptance are separate from desktop packaging.

Windows and macOS retain guided installers and the shared EditorLM VSIX. Windows EXE, macOS ZIP and VSIX must be built at the same version; signing/notarization and native platform acceptance are recorded separately. Cloud deployment does not imply a new desktop installer release. See Chapters 8, 11 and 13.

## What the product deliberately does not build

EditorLM is not:

- a custom chat application, model provider, or model router;
- a replacement for VS Code's editor, Explorer, or Source Control, or a Markdown diff or version database;
- a replacement for Git;
- a shared corpus service or central vector database separate from the personal project workspace;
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
| Canonical text and location map | `.editorlm/processed/<slug>--<12hex>/parsed-text.txt`, `location-map.json` | Automatically, for every source that needs conversion or OCR |
| Semantic index | `.editorlm/index.sqlite` | For every usable canonical source under installation consent |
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

EditorLM has a deployed browser edition for an approved cloud cohort and released Windows/macOS desktop distributions. Cloud is the primary direction. The source package is 2.6.48; Chapter 11 distinguishes the unpacked cloud payloads, deployed account/skill services and published desktop artifacts.

Source registration, conversion/OCR, automatic eligible embedding, three agent integrations and source-grounded writing/delivery are implemented. Paid checkout/subscription lifecycle, broader cloud resource administration and operational scale/backup/isolation acceptance remain open; see Chapter 9. Neither primary-edition status nor an archived plan asserts that every acceptance gate passed.

## Product implementation anchors

The product description above is reflected in these current files; later chapters provide the exhaustive per-file maps.

| File | What it implements and how |
| --- | --- |
| `package.json` | Declares the EditorLM extension, Activity Bar panel, commands, configuration, supported VS Code version, build commands, and the product version. |
| `src/extension.ts` | Composes the extension's account, project, source, capability, usage, bridge, and UI services and wakes automatic source work on project open and after registration. |
| `src/ui/panel.ts` | Renders account, registration and local source-readiness counts and hands workflow decisions to the agent. |
| `src/sources/sourceDiscovery.ts`, `src/sources/sourceReconciliation.ts` | Discover local evidence, exclude reserved trees, batch watcher events and reconcile the settled inventory. |
| `src/sources/sourceRegistry.ts`, `src/sources/sourceIdentity.ts` | Maintain the schema-2 registry with stable source identities, content versions, four work domains and recorded approvals; generate the corpus map. |
| `src/sources/automaticSourceExtraction.ts`, `src/sources/sourceProcessingQueue.ts` | Queue and run local extraction and OCR automatically for every registered source that lacks canonical text. |
| `src/sources/canonicalTextReadiness.ts` | Decide, from current bytes alone, whether a source's canonical text is usable for reading, embedding and search. |
| `src/embedding/embeddingService.ts`, `src/embedding/sourceEmbeddingMaintenance.ts` | Quote, embed and automatically refresh usable canonical sources; rank semantic results locally. |
| `src/embedding/indexStore.ts` | Store chunks, provenance, vectors, quotes and scopes in the project-local SQLite index. |
| `src/integrations/editorLmBridge.ts` | Connect the chosen agent's MCP process to the trusted local project and to the narrow authenticated EditorLM services. |
| `src/capabilities/manager.ts` | Install signed modular capabilities transactionally while preserving user-owned files. |
| `resources/project-shell/` | Supply the project map template, host router, managed Python tools and native skill envelope stubs. |
| `gateway/skill-service/` | Deliver managed workflow guidance (`WORKFLOW.md`, whole skill cores and explicit references) and signed capabilities without receiving the project corpus. |
| `gateway/account-service/` | Implement the independent EditorLM identity, account, allowance, admin and browser flows. |
| `gateway/supabase/functions/embedding-gateway/` | Implement the only provider-facing source-text boundary: authenticated, metered embedding calls with no project store. |

See [Chapter 2](02_User_Workflow.md) for the end-to-end workflow, [Chapter 3](03_Technical_Architecture_and_Repository.md) for the architecture, and [Chapters 5–8](05_VS_Code_Extension.md) and the [Chapter 10](10_File_Catalog.md) catalog before modifying any of these implementation areas.

## GitHub Copilot integration

The local implementation adds optional GitHub Copilot as an experimental third host on Windows and macOS in the current source. The macOS provider still requires a newly signed compatible capability release and native acceptance. EditorLM does not choose or recommend a model; production availability still depends on native acceptance and service publication.

[Implementation status and evidence](../Archive/Copilot/04_Copilot_Implementation_Verification_HE.md).

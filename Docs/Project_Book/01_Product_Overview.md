# 1. Product Overview

## Contents

- [What EditorLM is](#what-editorlm-is)
- [The problem it solves](#the-problem-it-solves)
- [How it differs from NotebookLM](#how-it-differs-from-notebooklm)
- [The local-first promise](#the-local-first-promise)
- [Why it uses Codex and Claude Code](#why-it-uses-codex-and-claude-code)
- [Who pays for what](#who-pays-for-what)
- [What the product deliberately does not build](#what-the-product-deliberately-does-not-build)
- [Current product status](#current-product-status)
- [Product implementation anchors](#product-implementation-anchors)

## What EditorLM is

EditorLM is an **IDE for source-grounded documents**. It brings the project-based working style used by software developers—files, explicit plans, inspectable intermediate artifacts, version control, specialized workflows, review, and final validation—to research-intensive writing.

The user works in an ordinary local folder opened in VS Code. Original material is placed under `sources/`; drafts and deliverables live under `work/`. Codex, Claude Code, or both act as the reasoning and writing engine. EditorLM adds the differentiated layer: source registration, controlled local conversion and OCR, durable source navigation, local semantic retrieval, managed writing workflows, and the bridge that makes these capabilities available to the selected agent.

The intended result is not a one-shot answer. It is a document project that can be inspected, corrected, resumed, reviewed, maintained, and delivered.

## The problem it solves

General chat tools are convenient for isolated questions, but long document projects need durable structure. Source collections change. Long documents exceed a single prompt. Drafts require planning, traceable evidence, repeated revision, and reliable export. Users also need to see what the system created and retain control over every file.

EditorLM addresses that by making the local project folder the durable workspace:

- original evidence remains available as normal files;
- normalized text, location maps, summaries, and semantic vectors can be rebuilt and checked;
- plans, drafts, review records, and deliverables remain visible artifacts;
- the agent can resume from project state instead of relying on one chat session;
- Git and VS Code remain available for history, comparison, and recovery.

## How it differs from NotebookLM

NotebookLM is a notebook-oriented hosted research experience centered on uploading sources and conversing with a service. EditorLM takes a different approach.

| Dimension | EditorLM | Notebook-style application |
| --- | --- | --- |
| Primary workspace | A local VS Code project and normal files | A hosted notebook/application |
| Writing model | A staged, agentic document-development workflow | Primarily source Q&A and generated outputs |
| Intermediate work | Explicit files for project subject, summaries, plans, drafts, reviews, and delivery | Mostly application-managed state |
| File handling | Direct access to the user's local project tree | Sources are generally imported or uploaded into the service |
| Semantic index | SQLite index and vectors stored locally | Service-managed index |
| Agent | The user's existing Codex or Claude Code account | The application's own model experience |
| Extensibility | Managed and user-authored skills, MCP tools, VS Code, Git, and ordinary code/document tools | Product-defined notebook features |
| User control | Files can be edited, compared, committed, copied, or processed with ordinary tools | Control is mediated by the hosted product UI |

EditorLM's advantage is therefore not merely privacy. Local files make large, evolving projects easier to organize and maintain, while the developer-style workflow makes complex writing more deliberate and reviewable.

## The local-first promise

The product's durable project content remains local:

- original sources;
- normalized/canonical text;
- page, slide, paragraph, row, and line mappings;
- source summaries and the corpus map;
- plans, drafts, review records, and deliverables;
- the SQLite semantic index and returned embedding vectors;
- project capability state and source-processing state.

There are limited network boundaries. Normalized text chunks and focused semantic queries are sent through the EditorLM embedding gateway to create vectors. Managed workflow instructions, capability metadata/assets, and optional Israeli impairment-schedule lookup are delivered from the managed service. EditorLM account and usage records are hosted. The repository code is designed not to send source paths, filenames, plans, summaries, conversations, patient narratives, or local vectors to those services.

“Local-first” does not mean the language model runs locally. Codex and Claude Code use their own provider services under the user's account. It means the project, processing artifacts, and vector store are local, and the network interfaces are intentionally narrow.

## Why it uses Codex and Claude Code

EditorLM does not build a second AI chat. It reuses mature agent hosts because they already provide conversation, model choice, file reading, editing, approvals, tool use, and task continuity.

The user selects Codex, Claude Code, or both during setup and signs in directly with the selected provider. EditorLM does not receive or manage the user's ChatGPT or Anthropic credentials. It installs or verifies the selected host through signed capability packages, registers the local EditorLM MCP server, and creates the host-specific routing and skill-discovery files.

This arrangement lets EditorLM focus on document-specific infrastructure rather than duplicating an agent platform.

## Who pays for what

The user is responsible for the Codex and/or Claude account and its model usage. EditorLM does not proxy those model calls and does not pay for general drafting, reasoning, or agent conversation.

EditorLM operates the embedding path. The current free beta grants each eligible verified EditorLM account 2,000,000 embedding tokens. Exact embedding input usage is reserved and settled through the hosted ledger. Returned vectors are stored locally. Managed guidance, capability authorization, the account website, and the optional impairment-schedule service are also EditorLM-operated services, but they do not become a hosted project store.

In AI-provider terms, embeddings are the only model calls paid for by EditorLM. EditorLM also bears its ordinary service-hosting and account-infrastructure costs, but it neither funds nor proxies the user's Codex/ChatGPT or Claude reasoning and writing calls.

The current beta has no checkout, subscription, card collection, or priced credit unit. Additional embedding credit is requested through My Account and granted manually by an administrator.

## What the product deliberately does not build

EditorLM is not:

- a custom chat application or model provider;
- a replacement for VS Code's editor, Explorer, or Source Control;
- a replacement for Git;
- a hosted source repository or hosted vector database;
- a general file manager;
- a second planning or task system;
- a custom model router;
- a general-purpose web research platform;
- a payment platform in the current beta.

These boundaries keep the product centered on its unique value: making local source collections usable for sustained, agent-led writing.

## Current product status

The reviewed working tree is version 2.2.4. The released and verified path is a Windows x64 beta. The Windows installer, VSIX, managed service, account website, Supabase account/ledger layer, and embedding gateway all have implemented code and release evidence. The 2.2.4 release records a full gate of 588 Node tests with four optional skips and 114 managed-service Python tests, plus verified packages and a targeted production lookup check.

macOS packaging exists but native feature parity and clean-machine validation are explicitly deferred. Broader public distribution, code signing/notarization, paid accounts, company accounts, automated operations at scale, and third-party evidence retrieval remain future work.

## Product implementation anchors

The product description above is reflected in these current files; later chapters provide the exhaustive per-file maps.

| File | What it implements and how |
| --- | --- |
| `package.json` | Declares the EditorLM extension, Activity Bar/panel, commands, configuration, supported VS Code version, build commands, and current product version. |
| `src/extension.ts` | Composes the extension's account, project, source, capability, usage, bridge, and UI services without creating a separate editor or chat. |
| `src/ui/panel.ts` | Renders the deliberately narrow setup/account/source-count panel and hands workflow decisions back to the agent. |
| `src/sources/sourceDiscovery.ts` | Discovers local evidence while excluding reserved/non-evidence trees and reporting likely misplaced files. |
| `src/sources/sourceRegistry.ts` | Maintains the local durable source state and generates the corpus navigation view. |
| `src/embedding/indexStore.ts` | Stores source chunks, provenance, vectors, and recovery/cache state in the project-local SQLite index. |
| `src/embedding/embeddingService.ts` | Coordinates exact local chunking, gateway embedding, checkpoints, reuse, and local semantic ranking. |
| `src/integrations/editorLmBridge.ts` | Connects the chosen agent's MCP process to the correct trusted local project and to narrow authenticated EditorLM services. |
| `src/capabilities/manager.ts` | Installs signed modular capabilities transactionally while preserving user-owned files. |
| `resources/project-shell/` | Supplies the local project structure, managed tools, navigation router, and small agent skill envelopes. |
| `gateway/account-service/` | Implements the independent EditorLM identity, account, allowance, admin, and browser flows. |
| `gateway/supabase/functions/embedding-gateway/` | Implements the only provider-facing source-text boundary: authenticated, metered embedding calls with no project store. |
| `gateway/skill-service/` | Delivers managed workflow guidance and signed capabilities without receiving the user's project corpus. |

See Chapters 5–8 and the Chapter 10 catalog before modifying any of these implementation areas.

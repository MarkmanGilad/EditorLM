# EditorLM Planning Outline

## Contents

- [Status](#status)
- [Implementation status](#implementation-status)
- [Approved product direction](#approved-product-direction)
- [The user experience to preserve](#the-user-experience-to-preserve)
- [Ordered planning work](#ordered-planning-work)
  - [1. Establish the shared language and MVP boundaries](#1-establish-the-shared-language-and-mvp-boundaries)
  - [2. Design the project lifecycle](#2-design-the-project-lifecycle)
  - [3. Specify the VS Code extension framework](#3-specify-the-vs-code-extension-framework)
  - [4. Specify local project storage and security](#4-specify-local-project-storage-and-security)
  - [5. Design source discovery and Source Processing](#5-design-source-discovery-and-source-processing)
  - [6. Design corpus research and evidence grounding](#6-design-corpus-research-and-evidence-grounding)
  - [7. Design Codex integration, skills, and agent behavior](#7-design-codex-integration-skills-and-agent-behavior)
  - [8. Design the Markdown writing workflow](#8-design-the-markdown-writing-workflow)
  - [9. Define quality, privacy, and evaluation criteria](#9-define-quality-privacy-and-evaluation-criteria)
  - [10. Create the technical implementation plan](#10-create-the-technical-implementation-plan)
  - [11. Plan later product stages without implementing them now](#11-plan-later-product-stages-without-implementing-them-now)
- [Decisions intentionally deferred](#decisions-intentionally-deferred)

## Status

The product concept and the numbered implementation-stage structure have been approved. This document records the enduring product direction, major decisions, and the remaining planning work. [Implementation Stages](Implementation/00_Overview.md) is the single authoritative build order and implementation-status record.

## Implementation status

Stages 1 through 4 are implemented locally:

1. Project Setup
2. Project Subject
3. Add Sources
4. Source Registration and Status

Stage 4 owns automatic source registration and status for every supported format. Stage 5 has an implementation plan for user-approved Codex processing of relevant sources, using originals when directly readable and Stage 6 parsed text otherwise. Stage 6 owns local format conversion and image-vision guidance. Stage 10 remains the final packaging and release-readiness stage; current development and testing use the VSIX directly. The detailed status and acceptance criteria for every stage belong in [Implementation Stages](Implementation/00_Overview.md), not in a second sequence here.

The draft [Corpus Navigation and Knowledge Architecture](Corpus_Navigation_and_Knowledge_Architecture.md) is the **central design document for EditorLM's main advantage**: it lets Codex understand and narrow a very large corpus without reading every source. It defines the Level A–D knowledge artifacts, progressive overview hierarchy, source-to-artifact links, and Codex reading order. All AI Source Processing, retrieval, summary, and verification decisions must follow this document; its open decisions must be resolved before AI Source Processing is implemented.

## Approved product direction

EditorLM is a local-first, source-grounded document workspace for students, academics, researchers, and industry professionals who write papers, reports, and other reference-heavy documents.

**Reuse-first rule:** before adding a feature, use the existing Codex, VS Code, or Git capability if it already provides the required behavior. EditorLM builds two differentiated layers: Source Processing, source retrieval, context-directed knowledge artifacts, and the bridge that makes them available to Codex; and optional workflow guidance through curated, editable Codex skill artifacts and project templates. It does not build a separate skill runtime.

- The first delivery is a VS Code extension written as one TypeScript/Node.js codebase.
- It will be designed to later ship inside a free, EditorLM-branded desktop editor based on Code - OSS.
- **Working documents are Markdown files.** Codex and the user plan, draft, review, and revise these `.md` files directly. DOCX, PDF, PPTX, and other formats are export deliverables, not editable working artifacts; users can ask Codex to create them using its existing capabilities, without EditorLM building a separate export feature.
- Users retain normal control of a project folder and its files. EditorLM adds organization, research, writing, and verification workflows.
- Git is an optional local version-history layer. EditorLM can work with an existing repository or offer to initialize one for snapshots, diffs, and reverts, but Git is never required. EditorLM does not build a separate version database.
- **Source files are separate input material.** The initial formats are selectable-text PDF, DOCX, PPTX, RTF, Excel, CSV, Markdown, plain text, and images. EditorLM processes these sources into extracted text, source locations, summaries, and retrieval data; it does not treat them as the project's editable working documents.
- Source text is extracted and stored locally. In the MVP, images and scanned pages use model vision for description or visible-text transcription. Dedicated OCR for long text-heavy images and scanned documents is deferred; model vision also handles diagrams, layouts, charts, and other visual content.
- Codex is the agent and performs all AI work: research decisions, general and context-directed summaries, image understanding, planning, drafting, reviewing, and revision.
- Embeddings are a separate capability. The MVP uses EditorLM-paid OpenAI `text-embedding-3-large` embeddings through a narrow EditorLM gateway; regardless of where vectors are computed, the vectors and retrieval index are stored locally in the project. The provider boundary remains replaceable after evaluation.
- The intended first-version model is that the user signs in to Codex with their own eligible ChatGPT account in Codex's existing VS Code panel. Codex owns and refreshes its authentication; EditorLM adds Source Processing and project capabilities rather than a second writing agent.
- A ChatGPT/Codex sign-in does not settle hosted-embedding billing. Users also create an EditorLM account, which authenticates only EditorLM-paid services. EditorLM owns all non-Codex provider keys and keeps them server-side; users do not manage extra provider accounts or keys.
- The MVP opens as an invite-only beta with a server-configured processing allowance and rate limit. EditorLM account sign-in uses passwordless email through a one-time code or magic link.
- The MVP validates the service before charging. Later paid plans will charge for EditorLM Source Processing and application value and add payment collection, usage dashboard, and quota policy separately from Codex subscription usage.

## The user experience to preserve

```text
Explorer + EditorLM       Markdown editor              Codex chat
workflow view             center                       right

sources/                  planning/plan.md             Codex skills
planning/                 or draft/article.md          Source/process status
draft/                                                 Setup button before initialization; then status and the next Codex prompt
```

The right panel is Codex's existing chat and review experience. EditorLM uses its own workflow section below the native Explorer tree for project/processing status and the exact prompt that starts the next Codex session. Its only workflow button is **Set Up EditorLM Project**, which opens local language setup and creates the project shell. Research, planning, drafting, review, verification, AI Source Processing, and embedding are initiated by Codex skills and approved local tools. These are optional guides, not a forced linear workflow. EditorLM does not depend on adding controls to Codex's own view.

Before the first Source Processing run, the user and Codex create an editable Markdown **Project Subject**, normally `planning/project_subject.md`. The user can develop it freely in Codex chat; Codex asks useful questions and writes it through its normal approval flow. EditorLM only selects and reads the saved artifact; it does not collect the context in a custom form or planning chat. The Project Subject records the theme, intended output, central question or thesis, role/perspective, audience, constraints, and important issues. The user can then immediately ask questions about their processed sources.

Source Processing is a staged, user-controlled workflow. Users can process new or changed sources, refresh Global Processing, or generate Context Processing for the full corpus, a folder, or individual documents. Existing context-directed summaries remain available for comparison unless the user deletes them.

Answers normally stay in Codex chat. When the user asks Codex to create or change a Markdown file, Codex uses its existing edit proposal and approval flow; EditorLM does not build a duplicate write or diff system.

## Ordered planning work

### 1. Establish the shared language and MVP boundaries

Create a project glossary before technical design. In particular, define and consistently use: workspace, project, source, corpus, source map, chunk, summary, retrieval, evidence, claim, source link, session, skill, draft, review, verify, and process.

Define the first MVP in terms of user-visible outcomes, explicit non-goals, acceptance criteria, and the first supported operating systems. Keep formal citation styles, dedicated OCR, payment collection, usage dashboard, legal-specific workflows, and custom EditorLM export features outside the initial delivery unless later approved. A narrow EditorLM account and embedding gateway are required to provide EditorLM-paid embeddings securely.

### 2. Design the project lifecycle

Specify the two entry points:

1. A new or empty folder is initialized as an EditorLM project.
2. An existing folder is initialized without losing the user's organization.

Initialization must:

- create missing standard folders such as `sources/`, `excluded/`, `knowledge/`, `planning/`, and `draft/`;
- create `.editorlm/` for generated local state;
- add a project `AGENTS.md` and editable default workflow skills;
- ask separately for conversation language and artifact language (English defaults), then write the choices into a generated, user-editable language policy in project `AGENTS.md`;
- scan existing files and propose categorization/moves;
- show all proposed moves for user approval before applying them;
- leave ambiguous files in place and flag them for the user.

Offer optional Git setup during initialization. If the folder is already a Git repository, preserve its configuration. If it is not, let the user initialize Git and preview the proposed `.gitignore` entries; do not initialize a repository, create commits, or revert files without the user's explicit request.

Decide the exact default skill files and project templates. Define how users inspect, edit, duplicate, add, enable, and disable them.

Define the initial work-context-artifact workflow before the first processing run. The user and Codex create and revise the artifact through their normal workflow; EditorLM asks only which saved Markdown artifact is active. It must contain enough information to direct evidence gathering without forcing the user to write a complete formal plan: intended output, central question or thesis, role/perspective, audience, constraints, and issues to explore. The user must be able to revise the artifact with Codex or create and select a new artifact when the same corpus is later used for a different purpose.

Define a proactive, optional sequence: the panel tells the user the short phrase that starts the next Codex session; Codex initializes the project, develops the Project Subject, and asks the user to add sources. Supported additions receive automatic, fast local Basic Source Processing, with no AI or provider request. Codex then assesses whether AI Source Processing is useful, proposes the smallest scope, and waits for user approval before running a local tool. After summaries exist, Codex separately assesses whether embedding would materially help and likewise waits for approval. A user may edit a project skill to waive those approval requests. Each Codex response ends with one clear next action. These prompts must never silently start AI processing, send material to providers, or bypass Codex's edit-approval flow.

Define the processing controls and their scope: process new/changed files; rebuild global processing; create context-directed processing; and apply any of these operations to the full corpus, a selected folder, or selected documents. Require clear confirmation before an operation replaces or deletes existing generated artifacts; otherwise preserve each context-directed summary as a separately identifiable result.

### 3. Specify the VS Code extension framework

Plan the extension as a single TypeScript/Node.js application with three pieces:

- **Extension host:** commands, workspace file access, project initialization, local persistence, processing orchestration, and authenticated access to the EditorLM embedding gateway.
- **EditorLM panel:** a separate, read-only workflow section below the native Explorer file tree for project and source-processing status plus the next Codex prompt. It has no action buttons and uses VS Code's public Explorer-view APIs rather than modifying Codex's chat view or duplicating Explorer's file tree.
- **Native VS Code editor and Explorer:** standard Markdown editing in the center and ordinary file management in the left Explorer.

Design against the public VS Code extension APIs and avoid unnecessary Microsoft-branded or proprietary dependencies, so the same extension can later be bundled in Code - OSS.

Explain the framework in plain language: VS Code supplies the editor, file tree, and Source Control view; Codex supplies the chat, reasoning, threads, skills, edit proposals, approvals, file reading, workspace search, Python, and file-writing behavior; Git supplies persistent history when enabled. EditorLM prepares the corpus, writes predictable local summaries and source pointers, and provides only persistent semantic retrieval when meaning-based search is useful. Do not add custom methods that duplicate ordinary Codex file or search operations.

Use Codex's existing VS Code extension as the supported integration boundary. EditorLM installs and opens its sidebar but does not send prompts, read threads, manage authentication, or implement a second chat. Codex manages its own ChatGPT sign-in and tokens; EditorLM never collects account passwords or ChatGPT tokens.

### 4. Specify local project storage and security

Define the boundary between readable knowledge artifacts and internal generated state. `docs/PROJECT_MAP.md` is Codex's navigation entry point and is linked from `AGENTS.md`; it points to the active Project Subject, corpus map, generated knowledge, working-document folders, and skills. `knowledge/` holds the user-inspectable corpus map, `GENERAL_SUMMARY.md` files, and task summaries. `.editorlm/` holds derived internal state such as extracted text, source metadata, chunks, embeddings/indexes, context-to-summary mappings, processing records, and removable logs. Do not duplicate Codex conversation history or thread storage.

Plan the local semantic-index design around one `.editorlm/index.sqlite` database for source metadata, exact source locations, chunks, processing records, and vector BLOBs. The MVP uses exact local dot-product ranking, not a separate vector database or SQLite vector extension. Validate it against the evaluation corpus before considering a native SQLite vector extension for larger scale. Do not build a duplicate keyword-search index: Codex uses its existing Python and workspace search tools against normalized extracted text.

Define what is ignored by version control by default, how the user deletes or rebuilds generated data, and how an index stays tied to the source-file version that produced it.

Define optional Git setup only: offer to initialize a repository and preview `.gitignore` entries during project initialization. Use VS Code's existing Source Control view and Git itself for status, diffs, commits, snapshots, and reverts. Without Git, rely on VS Code's ordinary undo and do not promise multi-version restore.

Do not store a user's Codex/ChatGPT credentials or EditorLM credentials in the workspace, `.editorlm/`, generated Markdown, or logs. EditorLM-owned provider keys stay only on the EditorLM server; the extension stores only the minimum secure EditorLM-account credential needed to authenticate to the gateway.

### 5. Design source discovery and Source Processing

Users add files through Windows or the normal VS Code Explorer, including nested folders below `sources/`. Documents deliberately outside the active corpus remain in root-level `excluded/`; they do not trigger placement alerts, enter a processing scope, or create persisted processing state. EditorLM detects additions and changes and automatically runs only fast, local Source Registration: status/format records plus directly readable-text validation where supported. It does no AI, provider, or billable work. Codex later assesses the smallest useful scope and waits for explicit approval before it creates summaries or other knowledge artifacts.

Before the first user-approved readable-text processing run, the user creates or revises the Project Subject with Codex. This artifact is an input to Codex's Context Processing, not merely later chat history. For example, a legal corpus processed for a defendant should produce different context-directed summaries than the same corpus processed for a plaintiff. The RAG index remains source-version data and is unchanged.

Specify this pipeline:

```text
New/changed files
  -> automatic local format detection and Basic Source Processing
  -> local source metadata and source locations where available
  -> Ready for AI Processing

Selected Project Subject + ready source scope
  -> extraction/understanding where Codex is needed
  -> chunking
  -> Codex general summaries and context-directed summaries
  -> embedding-provider vectors
  -> local corpus map and retrieval index
```

Plan per-format behavior, including readable paragraphs for RTF, rows/columns for CSV, workbook/sheet/cell locations for Excel, pages for PDFs, headings/paragraphs for DOCX and Markdown, and slide/speaker-note locations for PPTX. Stage 6 is split into independently approved and tested sub-stages: HTML, RTF, CSV, Excel, PDF, DOCX, PPTX, and images. Use Codex's existing document, PDF, presentation, and workspace-tool capabilities where approved; do not build a separate EditorLM extraction engine. Validate each format against representative source files and document fallbacks for unsupported variants. For images, scanned pages, diagrams, layouts, charts, and visual PPTX content, define the model-vision request path and mark its output as AI-derived visual interpretation or visible-text transcription. Dedicated OCR selection is a later product stage.

Separate source-version work from context work. Unchanged source files keep their normalized text, chunks, embeddings, corpus metadata, general summaries, and RAG index. When the user changes the initial context or creates a new context for the same corpus, Codex generates new context-directed summaries only; it does not rerun or adjust RAG. Preserve each context result unless the user explicitly replaces or deletes it.

Show processing progress, completed/failed files, actual token usage where the provider reports it, and a retry/reprocess control. Do not add cost estimates in the first version.

### 6. Design corpus research and evidence grounding

Treat [Corpus Navigation and Knowledge Architecture](Corpus_Navigation_and_Knowledge_Architecture.md) as the authoritative design for how Codex enters, narrows, and verifies the corpus. Its Level A overview, Level B general summaries, Level C context summaries, and Level D source material are not incidental generated files: together they are the product capability that makes EditorLM substantially more useful than an ordinary Codex workspace for a large document collection.

Define the corpus source map: a compact representation of what each source contains, used before opening original passages. For an ordinary question, Codex searches this map and the local retrieval index, then reads the relevant original passages before responding.

Define two summary layers per source. `GENERAL_SUMMARY.md` is generated during Global Processing and helps Codex navigate the corpus. A context-directed summary is generated in the same initial Source Processing run from the source plus the selected Project Subject; it is deliberately high-recall and records relevant qualifications, counterarguments, and source locations. Context-directed summaries are cached in `task_summaries/` with the source version and Project Subject that produced them. A new summary is generated later only when the user starts a materially different task or changes the Project Subject.

Before Codex proposes the first plan, require the `source-processing` skill to perform an **evidence-gap check**. It identifies material likely necessary for the active Project Subject but absent from the corpus, such as a law, contract, amendment, cited case, precedent, referenced paper, or primary source. Codex explains the gap and asks the user whether to add it, explicitly authorize a web search, or proceed without it. The same permission rule applies whenever a material gap arises during planning, drafting, review, or verification: Codex must never search, download, or use external material on its own.

Use normal workspace-relative paths in Codex prompts to point to individual files, folders, and project Markdown artifacts, for example `sources/Study.pdf`, `sources/literature/`, `planning/plan.md`, and `draft/article.md`. VS Code Explorer already provides **Copy Relative Path**; EditorLM does not need a custom `@` reference feature or a second chat composer.

Specify the source-link format for chat answers and proposed Markdown text. It must lead to the original file and as precise a location as the format supports. The verify skill must open the original material and check both that the reference identifies the intended source/location and that the cited material supports the nearby claim. Plan how the UI distinguishes direct source evidence, AI-extracted image text, incorrect or incomplete references, and unsupported or uncertain claims.

Formal bibliography styles (APA, MLA, Chicago, and similar) are not a verified MVP feature. The agent may help generate them, but the product guarantee is evidence links and preserved source metadata.

### 7. Design Codex integration, skills, and agent behavior

Use Codex threads and session history rather than creating a parallel EditorLM chat/session system. A new Codex thread can read the processed corpus and project files directly through ordinary Codex capabilities, and use EditorLM's semantic retrieval only when needed; it does not need a copied EditorLM conversation history.

Use Codex's existing sign-in and its existing model and reasoning-effort controls. Do not build a duplicate account, model-selection, or token-management interface.

Define the default workflow skills and their scope. The first guided-workflow skill is `project-context`: the EditorLM panel tells the user to type **Start Project Definition** in Codex, and the generated project `AGENTS.md` maps that phrase to `skills/project-context/SKILL.md`. Codex begins with one approved question and asks at most one focused follow-up at a time, only if the subject remains unclear; it does not conduct planning or a long questionnaire here. It creates a draft only after the user asks for one. The working artifact is normally `planning/project_subject.md`. It is followed by `source-processing`, which helps Codex decide whether the registered readable-text sources merit processing, recommends the smallest scope, and waits for the user's approval. Research, plan, draft, review, and verify follow after processing. When processing finishes, Codex gives the user a clear next action for a proposed first `planning/plan.md`; the user approves, updates, or rejects it through Codex's normal edit flow. The `plan` skill contains the document outline and section structure in one artifact and may be used after research or directly. Initialization copies these as editable complete skill folders into each project's `skills/` directory. Users can create or modify skills with Codex and reuse them by copying the folder to another project through VS Code Explorer. EditorLM provides clear prompt guidance, but it does not build a separate skill runtime, editor, skills database, or chat composer. A user-level library is later file-copy convenience only, subject to supported Codex discovery validation.

Specify agent approval boundaries using Codex's existing approval behavior: Codex may read project files and prepare edits; its own review/approval flow governs file writes. File moves during EditorLM initialization remain an EditorLM-specific operation and require the user's approval.

### 8. Design the Markdown writing workflow

Do not build a separate "save chat answer as Markdown" feature. The user asks Codex directly to create a Markdown file from its last answer or to add content to an existing artifact, using Codex's existing file-writing and approval flow.

EditorLM's responsibility is to make the relevant context-directed summaries, source pointers, and semantic retrieval available when Codex writes. Codex opens summaries and original sources with its normal tools. VS Code remains the Markdown editor, and Codex remains responsible for proposed file edits and conflict/review behavior.

Provide default Markdown templates such as `planning/project_subject.md` and `planning/plan.md` as optional project artifacts. The plan contains its own outline and section structure. Codex creates or edits them only when the user asks.

### 9. Define quality, privacy, and evaluation criteria

Build a small representative evaluation corpus before implementation grows. It should test:

- finding the correct source and passage for a research question;
- accurate source links and locations;
- reference verification: intended source, precise location, and actual support for the cited claim;
- distinguishing supported, uncertain, and unsupported claims;
- incremental processing after a file changes;
- `@`-reference scoping when supported, and workspace-relative-path fallback behavior;
- image-derived text/description labeling;
- Codex approval behavior for Markdown edits and EditorLM approval for file moves.
- optional Git initialization; version history, snapshots, and restores remain Git/VS Code responsibilities.

Define privacy disclosures clearly: local project data remains in the project; selected source text, chunks, and images are sent to Codex or the selected embedding provider only when their respective operation needs them; token usage is recorded locally where it is available. The first version should make this visible without blocking ordinary use after setup.

### 10. Create the technical implementation plan

The detailed, authoritative build order is the numbered [Implementation Stages](Implementation/00_Overview.md):

1. [Project Setup](Implementation/01_Project_Setup.md) — implemented
2. [Project Subject](Implementation/02_Project_Subject.md) — implemented
3. [Add Sources](Implementation/03_Add_Sources.md) — implemented
4. [Source Registration and Status](Implementation/04_Source_Discovery_and_Status.md) — implemented
5. [Processing Readable Text Sources](Implementation/05_Basic_Source_Processing.md) — guidance implemented; validate in a real Codex session
6. [Format Processing and Source Locations](Implementation/06_Format_Processing_and_Source_Locations.md)
7. [EditorLM Account and Embedding Gateway](Implementation/07_EditorLM_Account_and_Gateway.md)
8. [Embeddings and Semantic Retrieval](Implementation/08_Embeddings_and_Semantic_Retrieval.md)
9. [Contextual Knowledge and Verification](Implementation/09_Contextual_Knowledge_and_Verification.md)
10. [Evaluation, Privacy, and Packaging](Implementation/10_Evaluation_Privacy_and_Packaging.md)
11. [Protected Workflow Policy Service](Implementation/11_Protected_Workflow_Policy_Service.md)
12. [Production Deployment and Operations](Implementation/12_Production_Deployment_and_Operations.md)

Each stage needs a narrow scope, acceptance criteria, tests, documentation updates, and human review before the next stage.

The implementation stages do not replace the [Corpus Navigation and Knowledge Architecture](Corpus_Navigation_and_Knowledge_Architecture.md). That document is the cross-stage specification for EditorLM's core corpus advantage, and Stages 6, 8, and 9 must implement its artifact structure and Codex navigation behavior.

### 11. Plan later product stages without implementing them now

Keep these as separate future plans:

- packaged Code - OSS desktop distribution with EditorLM branding, theme, icon, and bundled extension;
- a custom EditorLM export engine or export UI for DOCX, PPTX, PDF, and other formats;
- formal citation formatting and reference-management integrations;
- dedicated OCR for long text-heavy images and scanned documents, plus richer document import;
- legal-specific workflows and data connectors;
- payment collection, usage dashboard, quotas, and EditorLM Source Processing/app pricing;
- local embedding models and other privacy/cost options.

## Decisions intentionally deferred

The next planning session must select or validate:

- validation of the chosen SQLite runtime with the supported VS Code and future Code - OSS environments;
- validation of Codex's existing source-extraction workflows and fallbacks for PDF/DOCX/PPTX variants;
- Codex IDE extension compatibility, licensing, usage-limit, and VS Code UI constraints;
- the local-model feasibility, pricing, and data-handling policy for later alternatives to the approved OpenAI embedding model;
- the EditorLM-account and embedding-gateway authentication, rate-limit, minimal usage-record, and deletion policy;
- the default Codex models, processing prompts, and safe request settings where configurable;
- the first operating-system support policy;
- the exact default skills/templates and their file layout;
- the source-link syntax and how it opens a file at a precise location;
- the initial token-usage display and processing-record format.

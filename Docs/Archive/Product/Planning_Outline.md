> **Archived 2026-09-19.** Historical record only; superseded by the Project Book (`Docs/Project_Book/`, Hebrew edition in `Docs/Project_Book_Hebrew/`). Do not implement, plan or cite current behaviour from this document.
> **הועבר לארכיב ב־19.09.2026.** מסמך היסטורי בלבד; ספר הפרויקט (`Docs/Project_Book/`, ובעברית `Docs/Project_Book_Hebrew/`) מחליף אותו. אין לממש, לתכנן או לצטט ממנו התנהגות נוכחית.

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

The product concept and the numbered implementation-stage structure have been approved. This document records the enduring product direction, major decisions, and the remaining planning work. [Implementation Stages](../Implementation/00_Overview.md) is the single authoritative build order and implementation-status record.

## Implementation status

This document does not track implementation status. The authoritative record is the
[implementation completion register](../Implementation/00_Overview.md), and release gates are in
[Release Readiness](../Operations/Release_Readiness.md). What follows is the enduring product direction
and the ordered planning decisions behind it.

## Approved product direction

EditorLM is a local-first, source-grounded document workspace for students, academics, researchers, and industry professionals who write papers, reports, and other reference-heavy documents.

**Reuse-first rule:** before adding a feature, use the existing Codex, VS Code, or Git capability if it already provides the required behavior. EditorLM builds two differentiated layers: Source Processing, source retrieval, combined source knowledge with optional approved later-context summaries, and the bridge that makes them available to Codex; and optional workflow guidance through curated, editable Codex skill artifacts and project templates. It does not build a separate skill runtime.

- The first delivery is a VS Code extension written as one TypeScript/Node.js codebase.
- It will be designed to later ship inside a free, EditorLM-branded desktop editor based on Code - OSS.
- **Working documents are normally Markdown files.** Codex and the user plan, draft, review, and revise these files directly. A user may instead begin from a preserved starter document in any safely usable local format. Separate files under `sources/examples/` may demonstrate the desired structure, tone, formatting, or visual result. Starter and example files are not evidence. DOCX and PPTX final deliverables use existing Codex capabilities; EditorLM does not build a separate export UI or document editor.
- Users retain normal control of a project folder and its files. EditorLM adds organization, research, writing, and verification workflows.
- Git is an optional local version-history layer. EditorLM can work with an existing repository or offer to initialize one for snapshots, diffs, and reverts, but Git is never required. EditorLM does not build a separate version database.
- **Source files are separate input material.** The initial formats are selectable-text PDF, DOCX, PPTX, RTF, Excel, CSV, Markdown, plain text, and images. EditorLM processes these sources into extracted text, source locations, summaries, and retrieval data; it does not treat them as the project's editable working documents.
- **Starter and example documents are separate from sources.** Files under `sources/starter/` are starting artifacts to develop; files under `sources/examples/` show desired output characteristics. Neither folder enters the corpus, summaries, embeddings, or evidence support unless the user separately adds a file to `sources/` for that purpose.
- Source text is extracted and stored locally. Images use model vision for non-text content; supported text-heavy images and scanned pages use Stage 10 local OCR plus agent review before canonical text is available.
- Codex is the agent and performs all AI work: research decisions, combined and approved later-context summaries, image understanding, planning, drafting, reviewing, and revision.
- Embeddings are a separate capability. The MVP uses EditorLM-paid OpenAI `text-embedding-3-large` embeddings through a narrow EditorLM gateway; regardless of where vectors are computed, the vectors and retrieval index are stored locally in the project. The provider boundary remains replaceable after evaluation.
- The user signs in to the selected agent host — Codex with a ChatGPT account, or Claude Code with a Claude account — in that host's own VS Code panel. The host owns and refreshes its authentication; EditorLM adds Source Processing and project capabilities rather than a second writing agent.
- A ChatGPT/Codex sign-in does not settle hosted-embedding billing. Users also create an EditorLM account, which authenticates only EditorLM-paid services. EditorLM owns all non-Codex provider keys and keeps them server-side; users do not manage extra provider accounts or keys.
- The beta is a free, e-mail self-signup service: each verified account receives a server-configured 2,000,000-token embedding grant with manual replenishment, no daily or weekly cap and a per-account rate limit. EditorLM account sign-in is passwordless e-mail with PKCE, completed on the account website and returned to the originating VS Code window.
- The beta validates the service before charging. Later paid plans will charge for EditorLM Source Processing and application value and add payment collection and quota policy separately from the agent subscription; see [Accounts and Billing — Future Plans](../Accounts_and_Billing/Future_Plans.md).

## The user experience to preserve

```text
Explorer + EditorLM       Markdown editor              Codex chat
setup/status view         center                       right

sources/                  work/<document-id>.PLAN.md             Codex skills
work/                 e.g. work/article.md         Source/process status
```

The right panel is Codex's existing chat and review experience. EditorLM uses its own compact section below the native Explorer tree for account registration, local project initialization, and file-registration counts. After initialization it shows only **Ask the agent how to continue**. Research, planning, drafting, review, verification, AI Source Processing, and embedding are guided by Codex skills and approved local tools. EditorLM does not detect stages, explain the workflow, or depend on adding controls to Codex's own view.

Before the first Source Processing run, the user and Codex create a compact Markdown **Project Subject**. Its prose body is one paragraph of 3–5 sentences and no more than 120 words, limited to the intended output, central question or thesis, relevant perspective or audience, and how sources should support the work. Codex writes it through the normal approval flow and reads its canonical marker when deciding what comes next. Detailed requirements remain in the original source and move into `work/<document-id>.PLAN.md` only when planning needs them.

Source Processing is a staged, user-controlled workflow. Users can process new or changed sources, reprocess an approved full corpus, folder or document scope, or approve a later-context summary for selected completed sources. Existing summaries remain available unless the user explicitly replaces or deletes them.

Answers normally stay in Codex chat. When the user asks Codex to create or change a Markdown file, Codex uses its existing edit proposal and approval flow; EditorLM does not build a duplicate write or diff system.

## Ordered planning work

### 1. Establish the shared language and MVP boundaries

Create a project glossary before technical design. In particular, define and consistently use: workspace, project, source, corpus, source map, chunk, summary, retrieval, evidence, claim, source link, session, skill, draft, review, verify, and process.

Define the first MVP in terms of user-visible outcomes, explicit non-goals, acceptance criteria, and the first supported operating systems. Keep formal citation styles, payment collection, usage dashboard, legal-specific workflows, and custom EditorLM export features outside the initial delivery unless later approved. Stage 10 adds dedicated local OCR as an approved source-processing capability. A narrow EditorLM account and embedding gateway are required to provide EditorLM-paid embeddings securely.

### 2. Design the project lifecycle

Specify the two entry points:

1. A new or empty folder is initialized as an EditorLM project.
2. An existing folder is initialized without losing the user's organization.

Initialization must:

- create the standard visible `sources/` and `work/` folders plus hidden `.editorlm/` state;
- create `.editorlm/` for generated local state;
- add a project `AGENTS.md` and editable default workflow skills;
- ask separately for conversation language and artifact language (English defaults), then write the choices into a generated, user-editable language policy in project `AGENTS.md`;
- scan existing files and propose categorization/moves;
- show all proposed moves for user approval before applying them;
- leave ambiguous files in place and flag them for the user.

Offer optional Git setup during initialization. If the folder is already a Git repository, preserve its configuration. If it is not, let the user initialize Git and preview the proposed `.gitignore` entries; do not initialize a repository, create commits, or revert files without the user's explicit request.

Decide the exact default skill files and project templates. Define how users inspect, edit, duplicate, add, enable, and disable them.

Define the initial work-context-artifact workflow before the first processing run. The user and Codex create and revise the artifact through their normal workflow. It must contain only enough information to orient evidence gathering: one paragraph of 3–5 sentences and no more than 120 words. It is not a formal plan or requirements record. Later skills never expand it; detail belongs in original sources, `work/<document-id>.PLAN.md`, or the relevant working artifact.

Define a proactive agent-led sequence: after the application records the two usage acknowledgements, initializes the project, and registers local files, the user asks Codex how to continue. Codex develops the Project Subject, proposes the smallest AI Source Processing scope, and waits for approval before reading it. After each source is fully processed, Codex embeds it automatically under the installation consent. Each response remains short and ends with one clear next action.

Define the processing controls and their scope: process new or changed files; reprocess an approved corpus, folder or document scope; and create a later-context summary for selected completed sources. Require clear confirmation before an operation replaces or deletes existing generated artifacts; otherwise preserve the combined summary and each approved later-context summary as separately identifiable results.

### 3. Specify the VS Code extension framework

Plan the extension as a single TypeScript/Node.js application with three pieces:

- **Extension host:** commands, workspace file access, project initialization, local persistence, processing orchestration, and authenticated access to the EditorLM embedding gateway.
- **EditorLM panel:** a separate initialization/status section below the native Explorer file tree. Before initialization it handles EditorLM account and local setup. Afterwards it shows account/file-registration counts plus **Ask the agent how to continue**, with no stage-specific prompts, workflow explanations, processing controls, or duplicate file tree.
- **Native VS Code editor and Explorer:** standard Markdown editing in the center and ordinary file management in the left Explorer.

Design against the public VS Code extension APIs and avoid unnecessary Microsoft-branded or proprietary dependencies, so the same extension can later be bundled in Code - OSS.

Explain the framework in plain language: VS Code supplies the editor, file tree, and Source Control view; Codex supplies the chat, reasoning, threads, skills, edit proposals, approvals, file reading, workspace search, Python, and file-writing behavior; Git supplies persistent history when enabled. EditorLM prepares the corpus, writes predictable local summaries and source pointers, and provides only persistent semantic retrieval when meaning-based search is useful. Do not add custom methods that duplicate ordinary Codex file or search operations.

Use Codex's existing VS Code extension as the supported integration boundary. EditorLM installs and opens its sidebar but does not send prompts, read threads, manage authentication, or implement a second chat. Codex manages its own ChatGPT sign-in and tokens; EditorLM never collects account passwords or ChatGPT tokens.

### 4. Specify local project storage and security

Define the boundary between readable knowledge artifacts and internal generated state. `.editorlm/PROJECT_MAP.md` is Codex's navigation entry point and is linked from `AGENTS.md`; it points to the active Project Subject, corpus map, generated knowledge, working-document folders, and skills. `.editorlm/knowledge/` holds the corpus map, combined `GENERAL_SUMMARY.md` files and optional approved summaries under `contexts/`. `.editorlm/` also holds derived internal state such as extracted text, source metadata, chunks, embeddings/indexes, processing records and removable logs. Do not duplicate Codex conversation history or thread storage.

Plan the local semantic-index design around one `.editorlm/index.sqlite` database for source metadata, exact source locations, chunks, processing records, and vector BLOBs. The MVP uses exact local dot-product ranking, not a separate vector database or SQLite vector extension. Validate it against the evaluation corpus before considering a native SQLite vector extension for larger scale. Do not build a duplicate keyword-search index: Codex uses its existing Python and workspace search tools against normalized extracted text.

Define what is ignored by version control by default, how the user deletes or rebuilds generated data, and how an index stays tied to the source-file version that produced it.

Define optional Git setup only: offer to initialize a repository and preview `.gitignore` entries during project initialization. Use VS Code's existing Source Control view and Git itself for status, diffs, commits, snapshots, and reverts. Without Git, rely on VS Code's ordinary undo and do not promise multi-version restore.

Do not store a user's Codex/ChatGPT credentials or EditorLM credentials in the workspace, `.editorlm/`, generated Markdown, or logs. EditorLM-owned provider keys stay only on the EditorLM server; the extension stores only the minimum secure EditorLM-account credential needed to authenticate to the gateway.

### 5. Design source discovery and Source Processing

Users add files through Windows or the normal VS Code Explorer, including nested folders below `sources/`. Documents deliberately outside the active corpus remain in `sources/excluded/`; they do not trigger placement alerts, enter a processing scope, or create persisted processing state. EditorLM detects additions and changes and automatically runs only fast, local Source Registration: status/format records plus directly readable-text validation where supported. It does no AI, provider, or billable work. Codex later assesses the smallest useful scope and waits for explicit approval before it creates summaries or other knowledge artifacts.

Before the first user-approved processing run, the user normally creates or revises the Project Subject with Codex. Every context known at that time is incorporated into the source's combined summary. For example, a legal corpus processed for a defendant should emphasize different relevant evidence than the same corpus processed for a plaintiff. The retrieval index remains source-version data.

Specify this pipeline:

```text
New/changed files
  -> automatic local format detection and Basic Source Processing
  -> local source metadata and source locations where available
  -> Ready for AI Processing

Selected Project Subject + ready source scope
  -> extraction/understanding where Codex is needed
  -> chunking
  -> one combined GENERAL_SUMMARY.md per source when required
  -> embedding-provider vectors
  -> local corpus map and retrieval index
```

Plan per-format behavior, including readable paragraphs for RTF, rows/columns for CSV, workbook/sheet/cell locations for Excel, pages for PDFs, headings/paragraphs for DOCX and Markdown, and slide/speaker-note locations for PPTX. Stage 6 is split into independently approved and tested sub-stages: HTML, RTF, CSV, Excel, PDF, DOCX, PPTX, and images. Use Codex's existing document, PDF, presentation, and workspace-tool capabilities where approved; do not build a separate EditorLM extraction engine. Validate each format against representative source files and document fallbacks for unsupported variants. For images, diagrams, layouts, charts, and visual PPTX content, define the model-vision request path and mark its output as AI-derived visual interpretation. Stage 10 separately owns local OCR selection and agent-reviewed text for scanned pages and text-heavy images.

Keep source versions and optional later-context work independent. Unchanged source files keep their normalized text, chunks, embeddings, corpus metadata, combined summaries and retrieval index. A context introduced after initial processing may receive a separate approved summary under `contexts/`; it does not rerun or adjust retrieval data. Preserve each result unless the user explicitly replaces or deletes it.

Show processing progress, completed/failed files, actual token usage where the provider reports it, and a retry/reprocess control. Do not add cost estimates in the first version.

### 6. Design corpus research and evidence grounding

Treat [Corpus Navigation and Knowledge Architecture](../Document_plan/Corpus_Navigation_and_Knowledge_Architecture.md) as the authoritative design for how Codex enters, narrows, and verifies the corpus. Its corpus map, Level B combined summaries, optional Level C later-context summaries, and Level D source material are not incidental generated files: together they are the product capability that makes EditorLM substantially more useful than an ordinary Codex workspace for a large document collection.

Define the corpus source map: a compact representation of what each source contains, used before opening original passages. For an ordinary question, Codex searches this map and the local retrieval index, then reads the relevant original passages before responding.

Define one combined initial summary per source. `GENERAL_SUMMARY.md` covers source-wide navigation and every context known during initial processing, with searchable headings and canonical line ranges. A separate high-recall summary under `contexts/<context-id>.md` is created only for a context introduced after initial processing and only with user approval. It retains the source version, qualifications, counterarguments, uncertainty and source locations without replacing the combined summary.

Offer an **evidence-gap check** before planning; perform it only when requested. It identifies material likely necessary for the active Project Subject but absent from the corpus, such as a law, contract, amendment, cited case, precedent, referenced paper, or primary source. Codex explains the gap and asks the user whether to add it, explicitly authorize a web search, or proceed without it. The same permission rule applies whenever a material gap arises during planning, drafting, or the combined review/verification: Codex must never search, download, or use external material on its own.

Use normal workspace-relative paths in Codex prompts to point to individual files, folders, and project Markdown artifacts, for example `sources/Study.pdf`, `sources/literature/`, `work/<document-id>.PLAN.md`, and `work/article.md`. VS Code Explorer already provides **Copy Relative Path**; EditorLM does not need a custom `@` reference feature or a second chat composer.

Specify the source-link format for chat answers and proposed Markdown text. It must lead to the original file and as precise a location as the format supports. The combined review/verification skill must open the original material and check both that the reference identifies the intended source/location and that the cited material supports the nearby claim. Plan how the workflow distinguishes direct source evidence, AI-extracted image text, incorrect or incomplete references, and unsupported or uncertain claims.

Formal bibliography styles (APA, MLA, Chicago, and similar) are not a verified MVP feature. The agent may help generate them, but the product guarantee is evidence links and preserved source metadata.

### 7. Design Codex integration, skills, and agent behavior

Use Codex threads and session history rather than creating a parallel EditorLM chat/session system. A new Codex thread can read the processed corpus and project files directly through ordinary Codex capabilities, and use EditorLM's semantic retrieval only when needed; it does not need a copied EditorLM conversation history.

Use Codex's existing sign-in and its existing model and reasoning-effort controls. Do not build a duplicate account, model-selection, or token-management interface.

Define the default workflow skills and their scope. When the user asks naturally how to continue, generated project `AGENTS.md` tells Codex to inspect canonical artifacts and route to the relevant managed skill. `project-subject` begins Project Definition when appropriate; **Start Project Definition** remains a supported activation phrase but is not supplied by the panel. Codex asks at most one focused follow-up at a time. `source-processing` normally recommends a scope and waits for approval; a direct instruction to process one named existing source approves only that scope. Plan, Draft, combined Review and Verify, and Finalize are the recommended writing order, not compulsory gates. A direct request for a later action is the user's choice to proceed: Codex notes the omitted recommendation once, continues in the same response, and never creates the omitted artifact automatically. Keep each task-specific writing skill under 250 words and place shared rules in canonical project guidance rather than repeating them. EditorLM provides the skill artifacts but does not build UI shortcuts, a stage detector, separate skill runtime, editor, skills database, or chat composer.

Specify agent approval boundaries using Codex's existing approval behavior: Codex may read project files and prepare edits; its own review/approval flow governs file writes. File moves during EditorLM initialization remain an EditorLM-specific operation and require the user's approval. Approved Source Processing covers Stage 10 local OCR and queued review for that source without per-page prompts.

### 8. Design the Markdown writing workflow

Do not build a separate "save chat answer as Markdown" feature. The user asks Codex directly to create a Markdown file from its last answer or to add content to an existing artifact, using Codex's existing file-writing and approval flow.

EditorLM's responsibility is to make the relevant combined or approved later-context summaries, source pointers and semantic retrieval available when Codex writes. Codex opens summaries and original sources with its normal tools. VS Code remains the Markdown editor, and Codex remains responsible for proposed file edits and conflict/review behavior.

Do not create a detailed Project Subject template. Once the subject is clear enough, Codex immediately creates the compact `work/PROJECT_SUBJECT.md` and asks the user to review the file; it does not add a separate ask-before-writing step. Codex creates `work/<document-id>.PLAN.md` only when the user requests planning. That request authorizes the write, and the plan becomes active immediately without a second approval. The plan contains the outline, detailed requirements, assumptions, and decisions that must not accumulate in the Project Subject.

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

The detailed, authoritative build order is the numbered [Implementation Stages](../Implementation/00_Overview.md):

The completion register in that document lists every stage, its delivered version and its state; this outline does not repeat them. The original planning order was Project Setup, Project Subject, Add Sources, Source Registration and Status, Processing Readable Text Sources, Format Processing and Source Locations, EditorLM Account and Embedding Gateway, Embeddings and Semantic Retrieval, Planning/Drafting/Verification/Delivery, OCR and Agent-Reviewed Text, Directed Document Retrieval (never planned), Evaluation/Privacy/Packaging (a standing gate), Server Skills and Protected Hosted Assets, and Production Deployment and Operations; later stages added the Word finalization route, the server impairment schedule, managed local operations through MCP, capability packages with agent selection, the accounts and billing track, macOS parity (deferred) and local project token usage.

Each stage needs a narrow scope, acceptance criteria, tests, documentation updates, and human review before the next stage.

The implementation stages do not replace the [Corpus Navigation and Knowledge Architecture](../Document_plan/Corpus_Navigation_and_Knowledge_Architecture.md). That document is the cross-stage specification for EditorLM's core corpus advantage, and Stages 5, 6, and 8 implement its artifact structure and Codex navigation behavior.

### 11. Plan later product stages without implementing them now

Keep these as separate future plans:

- packaged Code - OSS desktop distribution with EditorLM branding, theme, icon, and bundled extension;
- a custom EditorLM export engine or export UI for DOCX, PPTX, PDF, and other formats;
- formal citation formatting and reference-management integrations;
- richer document import beyond the planned Stage 10 OCR scope;
- legal-specific workflows and data connectors;
- payment collection, usage dashboard, quotas, and EditorLM Source Processing/app pricing;
- local embedding models and other privacy/cost options.

## Decisions intentionally deferred

Open technical and product decisions that were not settled by the delivered stages are collected in [Open Technical Decisions](../Future_Plans/Open_Technical_Decisions.md), so that this document can stay a record of the enduring direction.

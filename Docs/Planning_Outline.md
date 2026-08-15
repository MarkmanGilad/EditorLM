# EditorLM Planning Outline

## Status

The product concept has been approved. This document records the agreed direction and the order in which EditorLM should be planned. It is not yet an implementation specification or authorization to build the extension.

## Approved product direction

EditorLM is a local-first, source-grounded document workspace for students, academics, researchers, and industry professionals who write papers, reports, and other reference-heavy documents.

- The first delivery is a VS Code extension written as one TypeScript/Node.js codebase.
- It will be designed to later ship inside a free, EditorLM-branded desktop editor based on Code - OSS.
- The working document format is Markdown. DOCX, PPTX, PDF, and other exports are later capabilities.
- Users retain normal control of a project folder and its files. EditorLM adds organization, research, writing, and verification workflows.
- The initial source formats are selectable-text PDF, DOCX, Markdown, plain text, and images.
- Source text is extracted and stored locally. Images and scanned pages can be sent to a model for visual description or text transcription; a separate OCR system is not part of the first version.
- OpenAI API models provide summaries, embeddings, image understanding, and agent reasoning. Only material needed for a requested operation is sent to the API.
- The first version uses the user's own OpenAI API key. It will offer Auto model selection and optional user-selected model and reasoning effort.
- The later paid product will add EditorLM accounts, a usage dashboard, and pricing based on API usage plus an EditorLM margin.

## The user experience to preserve

```text
File Explorer             Markdown editor              EditorLM panel
left                      center                       right

sources/                  planning/outline.md          Chat sessions
planning/                 or draft/article.md          Workflow buttons
draft/                                                 Source/process status
```

The right panel contains free-form chat and shortcuts for common workflows such as Process Sources, Research, Plan, Outline, Draft, Review, and Verify. These are optional guides, not a forced linear workflow.

Users can immediately ask questions about their processed sources. When they choose to write, EditorLM can offer planning and a `requirements.md` file, but users may skip, alter, or resume stages at any time.

Answers normally stay in chat. EditorLM creates or changes a Markdown file only when the user requests it, then presents a diff for approval before writing the change.

## Ordered planning work

### 1. Establish the shared language and MVP boundaries

Create a project glossary before technical design. In particular, define and consistently use: workspace, project, source, corpus, source map, chunk, summary, retrieval, evidence, claim, source link, session, skill, draft, review, verify, and process.

Define the first MVP in terms of user-visible outcomes, explicit non-goals, acceptance criteria, and the first supported operating systems. Keep formal citation styles, OCR, cloud accounts, billing, legal-specific workflows, and export formats outside the initial delivery unless later approved.

### 2. Design the project lifecycle

Specify the two entry points:

1. A new or empty folder is initialized as an EditorLM project.
2. An existing folder is initialized without losing the user's organization.

Initialization must:

- create missing standard folders such as `sources/`, `planning/`, and `draft/`;
- create `.editorlm/` for generated local state;
- add a project `AGENTS.md` and editable default workflow skills;
- scan existing files and propose categorization/moves;
- show all proposed moves for user approval before applying them;
- leave ambiguous files in place and flag them for the user.

Decide the exact default skill files and project templates. Define how users inspect, edit, duplicate, add, enable, and disable them.

### 3. Specify the VS Code extension framework

Plan the extension as a single TypeScript/Node.js application with three pieces:

- **Extension host:** commands, workspace file access, project initialization, local persistence, processing orchestration, and OpenAI API access.
- **EditorLM panel:** a right-side VS Code webview/sidebar for chat, sessions, source status, process controls, workflow shortcuts, model settings, and diffs.
- **Native VS Code editor and Explorer:** standard Markdown editing in the center and ordinary file management in the left Explorer.

Design against the public VS Code extension APIs and avoid unnecessary Microsoft-branded or proprietary dependencies, so the same extension can later be bundled in Code - OSS.

Explain the framework in plain language: VS Code supplies the editor, file tree, commands, and sidebar location; EditorLM is an add-on that reads the open project folder, displays its own right-hand panel, and writes only approved changes back to ordinary files.

### 4. Specify local project storage and security

Define the `.editorlm/` directory structure. It must hold only generated, project-scoped state: extracted text, source metadata, summaries, chunks, embeddings/indexes, session history, processing records, and logs appropriate for the user to inspect or remove.

Plan the local database/index design. It needs to support source metadata, exact source locations, keyword search, semantic retrieval, incremental updates, and efficient lookup without requiring a separate installed service.

Define what is ignored by version control by default, how the user deletes or rebuilds generated data, and how an index stays tied to the source-file version that produced it.

Store the OpenAI API key only in VS Code Secret Storage, never in workspace files, `.editorlm/`, settings shared with the project, generated Markdown, or logs.

### 5. Design source discovery and preprocessing

Users add files through Windows or the normal VS Code Explorer, including nested folders below `sources/`. EditorLM detects additions and changes but does no billable processing until the user selects **Process Sources**.

Specify this pipeline:

```text
New/changed files
  -> local format detection and text extraction
  -> local source metadata and source locations
  -> chunking
  -> OpenAI summaries and embeddings
  -> local corpus source map and retrieval index
```

Plan per-format behavior, including pages and locations for PDFs, headings/paragraphs for DOCX and Markdown, and a clear "not extractable locally" state. For images, define the explicit model-vision request path and mark resulting text as AI-extracted from an image.

Show processing progress, completed/failed files, actual token usage, and a retry/reprocess control. Do not add cost estimates in the first version.

### 6. Design corpus research and evidence grounding

Define the corpus source map: a compact representation of what each source contains, used before opening original passages. For an ordinary question, the agent searches this map and the local retrieval index, then reads the relevant original passages before responding.

Define `@` mentions in chat. They must resolve individual files, folders, and project Markdown artifacts, for example `@Study.pdf`, `@sources/literature/`, `@planning/outline.md`, and `@draft/article.md`.

Specify the source-link format for chat answers and proposed Markdown text. It must lead to the original file and as precise a location as the format supports. Plan how the UI distinguishes direct source evidence, AI-extracted image text, and unsupported or uncertain claims.

Formal bibliography styles (APA, MLA, Chicago, and similar) are not a verified MVP feature. The agent may help generate them, but the product guarantee is evidence links and preserved source metadata.

### 7. Design chat sessions, skills, and agent behavior

Define local, project-scoped sessions. Users can create, rename, reopen, and delete sessions, like Codex. A new session has access to the processed corpus and project files but does not inherit another session's conversational history unless the user explicitly refers to its artifacts.

Define how a user chooses Auto or an explicit model and reasoning effort, and record the selection in the session history.

Define the default workflow skills and their scope. Typical starting skills are research, plan, outline, draft, review, and verify. They are visible as buttons/shortcuts and are also editable Markdown artifacts; free-form chat always remains available.

Specify agent approval boundaries: it may read project files and answer in chat; it may prepare a proposed Markdown change when asked; it may write only after the user accepts the displayed diff. File moves during initialization also require the user's approval.

### 8. Design the Markdown writing workflow

Define the user actions for creating a new Markdown artifact, saving a chat answer as Markdown, and adding/replacing content in an existing artifact.

Specify diff presentation, accept/reject behavior, conflict handling when the user edits a file while a proposal is open, and how the agent links a drafted claim back to its supporting sources.

Plan optional structured planning artifacts such as `planning/requirements.md`, `planning/outline.md`, and section plans. These are offered when useful, not required before research or drafting.

### 9. Define quality, privacy, and evaluation criteria

Build a small representative evaluation corpus before implementation grows. It should test:

- finding the correct source and passage for a research question;
- accurate source links and locations;
- distinguishing supported, uncertain, and unsupported claims;
- incremental processing after a file changes;
- `@` mention scoping;
- image-derived text/description labeling;
- safe Markdown diffs and file-move approval.

Define privacy disclosures clearly: local data remains in the project; selected text, chunks, and images are sent to OpenAI when an operation needs them; token usage is recorded locally. The first version should make this visible without blocking ordinary use after setup.

### 10. Create the technical implementation plan

Only after the previous decisions are documented, split the MVP into approved implementation stages. A sensible order is:

1. Extension scaffold, right sidebar, commands, and project initialization preview.
2. Local source discovery and Markdown/plain-text processing.
3. PDF/DOCX extraction and local persistence/indexing.
4. OpenAI API setup, secure key handling, embeddings, summaries, and token reporting.
5. Corpus research, `@` mentions, and evidence links.
6. Chat sessions, workflow skills, model/effort selection, and prompt orchestration.
7. Markdown proposal diffs and approved file writes.
8. Image understanding path, reliability handling, and evaluation suite.

Each stage needs a narrow scope, acceptance criteria, tests, documentation updates, and a human review before the next stage.

### 11. Plan later product stages without implementing them now

Keep these as separate future plans:

- packaged Code - OSS desktop distribution with EditorLM branding, theme, icon, and bundled extension;
- document export to DOCX, PPTX, PDF, and other formats;
- formal citation formatting and reference-management integrations;
- OCR and richer document import;
- legal-specific workflows and data connectors;
- accounts, hosted services, billing, usage dashboard, and API-cost-plus-margin pricing;
- local embedding models and other privacy/cost options.

## Decisions intentionally deferred

The next planning session must select or validate:

- the exact local database/vector-index library that packages reliably with a cross-platform VS Code extension;
- the exact local text-extraction libraries and their supported PDF/DOCX edge cases;
- the default OpenAI models, processing prompts, and safe API request settings;
- the first operating-system support policy;
- the exact default skills/templates and their file layout;
- the source-link syntax and how it opens a file at a precise location;
- the initial token-usage display and local history format.

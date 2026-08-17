# EditorLM Architecture

## Contents

- [Architecture principle](#architecture-principle)
- [Plain-language overview](#plain-language-overview)
- [Local components](#local-components)
- [Source Processing flow](#source-processing-flow)
- [Research and writing flow](#research-and-writing-flow)
- [Local data boundaries](#local-data-boundaries)
- [External services and credentials](#external-services-and-credentials)
- [The only additional retrieval capability](#the-only-additional-retrieval-capability)
- [Deliberate non-components](#deliberate-non-components)
- [Open technical decisions](#open-technical-decisions)

## Architecture principle

EditorLM is a **local source-processing and workflow-guidance layer around Codex**. It does not replace Codex's agent, chat, thread history, skills, file-edit proposals, approvals, or model controls. It does not replace VS Code's editor, Explorer, or Source Control view. It does not replace Git's version history.

EditorLM owns only the capabilities needed to make a large source corpus usable by Codex over time:

- project initialization and Source Processing controls;
- selected Project Subjects and context tracking;
- generated knowledge artifacts and source-location mappings;
- semantic embedding vectors and semantic retrieval;
- the bridge that exposes this prepared knowledge to Codex.
- curated, editable project skill artifacts and templates that guide artifact creation without replacing Codex skill execution.

## Plain-language overview

```mermaid
flowchart LR
    U["User"] --> V["VS Code"]
    V --> C["Codex App Server"]
    V --> E["EditorLM Extension"]
    E --> P["Source Processing"]
    P --> K["Local knowledge artifacts"]
    P --> I["Local semantic index"]
    E <--> C
    C --> K
    C --> I
    I --> S["Source files"]
    K --> S
    E --> G["EditorLM embedding gateway"]
    G -. "chunk batches only" .-> EP["Embedding provider"]
```

The user works in a normal VS Code folder. Codex is the work engine and uses its normal interface. EditorLM appears only where it adds value: initializing the project, reading a selected Project Subject, running Source Processing, showing processing status, providing semantic retrieval results with source pointers, and offering an optional skill-guided path for creating project artifacts.

## Local components

### VS Code

VS Code provides the workspace folder, file Explorer, Markdown editor, command system, Source Control view, and optional Git integration. EditorLM uses public extension APIs and remains compatible with a later Code - OSS distribution.

### EditorLM extension host

The TypeScript/Node.js extension host is the orchestration layer. It:

- creates and validates EditorLM project structure;
- consumes VS Code workspace-watcher signals and presents source status;
- starts requested Source Processing operations;
- writes generated knowledge artifacts and internal state locally;
- sends authenticated chunk batches to the EditorLM embedding gateway;
- exposes the local semantic retrieval capability to Codex, with source pointers in its results;
- installs default editable project skill folders and exposes optional shortcuts for them;
- provides the EditorLM workflow section in the Explorer sidebar and its commands.

It does not implement an LLM chat, document editor, custom skills runtime, skills database, version database, or custom Git client.

### Codex App Server

Codex App Server supplies the local Codex agent integration: managed ChatGPT sign-in, threads, streamed events, skills, agent approvals, and file-edit behavior. EditorLM communicates with this local process through the supported App Server protocol.

Codex performs all AI reasoning, including source reading, general summaries, context-directed summaries, image understanding, planning, drafting, reviewing, and revision. For PDF, DOCX, and PPTX source content, EditorLM orchestrates Codex's existing document/PDF/presentation/workspace tools rather than implementing its own parser. CSV and Excel receive dedicated, deterministic format stages so their row, column, workbook, sheet, and cell locations remain usable evidence pointers.

### Codex IDE sidebar

For the VS Code extension distribution, EditorLM declares the Codex IDE extension (`openai.chatgpt`) as an extension dependency. VS Code installs dependencies together with the EditorLM extension. When EditorLM activates, it activates Codex and opens Codex's existing sidebar. That sidebar remains Codex-owned: EditorLM does not implement a chat UI, manage ChatGPT authentication, or replace Codex thread history. The later App Server stage validates the deeper agent and skill integration boundary.

### EditorLM workflow section

The EditorLM panel appears below VS Code's native file tree in the Explorer sidebar by default. It is not a second chat client or a duplicate file tree. It contains only EditorLM-specific controls and status:

- Project initialization and current state
- The next suggested guided step
- **Process Sources** and its processing scope
- New/changed/failed source status and placement alerts
- Links to generated knowledge artifacts

Research, Plan, Draft, Review, and Verify remain Codex skills rather than panel controls.

The panel does not collect or edit the work context. The user and Codex create the selected Markdown artifact through Codex's ordinary conversation, skill, and file-writing workflow. Codex remains the independent right-side chat; EditorLM does not rely on modifying Codex's own view. It may never silently start processing, send source material to a provider, or apply a Codex edit.

Codex's chat, model selection, effort controls, edit proposals, and approvals remain Codex features.

### Local project storage

`knowledge/` contains readable project artifacts. `.editorlm/` contains generated internal state. Both remain inside the workspace; no separate database server or background service is required.

## Source Processing flow

```mermaid
flowchart TD
    B["Source files added or changed"] --> L["Automatic local Basic Source Processing"]
    L --> R["Ready local status / directly readable text"]
    A["Codex-created Project Subject"] --> C["User selects AI processing scope"]
    R --> C
    C --> D["Codex-assisted extraction where needed"]
    D --> E["Normalized local source text"]
    E --> F["Global Processing: corpus map and general summaries"]
    E --> G["Context Processing: high-recall context summaries"]
    E --> H["Chunks sent to EditorLM embedding gateway"]
    H --> I["Local semantic vectors and source map"]
    F --> J["knowledge/"]
    G --> J
    I --> K[".editorlm/"]
```

1. A supported file added or changed under `sources/` automatically receives only Basic Source Processing: watcher-backed detection, format/status records, and directly readable local-text validation where applicable. It makes no AI or network request.
2. The user selects an AI processing scope after selecting a Codex-created editable Project Subject for the first run.
3. Codex uses existing local capabilities to extract text and format-aware locations from the selected source files where extraction or vision is needed. For images and scanned pages in the MVP, Codex/model vision creates labeled visual interpretation or visible-text transcription.
4. EditorLM writes normalized text and source-location mappings to local internal state.
5. Codex creates a general summary and a context-directed summary; EditorLM saves them as readable knowledge artifacts.
6. EditorLM sends only normalized text chunks to the EditorLM embedding gateway, which calls the selected provider; the extension stores returned vectors locally.
7. EditorLM records the source version, context, processing type, and scope that produced each artifact.

For unchanged sources, a new context asks Codex to create a context-directed summary only. It does not rerun RAG work: normalized text, general summaries, chunks, semantic vectors, and the semantic index remain unchanged.

## Research and writing flow

```mermaid
sequenceDiagram
    participant User
    participant Codex
    participant EditorLM
    participant Files as Local project files

    User->>Codex: Ask a question or request a Markdown artifact
    Codex->>EditorLM: Request semantic source retrieval when needed
    EditorLM->>Files: Read local vectors, maps, and knowledge artifacts
    EditorLM-->>Codex: Relevant chunks and source locations
    Codex->>Files: Read original passages as needed
    Codex-->>User: Answer with source links or propose an edit
    User->>Codex: Approve or revise through Codex's normal flow
```

Exact-word search is not an EditorLM feature. Codex uses its existing Python and workspace-search tools against local normalized text. EditorLM's semantic index is used only when meaning-based retrieval improves the result.

## Local data boundaries

| Location | Contents | Ownership |
| --- | --- | --- |
| `sources/` | Original user source files | User |
| `excluded/` | User-managed documents deliberately outside the active corpus; no processing or index records | User |
| `docs/PROJECT_MAP.md` | Main Codex navigation file: links active Project Subject, corpus map, knowledge, working artifacts, and skills | EditorLM-generated, user-readable and editable |
| `planning/plan.md` | Main user/Codex plan containing the document outline and section structure | User and Codex |
| `planning/`, `draft/` | Markdown working documents | User and Codex |
| `knowledge/` | Corpus map, general summaries, context-directed summaries | EditorLM-generated but user-readable |
| `skills/`, `AGENTS.md` | Project Codex instructions and reusable skills | User-editable |
| `.editorlm/` | Normalized text, source mappings, and `index.sqlite` with vectors, chunks, and only the source-version/location links needed to keep retrieval correct | EditorLM internal state |
| `.git/` | Optional persistent history | Git |

EditorLM does not duplicate Codex thread history, credentials, Git history, VS Code editor state, or VS Code's file-discovery index. VS Code supplies live change notifications; SQLite preserves only the retrieval data and minimum version metadata needed across sessions.

## External services and credentials

### Codex

The user authenticates directly through Codex App Server's managed ChatGPT browser or device-code flow. Codex stores and refreshes the tokens. EditorLM never asks for a password and does not manage externally supplied ChatGPT tokens.

### EditorLM embedding gateway and provider

The EditorLM embedding gateway is the only MVP hosted EditorLM service. The user signs in to an EditorLM account so the extension can authenticate to this gateway. The gateway holds EditorLM's OpenAI key, sends only normalized chunk batches to OpenAI `text-embedding-3-large`, and returns vectors to the extension. The full source files, knowledge artifacts, and resulting vectors remain local. The provider boundary remains replaceable after evaluation.

EditorLM's provider key is server-side only—never packaged in the extension or exposed to the user. The gateway must retain only the minimal account and usage records needed for access control, abuse prevention, and later billing. The MVP uses invite-only access, a server-configured allowance and rate limit, and passwordless email sign-in. Payment collection and a user dashboard are later product work.

## The only additional retrieval capability

EditorLM should expose only the local semantic retrieval capability that Codex does not already provide:

| Capability | Purpose |
| --- | --- |
| `semantic_search_sources(query, scope?, limit?)` | Return the requested number of semantically relevant normalized chunks and their source pointers: source path, source version, and the precise page, slide, heading, paragraph, or text range when available. |

This result tells Codex where to look; it does not open or return the original source passage. Codex decides whether to retrieve, defines the query, scope, and result count, and can make additional refined calls. It then uses its normal file reading, Python, workspace search, and shell tools to read `CORPUS_MAP.md`, `GENERAL_SUMMARY.md`, context-directed summaries, normalized text, and the original source files. The EditorLM panel shows processing status to the user; Codex does not need a separate processing-status method.

## Deliberate non-components

- No custom LLM, chat service, or parallel thread/session database.
- No custom document editor, Markdown diff system, Git interface, or version database.
- No custom wrappers for reading source files, opening a source location, reading summaries, listing sources, or reporting status; these are ordinary Codex file operations or EditorLM panel information.
- No custom keyword index or duplicate file-search UI.
- No custom PDF/DOCX/PPTX extraction engine in the MVP.
- No dedicated OCR engine in the MVP.
- No general-purpose hosted corpus backend, hosted vector database, payment collection, or usage dashboard in the MVP. The narrow EditorLM account and embedding gateway are required MVP services.

## Open technical decisions

- Validation that the preferred SQLite runtime works across the supported VS Code/Code - OSS environments. Vector extensions are a later scale option, not an MVP dependency.
- EditorLM-account/gateway authentication, rate-limit, and deletion design.
- Concrete App Server tool-registration mechanism and the minimum supported Codex version.
- Validation corpus and success thresholds for Codex-assisted source extraction across PDF, DOCX, and PPTX variants.
- Source-location schema for pages, paragraphs, slides, and vision-derived content.
- First supported operating systems and any Codex App Server platform constraints.

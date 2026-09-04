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

- EditorLM account registration, project initialization, and automatic source registration;
- selected Project Subjects and context tracking;
- generated knowledge artifacts and source-location mappings;
- semantic embedding vectors and semantic retrieval;
- the bridge that exposes this prepared knowledge to Codex.
- curated managed workflow skills loaded whole from the authenticated EditorLM service through native Codex activation envelopes, plus editable local user skills and templates;
- protected impairment-schedule JSON and deterministic lookup hosted by the same authenticated service, with optional exact provision text extracted only on request from the retained local law HTML.

## Plain-language overview

```mermaid
flowchart LR
    U["User"] --> V["VS Code"]
    V --> C["Codex IDE extension"]
    V --> E["EditorLM Extension"]
    E --> P["Source Processing"]
    P --> K["Local knowledge artifacts"]
    P --> I["Local semantic index"]
    E -. "opens existing sidebar" .-> C
    C --> K
    C --> I
    I --> S["Source files"]
    K --> S
    E --> G["EditorLM embedding gateway"]
    G -. "chunk batches only" .-> EP["Embedding provider"]
```

The user works in a normal VS Code folder. Before EditorLM initializes that folder, the user creates or signs in to an active EditorLM account; this account gate is separate from Codex and has no project data. Codex is the work engine and uses its normal interface. The extension UI is deliberately narrow: account access, folder initialization, and local source-registration counts. Managed project skills, canonical artifacts, local tools, and retrieval data give Codex the knowledge needed to explain and perform later work.

## Local components

### VS Code

VS Code provides the workspace folder, file Explorer, Markdown editor, command system, Source Control view, and optional Git integration. EditorLM uses public extension APIs and remains compatible with a later Code - OSS distribution.

### EditorLM extension host

The TypeScript/Node.js extension host is the orchestration layer. It:

- creates and validates EditorLM project structure;
- consumes VS Code workspace-watcher signals and presents source status;
- installs the managed local tools that Codex may run after the required approval;
- writes generated knowledge artifacts and internal state locally;
- sends authenticated chunk batches to the EditorLM embedding gateway;
- exposes the local semantic retrieval capability to Codex, with source pointers in its results;
- bridges bounded impairment-schedule requests to the authenticated managed service and extracts one requested original-law provision locally when Codex selects `source` or `both`;
- installs default editable project skill folders;
- provides the EditorLM initialization/status section in the Explorer sidebar.

It does not implement an LLM chat, document editor, custom skills runtime, skills database, version database, or custom Git client.

### Codex IDE sidebar

For the VS Code extension distribution, EditorLM declares the Codex IDE extension (`openai.chatgpt`) as an extension dependency. VS Code installs dependencies together with the EditorLM extension. When EditorLM activates, it activates Codex and opens Codex's existing sidebar. That sidebar remains Codex-owned: EditorLM does not implement a chat UI, manage ChatGPT authentication, replace Codex thread history, or communicate with a Codex server protocol.

Codex performs all AI reasoning, including source reading, general summaries, context-directed summaries, image understanding, planning, drafting, reviewing, and revision. For PDF, DOCX, and PPTX source content, Codex uses its existing document/PDF/presentation/workspace capabilities rather than EditorLM implementing its own parser. CSV and Excel receive dedicated, deterministic format stages so their row, column, workbook, sheet, and cell locations remain usable evidence pointers.

### EditorLM initialization/status section

The EditorLM panel appears below VS Code's native file tree in the Explorer sidebar by default. Before initialization it handles the EditorLM account, folder selection, language choices, and project creation. After initialization it contains only:

- EditorLM account-registration state;
- concise counts for supported, registered, pending, failed, unsupported, excluded, and possibly misplaced files;
- a workspace-local **Clean view / Show EditorLM files** selector that changes only EditorLM-owned Explorer exclusions;
- one prominent **Ask the agent how to continue** direction.

The panel does not inspect `work/PROJECT_SUBJECT.md`, corpus completion markers, plans, or working documents. Its visibility selector only merges or removes EditorLM-owned entries in the current workspace's `files.exclude` setting; it never changes files, corpus state, or user-defined exclusions. Independently, project setup and upgrades merge `files.readonlyInclude` entries for EditorLM-managed envelopes, tools, templates, law data, `AGENTS.md`, and `PROJECT_MAP.md` to prevent accidental edits or Explorer deletion. This is UI protection, not a secrecy or operating-system security boundary, and it never covers user skills, sources, generated knowledge, settings, or work products. The panel does not choose a stage, display named prompts, explain the workflow, list source paths, link artifacts, restore workflow defaults, or expose processing controls. Research, Project Definition, Source Processing, embedding, Plan, Draft, Review, and Verify remain Codex-led through managed skills, canonical artifacts, and approved local tools.

Codex remains the independent right-side chat. EditorLM does not rely on modifying Codex's own view and may never silently start processing, send source material to a provider, or apply a Codex edit.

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
3. Codex uses local conversion tools for format-aware text and locations. Non-text images receive labeled visual interpretation; scanned pages and supported text-heavy images use deterministic local OCR plus queued Codex review.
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
| `.editorlm/PROJECT_MAP.md` | Main Codex navigation file: links active Project Subject, corpus map, knowledge, working artifacts, and skills | EditorLM-managed and replaced on update |
| `work/PLAN.md` | Main user/Codex plan containing the document outline and section structure | User and Codex |
| `work/` | Every editable or generated project artifact and format | User and Codex |
| `knowledge/` | Corpus map, general summaries, context-directed summaries | EditorLM-generated but user-readable |
| `AGENTS.md`, `.agents/skills/editorlm-*/` | Managed Codex router and native activation envelopes; complete managed bodies remain server-side | EditorLM-managed and replaced collision-safely on update |
| `.editorlm/PROJECT_SETTINGS.md`, `.editorlm/skills/user/` | Project-specific language/layout settings and user workflow customizations | Preserved on update; relevant user skills override overlapping defaults subject to safeguards |
| `.editorlm/` | Normalized text, source mappings, `index.sqlite`, and retained managed law source files without structured schedule JSON | EditorLM internal state |
| `.git/` | Optional persistent history | Git |

EditorLM does not duplicate Codex thread history, credentials, Git history, VS Code editor state, or VS Code's file-discovery index. VS Code supplies live change notifications; SQLite preserves only the retrieval data and minimum version metadata needed across sessions.

## External services and credentials

### Codex

The user authenticates in Codex's own VS Code panel. Codex stores and refreshes its authentication. EditorLM never asks for a password and does not manage ChatGPT tokens.

### EditorLM gateways and provider

The user signs in to one EditorLM account used by the embedding gateway and the managed service. The embedding gateway holds EditorLM's OpenAI key, sends only normalized chunk batches to OpenAI `text-embedding-3-large`, and returns vectors to the extension. The managed service returns complete protected skills and performs deterministic lookup over server-only impairment-schedule JSON. A schedule request contains only the minimum query or provision ID; it never contains a patient identifier, medical narrative, project document, or source file. The original law HTML and all project sources, knowledge artifacts, and resulting vectors remain local.

EditorLM's provider key is server-side only—never packaged in the extension or exposed to the user. The gateway must retain only the minimal account and usage records needed for access control, abuse prevention, and later billing. The MVP uses invite-only access, a server-configured allowance and rate limit, and passwordless email sign-in. Payment collection and a user dashboard are later product work.

## The only additional retrieval capability

EditorLM should expose only the local semantic retrieval capability that Codex does not already provide:

| Capability | Purpose |
| --- | --- |
| `semantic_search_sources(query, scope?, limit?)` | Return the requested number of semantically relevant normalized chunks and their source pointers: source path, source version, and the precise page, slide, heading, paragraph, or text range when available. |
| `search_impairment_schedule(query?, chapter?, provision_id?, limit?, view?)` | Search protected structured schedule data, or retrieve one selected provision as structured data, locally extracted original-law text, or both. |

This result tells Codex where to look; it does not open or return the original source passage. Codex decides whether to retrieve, defines the query, scope, and result count, and can make additional refined calls. It then uses its normal file reading, Python, workspace search, and shell tools to read `CORPUS_MAP.md`, `GENERAL_SUMMARY.md`, context-directed summaries, normalized text, and the original source files. The panel shows local file-registration counts and the project-shell visibility selector only; Codex reads processing artifacts directly when it needs processing status.

## Deliberate non-components

- No custom LLM, chat service, or parallel thread/session database.
- No custom document editor, Markdown diff system, Git interface, or version database.
- No custom wrappers for reading source files, opening a source location, reading summaries, listing sources, or reporting later workflow status; these are ordinary Codex file operations. The panel reports account/local file registration and controls only EditorLM-owned Explorer exclusions.
- No custom keyword index or duplicate file-search UI.
- No custom PDF/DOCX/PPTX extraction engine in the MVP.
- The Stage 10 Tesseract pipeline is implemented with Windows provisioning; Stage 12 owns deferred native macOS packaging and platform validation.
- No general-purpose hosted corpus backend, hosted vector database, payment collection, or usage dashboard in the MVP. The narrow EditorLM account, embedding gateway, complete-skill service, and impairment-schedule lookup are the hosted service boundary.

## Open technical decisions

- Validation that the preferred SQLite runtime works across the supported VS Code/Code - OSS environments. Vector extensions are a later scale option, not an MVP dependency.
- EditorLM-account/gateway authentication, rate-limit, and deletion design.
- Validation corpus and success thresholds for Codex-assisted source extraction across PDF, DOCX, and PPTX variants.
- Source-location schema for pages, paragraphs, slides, and vision-derived content.
- First supported operating systems and Codex IDE extension compatibility constraints.

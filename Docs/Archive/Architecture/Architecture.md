> **Archived 2026-09-19.** Historical record only; superseded by the Project Book (`Docs/Project_Book/`, Hebrew edition in `Docs/Project_Book_Hebrew/`). Do not implement, plan or cite current behaviour from this document.
> **הועבר לארכיב ב־19.09.2026.** מסמך היסטורי בלבד; ספר הפרויקט (`Docs/Project_Book/`, ובעברית `Docs/Project_Book_Hebrew/`) מחליף אותו. אין לממש, לתכנן או לצטט ממנו התנהגות נוכחית.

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

EditorLM is a **local source-processing and workflow-guidance layer around the agent host** — Codex, Claude Code in VS Code, or both, selected during setup. This document says "Codex" for the agent; everything applies equally to Claude Code. EditorLM does not replace the agent's chat, thread history, skills, file-edit proposals, approvals, or model controls. It does not replace VS Code's editor, Explorer, or Source Control view. It does not replace Git's version history.

EditorLM owns only the capabilities needed to make a large source corpus usable by Codex over time:

- EditorLM account registration, agent-host and capability-package selection, project initialization, and automatic source registration;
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

### Agent host

EditorLM declares no agent extension as a dependency. During setup the user selects Codex (`openai.chatgpt`), Claude Code, or both; the selected host is installed and verified through signed capability packages (`provider.codex`, `provider.claude-code`), and EditorLM registers its local MCP server with that host — a shared user-level entry for Codex, a project-local `.mcp.json` entry for Claude Code — and generates the matching router (`AGENTS.md` or `CLAUDE.md`) and native skill envelopes. The host's sidebar remains host-owned: EditorLM does not implement a chat UI, manage the host's authentication, replace its thread history, or speak its server protocol.

Codex performs all AI reasoning, including source reading, combined summaries, approved later-context summaries, image understanding, planning, drafting, reviewing, and revision. For PDF, DOCX, and PPTX source content, Codex uses its existing document/PDF/presentation/workspace capabilities rather than EditorLM implementing its own parser. CSV and Excel receive dedicated, deterministic format stages so their row, column, workbook, sheet, and cell locations remain usable evidence pointers.

### EditorLM initialization/status section

The EditorLM panel appears below VS Code's native file tree in the Explorer sidebar by default. Before initialization it handles the EditorLM account, folder selection, language choices, and project creation. After initialization it contains only:

- EditorLM account-registration state and an expandable token balance;
- concise counts for supported, registered, pending, failed, unsupported, excluded, and possibly misplaced files;
- one prominent **Ask the agent how to continue** direction;
- footer controls: Settings (components and languages), Account (My Account, Refresh balance, Sign out or change account) and Help (the Getting Started guide).

The panel does not inspect `work/PROJECT_SUBJECT.md`, corpus completion markers, plans, or working documents. EditorLM-owned `files.exclude` entries hide the managed envelope trees, routers, `.mcp.json` and `.editorlm/` internals in Explorer; `files.readonlyInclude` entries protect managed envelopes, tools, templates, law data, `AGENTS.md`/`CLAUDE.md` and `PROJECT_MAP.md` from accidental edits. This is UI protection, not a secrecy or operating-system security boundary, and it never covers user skills, sources, generated knowledge, settings, or work products. The panel does not choose a stage, display named prompts, explain the workflow, list source paths, link artifacts, restore workflow defaults, or expose processing controls. Research, Project Definition, Source Processing, embedding, Plan, Draft, Review, and Verify remain Codex-led through managed skills, canonical artifacts, and approved local tools.

Codex remains the independent right-side chat. EditorLM does not rely on modifying Codex's own view and may never silently start processing, send source material to a provider, or apply a Codex edit.

Codex's chat, model selection, effort controls, edit proposals, and approvals remain Codex features.

### Local project storage

`.editorlm/knowledge/` contains readable generated knowledge artifacts; the rest of `.editorlm/` contains generated internal state; `work/` holds the user's working documents. All remain inside the workspace; no separate database server or background service is required.

## Source Processing flow

```mermaid
flowchart TD
    B["Source files added or changed"] --> L["Automatic local Basic Source Processing"]
    L --> R["Ready local status / directly readable text"]
    A["Codex-created Project Subject"] --> C["User selects AI processing scope"]
    R --> C
    C --> D["Codex-assisted extraction where needed"]
    D --> E["Normalized local source text"]
    E --> F["Combined source summary with all initial contexts"]
    E --> G["Optional approved later-context summary"]
    E --> H["Chunks sent to EditorLM embedding gateway"]
    H --> I["Local semantic vectors and source map"]
    F --> J[".editorlm/knowledge/"]
    G --> J
    I --> K[".editorlm/index.sqlite"]
```

1. A supported file added or changed under `sources/` automatically receives only Basic Source Processing: watcher-backed detection, format/status records, and directly readable local-text validation where applicable. It makes no AI or network request.
2. The user selects an AI processing scope after selecting a Codex-created editable Project Subject for the first run.
3. Codex uses local conversion tools for format-aware text and locations. Non-text images receive labeled visual interpretation; scanned pages and supported text-heavy images use deterministic local OCR plus queued Codex review.
4. EditorLM writes normalized text and source-location mappings to local internal state.
5. Codex creates one combined summary for every source whose policy requires it. A separate later-context summary is created only after initial processing and with user approval.
6. EditorLM sends only normalized text chunks to the EditorLM embedding gateway, which calls the selected provider; the extension stores returned vectors locally.
7. EditorLM records the source version, context, processing type, and scope that produced each artifact.

For unchanged sources, a newly introduced context may receive a separately approved later-context summary. It does not rerun retrieval work: normalized text, the combined summary, chunks, semantic vectors, and the semantic index remain unchanged.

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
| `sources/excluded/` | Optional user-managed documents deliberately outside the active corpus; no processing or index records | User |
| `.editorlm/PROJECT_MAP.md` | Main Codex navigation file: links active Project Subject, corpus map, knowledge, working artifacts, and skills | EditorLM-managed and replaced on update |
| `work/PLAN.md` | Main user/Codex plan containing the document outline and section structure | User and Codex |
| `work/` | Every editable or generated project artifact and format | User and Codex |
| `.editorlm/knowledge/` | Corpus map, combined summaries, optional approved later-context summaries | EditorLM-generated but user-readable |
| `AGENTS.md`, `.agents/skills/editorlm-*/`, `CLAUDE.md`, `.claude/skills/editorlm-*/`, `.mcp.json` | Managed host routers, native activation envelopes and the Claude MCP registration for the selected hosts; complete managed bodies remain server-side | EditorLM-managed and replaced collision-safely on update |
| `.editorlm/PROJECT_SETTINGS.md`, `user Skills/` | Project-specific language/layout settings and user workflow customizations | Preserved on update; relevant user skills override overlapping defaults subject to safeguards |
| `.editorlm/` | Normalized text, source mappings, `index.sqlite`, capability state, the local usage ledger, and retained managed law source files without structured schedule JSON | EditorLM internal state |
| `.git/` | Optional persistent history | Git |

EditorLM does not duplicate Codex thread history, credentials, Git history, VS Code editor state, or VS Code's file-discovery index. VS Code supplies live change notifications; SQLite preserves only the retrieval data and minimum version metadata needed across sessions.

## External services and credentials

### Agent host

The user authenticates in the host's own VS Code panel (ChatGPT for Codex, Claude for Claude Code). The host stores and refreshes its authentication. EditorLM never asks for a password and does not manage those tokens.

### EditorLM gateways and provider

The user signs in to one free EditorLM account, created by e-mail self-signup inside the extension, used by the embedding gateway, the managed service and the account website (`app.editorlm.com`, where balance, usage history, credit requests and account closure live). The embedding gateway holds EditorLM's OpenAI key, sends only normalized chunk batches to OpenAI `text-embedding-3-large`, and returns vectors to the extension. The managed service returns complete protected skills and performs deterministic lookup over server-only impairment-schedule JSON. A schedule request contains only the minimum query or provision ID; it never contains a patient identifier, medical narrative, project document, or source file. The original law HTML and all project sources, knowledge artifacts, and resulting vectors remain local.

EditorLM's provider key is server-side only—never packaged in the extension or exposed to the user. The gateway retains only the account, ledger, security and usage records needed for access control, abuse prevention and later billing. The beta uses free self-signup with a server-configured 2,000,000-token grant, a per-account rate limit and passwordless e-mail sign-in with PKCE. Payment collection is later product work ([Accounts and Billing](../Accounts_and_Billing/01_Overview.md)).

## The only additional retrieval capability

EditorLM should expose only the local semantic retrieval capability that Codex does not already provide:

| Capability | Purpose |
| --- | --- |
| `semantic_search_sources(query, scope?, limit?)` | Return the requested number of semantically relevant normalized chunks and their source pointers: source path, source version, and the precise page, slide, heading, paragraph, or text range when available. |
| `search_impairment_schedule(query?, chapter?, provision_id?, limit?, view?)` | Search protected structured schedule data, or retrieve one selected provision as structured data, locally extracted original-law text, or both. |

This result tells Codex where to look; it does not open or return the original source passage. Codex decides whether to retrieve, defines the query, scope, and result count, and can make additional refined calls. It then uses its normal file reading, Python, workspace search, and shell tools to read `CORPUS_MAP.md`, `GENERAL_SUMMARY.md`, approved summaries under `contexts/`, normalized text, and the original source files. The panel shows local file-registration counts only; Codex reads processing artifacts directly when it needs processing status.

## Deliberate non-components

- No custom LLM, chat service, or parallel thread/session database.
- No custom document editor, Markdown diff system, Git interface, or version database.
- No custom wrappers for reading source files, opening a source location, reading summaries, listing sources, or reporting later workflow status; these are ordinary Codex file operations. The panel reports account/local file registration only.
- No custom keyword index or duplicate file-search UI.
- No custom PDF/DOCX/PPTX extraction engine in the MVP.
- The Stage 10 Tesseract pipeline is implemented with Windows provisioning; native macOS packaging and validation are deferred to Stage 23.
- No general-purpose hosted corpus backend, hosted vector database or payment collection. The EditorLM account and website, embedding gateway, complete-skill and capability service, and impairment-schedule lookup are the hosted service boundary.

## Open technical decisions

Windows x64 is the supported platform; macOS is deferred to Stage 23. Remaining evaluation-driven decisions are listed in [Open Technical Decisions](../Future_Plans/Open_Technical_Decisions.md).

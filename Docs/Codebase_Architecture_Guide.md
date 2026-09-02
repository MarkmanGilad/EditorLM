# EditorLM Codebase Architecture Guide

## Contents

- [1. What this application is](#1-what-this-application-is)
- [2. The runtime picture](#2-the-runtime-picture)
- [3. Repository structure](#3-repository-structure)
- [4. How VS Code loads and runs EditorLM](#4-how-vs-code-loads-and-runs-editorlm)
- [5. What happens in an EditorLM project](#5-what-happens-in-an-editorlm-project)
- [6. Source registration and local conversion](#6-source-registration-and-local-conversion)
- [7. The managed project instructions and skills](#7-the-managed-project-instructions-and-skills)
- [8. The EditorLM account and embedding gateway](#8-the-editorlm-account-and-embedding-gateway)
- [9. Files, classes, and modules](#9-files-classes-and-modules)
- [10. Build, tests, packaging, and release](#10-build-tests-packaging-and-release)
- [11. What is implemented and what is not](#11-what-is-implemented-and-what-is-not)

## 1. What this application is

EditorLM is a **VS Code extension**, not a separate editor and not a replacement for Codex. Its local code does four main things:

1. Adds an EditorLM section to VS Code's normal Explorer sidebar and a welcome page.
2. Creates a predictable local project structure, including `sources/`, user-facing Markdown files, and hidden `.editorlm/` working files.
3. Watches the workspace so it can register new source files locally and report project status.
4. Supplies instructions, local tools, and later an optional embedding service so Codex can work through a large corpus in a disciplined way.

Codex remains the agent that reads files, talks with the user, makes plans, writes Markdown, and decides when deeper processing or embedding would be useful. EditorLM does **not** programmatically send prompts to Codex or build a competing chat interface.

## 2. The runtime picture

```mermaid
flowchart LR
  U["User in VS Code"] --> E["VS Code Explorer + EditorLM panel"]
  E --> X["EditorLM extension\nout/src/extension.js"]
  X --> P["Local project files\nsources/, PROJECT_SUBJECT.md, .editorlm/"]
  X --> C["Existing Codex VS Code extension\nchat and agent work"]
  C --> P
  C -. "after user approval" .-> T["Local extraction tools\n.editorlm/tools/"]
  C -. "after installation consent" .-> G["EditorLM embedding gateway\nSupabase Edge Function"]
  G --> O["OpenAI embeddings API"]
  G --> S["Supabase Auth + SQL metadata\nno project content"]
```

There are two separate identity systems:

- **ChatGPT/Codex account:** authenticates the user to Codex. EditorLM does not read or manage it.
- **EditorLM account:** authenticates the user to EditorLM's future embedding service. It is passwordless email sign-in through Supabase. The extension stores the account session only in VS Code Secret Storage and silently renews an expired access token with its refresh token. It contains account and allowance data, not project documents.

The important privacy boundary is that the local project stays on the computer. Under the standing installation consent, the gateway receives only normalized text chunks or focused semantic-query text; it must not receive document paths, filenames, summaries, vectors, plans, or Codex conversations.

## 3. Repository structure

| Path | Purpose | Included in the VSIX? |
| --- | --- | --- |
| `package.json` | VS Code extension manifest, commands, settings, dependencies, build scripts, and package version. | Yes |
| `src/` | TypeScript source code for the extension. | No; compiled first |
| `src/gateway/` | **Local extension-side client code**: EditorLM passwordless account/session handling and pure validation rules for the narrow embedding request. It runs inside VS Code and never contains the OpenAI provider key. | Yes, after compilation under `out/src/gateway/` |
| `src/embedding/` | Deterministic local chunking, fingerprints, SQLite index/quote/job persistence, vector serialization, incremental reuse, query cache, and exact ranking. | Yes, after compilation |
| `src/mcp/` | Narrow stdio MCP server and local bridge client registered and approved by the single installation/first-run consent gate. | Yes, after compilation |
| `src/integrations/` | Codex sidebar integration plus explicit MCP configuration and the authenticated extension-host named-pipe bridge. | Yes, after compilation |
| `out/src/` | JavaScript compiled from `src/`. VS Code runs `out/src/extension.js`. | Yes |
| `test/` | Node automated tests for workflows, source conversion, and gateway rules. | No |
| `Docs/` | Product, stage, architecture, and development documentation. | No |
| `gateway/` | **Server-side deployment material**, not code run by VS Code: Supabase SQL migrations, Edge Function source, and deployment notes. Its Edge Function will hold the provider key and call the embedding API. | No; deployed separately to Supabase |
| `installer/` | Inno Setup definition, internal Windows launcher/PowerShell installer, and pinned private-runtime requirements. | No in the small VSIX |
| `scripts/` | Release-building helper scripts. | No |
| `skills/` | Development-only Codex skills used while building EditorLM. | No |
| `media/` | EditorLM visual assets, including the Explorer-view icon declared in `package.json`. | Yes |
| `release/` | Locally built VSIX and installer artifacts. | No |
| `AGENTS.md` | Instructions for developing this repository. It is not the file generated for an EditorLM user project. | No |
| `.vscodeignore` | Defines what must stay out of the VSIX. | Packaging input only |
| `tsconfig.json` | TypeScript compiler configuration. | No |
| `python-requirements-dev.txt` | Pinned Python libraries used to test local source extraction during development. | No |

The installed `.vsix` deliberately contains only `package.json` and the compiled `out/src/` runtime. This keeps development documents, tests, source files, local settings, and repository instructions out of the user installation.

## 4. How VS Code loads and runs EditorLM

### 4.1 The extension manifest: `package.json`

VS Code treats `package.json` as the extension's declaration file. Important fields are:

- `main: "./out/src/extension.js"`: the JavaScript entry point after compilation.
- `activationEvents: ["onStartupFinished", "onUri"]`: VS Code activates EditorLM after normal startup or for a registered EditorLM URI, including the nonce-bound single-window installer handoff.
- `capabilities.untrustedWorkspaces.supported: true`: EditorLM's setup UI and local registration metadata remain available in Restricted Mode. The extension does not disable Workspace Trust for the profile; source processing and external actions retain their normal approvals.
- `extensionDependencies`: requires Codex, the Hebrew-capable Office viewer, and Print. The PDF viewer is packaged inside EditorLM. The full installer force-reinstalls all three external dependencies so a stale or physically missing dependency cannot block EditorLM activation.
- `contributes.commands`: declares the internal commands `editorlm.initializeProject` and `editorlm.openWelcome`.
- `contributes.views.explorer`: declares the `editorlm.home` Webview View that appears as the EditorLM section below Explorer's standard file tree.
- `contributes.configuration`: declares the public Supabase project URL and publishable key used by the extension during testing and beta deployment, plus the default-on `editorlm.suppressMicrosoftWelcome` preference. These are not secrets.

VS Code reads this manifest before it executes any EditorLM code.

### 4.2 Activation: `src/extension.ts`

The exported `activate(context)` function is the extension's starting point. VS Code calls it once for an active window after the `onStartupFinished` event.

`context` is a VS Code object used to manage the extension's lifetime. Every watcher, command registration, and UI registration is placed in `context.subscriptions`. When the extension unloads or VS Code closes, VS Code disposes those subscriptions.

During activation EditorLM:

1. Sets VS Code's global `workbench.startupEditor` preference to `none` when `editorlm.suppressMicrosoftWelcome` is enabled (the default), and closes only VS Code's built-in Getting Started tab if VS Code restores it from the last window. This prevents Microsoft’s Welcome page competing with EditorLM’s welcome page. A policy-managed setting may prevent the preference update without blocking the extension.
2. Creates `EditorLmAccountService`, which knows how to start and finish EditorLM passwordless sign-in.
2. Creates `EditorLmPanelProvider`, which renders the EditorLM Explorer panel.
3. Registers URI handling for the passwordless `auth-callback`, PDF-page navigation, and the nonce-bound `installer-ready` activation handoff. The installer route opens Codex and EditorLM setup, then writes a one-use receipt proving that this extension host ran `activate()`.
4. Registers the panel provider under the manifest's `editorlm.home` view ID.
5. If a workspace folder is open, performs safe upgrade/migration work and registers already-existing source files.
6. Creates workspace file watchers.
7. Registers internal commands.
8. Opens or installs the existing Codex sidebar extension.
9. Schedules the EditorLM setup page only when the current folder is not initialized.

### 4.3 Events and callbacks

VS Code is event-driven. EditorLM does not run a permanent loop. Instead, VS Code calls its callback functions when something happens.

| Event source | Registration in code | Callback result |
| --- | --- | --- |
| VS Code finished starting | `activationEvents` in `package.json` | Calls `activate(context)`. |
| Single-window installer sends `installer-ready` | `onUri` plus `installerActivation.ts` | Activates EditorLM, opens Codex and setup, and writes the exact nonce receipt awaited by the installer. |
| Browser returns from email sign-in | `vscode.window.registerUriHandler(...)` | Reads the returned session, stores it in secure storage, refreshes the panel. |
| Explorer needs the EditorLM panel | `registerWebviewViewProvider("editorlm.home", provider)` | Calls `EditorLmPanelProvider.resolveWebviewView`. |
| User clicks a button inside the panel | `webview.onDidReceiveMessage(...)` | Starts sign-in, opens/selects a folder, shows language choices, or creates the project. |
| User runs an EditorLM command | `registerCommand(...)` | Opens the language picker and initializes, or opens the welcome page. |
| Any workspace file is created, changed, or deleted | `createFileSystemWatcher("**/*")` | Refreshes file counts; source files under `sources/` are locally registered after a short delay. |
| Startup delay expires | `setTimeout(...)` | Opens EditorLM welcome only when the folder is uninitialized. |

The 750 ms source delay is a **debounce**. A save or bulk move can produce several filesystem events; waiting briefly coalesces them before the serialized registration queue runs.

### 4.4 The EditorLM panel and Webview messages

The Explorer panel is a VS Code **Webview View**. It is a small HTML page rendered inside VS Code, not a separate browser window.

`src/ui/panel.ts` creates the HTML and JavaScript. Its JavaScript calls `acquireVsCodeApi()` and sends simple messages such as:

```text
{ command: "start-sign-in" }
{ command: "open-setup" }
{ command: "set-conversation", language: "Hebrew" }
{ command: "create-project" }
{ command: "set-clean-view" }
{ command: "show-editorlm-files" }
```

`EditorLmPanelProvider.resolveWebviewView()` receives those messages in TypeScript and performs the actual VS Code or filesystem operation. The HTML itself has no direct disk or network access.

The provider's `render()` method checks only whether the folder is initialized, reads the EditorLM account state, computes the local source inventory/registration counts, and reads the current workspace-local `files.exclude` state before replacing the panel HTML. It does not read `work/PROJECT_SUBJECT.md`, `CORPUS_MAP.md`, plans, or working documents. After initialization its only workflow direction is **Ask the agent how to continue**; the separate file selector changes only EditorLM-owned Explorer exclusions.

## 5. What happens in an EditorLM project

### 5.1 Initialization

When the user has an active EditorLM account and selects **Set Up EditorLM Project**, the panel collects two settings:

- Conversation language: English or Hebrew.
- Artifact language: English or Hebrew.

`initializeActiveProject()` in `extension.ts` calls `initializeProject()` in `projectInitializer.ts`. The initializer creates the visible `sources/` folder and the internal `.editorlm/` folders, then creates:

- Root `AGENTS.md`: a short route map for Codex.
- `work/PROJECT_SUBJECT.md` later, once the user and Codex agree it.
- `.editorlm/PROJECT_MAP.md`: the hidden map from the project purpose to sources, knowledge artifacts, working files, and skills.
- `.editorlm/WORK_LOG.md`: short agent-maintained handoff record for meaningful artifact changes.
- `.agents/skills/editorlm-<name>/SKILL.md`: managed native activation envelope; the complete instructions are loaded from the authenticated skill service.
- `.editorlm/skills/user/`: empty place for user-owned reusable skills.
- `.editorlm/tools/README.md` and local extraction scripts.
- `.editorlm/PROJECT_SETTINGS.md`: canonical conversation language, artifact language, and layout compatibility values.
- `.vscode/settings.json`: Explorer hiding rules and default file viewer associations.
- Root `.gitignore`: existing rules are preserved and `.editorlm/` is added once so normalized text, vectors, and internal state are not broadly staged by default.

Initialization finishes by scanning `sources/` and registering all supported formats locally. It does not summarize documents, embed them, use the web, or send content to an AI provider.

### 5.2 Initialization state and agent guidance

`src/core/projectWorkflow.ts` contains only the pure decision for whether the setup action is available. The extension considers a folder initialized when root `AGENTS.md` exists. It does not compute a later workflow state.

After initialization, Codex reads the managed `AGENTS.md` router, `.editorlm/PROJECT_SETTINGS.md`, `.editorlm/PROJECT_MAP.md`, relevant local user skills, native `editorlm-*` envelopes, and canonical project artifacts to determine what to recommend. Activating an EditorLM envelope calls the generic `get_skill(name)` MCP tool and receives the complete protected server body in one result. The completion marker in `.editorlm/knowledge/corpus/CORPUS_MAP.md` remains authoritative for Codex; `WORK_LOG.md` is only a handoff record. None of these later artifacts changes the application panel.

### 5.3 Opening an existing folder

When EditorLM activates in a folder that already has root `AGENTS.md`, it treats the folder as an initialized project. It runs safe, idempotent maintenance:

- Migrates old Project Map names when appropriate.
- Replaces legacy local managed-skill bodies with ownership-tracked native envelopes and refreshes managed extraction tools.
- Preserves user skills, sources, knowledge, drafts, and user-facing artifacts.
- Registers sources already in `sources/`.
- Refreshes the panel.

## 6. Source registration and local conversion

### 6.1 What happens automatically

`src/sources/sourceDiscovery.ts` determines which files count as supported sources using the shared registry in `src/shared/sourceFormats.ts`. It recognizes Markdown, text, common source-code and text-configuration files, HTML, RTF, CSV, Excel, PDF, DOCX, PPTX, and common image formats. Files under `sources/` may be in any subfolder.

It also identifies:

- Unsupported files under `sources/`.
- Supported files placed outside `sources/`, which produce a placement warning.
- Files under `.editorlm/excluded/`, which are deliberately ignored.
- Office temporary files beginning with `~$`, which are ignored.

`src/sources/basicProcessing.ts` performs automatic **Basic Source Processing**. For every supported file it records metadata in `.editorlm/state/source-registry.json`. For directly readable documents, source code, and text configuration it also reads locally as UTF-8, rejects null-byte content, and records character, line, and estimated-token counts. Approved special-format extraction adds the same readable-text metrics plus a structural-unit count. These metrics let the managed Source Processing skill recognize possible exceptionally long sources without making byte size the final decision. It does not create AI summaries.

Every registration attempt appends a content-free JSON line to `.editorlm/state/processing-log.jsonl`. This is operational history, different from the human-readable `WORK_LOG.md`.

### 6.2 What happens only with approval

The managed Source Processing skill tells Codex to assess the corpus and recommend a scope first. It must wait for explicit approval before it:

- Reads selected source content for AI work.
- Runs a local extractor.
- Creates overview or summary artifacts.
- Uses a provider or changes the environment.

For approved special formats, Codex reads `.editorlm/tools/README.md` and runs the documented local extractor. The generated `extract-source.py` script handles HTML/HTM, RTF, CSV, XLS/XLSX, selectable-text PDF, DOCX, and PPTX. It writes, without changing the original source:

```text
.editorlm/processed/<source-id>/parsed-text.txt
.editorlm/processed/<source-id>/location-map.json
```

The location map lets later work connect an extracted passage back to a page, slide, paragraph, sheet/cell, row, or other original location. Paginated maps retain both the legacy `page[N]` label and typed `sourcePath`/`pageNumber` fields.

Images use two paths after approval: Codex describes non-text visual content, while supported dense-text images use the managed readable-text tool and queued agent review before canonical text is published. In mixed paginated sources, selectable text is preserved and each remaining page can independently use local OCR or agent vision.

## 7. The managed project instructions and skills

Packaged managed Markdown lives under `resources/project-shell/`; complete server-only skill Markdown lives under `gateway/skill-service/skills/`. `src/project/projectAssets.ts` renders only declared layout/platform placeholders, installs ownership-tracked envelopes, and copies the remaining local assets. `src/project/projectInitializer.ts` coordinates setup, restoration, and migration.

There are two ownership areas:

| Location | Owner | Update behavior |
| --- | --- | --- |
| `.agents/skills/editorlm-*/` | EditorLM | Collision-safe managed native envelopes; hashes and ownership are recorded under `.editorlm/state/`. |
| `gateway/skill-service/skills/` | EditorLM server | Complete standalone skill bodies and references; excluded from the VSIX. |
| `.editorlm/skills/user/` | User | Preserved by updates. |
| `AGENTS.md`, `.editorlm/PROJECT_MAP.md`, `.editorlm/tools/README.md` | EditorLM | Replaced as complete managed assets on update or restoration. |
| `.editorlm/PROJECT_SETTINGS.md` | Project setup | Preserved during managed refresh; updated only when project settings or layout change. |
| `.editorlm/tools/` | EditorLM | Managed scripts; Codex should report a product defect rather than silently patch them in a user project. |
| User-facing files under `work/` and source knowledge | User and Codex | Preserved. |

The meaningful names and descriptions below remain visible in native discovery. Each envelope contains only loader instructions; the matching unchanged complete skill and references are delivered by the authenticated Python service:

- `project-subject`: guides the focused Project Subject conversation.
- `source-processing`: governs approval, local conversion, summaries, corpus map, and completion marker.
- `evidence-review`: checks processed evidence and potentially relevant registered-but-unprocessed sources before asking whether to process an existing source, add material, search with permission, or proceed with a stated limitation.
- `embedding`: automatically indexes completed sources and governs semantic retrieval under installation consent.
- `evidence-packet`: governs one approved section/source/page selection and the managed creation of a sectioned copied-page PDF, verified one-page covers, and provenance manifest; flat schema-version-1 selections remain supported.
- `plan`, `draft`, `review`, and `finalize`: concise writing and delivery instructions; `review` also handles verification requests.
- Finalize's `references/hebrew-docx.md` routes Hebrew or mixed Hebrew/English DOCX creation through the managed `build_hebrew_docx.py` module. It maps supported Markdown without literal list markers, rejects unsupported inline markup, derives direction from actual Hebrew text, validates technical filename fields, reuses template numbering, verifies generated text, and compares protected DOCX structure with the template.

Existing-project upgrades migrate the old settings record into `.editorlm/PROJECT_SETTINGS.md`, archive the pre-migration root guide once under `.editorlm/migrations/`, remove the legacy `.editorlm/skills/defaults/` body tree, and install managed envelopes only when ownership can be proven. They never delete unrelated native skills, user skills, sources, knowledge, or user-owned work.

## 8. The EditorLM account and embedding gateway

### 8.1 Why a gateway exists

The MVP embedding provider is OpenAI. Calling OpenAI directly from a VS Code extension would require placing an EditorLM provider key on every user's computer. That key could be copied and abused. The gateway solves this:

```mermaid
sequenceDiagram
  participant L as Local EditorLM extension
  participant A as Supabase Auth
  participant G as Edge Function
  participant D as Supabase SQL database
  participant O as OpenAI embeddings API

  L->>A: Passwordless email sign-in
  A-->>L: User session token
  L->>G: Approved chunks + session token
  G->>A: Verify the user
  G->>D: Reserve allowance tokens
  G->>O: Send chunks using server-side OPENAI_API_KEY
  O-->>G: Vectors + actual token usage
  G->>D: Complete usage record
  G-->>L: Vectors + usage only
```

The extension never receives the OpenAI key. The database never receives the source text chunks or vectors. It stores only enough information to decide whether an account may use embeddings and to measure allowed usage.

### 8.2 Plain-language SQL model

The SQL migrations are in `gateway/supasources/starter/migrations/`.

Think of `auth.users` as Supabase's built-in identity table. EditorLM adds these application tables:

| Table | One row means | Important columns |
| --- | --- | --- |
| `editorlm_accounts` | One EditorLM account for one authenticated user. | `id`, `status`, later billing identifiers/status. |
| `embedding_entitlements` | The current embedding allowance for that account. | allowed, used, and temporarily reserved token counts; optional period dates. |
| `embedding_requests` | One safe accounting record for one embedding request. | account ID, request UUID, request state, chunk count, reserved/actual tokens. |
| `embedding_rate_limits` | One short fixed-window beta throttle for one account. | window start, request count, and update time. |
| `editorlm_invites` | An invite-only beta invitation identified by email. | allowance amount, expiry, redemption time. |

There are intentionally **no columns for project name, source path, filename, source text, summary, vector, or Codex conversation**.

### 8.3 Why tokens are reserved before the provider call

An embedding request needs a small accounting transaction. If an account has 100 tokens remaining and two requests arrive at the same moment, both must not be allowed to spend 100 tokens.

The SQL functions solve this with a reservation lifecycle:

1. `consume_embedding_rate_limit()` atomically enforces the fixed beta request rate.
2. `reserve_embedding_request(...)` locks the entitlement row, checks that the account is active and has enough allowance, increments `reserved_tokens`, and creates or safely reactivates a `reserved` request record.
3. Only a newly created or reactivated reservation may proceed; an in-flight or completed duplicate returns `409` before provider use.
4. The Edge Function calls OpenAI.
5. On success, `complete_embedding_request(...)` verifies actual usage does not exceed the conservative UTF-8 byte reservation plus bounded per-chunk padding, moves actual usage into `used_tokens`, and marks the request `completed`.
6. On failure, `release_embedding_request(...)` subtracts the reserved amount and marks the request `released`.

The request UUID makes the operation safer to retry. The stored state prevents concurrent or completed duplicates from calling the provider, while a released request can proceed only after a new atomic reservation.

The functions use `security definer` because ordinary browser/extension clients are not allowed to read or write the tables directly. The function runs with narrowly defined database permission, but first obtains the current authenticated user with `auth.uid()` and always scopes the operation to that account.

### 8.4 Authentication path

`src/gateway/accountService.ts` contains class `EditorLmAccountService`.

1. The panel asks for an email address.
2. `startPasswordlessSignIn(email)` calls Supabase Auth's OTP endpoint with a callback URL: `vscode://editorlm.editorlm/auth-callback`.
3. The email link opens the browser, which forwards the session fragment to VS Code through the registered URI handler.
4. `completePasswordlessSignIn(uri)` extracts the access and refresh tokens and stores them using VS Code `SecretStorage`, not in the project files.
5. `state()` calls the SQL RPC `get_current_editorlm_account` to decide whether the signed-in account is `active` or still waiting for an invitation. Embedding calls do not repeat this status request: they obtain or refresh the secure session token, let the gateway check status/allowance, and refresh and retry exactly once after HTTP `401`.

The current beta flow has required Supabase settings (email delivery and redirect configuration) and has encountered test-email rate limits. It is not yet a completed production authentication system.

### 8.5 The Edge Function

`gateway/supasources/starter/functions/embedding-gateway/index.ts` is Deno code intended to run on Supabase, not in VS Code.

It accepts only HTTP `POST` with:

```json
{
  "requestId": "a UUID",
  "model": "text-embedding-3-large",
  "chunks": ["approved normalized text", "another chunk"]
}
```

It rejects extra fields, arbitrary models, empty chunks, oversized chunks, oversized batches, requests without an authenticated Supabase token, accounts above 30 authenticated attempts per minute, and duplicate in-flight/completed request IDs. It reserves a conservative UTF-8 byte upper bound plus eight tokens per chunk, calls OpenAI using the `OPENAI_API_KEY` stored only in Edge Function secrets, records actual usage only within that reservation, and returns vectors plus usage. If OpenAI fails, it releases the reservation so the request ID may be atomically reserved again.

`src/gateway/embeddingContract.ts` is the local TypeScript equivalent of those request and allowance rules. It has unit tests so policy mistakes can be caught before deployment.

### 8.6 Stage 7 verification and production follow-up

Stage 7's original invite-only beta slice is deployed and verified. The VS Code redirect URI, active beta invitation, OpenAI Edge Function secret, and deployed `embedding-gateway` were verified by one real, explicitly approved embedding request from an active EditorLM account. The command sent only the fixed harmless test sentence and returned a valid vector plus token usage.

The 2026-08-21 retry, multilingual reservation, settlement-cap, rate-limit, and client-latency hardening passes local regression tests. Its forward migration and matching Edge Function revision are not yet deployed; they must be deployed together and reverified before Stage 8 sends real source chunks.

Production follow-up belongs to Stage 14: configure custom SMTP delivery, monitoring, service policies, operational rate limiting, and support/recovery procedures. Stage 8 now implements the local vector store, explicit MCP tool boundary, quote/approval flow, and bounded recovery locally; the new migrations and Edge revision must be deployed before real corpus use.

## 9. Files, classes, and modules

### Extension runtime: `src/`

| File | Main responsibility | Important exported item or class |
| --- | --- | --- |
| `extension.ts` | Composition root: activation, VS Code registrations, account callback, panel wiring, and project setup. | `activate(context)`; private `EditorLmPanelProvider` class. |
| `core/projectWorkflow.ts` | Pure initialization-action decision; no VS Code UI or disk access. | `getPrimaryInitializationAction`. |
| `integrations/codexSidebar.ts` | Small adapter that finds, installs if missing, activates, and opens the existing Codex sidebar. | `ensureCodexSidebar`. |
| `integrations/installerActivation.ts` | Validates the single-window installer URI nonce and writes an exclusive temporary activation receipt. | `resolveInstallerActivationRequest`; `writeInstallerActivationReceipt`. |
| `integrations/codexMcpConfig.ts` and `codexMcpRegistration.ts` | Pure scoped TOML section handling plus explicitly confirmed install/removal of the stable local MCP runtime. | `addEditorLmMcpSection`, `enableEditorLmMcp`, `disableEditorLmMcp`. |
| `integrations/editorLmBridge.ts` | Authenticated named-pipe boundary that validates the active workspace and keeps SecretStorage/account calls inside VS Code. | `startEditorLmBridge`. |
| `mcp/server.ts` and `mcp/bridgeClient.ts` | Stdio MCP protocol and the narrow local client for project status, internal quoting, embedding, status, and search. | EditorLM MCP executable. |
| `embedding/` | Local corpus validation, chunking, fingerprints, SQLite index, quote/job state, stable retries, query cache, vector serialization, and exact cosine ranking. | `EditorLmEmbeddingService`, `EmbeddingIndexStore`, `chunkSource`, `rankByCosine`. |
| `project/projectInitializer.ts` | Coordinates project-shell creation, restoration, settings migration, managed tools, templates, and work log. | `initializeProject`, `restoreEditorLmWorkflowDefaults`, `upgradeProjectSubjectStartGuidance`. |
| `project/projectAssets.ts` | Copies and narrowly renders packaged project-shell Markdown assets, replaces the managed default-skill tree, and installs the explicit Python-tool manifest as raw bytes. | `refreshManagedProjectAssets`, `refreshManagedTools`, `renderManagedAsset`. |
| `project/projectFileVisibility.ts` | Pure merge and state logic for EditorLM's three workspace-local Explorer exclusions. | `applyProjectFileVisibility`, `getProjectFileVisibilityState`. |
| `sources/sourceDiscovery.ts` | Classifies workspace paths into supported sources, unsupported files, excluded items, and placement warnings without reading contents. | `collectSourceInventory`, `isSupportedSourcePath`. |
| `sources/basicProcessing.ts` | Records source metadata, validates direct text sources, preserves special-format extraction links, and writes registry/history files. | `processBasicTextSource`, `processExistingBasicTextSources`, `getBasicProcessingSummary`. |
| `sources/sourceReconciliation.ts` | Debounces and serializes workspace source-file changes before updating the local source registry. | `scheduleSourceReconciliation`, `SourceReconciliationState`. |
| `shared/sourceFormats.ts` | Defines the shared supported/direct-text extension registry and stable source-format categories used by registration and embedding. | `isSupportedSourcePath`, `isDirectTextSourcePath`, `getSourceFormat`. |
| `ui/panel.ts` | Produces the EditorLM Explorer webview HTML and its message protocol. | `getEditorLmPanelHtml`; data types `PanelAction`, `EditorLmPanelState`. |
| `ui/welcome.ts` | Produces the minimal EditorLM setup webview, opened automatically only until the folder is initialized. | `getWelcomeHtml`, `shouldShowWelcome`. |
| `ui/microsoftWelcome.ts` | Suppresses and closes only VS Code's built-in Getting Started view when configured. | `suppressMicrosoftWelcome`, `closeMicrosoftWelcomeTabs`. |
| `gateway/accountService.ts` | Passwordless sign-in client and secure session storage for the EditorLM account. | `EditorLmAccountService` class. |
| `gateway/embeddingContract.ts` | Validates the intentionally narrow embedding request sent to the hosted gateway. Allowance reservation remains authoritative in the gateway transaction. | `parseEmbeddingRequest`, `estimateEmbeddingReservationTokens`, `EditorLmEmbeddingGatewayError` class. |
| `gateway/embeddingGatewayClient.ts` | Narrow extension-side client for the hosted embedding function; validates chunk-only requests and validates returned vectors/usage. It does not initiate embeddings itself. | `EditorLmEmbeddingGatewayClient` class. |

### Tests: `test/`

| File | What it protects |
| --- | --- |
| `projectWorkflow.test.ts` | Project initialization, language behavior, initialization-only UI boundaries, watcher-driven source registration, source conversion, project upgrades, and extension integration boundaries. |
| `embeddingGatewayContract.test.ts` | Fixed-model request shape, safe allowance decisions, and rejection of unsafe gateway inputs. |

### Gateway: `gateway/supasources/starter/`

| File | What it does |
| --- | --- |
| `config.toml` | Supabase local/deployment configuration. |
| `migrations/202608180001_editorlm_gateway.sql` | Creates account, entitlement, request tables and safe reservation lifecycle functions. |
| `migrations/202608180002_editorlm_beta_accounts.sql` | Adds invites, creates account/entitlement records after Supabase Auth user creation, and exposes current account status through an RPC function. |
| `migrations/202608210001_editorlm_gateway_hardening.sql` | Adds safe multilingual reservation, settlement caps, retry-state handling, and the beta rate limit. |
| `migrations/202608220001_editorlm_embedding_recovery.sql` | Adds one bounded EditorLM-funded lost-response recovery without a second user-allowance charge. |
| `migrations/202608220002_editorlm_embedding_policy.sql` | Adds server-controlled model/pricing metadata for local account snapshots and quotes. |
| `functions/embedding-gateway/index.ts` | Deployable Deno Edge Function for authenticated, limited embedding requests. |
| `README.md` | Manual deployment and extension configuration instructions. |

### Other development folders

| Path | What it does |
| --- | --- |
| `Docs/Implementation/` | Stage specifications and the durable implementation handoff log. |
| `installer/` and installer build scripts | Windows and macOS beta release assembly; this is packaging work, not the normal VSIX runtime. |
| `skills/` | Skills used by Codex while developing the product, such as planning and review. They are different from skills generated inside a user project. |
| `python-requirements-dev.txt` | Development dependency list for testing HTML/Office/PDF/etc. extractors; production uses the smaller pinned list under `installer/` in one verified per-user private runtime. |

## 10. Build, tests, packaging, and release

The commands in `package.json` are:

| Command | Meaning |
| --- | --- |
| `npm run compile` | Runs TypeScript (`tsc`) and writes JavaScript to `out/`. |
| `npm test` | Compiles, then runs the Node tests in `out/test/`. |
| `npm run watch` | Keeps TypeScript compiling while code changes. Useful during F5 extension debugging. |
| `npm run package:vsix` | Tests then creates `release/editorlm-<version>.vsix`. |
| `npm run install:local` | Tests, packages, and force-installs the VSIX into local VS Code. |
| `npm run package:installer` | Builds the single-file `EditorLM-Setup-<version>.exe` around the VSIX with Inno Setup 6. |
| `npm run package:macos` | Builds the unsigned `EditorLM-Setup-<version>-macOS.zip` beta bundle with Unix executable permissions. |
| `npm run package:release` | Builds the matching VSIX plus Windows and macOS beta installers. |

For development testing, F5 starts an **Extension Development Host**: another VS Code window with the local compiled extension loaded. For persistent testing, install the VSIX. A normal VS Code window only uses the installed extension, not the code currently open in the development repository.

Increment `package.json` for real user-visible extension updates. Keep only the newest `editorlm-*.vsix` in `release/`. Development documentation edits alone do not need a new application release.

## 11. What is implemented and what is not

Implemented now:

- VS Code panel, welcome page, project setup, language selection, and project layout.
- Codex sidebar availability/opening.
- Source discovery, source placement warnings, local registry, and automatic direct-text validation.
- Approved local conversion for HTML, RTF, CSV, Excel, selectable-text PDF, DOCX, and PPTX.
- Universal typed page provenance, coherent cross-page chunk metadata, and page-aware semantic-search results.
- Per-page selectable/OCR/agent-vision routing and a managed original-page evidence-PDF builder with an auditable manifest.
- Managed project skills for subject definition, source processing, evidence review, and automatic embedding.
- Project work log and managed-workflow reset.
- Account/gateway code and database foundation.

Not complete yet:

- A deployed, end-to-end tested EditorLM gateway.
- Stage 8 hosted migration/function deployment and packaged real-project acceptance; its local embedding persistence, vector index, MCP tools, and semantic retrieval core are implemented.
- Detailed Research, Plan, Draft, Review, and Verify workflows.
- Complete representative OCR evaluation, then finish native macOS packaging and platform validation in Stage 12.
- Production installer, custom email SMTP, billing, payment webhooks, telemetry, support, and standalone Code - OSS application.

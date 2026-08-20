# EditorLM Codebase Architecture Guide

## Contents

- [1. What this application is](#1-what-this-application-is)
- [2. The runtime picture](#2-the-runtime-picture)
- [3. Repository structure](#3-repository-structure)
- [4. How VS Code loads and runs EditorLM](#4-how-vs-code-loads-and-runs-editorlm)
- [5. What happens in an EditorLM project](#5-what-happens-in-an-editorlm-project)
- [6. Source registration and local conversion](#6-source-registration-and-local-conversion)
- [7. The generated project instructions and skills](#7-the-generated-project-instructions-and-skills)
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
  C -. "after user approval" .-> G["EditorLM embedding gateway\nSupabase Edge Function"]
  G --> O["OpenAI embeddings API"]
  G --> S["Supabase Auth + SQL metadata\nno project content"]
```

There are two separate identity systems:

- **ChatGPT/Codex account:** authenticates the user to Codex. EditorLM does not read or manage it.
- **EditorLM account:** authenticates the user to EditorLM's future embedding service. It is passwordless email sign-in through Supabase. The extension stores the account session only in VS Code Secret Storage and silently renews an expired access token with its refresh token. It contains account and allowance data, not project documents.

The important privacy boundary is that the local project stays on the computer. The gateway receives only already-approved normalized text chunks when embedding is eventually used; it must not receive document paths, filenames, summaries, vectors, plans, or Codex conversations.

## 3. Repository structure

| Path | Purpose | Included in the VSIX? |
| --- | --- | --- |
| `package.json` | VS Code extension manifest, commands, settings, dependencies, build scripts, and package version. | Yes |
| `src/` | TypeScript source code for the extension. | No; compiled first |
| `src/gateway/` | **Local extension-side client code**: EditorLM passwordless account/session handling and pure validation rules for the narrow embedding request. It runs inside VS Code and never contains the OpenAI provider key. | Yes, after compilation under `out/src/gateway/` |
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
- `activationEvents: ["onStartupFinished"]`: VS Code activates EditorLM after its main workbench has started.
- `extensionDependencies`: asks VS Code to have Codex, a PDF viewer, and an Office viewer available.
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
3. Registers a URI handler for `vscode://editorlm.editorlm/auth-callback`. This is how the browser returns a completed EditorLM sign-in to VS Code.
4. Registers the panel provider under the manifest's `editorlm.home` view ID.
5. If a workspace folder is open, performs safe upgrade/migration work and registers already-existing source files.
6. Creates workspace file watchers.
7. Registers internal commands.
8. Opens or installs the existing Codex sidebar extension.
9. Schedules the EditorLM welcome page after every VS Code window start or reload, including for initialized projects.

### 4.3 Events and callbacks

VS Code is event-driven. EditorLM does not run a permanent loop. Instead, VS Code calls its callback functions when something happens.

| Event source | Registration in code | Callback result |
| --- | --- | --- |
| VS Code finished starting | `activationEvents` in `package.json` | Calls `activate(context)`. |
| Browser returns from email sign-in | `vscode.window.registerUriHandler(...)` | Reads the returned session, stores it in secure storage, refreshes the panel. |
| Explorer needs the EditorLM panel | `registerWebviewViewProvider("editorlm.home", provider)` | Calls `EditorLmPanelProvider.resolveWebviewView`. |
| User clicks a button inside the panel | `webview.onDidReceiveMessage(...)` | Starts sign-in, shows language choices, creates the project, copies a prompt, or restores defaults. |
| User runs an EditorLM command | `registerCommand(...)` | Opens the language picker and initializes, or opens the welcome page. |
| `PROJECT_SUBJECT.md` is created, changed, or deleted | `createFileSystemWatcher("**/PROJECT_SUBJECT.md")` | Refreshes the panel so the next workflow step changes. |
| Any workspace file is created, changed, or deleted | `createFileSystemWatcher("**/*")` | Refreshes status; source files are locally registered after a short delay; user-facing artifact changes are added to `WORK_LOG.md`. |
| Startup delay expires | `setTimeout(...)` | Opens EditorLM welcome only when the folder is uninitialized. |

The 750 ms source delay and 500 ms work-log delay are **debounces**. A save operation often produces several filesystem events. Waiting briefly cancels duplicate timers and processes one final change instead of repeating work.

### 4.4 The EditorLM panel and Webview messages

The Explorer panel is a VS Code **Webview View**. It is a small HTML page rendered inside VS Code, not a separate browser window.

`src/ui/panel.ts` creates the HTML and JavaScript. Its JavaScript calls `acquireVsCodeApi()` and sends simple messages such as:

```text
{ command: "start-sign-in" }
{ command: "open-setup" }
{ command: "set-conversation", language: "Hebrew" }
{ command: "create-project" }
```

`EditorLmPanelProvider.resolveWebviewView()` receives those messages in TypeScript and performs the actual VS Code or filesystem operation. The HTML itself has no direct disk or network access.

The provider's `render()` method recomputes the current workflow snapshot, account state, and local source inventory, then replaces the panel HTML. This is why the panel changes after a project is initialized, after the subject is approved, or when sources are added.

## 5. What happens in an EditorLM project

### 5.1 Initialization

When the user has an active EditorLM account and selects **Set Up EditorLM Project**, the panel collects two settings:

- Conversation language: English or Hebrew.
- Artifact language: English or Hebrew.

`initializeActiveProject()` in `extension.ts` calls `initializeProject()` in `projectInitializer.ts`. The initializer creates the visible `sources/` folder and the internal `.editorlm/` folders, then creates:

- Root `AGENTS.md`: a short route map for Codex.
- Root `PROJECT_SUBJECT.md` later, once the user and Codex agree it.
- `.editorlm/PROJECT_MAP.md`: the hidden map from the project purpose to sources, knowledge artifacts, working files, and skills.
- `.editorlm/WORK_LOG.md`: short automatic record of artifact changes.
- `.editorlm/skills/defaults/<name>/SKILL.md`: managed default instructions.
- `.editorlm/skills/user/`: empty place for user-owned reusable skills.
- `.editorlm/tools/README.md` and local extraction scripts.
- `.editorlm/state/project-settings.json`: language choices.
- `.vscode/settings.json`: Explorer hiding rules and default file viewer associations.

Initialization finishes by scanning `sources/` and registering all supported formats locally. It does not summarize documents, embed them, use the web, or send content to an AI provider.

### 5.2 Workflow state

`src/core/projectWorkflow.ts` turns a small snapshot into the message and Codex prompt displayed by the panel:

| Snapshot condition | Next panel guidance |
| --- | --- |
| No root `AGENTS.md` | Set up the project. |
| No agreed `PROJECT_SUBJECT.md` | Type `Start Project Definition` in Codex. |
| Subject agreed, no corpus completion marker | Type `Assess Source Processing`. |
| Corpus map contains `editorlm_source_processing: complete` | Type `Review Evidence Gaps`. |

The completion marker in `.editorlm/knowledge/corpus/CORPUS_MAP.md` is authoritative. `WORK_LOG.md` helps people resume work, but it is not allowed to decide whether source processing finished.

### 5.3 Opening an existing folder

When EditorLM activates in a folder that already has root `AGENTS.md`, it treats the folder as an initialized project. It runs safe, idempotent maintenance:

- Migrates old Project Map names when appropriate.
- Refreshes managed default skills and managed extraction tools.
- Preserves user skills, sources, knowledge, drafts, and user-facing artifacts.
- Registers sources already in `sources/`.
- Refreshes the panel.

## 6. Source registration and local conversion

### 6.1 What happens automatically

`src/sources/sourceDiscovery.ts` determines which files count as supported sources. It recognizes Markdown, text, HTML, RTF, CSV, Excel, PDF, DOCX, PPTX, and common image formats. Files under `sources/` may be in any subfolder.

It also identifies:

- Unsupported files under `sources/`.
- Supported files placed outside `sources/`, which produce a placement warning.
- Files under `.editorlm/excluded/`, which are deliberately ignored.
- Office temporary files beginning with `~$`, which are ignored.

`src/sources/basicProcessing.ts` performs automatic **Basic Source Processing**. For every supported file it records metadata in `.editorlm/state/source-registry.json`. For Markdown and plain text it also safely reads the text only to validate UTF-8, detect null bytes, and record character and line counts. It does not create AI summaries.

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

The location map lets later work connect an extracted passage back to a page, slide, paragraph, sheet/cell, row, or other original location.

Images are different: Codex may describe a chart, diagram, photograph, or short visible label after approval. If an image is primarily long or dense text, it must stop; dedicated OCR is not implemented yet.

## 7. The generated project instructions and skills

The code that generates project files is in `src/project/projectInitializer.ts`.

There are two ownership areas:

| Location | Owner | Update behavior |
| --- | --- | --- |
| `.editorlm/skills/defaults/` | EditorLM | Refreshed by EditorLM updates and reset by **Restore EditorLM Workflow Defaults**. |
| `.editorlm/skills/user/` | User | Preserved by updates and reset. |
| `.editorlm/tools/` | EditorLM | Managed scripts; Codex should report a product defect rather than silently patch them in a user project. |
| User-facing files such as `PROJECT_SUBJECT.md`, plans, drafts, and source knowledge | User and Codex | Preserved. |

The managed skills are:

- `project-context`: guides the focused Project Subject conversation.
- `source-processing`: governs approval, local conversion, summaries, corpus map, and completion marker.
- `evidence-review`: identifies missing essential sources and asks whether to add them, search with permission, or proceed without them.
- `embedding`: governs the separate approval decision for semantic retrieval.
- `research`, `plan`, `draft`, `review`, and `verify`: short foundational instructions. Their detailed workflows have not been designed yet.

`projectInitializer.ts` also contains upgrade functions. These are needed because an existing EditorLM project may have been created by an older extension version. The upgrade functions add or replace only marked EditorLM-managed blocks and avoid deleting sources and user-owned work.

## 8. The EditorLM account and embedding gateway

### 8.1 Why a gateway exists

The planned embedding provider is OpenAI. Calling OpenAI directly from a VS Code extension would require placing an EditorLM provider key on every user's computer. That key could be copied and abused. The gateway solves this:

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

The SQL migrations are in `gateway/supabase/migrations/`.

Think of `auth.users` as Supabase's built-in identity table. EditorLM adds three application tables:

| Table | One row means | Important columns |
| --- | --- | --- |
| `editorlm_accounts` | One EditorLM account for one authenticated user. | `id`, `status`, later billing identifiers/status. |
| `embedding_entitlements` | The current embedding allowance for that account. | allowed, used, and temporarily reserved token counts; optional period dates. |
| `embedding_requests` | One safe accounting record for one embedding request. | account ID, request UUID, request state, chunk count, reserved/actual tokens. |
| `editorlm_invites` | An invite-only beta invitation identified by email. | allowance amount, expiry, redemption time. |

There are intentionally **no columns for project name, source path, filename, source text, summary, vector, or Codex conversation**.

### 8.3 Why tokens are reserved before the provider call

An embedding request needs a small accounting transaction. If an account has 100 tokens remaining and two requests arrive at the same moment, both must not be allowed to spend 100 tokens.

The SQL functions solve this with a reservation lifecycle:

1. `reserve_embedding_request(...)` locks the entitlement row, checks that the account is active and has enough allowance, increments `reserved_tokens`, and creates a `reserved` request record.
2. The Edge Function calls OpenAI.
3. On success, `complete_embedding_request(...)` moves the reserved amount into `used_tokens`, saves the provider's actual token count, and marks the request `completed`.
4. On failure, `release_embedding_request(...)` subtracts the reserved amount and marks the request `released`.

The request UUID makes the operation safer to retry. If the same request reaches the database twice, the stored request record prevents double charging.

The functions use `security definer` because ordinary browser/extension clients are not allowed to read or write the tables directly. The function runs with narrowly defined database permission, but first obtains the current authenticated user with `auth.uid()` and always scopes the operation to that account.

### 8.4 Authentication path

`src/gateway/accountService.ts` contains class `EditorLmAccountService`.

1. The panel asks for an email address.
2. `startPasswordlessSignIn(email)` calls Supabase Auth's OTP endpoint with a callback URL: `vscode://editorlm.editorlm/auth-callback`.
3. The email link opens the browser, which forwards the session fragment to VS Code through the registered URI handler.
4. `completePasswordlessSignIn(uri)` extracts the access and refresh tokens and stores them using VS Code `SecretStorage`, not in the project files.
5. `state()` calls the SQL RPC `get_current_editorlm_account` to decide whether the signed-in account is `active` or still waiting for an invitation.

The current beta flow has required Supabase settings (email delivery and redirect configuration) and has encountered test-email rate limits. It is not yet a completed production authentication system.

### 8.5 The Edge Function

`gateway/supabase/functions/embedding-gateway/index.ts` is Deno code intended to run on Supabase, not in VS Code.

It accepts only HTTP `POST` with:

```json
{
  "requestId": "a UUID",
  "model": "text-embedding-3-large",
  "chunks": ["approved normalized text", "another chunk"]
}
```

It rejects extra fields, arbitrary models, empty chunks, oversized chunks, oversized batches, and requests without an authenticated Supabase token. It then reserves tokens, calls OpenAI using the `OPENAI_API_KEY` stored only in Edge Function secrets, records final usage, and returns vectors plus usage. If OpenAI fails, it releases the reservation.

`src/gateway/embeddingContract.ts` is the local TypeScript equivalent of those request and allowance rules. It has unit tests so policy mistakes can be caught before deployment.

### 8.6 Stage 7 verification and production follow-up

Stage 7 is complete for the invite-only beta. The VS Code redirect URI, active beta invitation, OpenAI Edge Function secret, and deployed `embedding-gateway` were verified by one real, explicitly approved embedding request from an active EditorLM account. The command sent only the fixed harmless test sentence and returned a valid vector plus token usage.

Production follow-up belongs to Stage 12: configure custom SMTP delivery, monitoring, service policies, operational rate limiting, and support/recovery procedures. Stage 8 may now connect its local vector store to this narrow gateway, while retaining the existing approval requirement for every embedding operation.

## 9. Files, classes, and modules

### Extension runtime: `src/`

| File | Main responsibility | Important exported item or class |
| --- | --- | --- |
| `extension.ts` | Composition root: activation, VS Code registrations, filesystem events, welcome, account callback, panel wiring, project setup. | `activate(context)`; private `EditorLmPanelProvider` class. |
| `core/projectWorkflow.ts` | Pure workflow-state decision rules; no VS Code UI or disk access. | `getWorkflowState`, `isProjectSubjectAgreed`, `getPrimaryWorkflowAction`. |
| `integrations/codexSidebar.ts` | Small adapter that finds, installs if missing, activates, and opens the existing Codex sidebar. | `ensureCodexSidebar`. |
| `project/projectInitializer.ts` | Creates/restores/upgrades the generated project shell, project `AGENTS.md`, skills, tool docs, settings, map, and work log. | `initializeProject`, `restoreEditorLmWorkflowDefaults`, `upgradeProjectSubjectStartGuidance`. |
| `project/sourceExtractor.ts` | Contains the source text of the generated Python extractor script. Keeping it here lets the extension refresh the managed project tool. | `buildSourceExtractorScript`. |
| `project/workLog.ts` | Decides which user-facing file changes belong in the work log and appends concise automatic entries. | `isWorkLoggablePath`, `appendAutomaticFileChange`. |
| `sources/sourceDiscovery.ts` | Classifies workspace paths into supported sources, unsupported files, excluded items, and placement warnings without reading contents. | `collectSourceInventory`, `isSupportedSourcePath`. |
| `sources/basicProcessing.ts` | Records source metadata, validates direct text sources, preserves special-format extraction links, and writes registry/history files. | `processBasicTextSource`, `processExistingBasicTextSources`, `getBasicProcessingSummary`. |
| `ui/panel.ts` | Produces the EditorLM Explorer webview HTML and its message protocol. | `getEditorLmPanelHtml`; data types `PanelAction`, `EditorLmPanelState`. |
| `ui/welcome.ts` | Produces the EditorLM welcome webview, shown after every window start or reload, with simple open-folder/Explorer messages. | `getWelcomeHtml`, `shouldShowWelcome`. |
| `gateway/accountService.ts` | Passwordless sign-in client and secure session storage for the EditorLM account. | `EditorLmAccountService` class. |
| `gateway/embeddingContract.ts` | Pure validation and allowance policy shared conceptually with the future hosted gateway. | `parseEmbeddingRequest`, `assessEmbeddingAllowance`, `EditorLmEmbeddingGatewayError` class. |
| `gateway/embeddingGatewayClient.ts` | Narrow extension-side client for the hosted embedding function; validates chunk-only requests and validates returned vectors/usage. It does not initiate embeddings itself. | `EditorLmEmbeddingGatewayClient` class. |

### Tests: `test/`

| File | What it protects |
| --- | --- |
| `projectWorkflow.test.ts` | Project initialization, language behavior, panel output, workflow transitions, watcher-driven source registration, source conversion, project upgrades, and extension integration boundaries. |
| `embeddingGatewayContract.test.ts` | Fixed-model request shape, safe allowance decisions, and rejection of unsafe gateway inputs. |

### Gateway: `gateway/supabase/`

| File | What it does |
| --- | --- |
| `config.toml` | Supabase local/deployment configuration. |
| `migrations/202608180001_editorlm_gateway.sql` | Creates account, entitlement, request tables and safe reservation lifecycle functions. |
| `migrations/202608180002_editorlm_beta_accounts.sql` | Adds invites, creates account/entitlement records after Supabase Auth user creation, and exposes current account status through an RPC function. |
| `functions/embedding-gateway/index.ts` | Deployable Deno Edge Function for authenticated, limited embedding requests. |
| `README.md` | Manual deployment and extension configuration instructions. |

### Other development folders

| Path | What it does |
| --- | --- |
| `Docs/Implementation/` | Stage specifications and the durable implementation handoff log. |
| `installer/` and `scripts/build-installer.ps1` | Windows installer experiment and release assembly; this is later packaging work, not the normal VSIX runtime. |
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

For development testing, F5 starts an **Extension Development Host**: another VS Code window with the local compiled extension loaded. For persistent testing, install the VSIX. A normal VS Code window only uses the installed extension, not the code currently open in the development repository.

Increment `package.json` for real user-visible extension updates. Keep only the newest `editorlm-*.vsix` in `release/`. Development documentation edits alone do not need a new application release.

## 11. What is implemented and what is not

Implemented now:

- VS Code panel, welcome page, project setup, language selection, and project layout.
- Codex sidebar availability/opening.
- Source discovery, source placement warnings, local registry, and automatic direct-text validation.
- Approved local conversion for HTML, RTF, CSV, Excel, selectable-text PDF, DOCX, and PPTX.
- Managed project skills for subject definition, source processing, evidence review, and embedding approval.
- Project work log and managed-workflow reset.
- Account/gateway code and database foundation.

Not complete yet:

- A deployed, end-to-end tested EditorLM gateway.
- Local embedding persistence, vector index, and semantic retrieval (Stage 8).
- Detailed Research, Plan, Draft, Review, and Verify workflows.
- OCR for long text images and non-selectable PDFs.
- Production installer, custom email SMTP, billing, payment webhooks, telemetry, support, and standalone Code - OSS application.

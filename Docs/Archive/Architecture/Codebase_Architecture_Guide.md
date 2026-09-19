> **Archived 2026-09-19.** Historical record only; superseded by the Project Book (`Docs/Project_Book/`, Hebrew edition in `Docs/Project_Book_Hebrew/`). Do not implement, plan or cite current behaviour from this document.
> **הועבר לארכיב ב־19.09.2026.** מסמך היסטורי בלבד; ספר הפרויקט (`Docs/Project_Book/`, ובעברית `Docs/Project_Book_Hebrew/`) מחליף אותו. אין לממש, לתכנן או לצטט ממנו התנהגות נוכחית.

# EditorLM Codebase Architecture Guide

## Contents

- [1. What this application is](#1-what-this-application-is)
- [2. The runtime picture](#2-the-runtime-picture)
- [3. Repository structure](#3-repository-structure)
- [4. How VS Code loads and runs EditorLM](#4-how-vs-code-loads-and-runs-editorlm)
- [5. What happens in an EditorLM project](#5-what-happens-in-an-editorlm-project)
- [6. Source registration and local conversion](#6-source-registration-and-local-conversion)
- [7. Managed skills, capability packages and hosts](#7-managed-skills-capability-packages-and-hosts)
- [8. The EditorLM account, embedding gateway and hosted services](#8-the-editorlm-account-embedding-gateway-and-hosted-services)
- [9. Files, classes, and modules](#9-files-classes-and-modules)
- [10. Build, tests, packaging, and release](#10-build-tests-packaging-and-release)

This guide describes the codebase as it is at version 2.0.23. Stage documents under `Docs/Implementation/` explain why each part exists; this guide explains where it is and how it runs. Throughout, "the agent" means the selected host — Codex, Claude Code in VS Code, or both.

## 1. What this application is

EditorLM is a **VS Code extension**, not a separate editor and not a replacement for the agent. Its local code does five things:

1. Adds an EditorLM section to VS Code's Explorer sidebar, a welcome/setup page, an account page and a Getting Started guide.
2. Creates a predictable local project structure: `sources/`, `work/`, `user Skills/`, the hidden `.editorlm/` working area, and the host routers and skill envelopes.
3. Watches the workspace so it can register new source files locally and report project status.
4. Runs a local MCP server that exposes EditorLM's managed operations (source processing, OCR, embedding, semantic search, finalization, evidence packets, capability management, schedule lookup) to the agent through an authenticated bridge into the extension host.
5. Talks to three hosted services with the user's EditorLM account: the embedding gateway, the managed skill/capability service and the account website.

The agent remains the program that reads files, talks with the user, makes plans, writes Markdown and decides when processing or embedding is useful. EditorLM never sends prompts to the agent or builds a competing chat.

## 2. The runtime picture

```mermaid
flowchart LR
  U["User in VS Code"] --> E["Explorer + EditorLM panel"]
  E --> X["EditorLM extension host\nout/src/extension.js"]
  X --> P["Local project\nsources/, work/, .editorlm/"]
  H["Agent host\nCodex and/or Claude Code"] --> P
  H -- "stdio MCP" --> M["EditorLM MCP runtime\n(private Node)"]
  M -- "named-pipe bridge" --> X
  X -- "session token" --> G["Embedding gateway\nSupabase Edge Function"]
  X -- "session token" --> S["Managed service\nskills.editorlm.com"]
  X -- "PKCE / handoff" --> A["Account website\napp.editorlm.com"]
  G --> O["OpenAI embeddings"]
  G --> D["Supabase Auth + Postgres\naccounts, ledger, entitlements"]
  S --> D
  A --> D
```

Two separate identity systems exist. The **agent account** (ChatGPT for Codex, Claude for Claude Code) is managed by the host; EditorLM never reads it. The **EditorLM account** is a free passwordless e-mail account (Supabase Auth) that authorizes the three hosted services; its desktop session lives only in VS Code `SecretStorage` and is refreshed silently. The local project stays on the computer: under the standing installation consent the gateway receives only normalized text chunks or focused query text — never paths, filenames, summaries, vectors, plans or conversations.

## 3. Repository structure

| Path | Purpose | In the VSIX? |
| --- | --- | --- |
| `package.json` | Extension manifest, commands, settings, scripts, version (the single version input). | Yes |
| `src/` | TypeScript source; compiled to `out/src/`, which VS Code runs. | Compiled output only |
| `src/gateway/` | Extension-side clients for the hosted services: account sign-in/refresh/handoff, embedding contract and client, capability, skill, workflow, tool-guide and schedule clients, transport policy. Never contains a provider key. | Yes |
| `src/capabilities/` | Signed capability-package manager: catalog, resolver, downloads, signatures/trust, owned assets, project state, setup draft and progress. | Yes |
| `src/integrations/` | Host integration: Codex and Claude MCP configuration/registration/ownership, the authenticated named-pipe bridge, installer activation, private Node/MCP runtimes, setup check, registration inventory, uninstall, PDF viewer and page navigation. | Yes |
| `src/mcp/` | The stdio MCP server and bridge client (runs in the private Node runtime, not in the extension host). | Yes |
| `src/embedding/`, `src/sources/`, `src/project/`, `src/usage/`, `src/ui/`, `src/tools/`, `src/impairmentSchedule/`, `src/lawRag/`, `src/shared/`, `src/core/` | Local embedding/index, source discovery and registration, project shell, local usage ledger, webview UI, managed tool wrappers, schedule client, law extraction, shared formats. | Yes |
| `resources/` | Project-shell Markdown, capability trust ring (`capability-trust.json`), OCR/runtime manifests, PDF viewer assets. | Yes |
| `gateway/supabase/` | Database baseline (`baseline/001`–`008`), the Edge Function (`functions/embedding-gateway/`), historical migrations (test inputs only), README. | No |
| `gateway/account-service/` | FastAPI account website (completion, browser handoff, account, usage, admin/MFA, closure). | No |
| `gateway/skill-service/` | FastAPI managed service: skills, workflow and tool guides, capability routes, impairment schedule, smoke checker, deployment components, law data, capability release assets. | No |
| `installer/` | Inno Setup definition, PowerShell installer, pinned runtime requirements and manifests. | No |
| `scripts/` | Release, packaging, signing, publication, baseline assembly, operator setup, test runners and the Sandbox harness. | No |
| `test/` | Node tests (run from `out/test/`). | No |
| `Docs/` | Documentation; `Docs/Repository_Context.md` is the index. | No |
| `skills/` | Development-only agent skills for working on this repository. | No |
| `release/` | The latest verified VSIX/EXE pair and `capabilities-1.4.0/`. | No |

`.vscodeignore` and `scripts/verify-vsix.py` keep server code, `supabase/**`, `render*.yaml`, operator scripts, medical assets and law payloads out of the package.

## 4. How VS Code loads and runs EditorLM

### 4.1 The manifest

- `main: ./out/src/extension.js`; `activationEvents: onStartupFinished, onUri`.
- `extensionDependencies`: only the Office Open XML viewer. Print and the RTF Markdown editor remain installation companions in `extensionPack`, without blocking EditorLM activation in Restricted Mode. Codex and Claude Code are **not** dependencies; the selected host is installed by capability setup. The PDF viewer is bundled inside EditorLM.
- `capabilities.untrustedWorkspaces.supported: true`: setup UI and local registration work in Restricted Mode; processing and external actions keep their approvals.
- Commands: `editorlm.manageCapabilities`, `editorlm.initializeProject`, `editorlm.openWelcome`, `editorlm.gettingStarted`, `editorlm.signOut`, `editorlm.myAccount`, `editorlm.testEmbeddingGateway`, `editorlm.enable/disableCodexTools`, `editorlm.enable/disableClaudeTools`, `editorlm.simplifyProjectStructure`.
- Settings: `editorlm.supabaseUrl`, `editorlm.supabasePublishableKey`, `editorlm.skillServiceUrl` (default `https://skills.editorlm.com`), `editorlm.suppressMicrosoftWelcome`, PDF zoom/sidebar preferences. The three service settings are machine-scoped; `transportPolicy.ts` pins the production origins so no workspace setting can redirect them.
- `contributes.views.explorer`: the `editorlm.home` Webview View below the Explorer tree.

### 4.2 Activation (`src/extension.ts`)

`activate(context)` runs once per window after startup and:

1. Starts the background local-usage worker (Stage 24) and tracks which agent extensions are installed.
2. Suppresses VS Code's Getting Started page when configured, applies the EditorLM-profile Copilot default (`chat.disableAIFeatures`), and closes stray Microsoft welcome tabs.
3. Creates `EditorLmAccountService` over `context.secrets` and starts the authenticated named-pipe bridge (`startEditorLmBridge`) that the MCP runtime connects to.
4. In an initialized project, reconciles each selected host's MCP registration against the current private runtime (Codex shared entry, Claude project entry), prunes unreferenced runtimes, and asks Codex to reload if its registration changed.
5. Registers the panel provider, the URI handler (`auth-callback` for sign-in and browser-link completion, `installer-ready` for the installer handoff, PDF page navigation), the commands and the workspace watchers (source registration with a 750 ms debounce; a separate watcher for `user Skills/`).
6. Handles a pending installer activation and schedules the welcome/setup page only when setup is still needed.

### 4.3 The panel and its messages

The Explorer panel is a Webview View rendered by `src/ui/panel.ts`. Its JavaScript posts small messages — `accept-usage-consent`, `editorlm-sign-in`, `sign-in-email-changed`, `open-setup`, `refresh-account`, `my-account`, `sign-out`, `explorer` — and the provider performs the real operation; the HTML has no disk or network access. Routine count and balance updates are patched into the existing document so buttons, focus and disclosure state survive; layout, locale and account-state transitions re-render. The provider reads only initialization state, the account snapshot and registration counts — never `PROJECT_SUBJECT.md`, `CORPUS_MAP.md`, plans or drafts.

Other webviews: the welcome/consent/sign-in page (`welcome.ts`, `signInForm.ts`), the capability setup/Settings page (`capabilitySetup.ts`), the account tab (`accountPage.ts`, `accountUsage.ts`) and the Getting Started guide (`gettingStarted.ts`). All are English/Hebrew with RTL; CSP forbids form navigation and direct network calls.

## 5. What happens in an EditorLM project

### 5.1 Setup

After sign-in, the setup page collects interface language, agent host(s), optional packages and OCR languages, saves an account-bound two-hour draft, opens VS Code's native folder chooser and reopens in the chosen folder with `forceReuseWindow: true`. The capability manager (`src/capabilities/`) then resolves the signed packages from the managed service, verifies every envelope against `resources/capability-trust.json`, downloads and hash-checks assets, installs the host extension(s), registers the MCP runtime with each host, and writes the project shell through `projectInitializer.ts`:

- `AGENTS.md` and/or `CLAUDE.md` — host routers generated from one host-neutral source, pointing to `.editorlm/PROJECT_MAP.md`.
- `.agents/skills/editorlm-*/` and/or `.claude/skills/editorlm-*/` — receipt-owned native activation envelopes; complete bodies stay on the server.
- `sources/`, `work/`, `user Skills/` (empty), `.editorlm/PROJECT_MAP.md`, `.editorlm/PROJECT_SETTINGS.md` (languages, layout, OCR languages), `.editorlm/WORK_LOG.md`, `.editorlm/tools/`, `.editorlm/state/capabilities.json`, `.editorlm/project-identity.json`, `.vscode/settings.json` (Explorer exclusions, read-only protection, viewer associations) and a merged root `.gitignore`.

Setup completes after an automatic local check: the trusted installed MCP runtime is started, `initialize`, `tools/list` and an authenticated project-bridge reply are verified, and the user is told to open the assistant panel and approve EditorLM's tools. Initialization then registers everything already under `sources/`. It does not summarize, embed, use the web or send content anywhere.

### 5.2 Initialization state and agent guidance

A folder is initialized when its capability state and router exist (`core/projectWorkflow.ts` holds only that pure decision). The agent reads the router, `.editorlm/PROJECT_SETTINGS.md`, `.editorlm/PROJECT_MAP.md`, user skills, native envelopes and the canonical artifacts to decide what to recommend. Activating an envelope calls the generic `get_skill(name)` MCP tool, which returns the complete protected server body. Processing readiness is determined from `.editorlm/state/source-registry.json` and validated source/product fingerprints through `projectCorpus.ts`, not Markdown completion markers. `CORPUS_MAP.md` provides navigation; `WORK_LOG.md` is a handoff record. None of this changes the panel.

### 5.3 Opening an existing project

Activation in an initialized folder runs idempotent maintenance: migrates old project-map names and legacy settings, refreshes managed assets and envelopes only where ownership receipts prove them, reconciles MCP registrations, preserves user skills, sources, knowledge and work, registers sources and refreshes the panel. It never adopts unowned files or deletes unrelated ones.

## 6. Source registration and local conversion

`src/sources/sourceDiscovery.ts` classifies paths with the shared registry in `src/shared/sourceFormats.ts`: Markdown, text, source code and text configuration, HTML, RTF, CSV, Excel, PDF, DOCX, PPTX and common images, in any subfolder of `sources/`. The direct reserved subtrees `sources/starter/`, `sources/examples/`, `sources/templates/` and `sources/excluded/` are never evidence; `user Skills/` and Office `~$` temporary files are ignored; supported files outside `sources/` raise a placement warning.

`src/sources/basicProcessing.ts` performs automatic registration in `.editorlm/state/source-registry.json`, source fingerprinting, UTF-8 validation with character/line/estimated-token counts for directly readable files, and attempt logging in `.editorlm/state/processing-log.jsonl`. `sourceReconciliation.ts` debounces and serializes watcher events. Routine registration skips content reads when size/time and the stored fingerprint baseline match; processing, focused reads, updates and embedding/search still verify content. A detected change refreshes registry/navigation without adopting the new fingerprint for historical products.

`src/sources/sourceRegistry.ts` owns the registry contract, version-checked agent navigation updates and the TypeScript corpus generator. There is no registry migration or adoption of historical completion markers; the workflow starts with a new project. `resources/project-shell/tools/registry_state.py` supplies the corresponding Python commit and generator used by extraction and OCR. Both writers use the same cross-process lock, preserve the previous valid file in `source-registry.json.bak` before atomic replacement, and refresh `.editorlm/knowledge/corpus/CORPUS_MAP.md` after every saved change. Generator output is tested for parity. The map contains descriptions, state and product links, including incomplete sources; generation reads only the registry. Failed regeneration retains the last map and does not undo the registry save.

`src/tools/managedToolService.ts` exposes `editorlm_get_source_record` and `editorlm_update_source_record` through `src/mcp/server.ts` and the project bridge. Ordinary status polling returns registered versions without source reads; a `source` argument requests a full check of one source. The service also refreshes after registry-writing scripts return and after background OCR finishes. OCR with unresolved pages reports their count and the next resolution tool. `src/embedding/projectCorpus.ts` checks completion and fingerprints and marks invalidated products stale in the registry/map. Embedding and search algorithms are unchanged.

These registry/corpus changes are implemented locally and tested, not yet released or published to the live skill service. See [document implementation stage 1](../Document_plan/implementation/01_Registry_and_Corpus.md) for validation and the coordinated client/skill publication gate.

Approved conversion uses the managed tools under `.editorlm/tools/`: `extract-source.py` handles HTML, RTF, CSV, XLS/XLSX, selectable-text PDF, DOCX and PPTX; `ocr-source.py` handles scanned pages and text-heavy images with queued review. They publish `.editorlm/processed/<source-id>/parsed-text.txt` and `location-map.json` without changing originals. The agent invokes their MCP tools ([Stage 20](../Implementation/20_MCP_Managed_Local_Operations.md)), not the scripts directly.

## 7. Managed skills, capability packages and hosts

| Location | Owner | Update behaviour |
| --- | --- | --- |
| `gateway/skill-service/skills/`, workflow and tool guides | EditorLM server | Complete bodies, fetched fresh on every call; published through the wording publisher. |
| `.agents/skills/editorlm-*/`, `.claude/skills/editorlm-*/` | EditorLM | Collision-safe envelopes with receipts under `.editorlm/state/`. |
| `AGENTS.md`, `CLAUDE.md`, `.editorlm/PROJECT_MAP.md`, `.editorlm/tools/` | EditorLM | Replaced as managed assets when unmodified; a user-modified router stops the refresh with a defined collision. |
| `.editorlm/PROJECT_SETTINGS.md` | Project setup | Preserved; updated only when settings change. |
| `user Skills/` | User | Preserved; discovery stubs generated per host. |
| `work/`, `sources/`, `.editorlm/knowledge/` | User and agent; generated corpus map owned by EditorLM | Source and working artifacts preserved; `CORPUS_MAP.md` regenerated from registry saves. |

Packages (`editorlm.core`, `provider.codex`, `provider.claude-code`, `medical.il-disability`, `ocr.fra`) are Ed25519-signed release envelopes published in the database and served by the managed service; the client verifies bytes before interpreting anything, caches verified releases under global storage, commits installations through `installed.json` under a machine-wide lock, journals external effects and rolls back on failure. Hosts share one private version-named MCP runtime. Codex is registered by a shared user-level `[mcp_servers.editorlm]` table owned by leases; Claude Code by a project-scoped entry in `<project>/.mcp.json`. Full detail: [Stage 21](../Implementation/21_Capability_Packages_and_Agent_Selection.md) and [Stage 13](../Implementation/13_Server_Skills_and_Protected_Hosted_Assets.md).

## 8. The EditorLM account, embedding gateway and hosted services

### 8.1 Sign-in

`src/gateway/accountService.ts` (`EditorLmAccountService`) implements passwordless e-mail sign-in with PKCE: it creates state and verifier in `SecretStorage`, waits (up to 90 s, only on an explicit user action) for the account website's `/healthz`, asks the account service to send the mail with the originating window's callback (`vscode://editorlm.editorlm/auth-callback?windowId=<n>`), and later exchanges the one-time code returned by the website for a desktop session. Refresh is serialized across windows by a machine-local lock (`accountRefreshTransport.ts`); credentials are removed only on explicit Auth rejection codes. `browserLinkState.ts` and `desktopCallback.ts` implement the purpose-bound browser handoff for My Account. `accountSnapshot.ts` parses the seven-field account RPC strictly and never turns faults into a zero balance.

### 8.2 Embedding

`src/embedding/` chunks sources deterministically, keeps the local `index.sqlite` (Float32 BLOBs, exact cosine ranking, schema 5), and checkpoints every batch. `embeddingInput.ts` is the single normalization and exact `cl100k_base` counting contract shared with the Edge Function (packaged by `scripts/build-embedding-edge.cjs`); `embeddingContract.ts` validates the narrow request (`requestId`, `model`, `chunks`, optional `recoveryOfRequestId`) and `embeddingGatewayClient.ts` sends it with the session token, refreshing and retrying once on 401. Responses carry nullable `usage.totalTokens`, `usage.basis` and `usage.chargedTokens`.

```mermaid
sequenceDiagram
  participant L as Extension
  participant G as Edge Function
  participant D as Postgres (worker role)
  participant O as OpenAI
  L->>G: chunks + session token
  G->>D: verify account, rate limit, reserve exact count (attempt UUID)
  G->>O: embed with server-side OPENAI_API_KEY
  O-->>G: vectors + usage
  G->>D: settle measured usage or record anomaly; release hold once
  G-->>L: vectors + usage (nullable) + basis + charged tokens
```

End users cannot call the accounting functions; only the Edge Function's server credential settles. Details: [Free Signup and Credit Management](../Accounts_and_Billing/02_Free_Signup_and_Credits.md).

### 8.3 Database

The consolidated baseline `gateway/supabase/baseline/001`–`008` defines accounts with pending/active provisioning, the credit ledger (`signup_free_grant`, `admin_manual_grant`, `embedding_usage`, `adjustment`, …) as the only balance writer, entitlements as its cache, worker-only request accounting, administrator actions, capability catalog/releases/entitlements, the account website's encrypted store, manual retention, operator controls and direct alerts. There are no columns for project names, paths, source text, summaries, vectors or conversations. `scripts/prepare-accounts-baseline.cjs` assembles it into one transaction; `npm run test:accounts-db` and `npm run test:accounts-auth` run it against real local PostgreSQL, GoTrue and PostgREST. See [Accounts Database Baseline](../Accounts_and_Billing/07_Fresh_Database_Deployment.md).

### 8.4 Managed service and account website

`src/gateway/skillGatewayClient.ts`, `projectWorkflowGatewayClient.ts`, `projectToolGuideGatewayClient.ts`, `capabilityGatewayClient.ts` and `impairmentScheduleGatewayClient.ts` talk to `skills.editorlm.com` over `managedServiceTransport.ts` (bounded bodies, no redirects, 120-second timeout, shared 150-second read deadline via `managedReadDeadline.ts`, typed outage errors). The account website (`gateway/account-service/`) is reached only through the browser handoff; the extension never calls its account or admin routes directly.

### 8.5 Deployment state

All three services are deployed and the beta is live; see [Accounts and Billing — Overview](../Accounts_and_Billing/01_Overview.md) for revisions and [Managed Service Deployment](../Operations/Managed_Service_Deployment.md) for the deployment procedure.

## 9. Files, classes, and modules

| File or folder | Main responsibility |
| --- | --- |
| `extension.ts` | Composition root: activation, registrations, URI handling, panel provider, installer activation, MCP reconciliation. |
| `core/projectWorkflow.ts` | Pure initialization-action decision. |
| `integrations/editorLmBridge.ts`, `bridgeSecurity.ts` | Authenticated named-pipe bridge with workspace/trust/host checks. |
| `integrations/codexMcp*.ts`, `claudeMcp*.ts`, `registrationInventory.ts`, `uninstall.ts` | Host MCP registration, ownership receipts, inventory and cleanup. |
| `integrations/mcpRuntime.ts`, `nodeRuntime.ts`, `mcpSetupCheck.ts` | Private runtimes and the setup-time local MCP check. |
| `integrations/installerActivation.ts` | Nonce-bound installer handoff receipt. |
| `integrations/pdfViewer.ts`, `pdfPageNavigation.ts` | Bundled PDF viewer and exact-page navigation channel. |
| `mcp/server.ts`, `mcp/bridgeClient.ts` | Stdio MCP server, tool schemas, public-error boundary, bridge routing by descriptor. |
| `capabilities/*` | Catalog, resolver, signatures/trust, downloads, owned assets, project state, manager, setup draft/progress. |
| `embedding/*` | Chunking, exact counting, SQLite index, quotes/jobs, retries, query cache, ranking, query-usage journal. |
| `project/projectInitializer.ts`, `projectAssets.ts`, `projectStructureMigration.ts`, `setupFolder.ts`, `userSkills.ts`, `projectFileVisibility.ts` | Project shell, managed assets, migrations, folder validation, user-skill stubs, Explorer exclusions. |
| `sources/*`, `shared/sourceFormats.ts` | Discovery, registration, reconciliation, source/version contract and generated corpus (`sourceRegistry.ts`); Python counterpart in `resources/project-shell/tools/registry_state.py`. |
| `usage/*` | Local per-project agent/embedding token usage ledger (`.editorlm/usage.sqlite`) and identity. |
| `ui/*` | Panel, welcome/sign-in form, capability setup/Settings, account tab and usage, Getting Started, locale, sign-out, Copilot default, localized capability messages. |
| `gateway/*` | Account service client, snapshots, refresh transport, browser link, desktop callback, embedding contract/client/input, capability/skill/workflow/tool-guide/schedule clients, transport policy. |
| `tools/*`, `impairmentSchedule/*`, `lawRag/*` | Managed tool wrappers (evidence PDF, Hebrew DOCX, OCR), schedule lookup, local law extraction. |

Tests under `test/` mirror these areas (`accountBaseline`, `capabilityManager`, `embeddingExactCount`, `mcpStage8`, `panelLiveData`, `projectUsage`, `setupConnectionRegression`, `usageConsent`, `webviewSecurity`, …). Real-service suites live in `scripts/test-accounts-db.cjs`, `test-accounts-auth.cjs`, `test-accounts-reset.cjs` and `test-skill-publisher.cjs`.

## 10. Build, tests, packaging, and release

| Command | Meaning |
| --- | --- |
| `npm run compile` / `npm run watch` | TypeScript to `out/`. |
| `npm test` | Compile, then the Node suite (which also runs the managed-service Python suite and, on Windows, the publisher scenarios). Set `EDITORLM_TEST_SERVICE_PYTHON` to `.test-runtime/Scripts/python.exe` for the full Python coverage. |
| `npm run test:accounts-db`, `test:accounts-auth`, `test:accounts-reset`, `test:skill-publisher` | Real local PostgreSQL/GoTrue/PostgREST/SMTP and Git-remote suites, without Docker. |
| `npm run build:embedding-edge` / `check:embedding-edge` | Build and verify the Edge Function's generated tokenizer artifacts. |
| `npm run prepare:accounts-baseline` / `prepare:accounts-reset` | Offline database handoff assembly (see the Accounts track). |
| `npm run package:vsix`, `package:installer`, `package:macos`, `package:release` | VSIX, Windows EXE, the deferred macOS bundle, or all of them after the test gate. |
| `npm run install:local` | Test, package and force-install the VSIX locally. |

Increment `package.json` for every local VSIX or installer update; keep only the newest verified pair in `release/`; record hashes in [Release Readiness](../Operations/Release_Readiness.md); commit source, version and evidence (never binaries or private operator data). F5 starts an Extension Development Host for debugging; a normal window uses the installed extension.

## Local combined-summary contract

The unreleased document-summary update keeps one initial `GENERAL_SUMMARY.md` with searchable chapter/topic headings and all initially known contexts. `sourceRegistry.ts` accepts source descriptions and combined-summary completion reports and stores optional later `contextSummary` reports independently. `registry_state.py` renders the same corpus rows. Completion validates the combined-summary hash and canonical source; optional context work does not change embedding readiness or fingerprints. `projectAssets.ts` continues distributing native envelopes and routers that load the managed workflow; no new migration is added. See [Source Summaries](../Document_plan/implementation/03_Source_Summaries.md).

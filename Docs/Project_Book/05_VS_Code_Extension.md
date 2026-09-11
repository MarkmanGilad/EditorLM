# 5. VS Code Extension

## Contents

- [Role of the extension](#role-of-the-extension)
- [Activation and lifecycle](#activation-and-lifecycle)
- [User interface](#user-interface)
- [Project setup and managed assets](#project-setup-and-managed-assets)
- [Source registration and processing state](#source-registration-and-processing-state)
- [Capabilities and host setup](#capabilities-and-host-setup)
- [Embedding and semantic retrieval](#embedding-and-semantic-retrieval)
- [Account and managed-service clients](#account-and-managed-service-clients)
- [Local usage display](#local-usage-display)
- [Source-file map](#source-file-map)
- [Extension maintenance notes](#extension-maintenance-notes)

## Role of the extension

The TypeScript extension is the local orchestrator. It provides the small EditorLM UI, maintains local project structure and source registration, manages capability installation, owns the authenticated bridge to agent MCP processes, calls hosted EditorLM services, stores vectors locally, and invokes managed Python tools.

It does not reason about document content, choose workflow stages, write the user's document, or manage the agent's account. Those responsibilities remain with the selected agent and the managed workflow.

## Activation and lifecycle

VS Code loads `out/src/extension.js` on startup completion and URI callbacks. `activate()` in `src/extension.ts`:

1. starts background local usage collection;
2. detects Codex/Claude extension availability;
3. registers the PDF custom editor;
4. configures the dedicated EditorLM profile's assistant defaults and suppresses the Microsoft Welcome page when configured;
5. creates the EditorLM account service;
6. creates one authenticated per-window bridge;
7. reconciles MCP registration for already initialized projects;
8. registers URI handlers for local PDF pages, passwordless sign-in, and browser handoff;
9. registers the EditorLM webview, commands, file watcher, and language/configuration listeners;
10. upgrades only managed project assets and starts registration reconciliation when the workspace is initialized.

The extension supports one workspace folder per window for managed operations. Multi-root requests fail explicitly. Multiple separate EditorLM windows are supported by bridge descriptors and exact workspace identity.

## User interface

The extension contributes one Activity Bar container and `editorlm.home` webview. Before initialization, setup/welcome pages collect acknowledgements, account state, language, agent/capability selection, and folder choice. After initialization, the panel shows only account information and source-registration counts.

Webviews use fresh CSP nonces, escaped dynamic values, bounded message contracts, and state-preserving data patches. Routine balance/count updates do not replace the whole document or steal focus. English and Hebrew interface localization is project-window scoped; conversation and artifact languages are separate project settings.

The extension also supplies:

- a local Account page with balance, history, credit request, My Account, refresh, and sign-out routes;
- a localized Getting Started page;
- a managed capability setup/settings page;
- a custom PDF viewer that applies exact requested pages after PDF.js is ready;
- commands for setup, account, host tool enable/disable, and legacy structure simplification.

## Project setup and managed assets

Initialization validates a local safe folder, writes `.editorlm/PROJECT_SETTINGS.md`, creates layout-version folders, adds `.editorlm/` to `.gitignore`, preserves existing user settings, installs managed tools/templates, creates a stable usage-only project identity, and renders host-specific project assets.

Project asset publication is ownership-aware. Routers, skill envelopes, and capability assets have hashes/receipts. Existing different files cause a collision rather than being overwritten. Updates remove only unchanged files that EditorLM previously owned. User skills and user work are preserved.

Workspace settings establish:

- Explorer hiding for internal EditorLM trees;
- read-only patterns for managed routers, envelopes, tools, templates, and retained law data;
- editor associations for Markdown, PDF, HTML, DOCX, XLSX, and PPTX;
- disabled Office-viewer MCP duplication and external Google-font loading.

## Source registration and processing state

A workspace-wide file watcher schedules reconciliation with short coalescing. Only canonical evidence paths beneath `sources/` enter registration. Direct text sources receive local canonical publication. Convertible and visual sources receive metadata/readiness state until an approved managed operation processes them.

The implementation detects:

- supported, unsupported, excluded, and likely misplaced files;
- source path spellings that collide on a case-insensitive platform;
- temporary Office files;
- source changes and stale derived artifacts;
- current/invalid canonical text, location maps, summaries, and registered waiver policy;
- duplicate content fingerprints;
- unresolved OCR review pages.

`sourceRegistry.ts` is the main state engine and corpus renderer. `basicProcessing.ts` is the automatic registration path. `ManagedToolService` is the approval-bound execution boundary used by MCP.

## Capabilities and host setup

Capability setup is a transactional state machine: awaiting confirmation, downloading, verifying, applying, awaiting host reload, completed, cancelled, or failed. The manager resolves dependencies, validates signed releases, stages assets, applies package-specific effects, journals progress, and resumes or repairs without repeating committed work.

Core, provider, medical, and OCR-language packages are independent. The service installs or removes routers, envelopes, MCP registrations, retained law sources, and OCR data according to the package contract. Host changes are replacement-first: the new host must be configured before the last working host is removed.

Codex registration updates only the receipt-owned TOML section and preserves unrelated configuration. Claude registration updates only the receipt-owned project `.mcp.json` entry. Retained runtime versions are tracked and pruned only when no installation references them.

## Embedding and semantic retrieval

The extension-side service validates source completion and fingerprints, chunks deterministically, creates a local quote, reuses current vectors, sends changed batches to the gateway, and commits completed vectors into SQLite. Job checkpoints and stable request IDs support interruption and uncertain-response recovery.

Query vectors are cached locally by model/query fingerprint. Candidate vectors are read from SQLite and ranked locally by exact cosine similarity. Result records preserve canonical line ranges, pages/page spans, source locations, excerpts, scores, and stale-state detection.

## Account and managed-service clients

`EditorLmAccountService` owns local passwordless flow state, refresh serialization, SecretStorage, local display email, account snapshot caching, and safe account/browser links. It obtains a current access token for the embedding and managed clients but does not expose the token to MCP.

All remote clients share transport constraints: pinned production origins (or explicit loopback test origins), no redirects, bounded bodies, fixed timeouts, one refresh-and-retry on 401 where allowed, freshness validation, response hash/identity checks, and curated public errors.

## Local usage display

The usage subsystem is separate from hosted embedding accounting. It reads local Codex and Claude history plus EditorLM embedding usage records, attributes records to a stable project identity and location windows, deduplicates them, and stores only aggregate/local ledger data under the application data directory. A worker thread prevents large history scans from blocking the extension host. Missing provider fields remain unknown rather than being fabricated as zero.

## Source-file map

### Entry point

| File | Responsibility and implementation |
| --- | --- |
| `src/extension.ts` | Central activation/composition root; registers UI, commands, URI handlers, bridge, MCP reconciliation, watchers, setup, account actions, PDF navigation, usage, and managed project refresh. |

### `src/core/`

| File | Responsibility and implementation |
| --- | --- |
| `agentReadiness.ts` | Records successful real skill loads per project/host/operation so setup can distinguish discovery from agent readiness. |
| `allowanceWarnings.ts` | Converts allowance snapshots into none/75%-used/exhausted warning levels. |
| `clientVersion.ts` | Reads and validates the extension package version for wire requests. |
| `editorLmProfile.ts` | Names the independent EditorLM VS Code profile and constructs safe open-folder commands. |
| `languages.ts` | Defines English/Hebrew/French project choices and validates OCR-language codes. |
| `projectLayout.ts` | Owns layout versions, canonical evidence paths, reserved subtrees, and layout-specific validation. |
| `projectSettings.ts` | Serializes/parses `.editorlm/PROJECT_SETTINGS.md` and updates language/layout values. |
| `projectWorkflow.ts` | Defines new-project folders and the single pre-initialization primary action. |
| `usageConsent.ts` | Stores installation acknowledgements and per-host consent in the platform application-data directory. |

### `src/project/`

| File | Responsibility and implementation |
| --- | --- |
| `projectAssets.ts` | Renders/copies project map, routers, core/optional skill envelopes, managed tools, and capability sections; uses receipts and collision checks. |
| `projectFileVisibility.ts` | Adds/removes only EditorLM-owned Explorer exclusions and read-only patterns; reports inherited/local visibility state. |
| `projectInitializer.ts` | Creates/upgrades the project shell, settings, templates, work log, editor associations, `.gitignore`, and stable identity. |
| `projectStructureMigration.ts` | Plans and executes the explicit supported migration from legacy visible folders to layout 2 without silent overwrite. |
| `setupFolder.ts` | Accepts only a safe empty local project folder outside protected locations. |
| `userSkills.ts` | Validates visible user skills and synchronizes receipt-owned Codex/Claude discovery stubs. |
| `projectAssets (Gilad Markman's conflicted copy 2026-09-10).ts` | Dropbox conflict copy excluded by `tsconfig.json` and `.gitignore`; not active source and should not be used as an implementation reference. |

### `src/sources/`

| File | Responsibility and implementation |
| --- | --- |
| `basicProcessing.ts` | Automatic local registration and direct-text publication; applies managed source identities/summary policy and produces panel readiness counts. |
| `referenceChecker.ts` | Checks versioned line citations, page/source links, anchors, duplicates, protected-source constraints, and medical-progress provenance; explicitly does not verify claim truth. |
| `sourceDiscovery.ts` | Classifies workspace paths into supported/unsupported/excluded/misplaced and detects physical path collisions. |
| `sourceReconciliation.ts` | Coalesces watcher events, serializes registration work, handles deletes, and surfaces safe failures. |
| `sourceRegistry.ts` | Validates and atomically publishes registry state; locks cross-language writes; checks canonical/summary completeness; handles version invalidation; renders corpus map. |
| `sourceText.ts` | Reads bounded canonical ranges/search results with exact locations/continuations; publishes approved direct-text correction without changing the original. |
| `summaryPolicy.ts` | Validates required/waived policy, applies signed managed-source identity, invalidates policy on source change, and retires rather than deletes summaries. |

### `src/embedding/`

| File | Responsibility and implementation |
| --- | --- |
| `chunker.ts` | Splits canonical text into deterministic token-bounded overlapping chunks while preserving line/page spans. |
| `embeddingService.ts` | Implements project status, quote, exact execution/recovery, readiness, query embedding/cache, and semantic search. |
| `fingerprints.ts` | Normalizes text/paths and computes SHA-256 source/chunk/set fingerprints. |
| `indexStore.ts` | Owns the schema-5 `node:sqlite` index, vectors, quotes, batches, query cache, and readiness cache. |
| `models.ts` | Shared embedding model, index version, source/location/chunk/quote/status/result contracts. |
| `projectCorpus.ts` | Loads only current registered complete sources and their canonical text/location maps; reads/writes account snapshot and processing status. |
| `queryUsage.ts` | Appends deduplicated local embedding-query usage records. |
| `semanticRanker.ts` | Serializes float vectors and performs exact cosine ranking. |

### `src/capabilities/`

| File | Responsibility and implementation |
| --- | --- |
| `contracts.ts` | Capability release types and strict validation for IDs, versions, dependencies, assets, skills, translations, OS/architecture, and signatures. |
| `download.ts` | Downloads declared assets to staging with traversal, size, and SHA-256 verification. |
| `managedSourceIdentities.ts` | Reads signed cached capability identities that can impose source-specific summary policy. |
| `manager.ts` | Transactional install/update/repair/resume state machine, journal, lock recovery, confirmations, and effect ordering. |
| `medicalSource.ts` | Publishes the retained regulation HTML into an approved ordinary source path without overwrite and registers it. |
| `ownedAssets.ts` | Applies, rolls back, commits, and repairs package-owned project assets with safe-path receipts/backups. |
| `projectState.ts` | Validates/persists selected hosts and enabled releases; exposes medical capability requirement and map section. |
| `resolver.ts` | Selects exact compatible dependency-ordered releases for requested capabilities. |
| `service.ts` | Connects catalog/authorization to the manager and applies package-specific host, skill, OCR, medical, language, and project effects. |
| `setupDefaults.ts` | Derives account/project-bound default setup selections and stable revision fingerprint. |
| `setupDraft.ts` | Stores, validates, expires, and project-binds pre-folder setup choices. |
| `setupProgress.ts` | Reads operation progress and host verification for UI polling. |
| `signatures.ts` | Verifies bounded Ed25519 signed envelopes and validates the enclosed release. |
| `state.ts` | Reads/writes installed capability cache, verifies release files, and repairs corrupt cached releases. |
| `trust.ts` | Loads packaged trusted public keys and verifies cached signed releases. |

### `src/integrations/`

| File | Responsibility and implementation |
| --- | --- |
| `bridgeSecurity.ts` | Constant-time comparison of bridge secrets. |
| `capabilityIntegration.ts` | VS Code-facing setup/settings orchestration, confirmation UI, service construction, host verification, and pending-state recovery. |
| `claudeMcpConfig.ts` | Pure merge/remove/validation functions for the EditorLM Claude MCP entry. |
| `claudeMcpRegistration.ts` | Lock- and receipt-owned persistence/adoption/removal of project `.mcp.json`. |
| `claudeSetup.ts` | Checks trust, initialization, consent, extension, and runtime prerequisites for Claude. |
| `codexMcpConfig.ts` | Defines the owned Codex TOML section, complete tool allowlist, legacy recognition, and merge/remove checks. |
| `codexMcpOwnership.ts` | Applies receipt-owned Codex config changes with backup, locking, adoption, and conservative recovery. |
| `codexMcpRegistration.ts` | Public enable/disable/refresh flow for the shared Codex registration and retained runtime. |
| `codexSidebar.ts` | Opens/reveals the existing Codex view without owning it. |
| `editorLmBridge.ts` | Creates bridge descriptor/socket, validates secret/workspace/trust/host, and dispatches account, embedding, managed-content, schedule, file, and local-tool calls. |
| `installerActivation.ts` | Reads one installer activation request and writes a safe completion receipt. |
| `mcpRuntime.ts` | Installs versioned retained compiled MCP runtime and prunes only unreferenced complete versions. |
| `mcpSetupCheck.ts` | Probes runtime and verifies actual Codex/Claude configuration and provider state. |
| `nodeRuntime.ts` | Finds a consented private Node executable with built-in SQLite support. |
| `ocrReadiness.ts` | Verifies an installed OCR language asset using the private Tesseract runtime. |
| `pdfPageNavigation.ts` | Builds and validates Unicode-safe exact-page local PDF URIs. |
| `pdfViewer.ts` | Registers local PDF custom editor, loads packaged viewer securely, and tracks requested/applied page messages. |
| `projectAgentExtension.ts` | Opens only the two known native agent extension detail pages. |
| `registrationInventory.ts` | Tracks host/runtime registrations across extension versions and performs identity-preserving uninstall cleanup. |
| `uninstall.ts` | Uninstall entry point that invokes inventory cleanup without workspace logic. |

### `src/gateway/`

| File | Responsibility and implementation |
| --- | --- |
| `accountIdentity.ts` | Extracts the authenticated subject from a structurally valid JWT without treating it as signature verification. |
| `accountRefreshTransport.ts` | Applies a timeout to both refresh headers and body parsing. |
| `accountService.ts` | Passwordless flow, PKCE/state, SecretStorage session, refresh lock, snapshot/display cache, browser account link, and sign-out. |
| `accountSnapshot.ts` | Strictly parses account state, allowance arithmetic, pricing, expiry, and display model. |
| `browserLinkState.ts` | Stores one-time account/admin browser handoff proof in SecretStorage. |
| `capabilityGatewayClient.ts` | Fetches catalog/resolution/assets, authorizes selection, bounds content, and verifies signed response identities. |
| `desktopCallback.ts` | Restricts callback URIs to the exact EditorLM VS Code route. |
| `embeddingContract.ts` | Loads the pinned tokenizer, validates gateway request shape, and counts exact local tokens. |
| `embeddingGatewayClient.ts` | Sends validated chunk-only requests, refreshes once on 401, and validates vectors/usage/errors. |
| `embeddingInput.ts` | Shared fixed model and limits for chunks, characters, tokens, normalization, request and usage contracts. |
| `impairmentScheduleGatewayClient.ts` | Sends bounded query/chapter/provision/view fields and validates protected schedule responses. |
| `managedReadDeadline.ts` | Provides async-context cancellation/deadlines for non-billable managed reads across HTTP and bridge margins. |
| `managedServiceTransport.ts` | Implements bounded managed-content fetch/JSON and stable outage wording. |
| `projectToolGuideGatewayClient.ts` | Retrieves and validates platform-specific tool guide payloads. |
| `projectWorkflowGatewayClient.ts` | Retrieves and validates capability-filtered project workflow payloads. |
| `signInState.ts` | Creates/consumes one-time PKCE passwordless sign-in proof bound to callback/window. |
| `skillGatewayClient.ts` | Retrieves one allowlisted named skill with request/version/hash/freshness validation. |
| `transportPolicy.ts` | Pins service origins, creates safe request options, bounds JSON, and validates managed context/drop records. |

### `src/mcp/`, `src/tools/`, and `src/shared/`

| File | Responsibility and implementation |
| --- | --- |
| `mcp/bridgeClient.ts` | Finds the correct live bridge descriptor, connects with timeout/secret/workspace/host identity, and exposes typed bridge methods. |
| `mcp/server.ts` | Stdio JSON-RPC/MCP entry point and complete tool definitions/validation/dispatch. |
| `tools/evidenceSelection.ts` | Validates evidence selection errors and maps safe Python diagnostics. |
| `tools/managedToolService.ts` | Validates and launches managed Python operations through the private runtime; owns source records, OCR, rendering, finalization, and evidence tools. |
| `tools/renderedSourcePage.ts` | Validates rendering arguments/files/hashes and converts images to MCP image content. |
| `shared/atomicReplace.ts` | Crash-aware atomic replacement with Windows retry semantics. |
| `shared/atomicWrite.ts` | Simple temp-file rename publication. |
| `shared/locationMap.ts` | Validates page-bound location metadata. |
| `shared/markdownReferences.ts` | Parses active Markdown line references, links, anchors, and delivery-only constraints while ignoring code. |
| `shared/ownedFileLock.ts` | Acquires/reclaims PID- and time-bound lock directories without stealing live owners. |
| `shared/projectPaths.ts` | Resolves existing project paths with case/identity cache and containment checks. |
| `shared/publicError.ts` | Maps internal errors to curated public recovery messages and redacts arbitrary exception text. |
| `shared/sourceFormats.ts` | Defines supported/direct formats and filters temporary Office files. |
| `shared/textLines.ts` | Normalizes text into canonical line arrays. |
| `shared/workspaceIdentity.ts` | Compares normalized real workspace identity. |

### `src/ui/`

| File | Responsibility and implementation |
| --- | --- |
| `accountPage.ts` | Builds nonce-protected local Account action HTML. |
| `accountUsage.ts` | Renders usage table/refresh script. |
| `capabilityMessages.ts` | Localized safe setup/effect/error/confirmation text. |
| `capabilitySetup.ts` | Renders stateful localized component/host/language setup form and progress states. |
| `copilotDefault.ts` | Applies assistant defaults only to the named independent EditorLM VS Code profile. |
| `gettingStarted.ts` | Static localized orientation page and close action. |
| `interfaceLocale.ts` | Window-scoped locale state and listeners. |
| `microsoftWelcome.ts` | Suppresses/closes only VS Code's built-in Welcome tabs according to preference. |
| `panel.ts` | Computes stable panel data/layout, renders pre/post-init views, account state, and source counters. |
| `signInForm.ts` | Validates and controls the inline e-mail form, retry state, focus/draft preservation, and messages. |
| `signOut.ts` | Serializes sign-out/account switching and preserves retryable failure state. |
| `welcome.ts` | Determines/renders first-run setup/welcome without bypassing consent/account/project gates. |

### `src/usage/` and medical source extraction

| File | Responsibility and implementation |
| --- | --- |
| `usage/projectIdentity.ts` | Creates stable project ID and path-location windows; handles move/restore and legacy migration. |
| `usage/usageCollector.ts` | Incrementally imports matching Codex, Claude, and embedding records into local SQLite ledger/aggregates. |
| `usage/usageHistory.ts` | Probes large history headers within budgets and prioritizes matching/mixed sessions fairly. |
| `usage/usageRecords.ts` | Parses provider-specific token counters, deduplicates IDs, preserves unknown values, and summarizes by model/day. |
| `usage/usageService.ts` | Caches/serializes worker runs, updates webview account usage, and schedules background refresh. |
| `usage/usageWorker.ts` | Worker-thread adapter for the collector. |
| `impairmentSchedule/sourceExtractor.ts` | Verifies retained law source version/hash and extracts only the requested server-located anchored provision. |

## Extension maintenance notes

- Add new behavior through a focused module and keep `extension.ts` as composition; it is already the largest coupling point.
- Keep source registry, project capability state, and index schema changes explicit and migration-safe.
- Update both Node and Python contracts when a managed tool state format changes.
- Preserve MCP allowlists in both the server tool list and Codex registration policy.
- Test multi-window, stale-session, interruption, path-collision, user-file collision, and uninstall behavior for cross-cutting changes.
- Do not treat conflict copies, `out/`, or packaged VSIX contents as editable source.

# 10. File Catalog

Linux cloud-host preparation: `test/linuxCapabilities.test.ts` verifies isolated candidate generation, signed Linux catalog requests, client/platform gates and native Linux project commands; `gateway/skill-service/test_linux_capabilities.py` checks legacy catalog/fingerprint preservation, Linux resolution and authenticated HTTP filtering. `scripts/build-capability-packages.cjs --linux-preview` creates unsigned x64 core/Codex/Claude candidates only. No publication or runtime provisioning is implicit.

Browser-host account connection: `src/gateway/workspaceSignIn.ts` owns bounded, cancellable PKCE polling; `test/workspaceSignIn.test.ts` covers proof binding, expiry, cancellation and uncertain responses; `test/accountWorkspaceSignIn.test.ts` covers host routing, validated credential storage and UI notifications; `gateway/account-service/test_workspace_signin.py` covers browser approval, replay/concurrent redemption, cross-flow rejection, policy, CSRF and provider failure. The matching service implementation extends `desktop_signin.py`, `desktop_routes.py` and `website_routes.py` without changing the native callback allowlist. Experiment evidence and live gaps are recorded in `Docs/Archive/Installation/Cloud_Editor_Feasibility_HE.md`.

The temporary Codex compatibility module comprises `src/integrations/codexQueuePatch.ts` (26.930-family Windows bundle edits guarded by compatible code structure), `src/integrations/codexQueuePatchIntegration.ts` (trusted-workspace activation/extension-change integration, queued rechecks and reload notice), and `test/codexQueuePatch.test.ts` (family boundaries, structural compatibility, idempotence, preflight refusal and late/overlapping installation events). Its upstream retirement is tracked in `Docs/Future_Plans/Open_Technical_Decisions.md`.

## Contents

- [Catalog scope](#catalog-scope)
- [Top-level and configuration files](#top-level-and-configuration-files)
- [Implementation source](#implementation-source)
- [Repository activation envelopes](#repository-activation-envelopes)
- [Exact ledgers for grouped file families](#exact-ledgers-for-grouped-file-families)
- [Test catalog](#test-catalog)
- [Documentation catalog](#documentation-catalog)
- [Resources and assets](#resources-and-assets)
- [Generated, local, and non-source directories](#generated-local-and-non-source-directories)
- [Known repository hygiene items](#known-repository-hygiene-items)

## Catalog scope

This chapter completes the component-level file maps in Chapters 4–8. Together they cover all EditorLM-authored implementation, managed assets, scripts, tests, configuration, and documentation in the repository.

The inventory is the tracked file list of the working tree (1,425 paths in `Docs/_to_delete/git_ls_files.txt`) plus the untracked entries that are product source: eight automatic-parsing modules under `src/` and eight matching files under `test/` (from `Docs/_to_delete/git_status.txt`). Untracked material that is not product source is listed under [Known repository hygiene items](#known-repository-hygiene-items).

Tracked files by top-level directory: `resources/` 487, `Docs/` 193, `vendor/` 169, `test/` 164, `gateway/` 153, `src/` 139, `scripts/` 56, `.agents/` 13, `installer/` 12, root 12, `skills/` 10, `media/` 5, `Claude outputs/` 5, `.vscode/` 3, `supabase/` 2, `.github/` 2.

Large byte-for-byte third-party snapshots are catalogued at their ownership boundary rather than pretending that each font, localization, CMap, generated tokenizer wrapper, or binary model is an EditorLM module. Generated and machine-local directories are identified but are not current source.

## Top-level and configuration files

| File | Role |
| --- | --- |
| `README.md` | Short public extension introduction. |
| `AGENTS.md` | Repository development rules and current EditorLM product/workflow invariants for Codex working on the repository itself. |
| `CLAUDE.md` | Equivalent repository guidance for Claude Code. |
| `package.json` | Extension identity and current package version, VS Code contributions, dependencies, configuration, and the build/test/package commands described in [Chapter 8](08_Testing_Build_Installation_and_Operations.md#build-system). |
| `package-lock.json` | Exact npm dependency lock. |
| `tsconfig.json` | Strict ES2022/Node16 TypeScript build of `src/` and `test/` into `out/`; excludes the Dropbox conflict copy. |
| `python-requirements-dev.txt` | Pinned development/test Python packages. |
| `.gitignore` | Excludes dependencies, build/release/test state, local project state, and conflict copies. |
| `.gitattributes` | Line-ending and byte-preservation rules for managed Python tools, scripts and signed assets. |
| `.vscodeignore` | VSIX inclusion/exclusion boundary; excludes source, docs, tests and local state and includes required runtime assets. |
| `render.yaml` | Managed-service Render Blueprint: `branch: main`, `autoDeployTrigger: checksPass`, health path; the Blueprint plan value is historical and must never be synced over the live plan. |
| `render-accounts.yaml` | Account-service Render Blueprint and required environment names; deployed manually. |
| `.vscode/launch.json` | Extension-host debugging configuration. |
| `.vscode/tasks.json` | Build/test/package/operator task shortcuts (**EditorLM: validate managed service**, **EditorLM: smoke deployed managed service**, **EditorLM: publish server skill changes**). |
| `.vscode/settings.json` | Development workspace settings. |
| `.github/workflows/accounts-billing.yml` | Cross-platform CI for account, database, Edge, capability, embedding, and client contracts; deploys nothing. |
| `.github/workflows/skill-service.yml` | Managed content/service CI (wording publisher, service tests, container build) and the disabled gated deploy job. |

## Implementation source

Per-file responsibilities for `src/` are in [Chapter 5](05_VS_Code_Extension.md#source-file-map); for the MCP server and managed Python tools in [Chapter 6](06_MCP_and_Local_Tools.md#files-and-implementation); for the hosted services in [Chapter 7](07_Hosted_Services_Auth_and_Data.md#service-file-map); for installer and scripts in [Chapter 8](08_Testing_Build_Installation_and_Operations.md#installer-file-map). The tables below are the auditable inventory: every file, one line.

### `src/` (148 files)

The eight files marked † are the untracked automatic-parsing modules present in the working tree; they compile and are part of the product. The count includes the ignored Dropbox conflict copy under `src/project/`, which is not source.

#### Entry point and `src/core/`

| File | Role |
| --- | --- |
| `src/extension.ts` | Composition root: UI, commands, URI handlers, bridge, MCP reconciliation, watchers, automatic extraction wiring, setup, account actions, PDF navigation, usage, managed project refresh. |
| `core/agentReadiness.ts` | Records successful real skill loads per project/host/operation. |
| `core/allowanceWarnings.ts` | None/75%-used/exhausted allowance warning levels. |
| `core/clientVersion.ts` | Reads and validates the package version for wire requests. |
| `core/editorLmProfile.ts` | Names the independent EditorLM VS Code profile; safe open-folder commands. |
| `core/languages.ts` | English/Hebrew/French project choices and OCR-language code validation. |
| `core/projectLayout.ts` | Layout versions, canonical evidence paths, reserved subtrees, layout validation. |
| `core/projectSettings.ts` | Serializes/parses `.editorlm/PROJECT_SETTINGS.md`. |
| `core/projectWorkflow.ts` | New-project folders and the single pre-initialization primary action. |
| `core/usageConsent.ts` | Installation acknowledgements and per-host consent in the platform application-data directory. |

#### `src/project/`

| File | Role |
| --- | --- |
| `projectAssets.ts` | Renders/copies project map, routers, skill stubs, managed tools, and capability sections with receipts and collision checks. |
| `projectFileVisibility.ts` | EditorLM-owned Explorer exclusions and read-only patterns. |
| `projectInitializer.ts` | Creates/upgrades the project shell, settings, templates, work log, editor associations, `.gitignore`, stable identity. |
| `projectStructureMigration.ts` | Explicit supported migration from legacy visible folders to layout 2. |
| `setupFolder.ts` | Accepts only a safe empty local project folder outside protected locations. |
| `userSkills.ts` | Validates root `user Skills/` and synchronizes receipt-owned Codex/Claude discovery stubs. |
| `projectAssets (Gilad Markman's conflicted copy 2026-09-10).ts` | Dropbox conflict copy, excluded by `tsconfig.json` and `.gitignore`; not source. |

#### `src/sources/`

| File | Role |
| --- | --- |
| `acquisition.ts` | Validates the local provenance record of an acquired source; never downloads or executes. |
| `automaticSourceExtraction.ts` † | Records local extraction needs after registration and resumes automatic source work; review and embedding stay with their owners. |
| `basicProcessing.ts` | Automatic local registration and direct-text publication; applies managed source identities and descriptions; panel readiness counts. |
| `canonicalTextReadiness.ts` | Shared read-only readiness check used by text reads, quote/embed and search; separate review state. |
| `linkedImageReview.ts` | Review items for images linked from Markdown/HTML/RTF sources. |
| `pdfEvidenceLink.ts` | Resolves identity-bound PDF evidence links by `sourceId`/`versionId`; never recovers identity from a file name. |
| `pdfReview.ts` | Loads PDF review state and publishes physical-page appearance decisions. |
| `referenceChecker.ts` | Checks versioned line citations, page/source links, anchors, duplicates, protected-source constraints, medical-progress provenance, path-only links. |
| `retainedVisualEvidence.ts` | Validates retained evidence bytes and manifests behind linked-image and visual reviews. |
| `sourceCoverage.ts` | Publishes coverage submissions (`editorlm_submit_source_coverage`) bound to version and map hash. |
| `sourceDiscovery.ts` | Classifies workspace paths as supported/unsupported/excluded/misplaced; detects physical path collisions. |
| `sourceFileStability.ts` † | Stability sampling outside the registry lock before costly work starts on an in-progress save. |
| `sourceIdentity.ts` | Reconciles a settled evidence inventory: unique-hash relocation, copies, unresolved identities, identity inquiries and resolutions. |
| `sourceOperationRegistry.ts` † | Registered run ownership for heavy operations (`maximumHeavySourceOperations`), owner liveness, recovery of interrupted operations. |
| `sourceProcessingQueue.ts` † | Local scheduling of source workers; registry ownership stays authoritative across windows. |
| `sourceProcessingRequests.ts` † | Persisted processing requests, OCR language persistence, enqueue and failure recording. |
| `sourceReconciliation.ts` | Coalesces watcher events, serializes registration work, handles deletes, surfaces safe failures. |
| `sourceRegistry.ts` | Validates and atomically publishes the schema-2 registry; cross-language lock; readiness inspection versus refresh; navigation updates and approvals; corpus map rendering. |
| `sourceStatePublication.ts` | Projects the three domains and their states under the writer lock; completion notes; scan detection notes. |
| `sources/sourceReadinessFeedback.ts` | Read-only projection of text availability, current whole-source embedding, required reviews and overlapping user-source counts. |
| `sourceText.ts` | Bounded canonical reads and searches with exact locations and continuations; approved direct-text correction. |
| `regulationsDescription.ts` | Source description derived from the signed managed regulations identity. |
| `visualReview.ts` | Unified visual review queue, submissions, optional proposals with `proposalDecision`. |

#### `src/embedding/`

| File | Role |
| --- | --- |
| `chunker.ts` | Deterministic token-bounded overlapping chunks preserving line/page spans. |
| `embeddingService.ts` | Project status, estimate/quote, exact execution and recovery, readiness, query embedding and cache, semantic search with per-source eligibility. |
| `fingerprints.ts` | Normalizes text/paths; SHA-256 source/chunk/set fingerprints. |
| `indexIdentity.ts` | Relocates registered index sources on verified rename under the registry lock; current indexed source paths. |
| `indexStore.ts` | Schema-8 `node:sqlite` index keyed by `source_id`: vectors, quotes, batches, stored scopes, query cache, readiness cache. |
| `models.ts` | Embedding model, `embeddingIndexSchemaVersion = 8`, source/location/chunk/quote/status/result contracts. |
| `projectCorpus.ts` | Loads current readable sources and their canonical text and location maps; account snapshot and processing status. |
| `queryUsage.ts` | Deduplicated local embedding-query usage records. |
| `scopedChunks.ts` † | Exact location selection before chunking so overlap cannot pull in unapproved text; scope checks. |
| `semanticRanker.ts` | Float vector serialization and exact cosine ranking. |
| `sourceEmbeddingMaintenance.ts` † | Coalesces publication and account events into embedding maintenance; no polling or second job store. |

#### `src/capabilities/`

| File | Role |
| --- | --- |
| `contracts.ts` | Capability release types and strict validation. |
| `download.ts` | Declared-asset downloads with traversal, size and SHA-256 verification. |
| `managedSourceIdentities.ts` | Signed cached capability identities supplying the regulations description. |
| `manager.ts` | Transactional install/update/repair/resume state machine with journal and lock recovery. |
| `medicalSource.ts` | Publishes the retained regulation HTML into `sources/regulations/` without overwrite and registers it. |
| `ownedAssets.ts` | Applies, rolls back, commits and repairs package-owned project assets. |
| `projectState.ts` | Selected hosts and enabled releases; medical requirement and map section. |
| `resolver.ts` | Exact compatible dependency-ordered release selection. |
| `service.ts` | Connects catalog/authorization to the manager and applies package-specific effects. |
| `setupDefaults.ts` | Account/project-bound default selections and revision fingerprint. |
| `setupDraft.ts` | Stores, validates, expires and project-binds pre-folder setup choices. |
| `setupProgress.ts` | Operation progress and host verification for UI polling. |
| `signatures.ts` | Bounded Ed25519 signed-envelope verification. |
| `state.ts` | Installed capability cache and corrupt-release repair. |
| `trust.ts` | Packaged trusted public keys (`resources/capability-trust.json`). |

#### `src/integrations/`

| File | Role |
| --- | --- |
| `bridgeSecurity.ts` | Constant-time bridge secret comparison. |
| `capabilityIntegration.ts` | VS Code-facing setup/settings orchestration and host verification. |
| `claudeMcpConfig.ts` | Merge/remove/validation of the EditorLM Claude MCP entry. |
| `claudeMcpRegistration.ts` | Receipt-owned persistence of project `.mcp.json`. |
| `claudeSetup.ts` | Claude trust, initialization, consent, extension and runtime prerequisites. |
| `codexMcpConfig.ts` | Owned Codex TOML section and complete tool allowlist. |
| `codexMcpOwnership.ts` | Receipt-owned Codex config changes with backup and locking. |
| `codexMcpRegistration.ts` | Enable/disable/refresh of the shared Codex registration. |
| `codexSidebar.ts` | Reveals the existing Codex view. |
| `editorLmBridge.ts` | Bridge descriptor/socket; validates secret, workspace, trust and host; dispatches account, embedding, managed-content, schedule, file and local-tool calls. |
| `installerActivation.ts` | Reads one installer activation request and writes the completion receipt. |
| `mcpRuntime.ts` | Versioned retained compiled MCP runtime; prunes only unreferenced complete versions. |
| `mcpSetupCheck.ts` | Probes runtime and verifies Codex/Claude configuration (`editorlm/setup-check`). |
| `nodeRuntime.ts` | Consented private Node executable with built-in SQLite. |
| `ocrReadiness.ts` | Verifies an installed OCR language with the private Tesseract runtime. |
| `pdfPageNavigation.ts` | Unicode-safe exact-page local PDF URIs. |
| `pdfViewer.ts` | Local PDF custom editor, packaged viewer loading, identity-bound page navigation. |
| `htmlPreview.ts` | Readonly native opening route to Microsoft Live Preview; no document reader or renderer; explicit text fallback and cleanup of its empty routing group. |
| `projectAgentExtension.ts` | Opens only the two known native agent extension pages. |
| `registrationInventory.ts` | Host/runtime registrations across versions; identity-preserving uninstall cleanup. |
| `uninstall.ts` | `vscode:uninstall` entry point. |

#### `src/gateway/`

| File | Role |
| --- | --- |
| `accountIdentity.ts` | Authenticated subject from a structurally valid JWT. |
| `accountRefreshTransport.ts` | Timeout for refresh headers and body. |
| `accountService.ts` | Passwordless flow, PKCE/state, SecretStorage session, refresh lock, snapshot cache, browser link, sign-out. |
| `accountSnapshot.ts` | Strict account state, allowance arithmetic, pricing, expiry, display model. |
| `browserLinkState.ts` | One-time browser handoff proof in SecretStorage. |
| `capabilityGatewayClient.ts` | Catalog/resolution/assets and authorization with signed identity verification. |
| `desktopCallback.ts` | Exact EditorLM VS Code callback route. |
| `embeddingContract.ts` | Pinned tokenizer, request shape validation, exact local token counts. |
| `embeddingGatewayClient.ts` | Chunk-only requests with one refresh retry; vector/usage/error validation. |
| `embeddingInput.ts` | Fixed model and limits shared with the generated Edge runtime. |
| `impairmentScheduleGatewayClient.ts` | Bounded schedule queries and protected response validation. |
| `managedContentCompatibility.ts` | Version floor for managed bodies; the client rejects obsolete managed content. |
| `managedReadDeadline.ts` | Cancellation and deadlines for non-billable managed reads. |
| `managedServiceTransport.ts` | Bounded managed-content fetch/JSON and stable outage wording. |
| `projectWorkflowGatewayClient.ts` | Capability-filtered workflow retrieval. |
| `signInState.ts` | One-time PKCE sign-in proof bound to callback and window. |
| `skillGatewayClient.ts` | One allowlisted named skill with version/hash/freshness validation. |
| `transportPolicy.ts` | Pinned service origins, safe request options, bounded JSON, managed context validation. |

#### `src/mcp/`, `src/tools/`, `src/impairmentSchedule/`

| File | Role |
| --- | --- |
| `mcp/bridgeClient.ts` | Finds the live bridge descriptor; connects with timeout, secret, workspace and host identity; typed bridge methods. |
| `mcp/server.ts` | Stdio JSON-RPC/MCP entry point; the complete tool definitions, `sourceVersionBindingProperties`, validation and dispatch. |
| `tools/evidenceSelection.ts` | Evidence selection validation and safe Python diagnostics. |
| `tools/managedToolService.ts` | Validates and launches managed Python operations through the private runtime; owns status, queue, OCR, extraction dispatch (`runQueuedSource`, `startSourceOcr`, `extractSource`, `resumeSourceProcessing`), rendering, finalization and evidence tools; retains the retired-tool adapters. |
| `tools/renderedSourcePage.ts` | Rendering arguments, file and hash validation; images as MCP content. |
| `tools/sourceReviewRequest.ts` | Routing-field validation for review submissions before crossing the bridge. |
| `impairmentSchedule/sourceExtractor.ts` | Verifies the retained law source version/hash and extracts the requested anchored provision. |

#### `src/shared/`

| File | Role |
| --- | --- |
| `atomicReplace.ts` | Crash-aware atomic replacement with Windows retry semantics. |
| `atomicWrite.ts` | Temp-file rename publication. |
| `locationMap.ts` | Page-bound location metadata validation. |
| `markdownImages.ts` | Scans Markdown images and their domains for linked-image review. |
| `markdownReferences.ts` | Active Markdown line references, links, anchors, version blocks and delivery-only constraints; ignores code. |
| `ownedFileLock.ts` | PID- and time-bound lock directories (`acquireOwnedFileLock`). |
| `pdfReview.ts` | PDF page inventory version, appearance decisions and review projection; physical identity verified independently. |
| `projectPaths.ts` | Existing project paths with case/identity cache and containment checks. |
| `publicError.ts` | Curated public recovery messages; redacts exception text. |
| `sourceCoverage.ts` | Coverage domains, adapters, completeness and current extraction version; coverage is published only by processing/review. |
| `sourceFormats.ts` | Supported/direct formats; temporary Office file filtering. |
| `sourceOperations.ts` † | Active source operations: claim, assert, heartbeat, release, revision matching. |
| `sourceState.ts` | Registry schema 2 domains, states, lifecycle, revisions, approvals, content binding. |
| `textLines.ts` | Canonical line arrays. |
| `visualSourceContract.ts` | Shared schema for slide/cell/DOCX text locations, inventories, mappings, notebook output limits, visual coverage completeness. |
| `workspaceIdentity.ts` | Normalized real workspace identity comparison. |
| `writerEnvironment.ts` | Fixed isolated Python probe of the Writer (LibreOffice) environment; validator factory. |
| `writerEnvironmentProbe.ts` | Generated by `scripts/generate-writer-probe.py`; the probe source. |
| `xlsxInventory.ts` | Structural validation of XLSX inventories and extraction maps. |

#### `src/ui/` and `src/usage/`

| File | Role |
| --- | --- |
| `ui/accountPage.ts` | Nonce-protected local Account page. |
| `ui/accountUsage.ts` | Usage table and refresh script. |
| `ui/capabilityMessages.ts` | Localized setup/effect/error/confirmation text. |
| `ui/capabilitySetup.ts` | Localized component/host/language setup form and progress states. |
| `ui/copilotDefault.ts` | Assistant defaults for the EditorLM profile only. |
| `ui/gettingStarted.ts` | Localized orientation page. |
| `ui/interfaceLocale.ts` | Window-scoped locale state. |
| `ui/microsoftWelcome.ts` | Closes only VS Code's built-in Welcome tabs. |
| `ui/panel.ts` | Stable panel data: pre/post-initialization views, account state, registration counts and balance. |
| `ui/sourceReadinessFeedback.ts` | Native five-color Explorer dots and hover details; cached shared source/index metadata, window-local batched status-bar messages and panel summary. |
| `ui/signInForm.ts` | Inline e-mail form, retry, focus and draft preservation. |
| `ui/signOut.ts` | Serialized sign-out/account switch. |
| `ui/welcome.ts` | First-run setup/welcome behind consent, account and project gates. |
| `usage/projectIdentity.ts` | Stable project ID and path-location windows; move/restore and legacy migration. |
| `usage/usageCollector.ts` | Imports Codex, Claude and embedding records into `.editorlm/usage.sqlite`. |
| `usage/usageHistory.ts` | Bounded probing of large history headers. |
| `usage/usageRecords.ts` | Provider-specific token counters, deduplication, model/day summaries. |
| `usage/usageService.ts` | Cached serialized worker runs and background refresh. |
| `usage/usageWorker.ts` | Worker-thread adapter. |

### `resources/project-shell/` (42 files)

| Files | Role |
| --- | --- |
| `AGENTS.md`, `PROJECT_MAP.md` | User-project router for Codex and the project map every skill reads first ([Chapter 4](04_Managed_Skills_and_Agent_Hosts.md)). |
| `skills/stubs/<skill>/SKILL.md` (12) | Native activation envelopes for `corpus`, `document-review`, `draft`, `embedding`, `evidence-assessment`, `evidence-packet`, `finalize`, `medical-committee-argument`, `medical-evidence-classification`, `plan`, `source-acquisition`, `source-processing`. Load complete cores, then references explicitly when required; no automatic reference inclusion. |
| `tools/extract-source.py`, `pdf_source.py`, `docx_source.py`, `xlsx_source.py`, `xlsx_inventory_contract.py`, `pptx_source.py`, `notebook_source.py`, `html_source.py`, `office_renderer.py`, `visual_source_contract.py` | Format extraction, inventories and rendering ([Chapter 6](06_MCP_and_Local_Tools.md#managed-python-tools)). |
| `tools/ocr-source.py`, `render-source-page.py`, `source_coverage.py`, `source_state.py`, `registry_state.py`, `project_layout.py`, `runtime_guard.py` | OCR with thresholds, page/sheet rendering, coverage publication, registry publication with identity/version contract, layout parity, exact runtime-version guard. |
| `tools/finalize-word.py`, `docx_creation.py`, `docx_validation.py`, `finalize-document.py`, `document_validation.py`, `local_document_links.py` | Word, HTML and PDF delivery with structural validation and cross-document links. |
| `tools/build-evidence-pdf.py`, `evidence_pdf.py` | Evidence packet assembly from a manifest. |

### `gateway/account-service/` (29 files)

| Files | Role |
| --- | --- |
| `.python-version`, `requirements.txt` | Python 3.12 selector and pinned dependencies. |
| `main.py`, `serve.py`, `web_app.py` | Environment/TLS configuration, Uvicorn entry, FastAPI composition and middleware. |
| `auth_provider.py`, `email_signin.py`, `flow_store.py`, `secret_records.py` | Pinned Supabase Auth client, one-time e-mail flow, encrypted short-lived record store, token and record encryption. |
| `browser_sessions.py`, `browser_handoff.py`, `browser_routes.py`, `browser-handoff.js`, `desktop-handoff.js`, `account.css` | Browser sessions, desktop-to-browser linking, same-origin routes, scripts and styles. |
| `account_gateway.py`, `account_routes.py`, `admin_routes.py`, `closure_routes.py`, `totp_qr.py` | Allowlisted RPC client, My Account pages, administration with MFA, account closure, QR packing. |
| `site_layout.py` | Shared header navigation, signed-in identity chip and card/pill/table helpers for the account and administration pages. |
| `live_auth_probe.py` | Operator smoke probe for live Auth behavior. |
| `test_account_gateway.py`, `test_admin_web.py`, `test_auth.py`, `test_browser.py`, `test_browser_web.py`, `test_lifecycle.py`, `test_serve.py`, `test_web.py` | Service unit tests (`python -m unittest`). |

### `gateway/skill-service/` (92 files)

| Files | Role |
| --- | --- |
| `app.py`, `skill_store.py`, `schedule_store.py`, `build_schedule_release.py`, `capability_routes.py`, `capability_store.py`, `capability_resolution.py`, `capability_assets.py` | Managed service routes, catalog assembly, schedule search, release build, capability transport. |
| `release_skill.py`, `smoke_service.py`, `deployment_guard.py`, `deployment_snapshot.py`, `deployment_render.py`, `deployment_smoke.py`, `deployment_main.py` | Wording-release helper, authenticated smoke client, and the tested-but-disabled deployment controller. |
| `Dockerfile`, `requirements.txt`, `PROTECTION.md`, `README.md` | Container build, dependencies, threat model, service contract. |
| `manifest.json`, `workflow/WORKFLOW.md`, `shared-references/` | Closed catalog, workflow and shared reference bodies. Release versions come from the manifest; see chapter 4. |
| `skills/<skill>/SKILL.md` (12), shared and skill-local references (9) | Whole cores; `source.resolve-unclear`, `handwriting.transcription`, `shared.source-references`, `shared.hebrew`, `evidence.medical-gaps`, `medical.topic-summary`, `medical.regulation-matching`, `finalize.docx-templates`, `finalize.pdf-layout`. Exact paths and consumer declarations are in the manifest. |
| `law/*.json` (6) | Server-only structured schedule dataset (ledger below). |
| `capability-releases/**` (20) | Immutable signed release envelopes and assets (ledger below). |
| `test_*.py` (13) | Service tests (ledger below). |

### `gateway/supabase/` (32 files)

| Files | Role |
| --- | --- |
| `README.md`, `config.toml` | Deployment boundary and environment-name inventory; local Supabase configuration. |
| `baseline/001_accounts.sql` … `008_direct_alerts.sql` | The eight-module consolidated database baseline ([Chapter 7](07_Hosted_Services_Auth_and_Data.md#database-file-map)). |
| `migrations/*.sql` (10) | Historical incremental migrations (ledger below); never replayed over the baseline. |
| `functions/embedding-gateway/index.ts`, `handler.ts`, `incidentMail.ts`, `handler_test.ts` | Embedding gateway Edge Function and its Deno tests. |
| `functions/embedding-gateway/generated/embeddingInput.js`, `tokenizer.js`, `tiktoken_bg.js`, `manifest.json`, `package.json`, `LICENSE` | Generated runtime mirror of the desktop limits and pinned tokenizer, checked byte-for-byte by `scripts/build-embedding-edge.cjs --check`. |
| `tests/capabilities.sql`, `tests/embedding_gateway_hardening.sql` | Database-side capability and accounting checks. |

### `scripts/` (56 files)

| Files | Role |
| --- | --- |
| `clean-output.cjs`, `build-installer.ps1`, `build-macos-installer.py`, `build-rtf-editor.cjs`, `build-office-viewer.cjs`, `build-embedding-edge.cjs` | Build and packaging. |
| `build-capability-packages.cjs`, `build-ocr-language-package.cjs`, `stage-capability-assets.cjs`, `sign-capability-release.cjs`, `prepare-capability-publication.cjs`, `prepare-capability-status.cjs`, `verify-capability-publication.cjs`, `verify-capability-container.py`, `ocr-language-sources.json` | Capability package build, signing, publication handoff and verification. |
| `verify-vsix.py`, `verify-office-vsix.py`, `verify-rtf-vsix.py` | Package verification. |
| `account-service-setup.cjs`, `account-service-login.sql`, `Account-Service-Setup.cmd`, `account-setup-clipboard.ps1`, `embedding-key-setup.cjs`, `Embedding-Key-Setup.cmd`, `protected-signing-key.cjs`, `windows-key-protection.ps1`, `backup-signing-key.cjs`, `backup-password-dialog.ps1`, `Create-Signing-Key-Backup.cmd` | Restricted-role, key and signing-key operator tooling. |
| `prepare-accounts-baseline.cjs`, `prepare-accounts-beta-reset.cjs`, `reset-owner-test-account.cjs`, `accounts-deployment-inventory.sql`, `accounts-enable-beta-signup.sql`, `accounts-legacy-data-check.sql`, `accounts-reset-state-check.sql`, `accounts-reset-verification.sql`, `accounts-restore-fingerprint.sql` | Database handoff assembly, owner test-account reset and operator SQL. |
| `test-accounts-db.cjs`, `test-accounts-auth.cjs`, `test-accounts-reset.cjs`, `test-skill-publisher.cjs`, `test-office-viewer.cjs`, `test-rtf-editor.cjs`, `test-rtf-save.cjs` | Real-service and viewer test harnesses. |
| `validate-skill-service.ps1`, `smoke-managed-service.ps1`, `publish-server-skills.ps1` | Managed-service validation, deployed smoke, wording publisher. |
| `evidence-packet-rendering-trial.py`, `codex-usage.py`, `generate-writer-probe.py`, `preview-setup.cjs`, `preview-capability-setup.cjs` | Developer utilities: rendering trial, standalone Codex usage report, generator of `src/shared/writerEnvironmentProbe.ts`, setup-page previews. |
| `Start-Clean-Install-Test.ps1`, `Start-Clean-Install-Test.cmd`, `sandbox/Start-Guest-Test.ps1` | Windows Sandbox clean-install harness. |

### `installer/` (12 files)

| Files | Role |
| --- | --- |
| `EditorLM.iss`, `Install-EditorLM.ps1`, `Install-Progress.ps1` | Inno wizard (`Uninstallable=no`), Windows provisioning worker, progress monitor. |
| `install-node-runtime.py`, `test_node_runtime.py` | Atomic private Node install and its tests. |
| `node-runtime-manifest.json`, `ocr-runtime-manifest.json`, `python-requirements-runtime.txt` | Pinned Node, Tesseract and Python runtime inventories. |
| `macos/EditorLM-Consent.js`, `macos/Install-EditorLM.command`, `macos/README.txt` | macOS bundle (built, unsupported). |

### `skills/` (10 files) — development-team skills

`grill-me`, `plan-review`, `stage-review`, `tdd-stage`, `ubiquitous-language`, each with `SKILL.md` and `agents/openai.yaml`. They guide Codex while developing EditorLM itself ([Chapter 4](04_Managed_Skills_and_Agent_Hosts.md#development-team-skills)); they are never shipped to user projects.

## Repository activation envelopes

The development repository retains historical tracked Codex activation envelopes under `.agents/skills/`. Each has native YAML front matter describing when it applies and one operational instruction: load the complete authenticated body through `get_skill`. The repository `AGENTS.md` prohibits activating them while developing EditorLM itself.

| File | Loaded workflow |
| --- | --- |
| `.agents/skills/editorlm-draft/SKILL.md` | Drafting and revision. |
| `.agents/skills/editorlm-embedding/SKILL.md` | Embedding and retrieval readiness. |
| `.agents/skills/editorlm-evidence-packet/SKILL.md` | Evidence-packet assembly. |
| `.agents/skills/editorlm-evidence-review/SKILL.md` | Evidence-gap review. |
| `.agents/skills/editorlm-finalize/SKILL.md` | Deliverable conversion and validation. |
| `.agents/skills/editorlm-medical-committee-argument/SKILL.md` | Medical committee/insurance advocacy. |
| `.agents/skills/editorlm-medical-evidence-classification/SKILL.md` | Evidence organization by impairment. |
| `.agents/skills/editorlm-plan/SKILL.md` | Document-specific planning. |
| `.agents/skills/editorlm-research/SKILL.md` | Corpus-grounded research. |
| `.agents/skills/editorlm-resolve-unclear-sources/SKILL.md` | User-assisted resolution of unreadable material. |
| `.agents/skills/editorlm-review/SKILL.md` | Draft review and evidence verification. |
| `.agents/skills/editorlm-source-processing/SKILL.md` | Source processing, review, summary, and continuation. |

These historical repository envelopes are not the current product catalog and must not be activated for development. User-project templates under `resources/project-shell/skills/stubs/` implement the current 12-core catalog: Evidence Assessment and Document Review replace the old names, Source Acquisition replaces GitHub Projects, Research/standalone unclear-source/handwriting activation is retired. See chapter 4.

## Exact ledgers for grouped file families

### Managed impairment-schedule dataset

| File | Role |
| --- | --- |
| `gateway/skill-service/law/editorlm_manifest.json` | Dataset scope, source version/hash, file relationships, minimum client, currency qualification, permitted use. |
| `gateway/skill-service/law/chapter_description.json` | Schedule chapters to short navigation descriptions. |
| `gateway/skill-service/law/statute_no_disability.json` | Hierarchy for deterministic navigation without a disability determination. |
| `gateway/skill-service/law/statute_dict.json` | Full retrievable provision text keyed by stable identifiers. |
| `gateway/skill-service/law/para_ids.json` | Stable provision identifiers, including parent-title identifiers, used by search and retrieval. |
| `gateway/skill-service/law/source_locators.json` | Structured provisions mapped back to the retained original HTML source. |

### Historical Supabase migrations

Fresh deployments use `gateway/supabase/baseline/001_accounts.sql` through `008_direct_alerts.sql`; operators never replay this sequence over the installed baseline.

| File | Change originally introduced |
| --- | --- |
| `gateway/supabase/migrations/202608180001_editorlm_gateway.sql` | Initial account/embedding gateway schema and RPC foundation. |
| `gateway/supabase/migrations/202608180002_editorlm_beta_accounts.sql` | Beta account and credit model. |
| `gateway/supabase/migrations/202608210001_editorlm_gateway_hardening.sql` | Authority, validation, and accounting hardening. |
| `gateway/supabase/migrations/202608220001_editorlm_embedding_recovery.sql` | Recovery state for uncertain provider outcomes. |
| `gateway/supabase/migrations/202608220002_editorlm_embedding_policy.sql` | Embedding policy and operational controls. |
| `gateway/supabase/migrations/202608220003_editorlm_beta_allowance.sql` | Free-beta allowance behavior. |
| `gateway/supabase/migrations/202609030001_editorlm_skill_entitlement.sql` | Managed-skill entitlement model. |
| `gateway/supabase/migrations/202609030002_editorlm_free_grant_allowance.sql` | Free-grant accounting integration. |
| `gateway/supabase/migrations/202609040001_editorlm_capabilities.sql` | Capability catalog, releases, entitlements, and authorization. |
| `gateway/supabase/migrations/202609040002_capability_transport_authorization.sql` | Restricted capability-asset transport authorization. |

### Managed-service test modules

| File | Principal verification |
| --- | --- |
| `gateway/skill-service/test_capability_resolution.py` | Dependency ordering, compatible releases, signed envelopes, resolution rejection paths. |
| `gateway/skill-service/test_capability_routes.py` | Authenticated catalog/authorization/resolution/asset HTTP behavior and safe errors. |
| `gateway/skill-service/test_capability_store.py` | Catalog schema, platform/locale/category filtering, immutable release metadata. |
| `gateway/skill-service/test_schedule_app.py` | Protected schedule HTTP authorization, bounded inputs, result modes, response shape. |
| `gateway/skill-service/test_schedule_store.py` | Dataset validation, hierarchy and ancestor-title search, provision retrieval, locators, source correspondence. |
| `gateway/skill-service/test_skill_store.py`, `test_skill_references.py` | Closed manifest, exact bodies, explicit references, order/budget, cached measurements, authorization and version binding. |
| `gateway/skill-service/test_managed_context.py` | Managed payload context: package context, host filters, invariants. |
| `gateway/skill-service/test_release_skill.py` | Wording-release bump helper and Git scope validation. |
| `gateway/skill-service/test_smoke_service.py` | Authenticated smoke contract: redirects refused, bounded sizes, identifiers verified. |
| `gateway/skill-service/test_deployment_guard.py` | Deployment eligibility, exact-commit state transitions, failure handling, rollback policy. |
| `gateway/skill-service/test_deployment_main.py` | End-to-end controller orchestration and gated behavior. |
| `gateway/skill-service/test_deployment_render.py` | Restricted Render client requests, polling, timeout, error handling. |
| `gateway/skill-service/test_deployment_smoke.py` | Short-lived smoke identity lifecycle and non-disclosure. |
| `gateway/skill-service/test_deployment_snapshot.py` | Clean exact-Git snapshot creation and unexpected-content rejection. |

### Signed capability release contents

| Exact files | Role |
| --- | --- |
| `gateway/skill-service/capability-releases/editorlm.core/{1.4.0,2.1.0}/envelope.json` | Immutable signed core-package declarations. |
| `gateway/skill-service/capability-releases/provider.codex/{1.4.0,2.1.0}/envelope.json` | Signed Codex provider-package declarations. |
| `gateway/skill-service/capability-releases/provider.claude-code/{1.4.0,2.1.0}/envelope.json` | Signed Claude Code provider-package declarations. |
| `gateway/skill-service/capability-releases/medical.il-disability/{1.4.0,2.1.0}/envelope.json` | Signed medical-package declarations and asset hashes. |
| `gateway/skill-service/capability-releases/medical.il-disability/{1.4.0,2.1.0}/DisabilityStatue.html` | Versioned retained original law source installed by the package. |
| `gateway/skill-service/capability-releases/medical.il-disability/{1.4.0,2.1.0}/SOURCE_VERSION` | Human-readable source version accompanying each retained law asset. |
| `gateway/skill-service/capability-releases/medical.il-disability/{1.4.0,2.1.0}/sourceExtractor.js` | Package-owned deterministic extraction adapter for the retained source. |
| `gateway/skill-service/capability-releases/ocr.fra/{1.4.0,2.1.0}/envelope.json` | Signed French OCR package declarations. |
| `gateway/skill-service/capability-releases/ocr.fra/{1.4.0,2.1.0}/fra.traineddata` | Upstream French Tesseract model bytes verified by the envelope hash. |
| `gateway/skill-service/capability-releases/ocr.fra/{1.4.0,2.1.0}/tessdata-LICENSE` | Upstream license for the packaged OCR data. |

### Maintained RTF integration

| File | Role |
| --- | --- |
| `resources/rtf-editor/upstream.json` | Pins upstream repository/commit, maintained source directory, distribution identity/version, patch, exclusions. |
| `resources/rtf-editor/rtf-3.3.1-editorlm.patch` | Baseline EditorLM patch series against the recorded upstream. |
| `resources/rtf-editor/upstream-links-save.patch` | Link-navigation and save-related changes isolated for upstream review. |
| `resources/rtf-editor/upstream-save-lifecycle.patch` | Save-lifecycle behavior isolated for upstream review. |
| `resources/rtf-editor/LICENSE.txt` | Upstream MIT license preserved with the redistributed maintained extension. |

### Default templates and generated Edge runtime

| File | Role |
| --- | --- |
| `resources/templates/defaults/Hebrew-Template.docx` | Pandoc reference DOCX used when Word automation is unavailable. |
| `resources/templates/defaults/Hebrew-Template.dotx` | Word template used by the normal Hebrew/RTL finalization path. |
| `gateway/supabase/functions/embedding-gateway/generated/LICENSE` | Tokenizer dependency license beside the generated Edge runtime. |

### Shared non-code test fixtures

| File | Role |
| --- | --- |
| `test/evidenceSelectionCases.json` | Valid/invalid evidence-selection cases shared with the Python packet implementation. |
| `test/fixtures/source-paths.json` | Cross-language path-normalization and reserved-source cases keeping TypeScript and Python identical. |
| `test/fixtures/retired-hebrew-docx-builder.py.gz` | Compressed copy of the retired `build_hebrew_docx.py`, used to assert it is never reinstalled. |
| `test/fixtures/retired-html-extractor.py.gz`, `retired-html-extractor-07b31c97.py.gz`, `retired-html-extractor-17a88c91.py.gz` | Compressed copies of the retired `extract-html.py` variants, used to assert retirement and replacement by `html_source.py`. |

## Test catalog

All 172 files under `test/` (164 tracked and the eight untracked automatic-parsing files, marked †). Node tests run through `npm test`; Python tests run from the Node suite through the private test runtime; probes and host-acceptance harnesses run on demand ([Chapter 8](08_Testing_Build_Installation_and_Operations.md#test-architecture)).

### Account, gateway, and service client tests

| Test file | Principal coverage |
| --- | --- |
| `accountBaseline.test.ts` | Reproducible baseline, module/release inventory, overwrite/tamper refusal. |
| `accountBrowserLink.test.ts` | One-time My Account browser proof, expiry/profile isolation, token non-disclosure, safe number confirmation. |
| `accountColdStart.test.ts` | Cold hosted account readiness, routing, cancellation, no background wake. |
| `accountDisplay.test.ts` | Snapshot contract, balance isolation, stale display, missing-account guidance. |
| `accountPage.test.ts` | Localized account page actions, busy state, close/refresh UI. |
| `accountRefreshContention.test.ts` | Session replacement, refresh ownership, contention, chronological sign-in/out. |
| `accountRefreshTransport.test.ts` | Header/body timeout for refresh responses. |
| `accountSetup.test.ts` | Restricted role/key setup, SCRAM, TLS URL, private CLI behavior. |
| `allowanceWarnings.test.ts` | 75% and exhausted warning thresholds. |
| `desktopCallback.test.ts` | Exact VS Code callback and PKCE/window routing. |
| `desktopHandoffPage.test.ts` | Browser return page behavior. |
| `embeddingGatewayClient.test.ts` | Chunk-only gateway calls, output/error validation, refresh retry, unknown usage. |
| `embeddingGatewayContract.test.ts` | Fixed model, request limits, forbidden metadata, recovery UUID. |
| `gatewayDatabaseIntegration.test.ts` | Production authority refuses end-user reservation RPC (opt-in, environment-gated). |
| `gatewayDeployment.test.ts` | Baseline/Edge/account-host release checks and required external suites. |
| `gatewaySecurity.test.ts` | Pinned origins, redirects, deadlines, body bounds, safe errors. |
| `managedContentCompatibility.test.ts` | Version floor for workflow, tool guide and skill bodies; obsolete managed content rejected. |
| `managedServiceOutage.test.ts` | Managed read deadline, cancellation, error identity, billing-safe outage behavior. |
| `publicError.test.ts` | Curated public diagnostics and exception redaction. |
| `skillGatewayClient.test.ts` | Named skill request/refresh/size/hash/shape and data minimization. |
| `projectWorkflowGatewayClient.test.ts` | Project workflow request and response contract. |
| `impairmentScheduleGatewayClient.test.ts` | Bounded schedule inputs, source-view ID, patient-field rejection, refresh. |

### Capability and host integration tests

| Test file | Principal coverage |
| --- | --- |
| `capabilities.test.ts` | Package build/staging/publication/signature separation and OCR license. |
| `capabilityDownloads.test.ts` | Resolution signature, byte verification, no overwrite/traversal. |
| `macosCapabilities.test.ts` | Mac package targets, old-Windows/new-Mac server resolution, signed setup simulations and the real Bash consent writer; no native Mac acceptance claim. |
| `capabilityManager.test.ts` | Journals, locks, resume, partial commits, idempotency, error preservation. |
| `capabilityRepair.test.ts` | Owned-asset rollback/repair/backups and redirected-path refusal. |
| `capabilityService.test.ts` | Full chronological setup, host failure/retry/deselection, independent packages. |
| `capabilitySetupInteraction.test.ts` | Setup/settings UI actions, selection state, native extension links, localization. |
| `settingsChanges.test.ts` | Safe component replacement/removal, cancellation, core/last-host constraints. |
| `setupConnectionRegression.test.ts` | Discovery versus real agent readiness and retained failures. |
| `setupDraft.test.ts` | Account-bound expiring pre-project choices and folder handoff. |
| `claudeMcpConfig.test.ts` | Claude merge/adopt/ownership/lock/remove and unrelated config preservation. |
| `claudeSetup.test.ts` | Claude trust/consent/extension/runtime prerequisites and retained runtime. |
| `codexMcpOwnership.test.ts` | Codex TOML ownership, legacy migration, backups, foreign-policy refusal, current tool allowlist. |
| `codexMigrationIntegration.test.ts` | Real legacy-to-shared-registry integration. |
| `mcpStage8.test.ts` | MCP allowlist, enable/disable, runtime SQLite/transitive assets, pruning, asynchronous OCR start. |
| `mcpBridgeRegistry.test.ts` | Multi-window routing, medical discovery, stale bridge, no unsafe repeat. |
| `mcpGuidance.test.ts` | Managed guidance names only existing tools and parameters; no retired tool names in workflow, guide or skills. |
| `managedProcessDiagnostics.test.ts` | Managed-process failure diagnostics (missing files, unsupported formats, runtime failures, limits) without tracebacks. |
| `modularProject.test.ts` | Host-specific envelopes, optional retirement, settings/OCR/capability UI. |
| `registrationInventory.test.ts` | Cross-version inventory, locks, uninstall identity, readiness, Claude ownership. |
| `projectAgentExtension.test.ts` | Only known agent extension navigation and no implicit installation. |

### Source registration, state, and automatic processing tests

| Test file | Principal coverage |
| --- | --- |
| `sourceProcessingContract.test.ts` | Required description in both renderers, three-domain tools, ordinary work references, retrieval exclusion and source-change isolation. |
| `sourceRegistry.test.ts` | Schema-2 registry publication, versions, approvals, readiness inspection versus refresh, paths, hashes, corpus map, scale, concurrency. |
| `sourceRegistryState.test.ts` | Registry state projection and Python/TypeScript publication parity (identity, version, deleted sources). |
| `test/sourceReadinessController.test.ts` | Native API integration with real temporary registry/SQLite files; 50-file notifications, cache reuse, corruption, missing index, partial scope and edited originals. |
| `test/htmlPreview.test.ts` | Requested-URI delegation, deferred native input retirement, text fallback, cancelled activation and preservation of other editor groups. |
| `test/sourceReadinessFeedback.test.ts` | Color precedence, OCR obligations versus optional/unknown coverage, stale revisions, exclusions and live panel counters. |
| `sourceState.test.ts` | Domain and state contract, lifecycle validation, content binding, revisions. |
| `sourceCompletionNotes.test.ts` | Completion notes from state publication: pending OCR page and visual item counts, scan detection notes. |
| `sourceOperations.test.ts` † | Claim, assert, heartbeat and release of active source operations; revision matching. |
| `sourceOperationRegistry.test.ts` † | Heavy-operation limit, owner liveness, recovery of interrupted operations. |
| `sourceFileStability.test.ts` † | Stability sampling and unstable-file refusal. |
| `sourceWatcherRegistration.test.ts` | Watcher-driven registration coalescing, deletes, automatic extraction enqueue. |
| `automaticSourceProcessing.test.ts` † | End-to-end automatic extraction through the installed managed Python and real converters; queue recovery. |
| `sourceProcessingFixtures.ts` † | Shared fixtures for the automatic-processing suites; no production code. |
| `registryLock.test.ts` | Node/Python shared lock, owner recovery, contention, error truthfulness. |
| `sourceText.test.ts` | Line/location mapping, bounded search/continuation, stale/correction/long lines, `textOrigin` validation. |
| `summaryWaiver.test.ts` | Signed identity, regulations description and preservation of source data. |
| `regulationsProcessing.test.ts` | Managed regulation registration/conversion without retained-source mutation. |
| `medicalSource.test.ts` | Safe retained regulation publication/registration and capability trust. |
| `medicalEvidence.test.ts` | Project map names but does not create/edit the visible medical index. |
| `impairmentSource.test.ts` | Local anchored law extraction, digest failure, JSON/HTML correspondence. |
| `acquisition.test.ts` | Local provenance record validation for acquired sources. |
| `githubAcquisition.test.ts` | GitHub project acquisition: pinned revision, network permission, local registration. |
| `projectLayout.test.ts` | TypeScript/Python path parity, canonical registry keys, reserved subtrees. |
| `source_registration_diagnostic_test.py` | Python registration diagnostics for unreadable or misplaced sources. |
| `registry_publish_test.py` | `registry_state.py` publication: identity/version contract, no overwrite of newer versions, deleted sources not revived. |

### Format extraction, coverage, and visual review tests

| Test file | Principal coverage |
| --- | --- |
| `sourceCoverage.test.ts` | Coverage domains, receipts, completeness, alternative-result submission, legacy CSV/RTF rejection. |
| `tabularExtraction.test.ts` | CSV/XLS tabular extraction including UTF-16 end to end. |
| `tabular_extraction_test.py` | Python tabular extraction contract. |
| `docxSourceInventory.test.ts` | DOCX OOXML inventory, metadata, mapping validation. |
| `docxVisualBatch.test.ts` | Atomic DOCX visual review batches. |
| `docxRetirement.test.ts` | Retired DOCX builder and HTML extractor never reinstalled; replacements present. |
| `docx_source_inventory_test.py` | `docx_source.py` inventory and occurrence binding. |
| `docx_source_fixture_test.py` | Controlled DOCX fixtures (including SmartArt) for inventory tests. |
| `docx_validation_test.py` | `docx_validation.py` structural validation. |
| `xlsxSourceInventory.test.ts` | XLSX inventory and extraction-map validation. |
| `xlsx_source_inventory_test.py` | `xlsx_source.py` occurrence inventory. |
| `xlsx_source_fixture_test.py` | Controlled XLSX fixtures with charts and images. |
| `xlsx_renderer_test.py` | Calc rendering through `office_renderer.py::SpreadsheetRenderer`. |
| `pdfSourceInventory.test.ts` | Physical-page inventory gates and source-version change. |
| `pdf_source_inventory_test.py` | `pdf_source.py` inventory: rotation, CropBox, forms, attachments, version change. |
| `pdf_targeted_review_test.py` | Targeted OCR/appearance review selection and thresholds. |
| `pdfReview.test.ts` | Page identity, appearance decisions, crop and render binding; hash mismatches rejected. |
| `pdfEvidenceLink.test.ts` | Identity-bound link resolution; deleted/ambiguous/unregistered identities refuse substitutes; path-only links flagged. |
| `pptx_source_test.py` | `pptx_source.py` slide/component extraction. |
| `notebookWorkflow.test.ts` | Notebook extraction workflow, cell locations, output limits, visual coverage. |
| `notebook_source_test.py` | `notebook_source.py`: cells never executed, outputs and images bounded. |
| `notebook_resources_test.py` | Notebook resource and image handling. |
| `html_source_test.py` | `html_source.py` static extraction with object inventory. |
| `rtf_extraction_test.py` | RTF extraction through Pandoc with text-item comparison. |
| `visualReview.test.ts` | Unified visual queue, submissions, optional proposals, deferred/declined decisions. |
| `visualSourceContract.test.ts` | Shared slide/cell/DOCX schema, mappings, notebook limits, coverage completeness. |
| `linkedImageReview.test.ts` | Linked-image review items and retained evidence validation. |
| `markdownImages.test.ts` | Markdown image scanning and domain extraction. |
| `ocrReviewState.test.ts` | OCR review queue state, `reviewRevision`, confirmed status rejected for agent-vision items. |
| `renderedSourcePage.test.ts` | Managed launch, argument isolation, page/sheet/review modes, image geometry/hash/MCP results. |
| `rendered_source_page_test.py` | Python page/crop/sheet/cache/bounds/version behavior and retained-evidence rendering. |
| `document_renderer_test.py` | `office_renderer.py` Writer/Calc/Impress rendering contracts. |
| `writerEnvironment.test.ts` | Isolated Writer environment probe and validator. |

### Embedding and retrieval tests

| Test file | Principal coverage |
| --- | --- |
| `embeddingExactCount.test.ts` | Edge/desktop tokenizer parity, multilingual exact count, token splitting/provenance. |
| `embeddingIndex.test.ts` | Chunk/page spans, vector serialization/ranking, schema-8 SQLite identity keys, stored scopes, privacy. |
| `embeddingService.test.ts` | Estimate/quote modes, quote binding, reuse, batch/recovery/accounting, query cache, stale and ineligible sources, partial search. |
| `scopedChunks.test.ts` † | Exact location selection before chunking; unapproved text never enters a chunk. |

### Document tools and delivery tests

| Test file | Principal coverage |
| --- | --- |
| `referenceChecker.test.ts` | Line/page/version/link/anchor/delivery checks, path-only links, code exclusion. |
| `evidenceSelection.test.ts` | Shared schema 3/4 validation and safe diagnostics. |
| `evidencePdfTool.test.ts` | Exact approved pages, source hashes, atomic pair/recovery, links, installed runtime. |
| `evidence_pdf_test.py` | Python selection, rendering, assembly, link/bookmark/signature verification. |
| `documentValidation.test.ts` | HTML/PDF delivery validation results. |
| `document_validation_test.py` | `document_validation.py` structural checks. |
| `word_creation_validation_test.py` | `docx_creation.py` and `docx_validation.py` Word route checks. |
| `word_view_lifecycle_test.py` | Eight review requests, invalid intermediates, timeout cleanup ownership and localized template-style regression checks. |
| `fixtures/wordViewingGuidance.json` | Bounded owner-approved Word viewing amendment for both client and hosted-service content checks. |
| `local_document_links_test.py` | Cross-document local links in delivered documents. |
| `wordOpenMode.test.ts` | Word open destination defaults/validation. |
| `wordRender.test.ts` | Word PDF export/render result and failure truthfulness (optional when Word is absent). |
| `projectWorkflow.test.ts` | Large end-to-end managed project assets/tools/finalization/OCR/processing workflow suite. |
| `serverSkillAssets.test.ts` | Managed guidance invariants, no full bodies in the project shell, manifest/service validation. |

### Project, UI, installer, and usage tests

| Test file | Principal coverage |
| --- | --- |
| `cleanInstallSandbox.test.ts` | Isolated read-only snapshots, no host reset/mount, guest keyboard/language. |
| `copilotDefault.test.ts` | Dedicated profile only, one-time migration, no host/sidebar mutation. |
| `gettingStarted.test.ts` | Localized Help lifecycle and setup completion behavior. |
| `installerAgentSelection.test.ts` | Base dependencies before optional host selection. |
| `installerCopilot.test.ts` | New-profile assistant settings only. |
| `installerOffice.test.ts` | Required maintained Office viewer version on Windows/macOS packaging. |
| `installerProfile.test.ts` | JSONC/profile preservation, dependency migration, shared build input. |
| `installerProgress.test.ts` | Real observed progress, quiet/user waits, error propagation. |
| `installerRenderer.test.ts` | Pinned LibreOffice MSI, verification, UAC/failure/restart behavior. |
| `installerTabCleanup.test.ts` | Closes only installer-owned tabs. |
| `interfaceLocale.test.ts` | Window/project language isolation and complete English/Hebrew surfaces. |
| `panelInteraction.test.ts` | Account actions, stale operations, disclosure state, language changes. |
| `panelLiveData.test.ts` | Patch-not-replace live data, counters, expiry, collisions, no path leaks. |
| `pdfPageNavigation.test.ts` | Unicode path, exact page, separate tabs, viewer readiness, traversal rejection. |
| `projectFileVisibility.test.ts` | Owned hide/show/read-only patterns and no workflow controls. |
| `setupFolder.test.ts` | Safe empty local folder boundary. |
| `signInForm.test.ts` | Input validation, double submission, draft/focus, retry, stale response. |
| `signOut.test.ts` | Serialized account switch/sign-out, safe failure and view handling. |
| `usageConsent.test.ts` | Platform application-data path and two acknowledgements. |
| `projectIdentity.test.ts` | Stable identity across reopen/move/backup and path-reuse isolation. |
| `projectUsage.test.ts` | Codex/Claude/embedding parsing, attribution, persistence, privacy, unknown fields. |
| `usageHistory.test.ts` | Large-history probe budgets and fair cross-agent/project discovery. |
| `userSkills.test.ts` | User-skill stubs, preservation, retirement, receipt damage. |
| `webviewSecurity.test.ts` | Fresh nonce CSP and authorized inline code only. |
| `welcomeFocus.test.ts` | Welcome gates, initialized sign-in, focus/draft preservation. |
| `ownerReset.test.ts` | Preview-only default, pinned owner identity, rollback and non-test refusal. |
| `protectedSigningKey.test.ts` | DPAPI signing key round trip and no overwrite. |
| `signingBackup.test.ts` | Hidden password and portable encrypted backup tamper/wrong-password checks. |
| `embeddingKeySetup.test.ts` | Independent HMAC keys, exact settings, private CLI, DPAPI/tamper checks. |
| `supabaseMirror.test.ts` | Exact pinned Supabase source mirror used by release tests. |

### Host-acceptance harnesses and probes

These run on demand against a real VS Code host, the installed managed Python or a real renderer; they are not part of `npm test`.

| File | Purpose |
| --- | --- |
| `runAutomaticParsingHostAcceptance.cjs` † | Launches the automatic-parsing acceptance against a VS Code development host with the repository extension. |
| `automaticParsingHostAcceptance.cjs` † | Verifies extraction triggered by file events, state publication, replacement and deletion handling, queue recovery. |
| `plan14_host_fixture.cjs`, `plan14_host_fixture.py` | Create the tool-acceptance test project (DOCX/XLSX/PDF fixtures) under `.test-runtime/plan14-host-*`. |
| `plan14_host_bridge.cjs` | Local bridge accepting only those test projects; starts the real MCP server and records calls without secrets. |
| `plan14_host_call.cjs` | Issues one real MCP call through the bridge from an agent session. |
| `plan14_host_acceptance.cjs` | `prepare` and `verify-long` phases: agent review with rendered images, then verification of published occurrences. |
| `docx_pipeline_probe.cjs` | Two-phase DOCX pipeline (prepare and render; complete after real image inspection). |
| `xlsx_pipeline_probe.cjs` | Two-phase XLSX pipeline with Calc rendering and occurrence publication. |
| `pdf_pipeline_probe.cjs` | PDF pipeline: appearance review, controlled transcription, OCR completion, attachment reading, coverage and description, one embedding input. |
| `linked_image_pipeline_probe.cjs` | Markdown/HTML linked-image review pipeline with retained evidence. |
| `retained_visual_probe.cjs` | Retained-evidence rendering after cache cleanup; missing evidence yields a focused error. |
| `docx_source_probe.py`, `xlsx_source_probe.py` | Generate DOCX/XLSX fixtures and print inventories for manual inspection. |
| `docx_smartart_fixture.py` | Controlled five-part SmartArt package (data, layout, style, colors, cached drawing) for negative diagram acceptance. |
| `pdf_visual_probe.py` | Generates the PDF fixture: text pages, shared chart image, vector drawing, scanned page, attachment, rotated page with CropBox. |
| `pdf_render_probe.py` | Renders full pages, crop and navigation page for visual inspection. |
| `xlsx_render_probe.py` | Renders Calc sheets for visual inspection. |
| `rtf_extraction_probe.py` | Compares RTF extraction items against a Pandoc reference (`--pandoc`, `--output`). |

### Shared test fixtures and helpers

| File | Purpose |
| --- | --- |
| `projectFixture.ts` | Test-only initialized project builder. |
| `renderFixtures.ts` | Renderer availability and fixture helpers. |
| `coverageFixture.ts` | Coverage receipt fixtures for extraction and review tests. |
| `sourceProcessingFixtures.ts` † | Fixtures for the automatic-processing suites. |
| `evidenceSelectionCases.json`, `fixtures/source-paths.json`, `fixtures/*.gz` | Non-code fixtures (ledger above). |

## Documentation catalog

Completed correction plans, experiments and byte-preserved approved snapshots are catalogued in [Archive/Corrections](../Archive/Corrections/README.md). The open overview and bilingual Correction 11 were archived there on 2026-10-08 without implementation. The installer baseline, installer repair, Hyper-V and Mac plans are under `Docs/Archive/Installation/`; desktop work is retired.

### Project Book (English)

`Docs/Project_Book/00_README.md` plus twelve chapters: `01_Product_Overview.md`, `02_User_Workflow.md`, `03_Technical_Architecture_and_Repository.md`, `04_Managed_Skills_and_Agent_Hosts.md`, `05_VS_Code_Extension.md`, `06_MCP_and_Local_Tools.md`, `07_Hosted_Services_Auth_and_Data.md`, `08_Testing_Build_Installation_and_Operations.md`, `09_Future_Planning_and_Known_Gaps.md`, `10_File_Catalog.md`, `11_Current_State_Verification.md` (titled "Verification and History"), `12_Glossary.md`. The book is the only current-state description of the application. The former `00_README.html` edition is retired.

### Project Book (Hebrew)

`Docs/Project_Book_Hebrew/00_README.md` plus thirteen chapters `01_סקירת_המוצר.md`, `02_תהליך_העבודה_של_המשתמש.md`, `03_הארכיטקטורה_הטכנית_ומבנה_המאגר.md`, `04_מיומנויות_מנוהלות_ומארחי_סוכנים.md`, `05_הרחבת_VS_Code.md`, `06_MCP_וכלים_מקומיים.md`, `07_שירותים_מתארחים_אימות_ונתונים.md`, `08_בדיקות_בנייה_התקנה_ותפעול.md`, `09_תכנון_עתידי_ופערים_ידועים.md`, `10_קטלוג_הקבצים.md`, `11_אימות_המצב_הנוכחי.md`, `12_מילון_מונחים.md`. The Hebrew edition mirrors the English chapters one to one.

### Future plans (`Docs/Future_Plans/`)

Unimplemented work only; summarized in [Chapter 9](09_Future_Planning_and_Known_Gaps.md).

| File | Content |
| --- | --- |
| `README.md` | Index of the future-plans documents and the rule that nothing here is implemented behavior. |
| `13_Operations_and_Retention.md` | Administrator dashboard, digests, outbox, monitoring, telemetry, repeat-grant prevention, scheduled retention — deferred until distribution beyond chosen recipients. |
| `Accounts_and_Billing_Future_Plans.md` | Remaining hosted acceptance checklist, operational items, Track B payments, company accounts. |
| `Single_Active_Computer_Per_Account.md` | One computer at a time issuing protected server requests per account through a server-side lease. |
| `23_macOS_Feature_Parity.md` | macOS OCR runtime, Word route, clean-Mac acceptance, and the built but unsupported bundle. |
| `Open_Technical_Decisions.md` | Living list of open decisions: retrieval defaults and evaluation corpus, in-app update management, user-level skill library, viewer upstream-return conditions, OCR path length. |
| `Skills_Improvement_Requires_Review.md` | Hebrew: skill/reference inventory and remaining shortening, consolidation and policy proposals; corrections are separated for approval. |
| `AI_Tools_Data_Security_Plan.docx` | Data-security plan for AI tools (Word document). |

### Archived implementation plans (Automatic Parsing and Corrections 14)

| File | Content |
| --- | --- |
| `Docs/Archive/Document_plan/Automatic_Parsing/00_Overview.md` | Purpose, boundary, four domains × five states, and the plan index. |
| `Docs/Archive/Document_plan/Automatic_Parsing/01_Source_State_and_Readiness.md` | Registry schema 2, readiness rules, state publication. |
| `Docs/Archive/Document_plan/Automatic_Parsing/02_Automatic_Processing_Queue.md` | Processing requests, queue, run ownership, stability sampling, recovery. |
| `Docs/Archive/Document_plan/Automatic_Parsing/03_Extraction_and_Canonical_Publication.md` | Automatic extraction and canonical publication per format. |
| `Docs/Archive/Document_plan/Automatic_Parsing/04_Agent_Completions.md` | Mandatory reviews and completions in the next agent conversation. |
| `Docs/Archive/Document_plan/Automatic_Parsing/05_Embedding_and_Search.md` | Embedding maintenance, stored scopes (index schema 8), partial search. |
| `Docs/Archive/Document_plan/Automatic_Parsing/06_Source_Updates_and_Integration.md` | Identity across rename, replace and delete; evidence links; integration. |
| `Docs/Archive/Document_plan/Automatic_Parsing/07_Skills_and_Guidance.md` | Workflow, tool guide and skill wording for the automatic model. |
| `Docs/Archive/Rearange_tools/14_Corrections_Implementation_Plan.md` | Corrections plan: identities, readiness, mandatory-review thresholds, coverage receipts, retained evidence, identity-bound links, index identity keys, once-per-request notice. |

Both plans were archived on 2026-09-20 after their implementation closed; the book records their behavior as current ([Chapter 3](03_Technical_Architecture_and_Repository.md), [Chapter 5](05_VS_Code_Extension.md), [Chapter 6](06_MCP_and_Local_Tools.md)); they are kept as maintainer references only and are archived once folded in.

### Navigation index

`Docs/Repository_Context.md` is the documentation index: it points to the book, `Docs/Future_Plans/` and `Docs/Archive/`, and carries no current-state description of its own. It is updated whenever a Markdown document is added, deleted, renamed or repurposed.

### Archive (`Docs/Archive/`)

Read-only history: all former Product, Architecture, Implementation, Operations, Accounts_and_Billing, Document_plan and Rearange tools documents, kept by base name under sub-folders named after their former folders (`Product/`, `Architecture/`, `Implementation/`, `Operations/`, `Accounts_and_Billing/`, `Document_plan/`, `Document_plan/implementation/`, `Rearange_tools/`, `Future_Plans/`), together with the earlier archived reviews, plans and release notes (`Release_Notes_2.0.0.md`, `Release_Notes_2.0.1.md`, `Release_History_2.0.x_2026-09-05_06.md`, the capability-package review records, the accounts execution evidence, the tool-capability audit, the rejected work-document semantic index, and the superseded stage documents). Archived documents explain superseded designs, reviews and release chronology; they never override current code or this book. The delivered stages and releases they describe are indexed in [Chapter 11, Appendices A and B](11_Current_State_Verification.md#appendix-a--delivered-stages-register).

## Resources and assets

| Path | Contents and ownership |
| --- | --- |
| `resources/project-shell/` (42 files) | EditorLM-authored project router and map, fifteen skill stubs, twenty-five managed Python tools; inventory above, behavior in Chapters 4 and 6. |
| `resources/Law/DisabilityStatue.html`, `resources/Law/SOURCE_VERSION` | Retained original law source and version for local exact-provision extraction; the protected structured interpretation lives only on the managed service. |
| `resources/capability-trust.json` | Trusted release-signing public key set bundled with the client. |
| `resources/templates/defaults/Hebrew-Template.docx`, `Hebrew-Template.dotx` | Managed binary default templates copied into project state. |
| `resources/rtf-editor/` (5 files) | Upstream license/identity plus the EditorLM patch series (ledger above). |
| `resources/pdf-viewer/` (377 files) | EditorLM wrapper (`assets/main.mjs`, `assets/main.css`), `UPSTREAM.md`, `LICENSE.txt`, and the upstream Apache-2.0 PDF.js build under `assets/pdf.js/` (372 files: `build/pdf.worker.mjs`, `build/pdf.sandbox.mjs`, `web/viewer.*`, `web/debugger.*`, 169 binary CMaps, 112 locale files, 66 images, 16 standard fonts, a sample PDF). Only the wrapper is EditorLM code. |
| `resources/runtime-dependencies/tiktoken/` (58 files) | Pinned upstream tokenizer JS/CJS/types, 24 encoder JSON files, 14 lite-variant files, WASM and license used by the desktop client and the Edge generation; never hand-edited. |
| `gateway/skill-service/capability-releases/` (20 files) | Immutable signed release envelopes and declared assets for core, Codex, Claude Code, medical and French OCR at 1.4.0 and 2.1.0 (ledger above). |
| `media/editorlm.svg` | Extension Activity Bar icon. |
| `media/*.PNG` (4 files) | Product screenshots retained as binary visual references. |
| `vendor/rtf-markdown-editor/` (105 files) | Maintained fork source of the RTF Markdown editor (`editorlm.rtf-markdown-editor`, 3.3.5): `src/` (31), `media/` including 60 fonts (69), package files, license; built by `scripts/build-rtf-editor.cjs` into `release/rtf-editor/`. |
| `vendor/office-viewer-source/` (57 files) | Maintained fork source of the Office viewer (`editorlm.office-open-xml-viewer`, 0.86.5): `packages/vscode-extension/` (53) and two core patches, `upstream-revision.txt`, license. |
| `vendor/office-viewer-build/` (7 files) | Build harness for the Office viewer (`build.mjs`, shims, `vitest.config.mjs`, package files) used by `scripts/build-office-viewer.cjs`. |

## Generated, local, and non-source directories

| Path | Meaning |
| --- | --- |
| `node_modules/` | Installed npm dependencies; recreated from the lock file. |
| `out/` | Compiled TypeScript and tests; recreated with `npm run compile`. |
| `release/` | Built VSIX/EXE/ZIP and independent viewer packages; release evidence, not editable source. Only the latest `editorlm-*.vsix` is kept. |
| `output/`, `.playwright-cli/` | Local UI/browser review output. |
| `.test-runtime/`, `.test-postgres/`, `.test-supabase/` | Local disposable/pinned test environments and data, including `plan14-host-*` and sandbox run folders. |
| `.editorlm/` in this development repository | Local ignored tool/project metadata; not an initialized user-project corpus. |
| `.agents/skills/` in this development repository | Thirteen tracked activation envelopes catalogued above; never activated for repository work. |
| `supabase/.temp/cli-latest`, `supabase/.temp/linked-project.json` | Supabase CLI version/link metadata: tracked operational state, not application source or database authority. |
| `Docs/_to_delete/` | Holding area: four tracked zero-byte lock/temp artifacts (`git-index-2.lock`, `git-index.lock`, `index.lock.1788897434`, `rename-test.tmp`) plus the untracked working listings used for this edition (`git_ls_files.txt`, `git_status.txt`, `docs_snapshot_2026-09-19.tgz`, `21_Work_Document_Semantic_Index.md`). |
| `.git/` | Git object/index/history. |

## Known repository hygiene items

- Dropbox conflict copies exist at `Docs/Repository_Context (Gilad Markman's conflicted copy 2026-09-10).md`, `Docs/Repository_Context (Gilad Markman's conflicted copy 2026-09-19).md` and `src/project/projectAssets (Gilad Markman's conflicted copy 2026-09-10).ts`. They are excluded from build and packaging and should be removed after confirming they contain no unique work.
- `Docs/_to_delete/` holds the four zero-byte artifacts and the untracked listing/snapshot files above; the directory is emptied once the archive move is complete.
- `Claude outputs/` contains experimental copies (`medical.SKILL.md`, `source-processing.SKILL.md`, `parallel-summarization.md`, `Osmo7_Codex_Timing_and_Cost_Baseline.md`, `claude-privacy-settings.json`) plus two untracked PNG renders (`slide6_cs-Arial.png`, `slide6_cs-Calibri.png`). None is a managed-service asset; the directory is a candidate for removal.
- `debug.log`, `.test-release-2.2.6.log` and `.test-release-2.2.6-authorized.log` are local output at the root and are not source.
- `Docs/Project_Book/00_README.html` is retired with this edition and should be deleted from the tree.
- The eight automatic-parsing modules under `src/` and the eight matching `test/` files are untracked product source; they are added to version control with the next commit.
- `vendor/` carries tracked maintained forks; every EditorLM change there is mirrored by a patch or the recorded upstream revision, and the viewers are rebuilt only through the build scripts.

The 14 approved skill corrections were implemented and checked for 2.4.1; see the [archived approval and execution record](../Archive/Future_Plans/Skills_Corrections_For_Approval.md). Other skill improvements remain unimplemented.

Current manual acceptance additions: `test/prepare06BehaviorAcceptance.cjs`, `test/verify06PacketAcceptance.cjs`, `test/prepare06PrivateMedicalAcceptance.cjs`, `test/run06CodexAcceptance.cjs`; automated contract additions: `test/skillReferenceGatewayClient.test.ts`, `test/regulationRetrieval.test.ts`, `test/sourceStatusActions.test.ts`, `test/capabilityReleaseFixture.ts`. Private input and native-agent transcripts remain ignored local data. Historical file counts above are snapshots, not release totals.

### Installer download publication

- `scripts/promote-installers.cjs`: live authenticated release gate and paired Windows/Mac promotion, followed by automatic installer upload.
- `scripts/upload-installers.cjs`: receipt-bound, installer-only GitHub draft upload, hash verification, publication and safe retry to the downloads repository.
- `scripts/verify-macos-installer.py`: archive integrity, executable mode and exact shared VSIX validation, without a native-platform claim.


- `src/shared/localErrorLog.ts`: reusable append-only hidden project error log with owned-file locking, error IDs and non-masking write failures; initially connected to managed direct subprocess execution.
- `test/localErrorLog.test.ts`: complete captured diagnostic retention, concurrent append, unsafe/unwritable paths and managed-process failure integration.

`src/core/workDocumentPaths.ts` owns work-role filenames. `test/workDocumentPaths.test.ts` covers fresh project naming, opposite conversation/artifact languages, map links and current language edits. `test/fixtures/hebrewWorkFilenamesGuidance.json` records the exact approved guidance changes without altering archived baselines.


## Agent-host registry files

- `src/core/agentHosts.ts`: shared host metadata, parsers and caller-configured list validation.
- `gateway/skill-service/agent_hosts.py`: Python host Literal and derived host list.
- `test/agentHosts.test.ts`, `agentHostContracts.test.ts`, `agentHostBaseline.test.ts`, `agentHostRuntime.test.ts`, `agentHostDispatch.test.ts`, `agentHostParity.test.ts`, `agentHostSavedState.test.ts`: registry, baseline, retained-runtime, adapter, gateway-identity and parity checks.
- `test/fixtures/agentHostBaseline.json`, `agentHostLiteralExceptions.json`, `agentHostSavedBaseline.json`: frozen pre-refactor outputs and narrow source-scan exceptions.

## GitHub Copilot integration

New implementation files: src/integrations/copilotMcpProvider.ts and src/project/agentConnectionNotice.ts. Focused coverage is in test/copilotMcpProvider.test.ts, test/copilotSetup.test.ts and test/copilotSharedAssets.test.ts. Docs/Archive/Copilot/04_Add_Copilot_Provider.sql is a separately approved operator action, not an automatic migration.

[Implementation status and evidence](../Archive/Copilot/04_Copilot_Implementation_Verification_HE.md).

### Populated trial recovery verification

`scripts/test-trial-recovery.cjs` is invoked by the trial fixture in both account database runners. It restores populated plan, allocation, consent, offer and identity records, verifies unchanged activation receipts and permissions, and exercises repeat-trial prevention using separately supplied synthetic keys. It creates and removes only disposable localhost recovery data.


## Cloud and documentation ownership

`infrastructure/azure/` is owned by [Chapter 13](13_Cloud_Edition.md): foundation, image/bundle/overlay, private workspace and control services, lifecycle/routing, DNS automation, pinned browser/agent adapters and `test_*.py`. Cloud account website modules live under `gateway/account-service/`; extension integration remains under `src/`. Chapter 13 lists the concrete implementation groups.

`Docs/Implementation_Plans/` owns approved/ongoing cross-cutting work. Billing/operations stay in `Docs/Billing/`; Mac parity is archived under `Docs/Archive/Installation/`. `Docs/Future_Plans/` now holds undecided proposals only. `Docs/Archive/Copilot/`, completed Corrections 13–19, email-code/PDF plans and cloud feasibility are history, with outstanding acceptance in Chapter 9. [Repository Context](../Repository_Context.md) is the complete active-document index, including both new cloud chapters.

`test/serverSkillAssets.test.ts` reads the exact approved workflow snapshot at `Docs/Archive/Corrections/WORKFLOW_Proposed.md`; moving the reference does not alter the snapshot or active managed guidance.

Operator test reset additions: `scripts/reset-cloud-test-user.py` is the guarded private control-host account/license/cloud reset; `scripts/Reset-Cloud-Test-User.ps1` is its preview-first Windows Azure operator launcher; `scripts/test_reset_cloud_test_user.py` covers refusal, immutable resource checks and partial recovery. The legacy owner reset remains read-only. All are excluded from the VSIX by the existing `scripts/` exclusion. Active Billing plans are 00–13; the redundant remaining-work index is archived under `Docs/Archive/Billing/`.

Operator reset files: `scripts/Reset-Cloud-Test-User.ps1`, `reset-cloud-test-user-local.py`, shared `reset-cloud-test-user.py` and scoped host `cloud-test-reset-control.py`; offline guards/transport tests in `test_reset_cloud_test_user*.py`, current-contract isolated PostgreSQL checks in `test-cloud-reset-db.cjs`. Existing `scripts/` VSIX exclusion applies; no installer update. Active Billing plans 00–13 include payments (11), user/cloud lifecycle (12) and operations (13); the redundant remaining-work index is archived under `Docs/Archive/Billing/`.

# Capability Packages and Agent Selection

## Status

**Current, 2026-09-06:** Windows candidate **2.0.2** is packaged and verified, not
installed in this release task. The inline-folder/single-window/logout corrections
below are included. Obsolete 2.0.0/2.0.1 installers were deleted; signed capability
packages remain current at 1.4.0. The account-server patch `934b86d` must be deployed
and verified before the new client is tested. Current verification and hosted
status are in [Release Readiness](../Operations/Release_Readiness.md) and the
[Accounts execution record](../Accounts_and_Billing/04_Execution_Evidence.md).

### Historical 1.4.3 rollout checkpoint

**Windows test candidate 1.4.3 built on 2026-09-05.** The VSIX and EXE in `release/` contain the corrected capability model, both host adapters, the simplified setup wizard and the project handoff guide. Isolated VSIX loading and tokenizer/WASM execution pass; optional medical assets and complete server skill bodies are excluded. The updated managed skill bodies ship through the service, not the installer. Full installation testing is blocked until the coordinated server/database deployment below is complete.

**Verification on Windows:** the 1.4.3 release build passes with 298 Node tests passing and 2 skipped (300 total), including Windows DPAPI, chronological account/setup, installer-inventory and simplified-UI simulations; all 48 Python service tests pass using `.test-runtime/Scripts/python.exe` without skips. All 14 managed skills pass frontmatter validation and complete-payload delivery checks. The optional live-database and installed-Word tests were not enabled. Local Chrome preview checks cover English, Hebrew RTL, narrow layout, confirmation, connection/completion, failure, email and basic keyboard focus; native VS Code/installer theme and accessibility evaluation remains a release gate.

**Production, updated 2026-09-05:** the owner-executed fresh Accounts database replacement is verified. It includes the capability schema and transport-authorization RPC and preserves the five signed 1.4.0 packages (`editorlm.core`, `provider.codex`, `provider.claude-code`, `medical.il-disability`, `ocr.fra`), their statuses and original timestamps. Do not rerun the reset or historical migrations. The production signing key `editorlm-capabilities-20260904` remains outside the repository under Windows DPAPI with a password-encrypted portable backup; only the public key ships in the client trust ring. See [Fresh Database Deployment](../Accounts_and_Billing/07_Fresh_Database_Deployment.md) for exact receipts and the remaining activation steps.

**Not yet deployed:** the context-aware managed service, account service, updated Edge gateway and new Windows client must ship as one coordinated Accounts release. Candidate 1.4.3 predates that account implementation and is not the final Accounts installer. Hosted authenticated and native Windows checks remain required.

**Deployment boundary, 2026-09-05:** the live health endpoint still returns the older `catalogVersion: "21"` contract. The earlier missing-RPC (`PGRST202`) observation predates the verified database replacement and is no longer a pending migration instruction. Recheck hosted RPCs during rollout. Initial managed-service replacement needs a separately approved coordinated bootstrap; the new opt-in rollback controller cannot accept the old health protocol as its verified baseline. Do not push under an assumption that service deployment is disabled: reconcile the existing Render trigger and the new disabled-by-default workflow first.

**Not yet evaluated on an installed host:** signed-in Codex and Claude Code discovery, the full setup, upgrade and uninstall lifecycle, French image OCR, and the visual review of the wizard. These are the open release gates listed at the end.

**Scope:** Windows x64 only, with Codex, Claude Code, or both. macOS is deferred until a test machine exists; its code and verified runtime metadata are retained without a support claim. Legacy trial-project migration is outside this capability rollout; it adds no schema-1 registration migration.

## Objective and product decisions

EditorLM installs a small core and lets each user select at least one agent host and any optional domain packages through one signed, server-backed mechanism that serves both onboarding and later installation — whether requested by the user or offered by an agent. The first optional package is **Israeli Disability and Medical Committees**.

The decisions below are settled and implemented:

- The core operates without the medical package and never copies its law assets, exposes its lookup tool or creates its skill envelopes by default.
- At least one host is mandatory. Selection requires one or both hosts before installation; completion requires at least one host observed ready and an explicit resolution — retry or deselect — of any other selected host that failed. The two gates are separate.
- Codex and Claude Code are independent. Neither is a dependency of the other or of the core; no provider API key is handled by EditorLM.
- A workflow installed for both hosts has one service identity and version but two native envelopes, one per host, each an owned file. Installing one host creates only its envelopes; adding the second later creates its full set.
- An agent may describe an uninstalled package and offer installation, but installation always requires the user's explicit native confirmation; an agent-supplied approval flag is never accepted. Embedding consent authorizes no download or host change.
- The initialized project panel stays compact. Capability management lives in onboarding and in the separate **EditorLM: Manage Capabilities** command.
- Managed paths stay hidden in Explorer; the old reveal switch is gone. The canonical custom-skill folder `.editorlm/skills/user/` is the one deliberate exception and is visible.
- Every medical skill or schedule request carries an explicit exact package version and is authorized by the service; core skills are independent of it.
- Language, host and expertise choices may be made before a project folder exists, but no package is resolved, downloaded or activated until the user chooses the local folder. The account-bound two-hour draft is the only pre-project state.

## Package model

### Packages

| ID | Category | Contents |
| --- | --- | --- |
| `editorlm.core` | core | Twelve managed skills, source registration and processing, local retrieval, generic managed tools, project shell and initialization. Always installed; declares no medical or provider dependency. |
| `provider.codex` | provider | Codex extension check, shared user-level MCP registration, Codex envelope rendering. Depends on core. |
| `provider.claude-code` | provider | Claude Code extension check, project-local `.mcp.json` registration, Claude envelope rendering. Depends on core. |
| `medical.il-disability` | expertise | Two managed skills, the impairment-schedule lookup tool, the signed law text (`DisabilityStatue.html`, `SOURCE_VERSION`) and the law extractor module (`sourceExtractor.js`) loaded as a versioned node handler. Installed per profile, enabled per project. |
| `ocr.fra` | ocr-language | French `fra.traineddata` and its license, mapped from locale `fr`. Installed into the shared tessdata directory; never disabled, only added. |

The catalog also lists `ocr.eng` and `ocr.heb` as catalog entries; their data ships with the Windows installer and no separate release exists.

### Signed release envelopes

Every release is an Ed25519-signed envelope `{schemaVersion: 1, keyId, payloadBase64, sha256, signatureBase64}`. The payload is signed once as exact UTF-8 bytes in the release pipeline; `sha256` covers those same bytes. It declares id, version, category, `minimumClientVersion`, targets (`win32/x64` only today), dependencies pinned to exact versions, localized `en`/`he` titles and descriptions with a mandatory default locale, typed components with handler versions (`managed-skills`, `provider`, `project-assets`, `managed-data`, `node-handler`, `ocr-language`), and each asset's relative path, size and SHA-256.

Trust comes only from the client's embedded key ring (`resources/capability-trust.json`); the payload's own `keyId` must match the envelope and be present in the ring. The client verifies bytes before interpreting any component and never reserializes. Unknown component types or handler versions fail before any installation change. Signatures prove integrity and provenance, not sandboxing.

Build and publication tooling: `scripts/build-capability-packages.cjs` and `build-ocr-language-package.cjs` produce releases; `sign-capability-release.cjs` signs with the protected key; `prepare-capability-publication.cjs` verifies every envelope and asset offline and emits idempotent publication SQL (`on conflict … do nothing`); `prepare-capability-status.cjs` emits a guarded one-way revoke/supersede transaction for a verified release identity (the core-client compatibility check before revoking core is a runbook step, not enforced by the script); `verify-capability-publication.cjs` blocks packaging without an approved key ring and verified private Node metadata; `verify-vsix.py` rejects any medical envelope, law payload or medical module anywhere in the core VSIX.

## The managed service

`gateway/skill-service` (FastAPI) serves both the pre-existing managed content and the capability channel.

**Capability routes** (`/v1/capabilities/*`): `catalog` returns the account's entitled entries with signed envelopes, filtered by category, OS and architecture; `resolve` computes the exact dependency closure numerically, dependency-first, rejecting cycles, conflicts, missing releases and incompatible targets, and returns envelopes plus total download size; `authorize` checks each exact id/version through `authorize_capability_request`; `assets/{id}/{version}/{path}` re-authorizes, refuses symlinks and any path escaping the release root, verifies size and SHA-256, and streams the declared file. Transport validation re-checks base64 canonicality, payload size, digest, signature length, key-id agreement, identity, category and status, and fails the whole response rather than returning fewer packages. Capability transport uses a separate entitlement-only RPC and does not consume the 60-per-minute managed-skill budget (source; requires migration `202609040002`).

**Managed content** (`/v1/skills/get`, `/v1/project-workflow/get`, `/v1/project-tools/get`, `/v1/impairment-schedule/lookup`): every request requires a bearer token, base skill entitlement, a client version at or above the per-record `minimumClientVersion` (now `1.4.0` everywhere), and a request id echoed in the response. The manifest records an explicit owning capability for every skill — a missing or invalid owner is `invalid_skill_manifest` — and any non-core owner is authorized by exact version before the body is served. Workflow and tool-guide requests carry the host and the project's enabled capabilities; the service authorizes each claimed optional release (core uses the base managed-skill entitlement), drops an unauthorized or revoked optional one while keeping the core body, strips every `<!-- capability:… -->` section the project is not entitled to, and echoes the accepted and dropped context so the client can verify it exactly partitions the request. A core-only body contains no medical routing and no `search_impairment_schedule` reference. Content faults (`managed_content_invalid`, HTTP 500) are distinguished from availability faults (endpoint-specific 503).

**Health** (`/healthz`) loads every declared skill and both shared documents; the optional schedule dataset is non-fatal and reports `unavailable` when absent or malformed. The service logs no request content, disables the docs endpoints and returns only `{"error": code}`.

## Database and entitlements

The current consolidated baseline (`gateway/supabase/baseline/004_managed_access.sql`) owns `capability_catalog`, `capability_releases` (immutable identity, envelope and `published_at`; status `published`, `revoked`, `superseded`, `restricted`; revocation irreversible) and `account_capability_entitlements`. Direct client-table access is denied; public capability reads use the restricted `security definer` RPCs with pinned `search_path`. `authorize_capability_request` and `list_capability_releases` require a verified active account, an enabled unexpired `skill_entitlements` row, an active catalog entry and an eligible unexpired entitlement before considering release status. Signup now creates the skill row in the Accounts baseline. The `on_editorlm_account_capability_eligibility` trigger also provisions missing skill rows and eligibility for active catalog capabilities on account activation; it never re-enables an explicitly disabled row.

The baseline also includes the statement-level `TRUNCATE` guard, the catalog-insert trigger for active-account eligibility and `authorize_capability_transport_request()`. The historical `202609040001`/`202609040002` migration files remain historical test inputs, not deployment steps for this database. Real baseline tests cover lifecycle, expiry, verification, suspension, disabled-row preservation, immutable publications, irreversible revocation and effective role privacy; current evidence is recorded in the Accounts track.

Every active beta account is eligible to download every active capability, including the medical package; eligibility is not activation, and an unselected package is neither installed nor enabled in the project. Withdrawing an optional entitlement does not delete the verified local cache, project state or law copy. The service drops that capability from managed workflow context, reports the withdrawal to the agent, and refuses its managed skills and lookup until the user restores access or disables the package. `tools/list` reflects local project activation, not a fresh entitlement check: the medical tool may remain advertised even after a host reload while the package remains enabled. Acceptance requires its next call and optional-skill fetch to fail with `capability_entitlement_required`, workflow context to identify the dropped package, and files/state to remain unchanged. After explicit package disable, the next tool-list request omits it; a host that caches tools may require a reload. Restoring entitlement permits subsequent protected requests without reinstalling. Previously loaded instructions and downloaded files cannot be retracted from the user's machine. The Accounts and Billing A1 plan records that a future paid or restricted capability requires an explicit product/grant model and a deliberate migration of already-granted accounts.

## Client capability manager

`src/capabilities/` implements the local manager used by both the wizard and the MCP bridge. Operations (`install`, `enable`, `disable`, `update`, `repair`, `add_ocr_language`, `status`, `catalog`, `resume`) are asynchronous: a mutating request returns an `operation_id` immediately and progresses through `awaiting_confirmation → downloading → verifying → applying → awaiting_host_reload | completed | cancelled | failed`, observable through `status` without touching the 30-second bridge timeout. Package status identifies enabled and retained versions in the current installed profile and totals their declared asset bytes; this is not a measurement of every cached version or actual disk allocation. Operation ids are scoped to the account subject and project; a journal in another scope is refused. Idempotency keys make retries return the existing operation; a retry after a pending-provider failure hashes the original operation plus the current pending set, so deselect-then-retry creates a correctly scoped new transaction.

Resolution and download go through `CapabilityGatewayClient`, which pins the production origin, refuses redirects, times out at 120 seconds, bounds JSON reads, verifies every envelope against the key ring, recomputes resolution locally, cross-checks total size, derives asset URLs itself, and streams each asset through hash validation before any handler runs. Verified releases are cached under `capabilities/<id>/<version>/` and re-verified on use; repair quarantines a damaged copy rather than deleting it.

`installed.json` is the commit point, written under one machine-wide installation lock whose `owner.json` records pid and operation; an operation that crashes after commit but before its journal save is recognised and neither repeated nor rolled back. Dead-owner and ownerless-lock recovery is serialized by a second guard and never steals a live lock; contention surfaces as `capability_installation_busy`. Rollback restores project state from a per-operation receipt, restores managed asset bytes and OCR receipts, and re-attempts on the next run if it failed. A classified provider failure (`provider_installation_pending`) commits durably with `pendingProviders`, keeps the working host, and offers retry or explicit deselection. Until it is resolved, unrelated package changes including OCR-language additions are refused; integrity, ownership and unclassified failures still roll back. External effects are journaled before host changes and surfaced to the user as localized, path-free descriptions on failure. Handlers prune their own rollback records and asset backups after a successful commit.

Managed assets (`ownedAssets.ts`) are receipt-owned: receipts and per-operation backups live under `.editorlm/state/`; every backup read or deletion must resolve to the exact generated UUID path in that owned directory, with symlink/junction checks on the receipt and backup ancestors. A file is replaced only when its bytes still match the receipt, a user-modified managed file fails as `capability_asset_modified` unless the operation is a repair, an unowned file is never adopted, a backup is taken before replacement, concurrent edits are detected before the rename, and rollback refuses to touch anything whose hash does not match the recorded state.

The operation's gateway session verifies the approving account subject on every token fetch and fails with `capability_account_changed` if the account changes mid-operation. Every user-visible code is mapped to English and Hebrew in `capabilityMessages.ts`; no raw exception text reaches the wizard.

## Setup flow

**2026-09-06 correction (packaged in 2.0.2; server-first rollout pending):** Continue
reuses the welcome editor tab and shows an explained inline project-folder step.
It never launches the native folder picker. A proposed path is editable; only
**Create and open this project folder** saves the draft, validates/creates a new
or empty local folder and opens it with `forceReuseWindow: true` in the EditorLM
profile. Application/system locations, roots/home ancestors, nonempty folders and
unsafe linked destinations are rejected without overwriting files. Back preserves
choices, and path errors stay inline. This adds the explicit folder action between
Continue and Review and continue in the sequence below.

No-folder activation opens the EditorLM sidebar immediately; installer activation
also opens it before waiting for account/registration work. Welcome, setup and the
sidebar expose **Sign out or change account**, clearing credentials, pending proofs
and setup draft while preserving local projects. Email callbacks use the originating
window's exact `env.asExternalUri` route with unchanged PKCE/state checks. Deploy
the matching account-server change before releasing this client. Automated and
local browser checks pass; actual native one-window acceptance remains pending.

Extension activation identifies an initialized project by its explicit capability state and never invents a host; a missing state in an initialized shell is `capability_project_not_configured` and routes to setup. The welcome surface handles usage consent and passwordless account registration. Consent is schema 3: a host-neutral local-tools and token acknowledgement plus a per-host account acknowledgement recorded only for the hosts the user selects; Codex is not required.

The capability wizard (`capabilitySetup.ts`, `capabilityIntegration.ts`) opens before a folder is chosen, saves an account-bound two-hour draft, asks for the project folder, and resumes in it. It uses plain language in English or Hebrew, with RTL applied immediately. Three language roles are labelled "Setup language", "Chat language" and "Document language"; the first changes this setup page, not all of VS Code. English/Hebrew scan reading is shown in one included-language line; additional scan-language cards sit under "Scans in another language?". Assistant cards identify the ChatGPT or Claude account required, one or both must be selected, and specialist add-ons are explicitly optional. The signed catalog remains dynamic; familiar provider/medical card descriptions have concise local translations, and other descriptions use signed metadata. A catalog without a provider is rejected rather than rendering an empty choice.

Each stage has a primary next action: Continue, Review and continue, Accept and install, Check connection, Try again, or Done. The confirmation replaces the choices rather than leaving a disabled form above it. Package titles, the complete project folder, readable package-download size and required selected-host consent remain visible; exact IDs, versions and byte counts are available under "Installation details". The summary explicitly notes that an assistant download, if needed, is additional to the declared package size. One-time confirmation IDs and approving-account checks are unchanged; closing the panel declines. Back to choices preserves selections. Progress and failures hide the form, present the current action first and put rollback/backup records under "Troubleshooting details". Retry uses the saved transaction, not edited checkboxes. Live per-host readiness remains visible; a failed host offers "Continue with the connected assistant only" only if another is ready. Maintenance remains under "Advanced options". Done closes the setup page without changing the completion gate. Footer controls follow the content so they cannot obscure cards in narrow windows.

The welcome screen presents only the current account action: request a passwordless email link, open the received link, await account access, or continue setup. Resending an email is under "Email hasn’t arrived?". Usage consent retains both acknowledgements; assistant-specific approval is still shown before installation. Pending access and connection failure are not labelled as successful registration or another email step. This welcome surface remains English; the capability setup page supports English and Hebrew. Windows bootstrap uses conditional, sentence-case trust instructions and does not ask users to weaken global security settings. Draft restoration is validated against account/project/state revision. Later agent-requested installations retain native confirmation dialogs in the selected locale.

For a safe visual rehearsal, run `npm run compile` then `node scripts/preview-setup.cjs`, and open `http://127.0.0.1:4173`. Supported previews include `?locale=he`, `?welcome=email`, `?welcome=consent`, `?stage=failed` and `?stage=awaiting_host_reload`. It reads only local catalog metadata and simulates webview actions; it does not install, sign in or contact a service. Screenshots under `output/playwright/` and `.playwright-cli/` traces are excluded from Git and VSIX. Stop the preview with Ctrl+C.

Completion (`completeSetup`) requires every selected host to have loaded a managed skill through the bridge for the operation that installed it; readiness observations live outside the project, under `%LOCALAPPDATA%\EditorLM\agent-readiness\<sha256(project)>\<host>.json`, record the installing operation id and are compared by that id rather than by clock time, and a malformed observation reads as not ready. Readiness also requires every enabled project package to exist in the matching profile; drift returns `capability_state_repair_required`. A command and a panel action sign out, clearing the session and any pending callback while preserving projects and installed capabilities.

## Host adapters and registration

Both hosts share one private, version-named MCP runtime under global storage, published by rename and pruned of unreferenced versions after reconciliation, and one bridge-descriptor registry. Extension activation reconciles each selected installed host's registration against the current runtime — Codex's shared entry and Claude's project-local entry alike — so an upgrade replaces an older bridge path without user action.

**Codex** registers a shared user-level `[mcp_servers.editorlm]` table in `config.toml`, owned by leases: each project holds a lease, tool permissions are the union of live leases (the medical tool only with the medical package), a disabling project cannot rewrite another project's executable, and the ownership receipt is removed with the last lease. The `enable/disable Codex tools` commands remain as aliases through the manager and its last-provider guard; their Command Palette entries are visible only while the Codex extension is installed. Claude aliases use the equivalent Claude-extension context.

**Claude Code** registers a project-scoped stdio entry `mcpServers.editorlm` in `<project>/.mcp.json` with an absolute private Node executable, the runtime server path, the bridge registry and an explicit `--project-root`; only that entry is merged, its canonical hash is kept in an EditorLM receipt, a byte-identical existing entry is adopted, and a foreign or modified one is a collision. No Claude Desktop or CLI is required; native login, trust and MCP approval stay with Claude.

Both paths write a pending receipt (before-hash, after-hash, resulting ownership) before touching the host file, reconcile an interrupted write on the next run by hashing what is on disk, detect concurrent edits, and use `wx` temporaries with fsync. Their locks carry a shared owner record (pid, operation, timestamp). Recovery guards also carry ownership; fresh ownerless files receive a two-second publication grace, and a live PID is never reclaimed. Contention uses `editorlm_registration_busy`. Registration error codes — collision, recovery conflict, concurrent edit, unsafe file, invalid receipt, busy, not-owned — are preserved through the manager and localized.

**Routers:** `AGENTS.md` (Codex) and `CLAUDE.md` (Claude) are generated from one host-neutral source pointing at `.editorlm/PROJECT_MAP.md`, each with its own hash receipt and identical collision rules; a user-modified router stops the refresh with a defined collision instead of being overwritten.

**Uninstall:** `uninstall.ts` runs from the retained runtime without VS Code, an account, the bridge or the service. The registration inventory (schema 2) keys entries on a stable installation-family id with the versioned path kept as diagnostic data; cleanup removes only entries of the removed installation, keeps a Claude registration referenced by another entry, never recreates a missing project, leaves modified or locked configuration in place, and records actionable failures in `cleanup-result.json`. An invalid or pre-release schema-1 inventory fails closed with guidance to preserve ownership data and contact support before resetting it; deleting the inventory alone can orphan existing registrations. No legacy migration is implemented. Package caches, runtimes and project law copies are retained with their receipts for repair or reinstall.

## Bridge and MCP server

The extension hosts one bridge per window (named pipe on Windows) and writes a schema-2 descriptor with the workspace root, pipe name, secret, creation and seven-day expiry at mode 0600; startup removes descriptors whose owning pid is demonstrably gone. Every request is checked for the shared secret, a single-root workspace (`multi_root_workspace_unsupported` otherwise), workspace identity against the request's `projectRoot`, workspace trust, and a host the project has selected. The MCP server (`src/mcp/server.ts`) routes only through unexpired schema-2 descriptors for the matching workspace, newest first, and requires a valid local capability state with the calling host selected for every tool call; missing state is `capability_project_not_configured`, malformed state `capability_state_repair_required`. It advertises `search_impairment_schedule` only when the live bridge proves medical activation. Argument validation bounds every field; result limits are 1–20. All responses pass through one public-error boundary: known plain-error codes keep their fixed guidance, explicitly marked EditorLM errors may return bounded authored recovery text, and arbitrary exception text and OS paths remain redacted. Registration and refresh contention retain their actionable codes through the bridge.

Tools exposed to both hosts: `editorlm_manage_capabilities` (closed request surface: `status`, `catalog`, `install`, `enable`, `disable`, `update`, `repair`, `resume`; no URLs, paths, commands or approval flags), `editorlm_add_ocr_language`, the project, embedding, source-processing, review, evidence-packet and finalization tools, `get_project_workflow`, `get_project_tool_guide`, `get_skill`, and, when enabled, `search_impairment_schedule`.

## Account and transport

`transportPolicy.ts` pins the production account and skill-service origins; the three service settings are `"scope": "machine"`, so no workspace setting can redirect them. Alternate origins exist only through an explicitly injected test transport: there is deliberately no user-selectable staging endpoint, and coordinated rollout rehearsal uses local fixtures followed by controlled production deployment. Service requests refuse redirects and read bounded bodies; the general timeout is 120 seconds. Refresh lock contention has a separate 15-second wait budget; after acquiring the lock, the request receives its full 12 seconds through both headers and body, even after a long wait. A single 401 refresh-and-retry is allowed. Sign-in is passwordless: `SignInState` issues a 256-bit state stored with a 15-minute expiry, the callback must carry exactly that state and valid token fields, callbacks are serialized and consumed once, and replays, expired and unsolicited callbacks are rejected. Token refresh is serialized both within an extension host and across VS Code windows through a recoverable machine-local lock; a losing window re-reads the rotated session, and lock contention or refresh timeout produces an actionable user message. An invalid or non-finite expiry reads as signed out. The JWT subject is derived by a fail-closed parser.

## Managed content channel

Skill, workflow and tool-guide bodies are fetched fresh on every call and never cached — the channel is online-only by design. Each response is checked for name and request id, `minimumClientVersion`, a body digest, and a freshness window that tolerates five minutes of skew and service TTLs up to 24 hours. Success-path read errors are preserved (bounded-read, truncation and JSON errors are distinct from a malformed payload); only error bodies may fall back. Skill membership on the client is decided by `authorizeSkill` against the enabled packages' verified signed `managed-skills` declarations — unknown, disabled, ambiguous or locally forged names fail closed, a damaged optional cache blocks only that package's skills, and a missing or malformed envelope maps to `capability_cache_integrity_invalid`. Core bodies use the base managed-skill entitlement and are independent of exact capability-release status; only optional owners receive an additional exact-release authorization on both client and service. Workflow and tool-guide responses report any rejected optional capability in both the body and structured result with a management/repair route. The medical lookup is capability-gated at the bridge, the schedule client is loaded dynamically only after that check, and source views run the signed extractor against the project's local law copy, returning defined asset errors and a repair route rather than downloading during a lookup.

Body authenticity rests on TLS plus the bearer token: the response digest is a transfer-integrity check, not a signature. This is the approved trust boundary recorded in track 13.

## Project state and skill activation

`.editorlm/state/capabilities.json` (schema 1) records the selected hosts, enabled packages with versions, enabled time and declared skills, `pendingReload` and the last operation id; only the trusted setup transaction creates it. Project refresh emits core envelopes only after the signed core declaration is installed and requires the declaration and the bundled envelope names to match exactly (`capability_skill_declaration_mismatch` otherwise); optional envelopes are generated from package metadata. Once owned core envelopes exist, a missing core declaration fails with `capability_state_repair_required` before retirement. Each host receives its own tree — `.agents/skills/editorlm-*` for Codex, `.claude/skills/editorlm-*` for Claude — recorded in `managed-skill-stubs.json` (schema 2, `envelopeFormatVersion`) with host, package, version, path and hash. Retirement removes an envelope only when its path matches the managed pattern and its bytes still hash to what EditorLM wrote; refresh also scans both trees, and an unexpected `editorlm-*` envelope with no receipt is `managed_skill_manifest_missing` rather than silently kept or deleted. `.editorlm/PROJECT_MAP.md` is regenerated from canonical state with a capabilities section that states it is not proof of service entitlement.

Custom user skills live in the visible canonical folder `.editorlm/skills/user/`; EditorLM creates hash-owned discovery stubs for each selected host, a workspace watcher refreshes additions, edits and removals, incomplete bodies are excluded from discovery, foreign name collisions are reported without blocking the other host, and a damaged ownership receipt preserves existing native files.

Law assets are written only by the medical package into `.editorlm/law/impairment-schedule/` under asset ownership; the core VSIX contains no law payload, medical stub template, medical envelope or law module, and package inspection verifies that.

## Agent handoffs

- The shared workflow and generated host guides require one clear next action at every user handoff.
- All 14 managed skills define their relevant review, approval, missing-input or completion handoff.
- Wording is short, plain and in bullets; user replies follow the conversation language.
- Automatic corpus updates and embedding finish before the handoff. No repeated approval is requested.
- Partial work, blockers and failed checks cannot lead to a false completion or an unsupported next stage.
- Approved all-at-once work and explicit pauses remain respected.
- Catalog revision 25 and workflow version 1.0.4 track these source changes; changed skill versions are incremented.
- Validation checks skill structure and full service-payload delivery. It does not guarantee model compliance.
- Real agent-session checks remain necessary after publication. Nothing was deployed by this review.

## OCR languages

Interface, conversation, artifact and source/OCR languages are separate settings. `PROJECT_SETTINGS.md` (schema 2) stores `ocr_languages`; a new project's set is the union of bundled English and Hebrew plus any selected optional language, and later package installation never changes an existing project's defaults. The validated language list flows through the MCP schema, bridge, managed tool service and `ocr-source.py` as `--languages`; a job-specific override may select a different installed set for one source without changing defaults. Before recognition the runtime verifies that every requested language file exists, matches its pinned digest (`eng`, `heb`, `osd` from the shipped map; package-supplied languages from `editorlm-languages.json`, which may add entries but never replace a pinned one), and is loadable by the private engine, failing with `ocr_language_missing` or `ocr_language_invalid` and a repair instruction — no fallback, no download. The shipped code recognizes no ambient test-mode variable; a command override requires a dedicated fixture marker. Provenance per processed source records each language's digest, owning package and version, and the runtime signature folds engine version, language set, DPI and digests together, so adding a language cannot change what earlier work claims. `editorlm_add_ocr_language` resolves a locale to the signed package, presents the native transaction confirmation, returns `already_installed` for verified data, and installs into the shared tessdata directory under the same lock and receipts; disabling an OCR package is refused with the instruction to select source languages instead.

## Versions and compatibility

`package.json` is the single build input: the extension host reads it directly and the MCP process reads the `complete` marker of the runtime it was launched from, which is written from the same value. Every compatibility comparison is numeric: the resolver refuses a release whose `minimumClientVersion` exceeds the client, the service answers `client_update_required` before serving a body an old client cannot execute, and the clients re-check the returned minimum. All managed-content minima are `1.4.0`; a 1.3.x client is rejected. The independently versioned packages remain 1.4.0 and are compatible with the 1.4.2 client.

## Explorer visibility

EditorLM-owned exclusion keys in `.vscode/settings.json` hide the managed envelope trees, the routers, `.mcp.json` and `.editorlm/` internals while leaving unrelated settings and the visible custom-skill folder untouched. This is Explorer filtering, not OS hiding or an access restriction.

## Acceptance criteria

The acceptance cases of the original plan are unchanged. Those that depend only on local logic — core-only setup, single- and dual-host state, medical enable/disable, confirmation boundary, interrupted and concurrent changes, provider failure and removal, hidden files, revocation and entitlement-withdrawal handling, dynamic translations, old bridge descriptors, multi-root windows, capability summary, catalog/status and aliases, added and mixed OCR languages, OCR failures and provenance, language-tool idempotency, async install and lost response, offline installed OCR, hidden optional skills, existing source work, uninstall logic — are covered by the Windows suite. Those that require an installed host — Codex-only, Claude-only and both-host discovery and activation, the fresh Claude-only machine, mid-session activation, router discovery exactly once per host, live entitlement withdrawal, French real-image OCR, the real VS Code upgrade and uninstall lifecycle, and the visual setup review — remain release gates.

## Remaining release work

### Release gates that are not code

1. **Packaging passed.** Matching 1.4.3 VSIX/EXE files are built; tests, PowerShell parsing, package exclusions and isolated VSIX loading pass. This is packaging evidence, not installed-host verification.
2. **Coordinated deployment.** The database replacement is verified. Deploy the context-aware managed service, account service, Edge gateway and new Windows client together; do not replay the historical transport migration. The current automatic controller needs an approved compatible baseline before activation.
3. **Supabase account-web configuration.** Complete the confidential OAuth client, account HTTPS domain and the distinct email/OAuth redirects in [Fresh Database Deployment](../Accounts_and_Billing/07_Fresh_Database_Deployment.md). The old direct VS Code email callback is replaced, not extended with wildcard rules. Verify actual email PKCE and desktop/browser round trips before the trial.
4. **Installed-host evaluation on Windows,** in an isolated profile using a dedicated clean test project and safely prepared registration state: Codex-only, Claude-only and both; native trust and sign-in; MCP connection through `/mcp`; exactly-once skill discovery per host — including whether the installed Claude Code also reads `AGENTS.md` in a both-host project; custom user-skill discovery; mid-session activation and reload; live optional-entitlement withdrawal and restoration; French scanned-source OCR; interruption recovery; VS Code update and uninstall hook ordering against the stable-identity inventory; two simultaneous project windows.
5. **Native visual/accessibility review** of the wizard in English and Hebrew RTL, keyboard-only and high-contrast VS Code themes, including the scan-language disclosure. The local Chrome preview passed English, Hebrew, 390-pixel narrow-layout and basic keyboard-focus checks; it does not replace this installed-host gate.
6. **macOS** remains deferred; its release matrix is retained for future work and is not a current gate.

## Chronological dry run — 2026-09-05

Executed local production logic with simulated external boundaries, not a real installation. Fixtures use temporary projects, in-memory secrets, simulated account responses and host readiness; no real emails, downloads, account changes, package publication or machine registrations were performed. Existing tests cover the failure branches alongside the new chronological scenarios.

| Order | Stage and verification | Result / boundary |
| --- | --- | --- |
| 1 | Installer acknowledgements, runtime/bootstrap ordering and activation request | Source review plus existing consent/bootstrap tests. Actual runtime downloads and EXE launch remain untested here. |
| 2 | Base-extension verification before account or agent selection | Executed the actual PowerShell verification loop extracted by its parser. No-agent, Codex-only, Claude-only and both inventories pass; a missing Office, Print or EditorLM extension fails. Bootstrap no longer requires Codex. |
| 3 | Signed out → email request → one-time callback → pending → active → temporary outage/recovery → sign out | Executed compiled account-service code with fake HTTP/SecretStorage. Sending an email does not sign in; replay is rejected; temporary outage preserves the session; sign-out clears it. Real email delivery and redirect allowlist remain release gates. |
| 4 | Language and agent choices before folder selection | Real webview-script tests plus account-bound draft tests cover persistence, cancelled folder selection, account switch and expiry. At least one host is required; English/Hebrew OCR remain distinct from output language. |
| 5 | Catalog, inline confirmation, authorization, signed resolution and local application | Existing service/manager tests cover cancellation without project effects, signatures/hashes, rejected authorization, rollback, retries and interruption. No real package download was made. |
| 6 | Core setup with Codex only, Claude only, or both | Executed actual service/manager code with published signed core/provider metadata and temporary projects. Verified independent host stubs and bundled OCR defaults. Native extension-install adapters are simulated. |
| 7 | Native MCP registration and host approval | Local configuration/ownership/runtime tests cover Codex and Claude entries, conflicts, cleanup and readiness records. Actual VS Code trust, agent sign-in and `/mcp` approval still need an installed-host trial. |
| 8 | Restart → readiness → completion | Recreated the service from disk state; completion is refused before connection and until every selected host is ready. Completion clears pending state; resume does not reinstall either host. Partial-provider failures cover retry or explicit deselection while preserving a ready host. |
| 9 | Later optional packages, OCR and user skills | Existing tests cover optional skill activation/disable, entitlement withdrawal/restoration, OCR integrity/idempotency/default preservation and independent user-skill stubs. Live entitlement enforcement and real-image French OCR remain release gates. |
| 10 | Expired account session and contention during continued use | Compiled account-service simulation waits 14 seconds before lock acquisition and verifies a full 12-second request allowance. Also covers sibling token rotation, 15-second busy failure, unchanged credentials on failure and lock release after a request error. |

All executed scenarios pass after the two source corrections below. This establishes local control-flow behavior, not an end-to-end installed release; the remaining live/native gates above are unchanged.

## Additional corrections identified during implementation review — 2026-09-05

These corrections were identified beyond the submitted review comments and are implemented in source:

- Refresh timeout handling now covers the complete HTTP response, including a stalled body after headers, for success and error responses. A regression test exercises both cases. The default refresh timeout is also 12 seconds, and refresh failures do not interpolate raw server error text.
- Known plain-error codes retain their identity and fixed recovery guidance through the bridge and MCP public-error boundary; arbitrary exception text remains hidden. This covers registration contention, refresh contention/timeouts and damaged project state.
- Asset rollback and cleanup validate receipt and backup ancestors against symlinks/junctions as well as validating the exact UUID backup path. A redirected backup directory cannot cause cleanup of the external target; a regression test verifies preservation.
- Invalid registration inventory guidance preserves ownership records instead of recommending blind deletion, which could strand existing MCP registrations.
- Optional-skill tests now exercise entitlement withdrawal and restoration on the same installed package, verifying that withdrawal denies use without deleting project state or the signed envelope.

- The reviewed late-lock-winner defect is corrected: refresh request time is independent of lock-wait time, with behavioral coverage for delayed ownership, rotation, timeout and release.
- The chronological installer review found an additional blocker not in the submitted comment: Windows bootstrap still verified `openai.chatgpt` before the user had chosen an agent. Its verification now requires only the generic installed extensions; capability setup remains responsible for installing and verifying the selected agent(s). An executable PowerShell-loop simulation guards this ordering.

## Review note — 2026-09-05, documents and dry run (Claude)

The dry-run table matches the code it describes: the Windows bootstrap verification loop now requires only the Office, Print and EditorLM extensions, and the late-lock winner receives the full 12-second request budget. Two items remain outside the UI simplification; neither affects the dry-run results. The stale installer step describing an automatically opened Codex sidebar has been corrected.

1. **Dead Codex-sidebar path in the extension** (`extension.ts` `openCodexSidebar`, `integrations/codexSidebar.ts` `ensureCodexSidebar`). Nothing calls it any more — the installer-activation handler opens the welcome view only — so it is unreachable code that still executes `chatgpt.openSidebar` and shows "Codex was installed and opened in the sidebar" if ever wired back. Remove it, or route it through the provider adapter so it can run only for a project that selected Codex.
2. **`Docs/Repository_Context.md` line 25 still calls A0H the repair of a live defect.** The missing skill-entitlement provisioning was fixed by the applied capability migration `202609040001` (this plan, "Database and entitlements"); A0H is now the billing-track owner of the provisioning model, not an open live defect. Reword it, and check the same statement in `Docs/Accounts_and_Billing/01_Overview.md`.

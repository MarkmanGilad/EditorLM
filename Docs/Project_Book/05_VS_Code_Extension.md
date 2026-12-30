# 5. VS Code Extension

The same extension runs in the primary cloud code-server workspace and desktop VS Code. Cloud adds owner-bound account continuation, preinstalled-agent setup, saved personal preferences and native project controls beneath Documents; [Chapter 13](13_Cloud_Edition.md) owns the complete cloud contract. Native Explorer and the existing panel remain responsible for file/readiness feedback; agent conversation remains responsible for workflow decisions.

Browser entry uses the Node extension host in the workspace. Generic browser approval uses the bounded PKCE start/poll flow; managed Azure environments additionally use the protected owner-bound account bridge, independently of whether code-server reports Web or Desktop UI kind. Validated EditorLM sessions use the existing lock and SecretStorage; provider sign-ins remain separate. Chapter 13 describes the current cloud flow and Chapter 11 records deployment and acceptance.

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

### Temporary Codex compatibility workaround

Activation, extension-registration changes and workspace trust check the active profile's `openai.chatgpt` installation. Per the owner's 3 October 2026 decision, `src/integrations/codexQueuePatchIntegration.ts` applies the temporary Windows workaround through `codexQueuePatch.ts` to the entire **26.930.x** family, without a sub-version or whole-bundle hash allowlist. The declared and installed vendor identity/version must agree. The extension locates the current webview bundle and validates unique replacement anchors and required queue-method structure before changing either file; incompatible or ambiguous code is refused. The fixes return a JSON acknowledgement on send-lock release and reconcile positively confirmed-delivered local entries before another send lock. Already-patched files are not rewritten. Extension changes arriving during an active check are coalesced into a subsequent check, covering late installation and reinstallation. Concurrent patchers are serialized; partial failures restore only this operation's own changes. No download, version pin or project-shell change is added. Reload is offered only after a change and requires the user's action; patch failures do not block EditorLM activation. Other version families are skipped. Removal after upstream verification is tracked in [Open Technical Decisions](../Future_Plans/Open_Technical_Decisions.md).

The TypeScript extension (`editorlm.editorlm`, `package.json` version 2.3.1, entry `out/src/extension.js`, engine `vscode ^1.101.0`) is the local orchestrator of EditorLM. It owns:

- the small EditorLM UI: the Activity Bar panel, the Setup/Welcome page, the Getting Started page, the Account page, the capability setup page and the local PDF viewer;
- the local project shell: `.editorlm/`, `sources/`, `work/`, root `user Skills/`, the host routers (`AGENTS.md`, `CLAUDE.md`), the host skill envelopes under `.agents/` and `.claude/`, the managed tools and templates;
- source registration and the automatic local pipeline: the watcher, the registry (schema 2), source identity reconciliation, the automatic extraction queue and canonical publication of direct-text sources;
- capability packages and agent-host setup (Codex / Claude Code), including the retained MCP runtime and host registrations;
- the authenticated per-window bridge that every MCP server process uses to reach the extension, and the `ManagedToolService` that launches the managed Python tools;
- the hosted clients: account website, embedding gateway, managed service (skills, workflow, tool guide, impairment schedule) and capability catalog;
- automatic embedding maintenance for all usable canonical sources and the local vector index (`.editorlm/index.sqlite`, schema 8);
- the local, provider-free usage ledger shown on the Account page.

It does not reason about document content, choose a workflow stage, write the user's documents or manage the agent's own account. Those responsibilities remain with the agent host and the managed skills ([Chapter 4](04_Managed_Skills_and_Agent_Hosts.md)). The MCP tool surface itself is described in [Chapter 6](06_MCP_and_Local_Tools.md#mcp-tool-catalog); this chapter covers the extension side of every tool it serves.

The only runtime dependency is `@dqbd/tiktoken` 1.0.22 (exact local token counting). Everything else is Node built-ins (`node:sqlite`, `node:worker_threads`, `node:net`, `node:crypto`) and the VS Code API.

## Activation and lifecycle

VS Code activates the extension on `onStartupFinished` and on `onUri` (`package.json` `activationEvents`). It declares limited Restricted Mode support (`capabilities.untrustedWorkspaces.supported: true`): local source metadata registration and project setup work in an untrusted window; source processing, bridge calls and embedding require trust. `activate()` in `src/extension.ts` performs, in order:

1. starts the background local usage collector (`startUsageBackground`, first run after 15 s, then every 120 s) for the single trusted workspace folder;
2. publishes the context keys `editorlm.codexAvailable` / `editorlm.claudeAvailable` from the installed extensions (`openai.chatgpt`, `anthropic.claude-code`) and re-evaluates them on `extensions.onDidChange`;
3. registers the `editorlm.pdfView` custom read-only editor (`EditorLmPdfViewerProvider`);
4. applies startup preferences: `suppressMicrosoftWelcome()` sets `workbench.startupEditor` to `none` when `editorlm.suppressMicrosoftWelcome` is true, and `configureEditorLmCopilotDefault()` re-enables the shared assistant surface (`chat.disableAIFeatures: false`) only inside the installer-created `EditorLM` profile (`src/core/editorLmProfile.ts`), guarded by the `editorlm.assistantPanelRestore.v2` global-state flag; built-in Welcome and walkthrough tabs are closed 250 ms later and whenever the tab set changes;
5. creates `EditorLmAccountService` on `context.secrets` (SecretStorage);
6. starts one authenticated bridge per window (`startEditorLmBridge`), writing a descriptor under `<application data>/EditorLM/mcp-bridges/bridge-<id>.json` and pruning dead descriptors;
7. reconciles host MCP registration for an already initialized project (`applyInstallationMcpRegistration` for Codex, `applyClaudeMcpRegistration` for Claude Code, then `pruneUnreferencedMcpRuntimes`), offering **Reload now** when the Codex registration changed while Codex is active; a failure only shows "EditorLM local tools are unavailable";
8. restores the interface locale from `workspaceState` (`editorlm.interfaceLocale`) for a workspace window, or English for an empty window, and creates the panel provider;
9. handles a pending installer activation request (`handlePendingInstallerActivation`): focuses the EditorLM view, waits for MCP reconciliation, opens Setup when the account is not active, closes installer tabs (`<application data>/EditorLM/WELCOME.md` and Microsoft Welcome tabs) twice one second apart, then writes the activation receipt and removes the request;
10. registers the `editorlm.myAccount` command and the URI handler for `/open-pdf`, `/account-browser-callback` and `/auth-callback` (`vscode://editorlm.editorlm/...`);
11. creates the per-root embedding-maintenance coordinators (`SourceEmbeddingMaintenance`), woken by registry publication events, account changes, source resumption and workspace changes;
12. builds the source-reconciliation state whose `onReconciled` hook calls `resumeAutomaticSourceWork` → `ManagedToolService.resumeSourceProcessing` and wakes embedding maintenance; granting Workspace Trust resumes pending work, and a workspace-folder change disposes queues and coordinators before resuming;
13. schedules user-skill synchronization (300 ms debounce) for saves under `user Skills/`;
14. registers the `editorlm.home` webview view and re-renders on `files.exclude` changes. An empty cloud window keeps the native Projects tree visible, including through delayed welcome/setup rendering; non-cloud empty windows focus the account view;
15. for an initialized folder (either `AGENTS.md` or `.editorlm/PROJECT_MAP.md` exists) runs the startup upgrade chain: `migrateProjectMapName`, `refreshManagedProjectShell` (managed assets, templates, tools, work log, `.gitignore`), `upgradeProjectEditorAssociations`, `ensureCleanProjectFileVisibility`, `registerMedicalSource`, `processExistingBasicTextSources` and one reconciliation pass;
16. creates the `**/*` file-system watcher; usage-storage paths (`.editorlm/usage.sqlite*`, `query-usage.jsonl`, `project-identity.json`) are ignored; every other event refreshes the panel, schedules user-skill synchronization, wakes embedding maintenance when `.editorlm/state/source-registry.json` changed, and schedules source reconciliation for paths under `sources/`;
17. registers the remaining commands (see below);
18. after `welcomeStartupDelayMs` (750 ms) reopens an unfinished capability setup (`hasPendingCapabilitySetup` / `hasIncompleteCapabilitySetup`) or the Setup page when `shouldShowWelcome` holds (project not initialized or usage consent not accepted).

Disposal clears timers, disposes the source reconciliation state and all processing queues (`disposeSourceProcessingQueues`), disposes maintenance coordinators, terminates usage workers, closes the bridge server and removes its descriptor.

The extension supports exactly one workspace folder per window for managed operations: `getWorkspaceRoot()` returns a root only when `workspaceFolders.length === 1`, and the bridge rejects multi-root windows with `multi_root_workspace_unsupported`. Several EditorLM windows run in parallel; each has its own bridge descriptor, and MCP clients pick the descriptor whose workspace identity matches (`src/shared/workspaceIdentity.ts`). The uninstall hook (`vscode:uninstall` → `out/src/integrations/uninstall.js`) runs `cleanupInstallation` without VS Code, account or network access.

## User interface

### Contribution points

| Contribution | Value |
| --- | --- |
| Activity Bar container | `editorlm-activitybar` ("EditorLM", `media/editorlm.svg`) |
| View | `editorlm.home`, webview, always visible |
| Custom editor | `editorlm.pdfView` ("EditorLM PDF Viewer"), `*.pdf`, priority `default` |
| Command Palette `when` | the four host tool commands appear only when `editorlm.codexAvailable` / `editorlm.claudeAvailable` is set |

Commands (all titled `EditorLM: …`):

| Command | Effect |
| --- | --- |
| `editorlm.initializeProject` | Opens capability setup (`openCapabilitySetup`) with the native folder chooser. |
| `editorlm.manageCapabilities` | Opens the capability setup/settings page (optionally reusing the Setup panel). |
| `editorlm.openWelcome` | Opens the Setup page (`editorlm.welcome`). |
| `editorlm.gettingStarted` | Opens or reveals the localized Getting Started page. |
| `editorlm.signOut` | Serialized sign-out/account switch (`createSignOutAction`): signs out, closes capability setup, resets locale to English, clears the sign-in form and the pending setup draft, reopens Setup. |
| `editorlm.myAccount` | Browser handoff to the account website (`startBrowserLink("account")`) with a "Connecting to EditorLM" progress notification. |
| `editorlm.testEmbeddingGateway` | Developer diagnostic: after a modal confirmation sends one fixed sentence to the embedding gateway and reports dimensions and usage. |
| `editorlm.enableCodexTools` / `editorlm.disableCodexTools` / `editorlm.enableClaudeTools` / `editorlm.disableClaudeTools` | Dispatch `enable`/`disable` of `provider.codex` / `provider.claude-code` through `CapabilityService` and open the setup page to show progress. |
| `editorlm.openPdfAtPage` | Opens a project-relative PDF at an exact page in the managed viewer. |
| `editorlm.simplifyProjectStructure` | Migrates a layout-1 project (`base/`, `examples/`, `templates/`, `draft/`, `deliverables/`) to layout 2 (`sources/starter`, `sources/examples`, `sources/templates`, `work/`) after a modal preview; refuses path conflicts; then restores workflow defaults, refreshes the project map and re-registers sources. |

Settings (`contributes.configuration`):

| Key | Scope | Default | Purpose |
| --- | --- | --- | --- |
| `editorlm.supabaseUrl` | machine | `https://kggaqypblwbpttlovtns.supabase.co` | Hosted account/gateway origin (pinned; other values are rejected by `trustedServiceUrl`). |
| `editorlm.supabasePublishableKey` | machine | `sb_publishable_…` | Publishable key sent as `apikey`; not a provider key. |
| `editorlm.skillServiceUrl` | machine | `https://skills.editorlm.com` | Managed-service origin (pinned). |
| `editorlm.suppressMicrosoftWelcome` | window | `true` | Hide/close VS Code's built-in Welcome while EditorLM handles setup. |
| `editorlm.pdfDefaultZoomValue` | resource | `auto` | Default zoom of the local PDF viewer. |
| `editorlm.pdfSidebarViewOnLoad` | resource | `0` | PDF sidebar mode on load. |

### The EditorLM panel

`EditorLmPanelProvider` (in `src/extension.ts`) renders `src/ui/panel.ts`. Each render computes an initialization snapshot (`.editorlm/PROJECT_MAP.md` exists), usage consent, the account display state, the source inventory (`collectSourceInventory` over `findFiles("**/*")`) and the registration summary (`getBasicProcessingSummary`). Two signatures control updates: the render signature suppresses identical renders, and the **layout key** (`getPanelLayoutKey`) decides whether the document is replaced or only patched. Only layout/account transitions (locale, initialization, account state, staleness, empty balance, sign-in form revision) replace the HTML; live counters and balance text are pushed as a `panel-data` message and patched into `data-panel-text` nodes and metric cells without touching focus or disclosure state. The webview stores only `details` disclosure preferences through `vscode.setState`. Every document carries a fresh CSP nonce, `default-src 'none'`, escaped dynamic values and a bounded message contract (`PanelAction` = `open-setup`, `open-welcome`, `start-sign-in`, `sign-in-email-changed`, `sign-out`, `my-account`, `refresh-account`, `account-menu`, `help`).

Panel contents, top to bottom:

1. `Project: initialized / not initialized`.
2. Account status line: `EditorLM account: registered` for `active`; otherwise a warning for `unconfigured`, `invited`, `suspended`, `closing`, `deleted`, `missing` (English-only message from `src/ui/signOut.ts`), `unavailable` (with a detail for `editorlm_account_refresh_busy`, `editorlm_account_refresh_timeout`, `editorlm_account_configuration_invalid` / `editorlm_account_response_invalid`) or `signed-out`.
3. The "Check your email to finish registration" notice while a sign-in mail is pending.
4. The primary action: **Review Usage Terms** (consent missing), **Settings** (`open-setup`, initialized project with an active account), the inline sign-in form (`src/ui/signInForm.ts`; e-mail validation, Enter submits, busy/retry state, focus and draft preserved across refreshes) when signed out, or **Retry connection** when unavailable.
5. The **Ask the agent how to continue** direction (initialized project with consent). The panel never chooses a workflow stage or shows workflow prompts.
6. Embedding balance (`getAccountBalanceHtml`): available tokens = allowance − used − reserved, a **Balance details** disclosure with used/reserved/updated, a `Last known balance — not refreshed` warning with the last-updated time when the snapshot is stale, and a zero-balance notice ("Running out of tokens does not disable managed skills"). A snapshot expires five minutes after fetch; the webview arms a timer that requests `refresh-account` at expiry (bounded to 300 s); an outage shows the stale warning and never polls.
7. **File registration** counts: Source files, Registered, Pending registration, Registration failures, No built-in converter, Conflicting source names, Possible files outside `sources`, Excluded files (see [Source registration](#source-registration-and-processing-state) for how they are computed).
8. **Source readiness** counts from the same local snapshot as the Explorer dots: user sources, text available, current embedding, text waiting/processing, visual review required and sources with failures. Counts overlap; OCR pages and visual items remain separate, with unknown coverage and other checks stated explicitly. Registry/index read failures replace displayed counts with dashes rather than inventing zero or readiness. Routine changes patch `data-panel-text` nodes without replacing the HTML.
9. Footer: **Help** (Getting Started), **Settings** (capability setup, active account only) and **Account** (opens the Account page; hidden when signed out or unconfigured).

The interface is English or Hebrew (RTL) per window (`src/ui/interfaceLocale.ts`); the locale is chosen in capability setup and persisted in `workspaceState`, never globally. Conversation, document and OCR languages are separate project settings.

### Source readiness in native Explorer

`src/ui/sourceReadinessFeedback.ts` registers one native `FileDecorationProvider` with the same `●` badge for five contributed theme colors. Gray means text is not available yet or status is unknown; blue means text is available and embedding remains; orange means mandatory visual review; green requires current text, complete current embedding and completed required coverage; red marks a recorded failure. Red has priority over orange, which has priority over pending embedding. The original file-type icon stays. VS Code owns the badge layout and tooltip; decoration settings, themes and other providers can affect its appearance.

Hover details list text processing, embedding and required checks, with OCR-page and visual-item counts when known. Zero independent images never certifies scanned-page review; optional review suggestions do not create mandatory review. Other completion gaps and unknown inventory remain explicit. Sources under the reserved starter/examples/templates/excluded subtrees are outside evidence feedback. Managed regulations retain per-file feedback but do not inflate user-source totals.

`src/sources/sourceReadinessFeedback.ts` derives this display projection from existing bound registry state. The controller caches the initial source-path inventory and original-file stats, updates stats only for changed originals, and reuses the existing workspace watcher. Metadata for the current index is read through `EmbeddingIndexStore(..., true).sourceReadinessMetadata()` without text/vector blobs or provider calls. It checks identity, source/canonical revision, model, complete vectors and whole-source scope; accepted older chunkers are not reclassified as a mandatory rebuild. Index/WAL changes invalidate its metadata cache; missing indexes are not recreated. This is a local status display, not an independent content verification pass or a readiness writer.

A status-bar item provides the same summary even with the panel closed. Added files coalesce into one in-memory window-local batch after two seconds of quiet, bounded to five seconds. Start and completion summaries last eight seconds. Completion includes failures and review limitations and does not wait for agent checks. Providers, listeners and timers are disposed with the extension session. Native/cloud visual acceptance is recorded separately in chapter 11.

In the desktop pilot, a source failure that needs attention triggers a native warning. Concurrent failures share a notification. The clickable status-bar warning takes priority over the batch summary and survives dismissal, a retry in progress and window reload. “Show details” displays the local diagnostic. “Ask the agent to retry” prepares a request for the affected file and step in a selected project assistant. The user sends the request. For Codex the desktop copies the request and pastes it into the focused Codex view. If that view cannot receive the paste or the installed desktop lacks the paste command, the notification explains how to paste it manually.

A failed OCR attempt records the source version, recognition mode, selected pages and languages. The retry request uses those settings and asks the assistant to check the resulting physical-page coverage. The processing status also reports partial coverage when an ordinary PDF extraction has published some text and the current inventory identifies scanned pages without text.

### Setup / Welcome page

`openWelcome` creates the `editorlm.welcome` panel ("EditorLM Setup"), rendered by `src/ui/welcome.ts` from `{workspaceOpen, initialized, accountState, usageConsentAccepted, signInEmail, signInForm, interfaceLocale}`. It walks the gates in order: the two usage acknowledgements (local tools including embedding and semantic search; EditorLM token allowance — accepted together through `acceptUsageConsent`, schema 3, `<application data>/EditorLM/state/usage-consent.json`), then account sign-in (inline e-mail form, "Check your email" with Spam/Junk guidance, `invited`/`suspended`/`closing`/`deleted`/`missing`/`unavailable` branches), then **Continue setup** (no folder or folder not initialized). When a folder is initialized, the account is active and consent is accepted, the page disposes itself and opens Getting Started instead. Renders are signature-guarded so background refreshes do not replace a form being typed into. `startSetup` hands the same tab to capability setup (`editorlm.manageCapabilities` with `reusePanel`).

After a sign-in email is sent, the welcome page and sidebar offer Gmail and Microsoft 365 Mail links. These are fixed HTTPS links opened by VS Code in the local browser, with no email or token in their URLs. The accompanying text directs users to open the verification link on the same computer; for Sandbox testing, sign in to webmail inside the Sandbox.

### Getting Started, Account page, capability setup

- **Getting Started** (`editorlm.gettingStarted`, `src/ui/gettingStarted.ts`): a static localized orientation page (where each file goes, the recommended workflow, "ask the assistant how to continue") that re-renders on locale change and closes on its **Close** button. A prominent first-action card shows the Explorer icon, Windows/Linux and Mac shortcuts, and an **Open project folders** button that opens the native Explorer through `workbench.view.explorer`. This page ships in the local extension; updating it requires an extension update, not a managed-service content refresh.
- **Account page** (`editorlm.account`, `src/ui/accountPage.ts` + `src/ui/accountUsage.ts`): signed-in e-mail (pushed as `account-email` messages, revision-guarded), **My Account** (browser handoff), **Refresh balance**, **Sign out or change account**, and the local project usage table (`attachAccountUsage`, refreshed on `usage-ready`/`refresh-usage` and every 120 s while visible). Actions are serialized with a busy flag and report `action-finished` with a localized error on failure. `retainContextWhenHidden` keeps the table when the tab is hidden.
- **Capability setup / project settings** (`src/ui/capabilitySetup.ts`, driven by `src/integrations/capabilityIntegration.ts`): languages (interface English/Hebrew; chat and document English/Hebrew/French), optional OCR languages ("English + Hebrew included"), agent host cards (`provider.codex` "Uses your ChatGPT account", `provider.claude-code` "Uses your Claude account"), optional packages (`medical.il-disability`), the project-folder step, a confirmation block (release titles, versions, byte total, project, host consent text) and a progress block (state, effects, host verification rows, connection help). Messages come from `src/ui/capabilityMessages.ts`; arbitrary exception text is never displayed.

### Reprocess a document

In a trusted, initialized project, right-click one processed file under `sources/` and choose **Reprocess Document…**. The command palette also offers a searchable list. The confirmation names the document and explains the impact on reviews and possible OCR and embedding charges. Cancel leaves the current publication in place.

On success, EditorLM replaces the active text, locations and review state for that document, retaining the original file and previous processing artifacts. Earlier corrections and reviews cease to apply. Reprocessing can require fresh visual checks. The usual progress indicators and automatic index maintenance apply. For a single questionable page, request a focused review to keep the other decisions. See [document eligibility](../../src/sources/sourceReprocessing.ts) and [the command](../../src/ui/reprocessDocument.ts).

### Local PDF viewer and evidence links

`EditorLmPdfViewerProvider` (`src/integrations/pdfViewer.ts`) serves the packaged PDF.js viewer from `resources/pdf-viewer/assets/pdf.js/web/viewer.html` inside a webview restricted to the document directory and the viewer root, with `editorlm.pdfDefaultZoomValue` / `editorlm.pdfSidebarViewOnLoad` applied. A document watches its own file for change/delete. Exact-page opening is a two-step protocol: `prepareOpenAtPage(uri, page)` records a request id, the tab is opened with `vscode.openWith` on a URI carrying `editorlmPdfView`, `request` and `page` query values (so each citation gets its own pinned tab in the active editor group, without splitting the editor or replacing the document the user clicked from), and the page is applied only after the viewer reports readiness; stale requests expire after 30 s and are logged to the "EditorLM PDF Navigation" output channel.

Evidence links are identity-bound: `vscode://editorlm.editorlm/open-pdf?sourceId=…&versionId=…&page=N` (plus `canonicalRevision` for canonical-line citations; `path` is a hint only). `handlePdfPageUri` resolves them through `resolvePdfEvidenceLink` (`src/sources/pdfEvidenceLink.ts`): `current` opens the page; `path_only` warns that identity cannot be verified and offers **Open file**; a deleted identity refuses with "The document referenced by this link was deleted."; `version_changed` offers **Open current document**, which opens the original cited page number in the current version after warning that the location has not been verified. `openPdfAtPage` refuses any path listed in `unresolvedIdentities`. The same opener serves the agent tool `editorlm_open_source_page` through the bridge (`SourcePageOpener`).

The bundled Markdown editor forwards complete citation URLs through `editorlm.openPdfEvidenceLink` to this same identity-checking handler, preserving encoded paths, source/version identifiers and canonical revisions; path hints never replace identity checks.

## Project setup and managed assets

`initializeProject` (`src/project/projectInitializer.ts`) runs after capability setup chose a safe folder (`prepareSetupFolder`, `src/project/setupFolder.ts`: an existing, empty or already-EditorLM local folder outside the application data root, the extension root, `~/.vscode`, `SystemRoot` and Program Files). It:

1. creates `defaultProjectFolders` (`sources`, `work`, `.editorlm`, `.editorlm/knowledge/corpus`, `.editorlm/processed`, `user Skills`, `.editorlm/state`, `.editorlm/templates/defaults`, `.editorlm/tmp`, `.editorlm/tools`, `.agents/skills`, `.vscode`) — new projects always use layout version 2;
2. creates the usage-only project identity `.editorlm/project-identity.json` (never replaced, failure tolerated);
3. adds `.editorlm/` to `.gitignore` when not already ignored;
4. writes `.editorlm/PROJECT_SETTINGS.md` (`src/core/projectSettings.ts`: `conversation_language`, `artifact_language`, `ocr_languages` (default `eng,heb`), `layout_version`, configured paths and language rules; language updates preserve every other byte) and removes legacy `.editorlm/state/project-settings.json`;
5. refreshes managed project assets, writes `.editorlm/WORK_LOG.md` if missing, copies the 25 managed Python tools, copies `Hebrew-Template.docx/.dotx` to `.editorlm/templates/defaults/`, creates root `user Skills/`, and writes `.vscode/settings.json`.

`refreshManagedProjectAssets` (`src/project/projectAssets.ts`) is ownership-aware:

- **Routers.** `AGENTS.md` (Codex) and `CLAUDE.md` (Claude Code; the same body with `AGENTS.md`→`CLAUDE.md` and `.agents/skills`→`.claude/skills` substitutions) are rendered from `resources/project-shell/AGENTS.md` for the hosts recorded in `.editorlm/state/capabilities.json`. Each router has a receipt `.editorlm/state/<codex|claude>-router.sha256`; a differing existing file that EditorLM does not own raises `<kind>_router_collision`; removing a host deletes the router only when it still matches the receipt. On upgrade a legacy router is archived once to `.editorlm/migrations/AGENTS.legacy.md`.
- **Skill envelopes.** For every selected host and every core skill declared by the signed `editorlm.core` release, the stub from `resources/project-shell/skills/stubs/<name>/SKILL.md` is rendered to `.agents/skills/editorlm-<name>/SKILL.md` (Codex) or `.claude/skills/editorlm-<name>/SKILL.md` (Claude Code); skills declared by other enabled packages (medical) get a generated envelope whose first action is `get_skill` with the exact name. `editorlm-github-projects` is prebundled but activated only when the signed core metadata declares it. Ownership is tracked in `.editorlm/state/managed-skill-stubs.json` (schema 2, `envelopeFormatVersion 2`, per envelope path/hash/host/package/release). A differing file that is not receipt-owned is a collision; retired envelopes are removed only when their hash still matches; an `editorlm-*` skill directory without a manifest entry raises `managed_skill_manifest_missing`; a declared/bundled mismatch raises `capability_skill_declaration_mismatch`; missing core state raises `capability_state_repair_required` (except during transaction rollback). The legacy `.editorlm/skills/defaults/` tree is removed.
- **User skills.** `syncUserSkillEnvelopes` (`src/project/userSkills.ts`) reads root `user Skills/<name>/SKILL.md`, requires a YAML header whose `name` equals the directory name and a `description`, and writes receipt-owned discovery stubs into the host skill trees pointing back to the user file ("The source file is user-owned; do not modify it"). Invalid skills are preserved and reported once as "not ready for agent discovery". Synchronization is queued per project and debounced 300 ms after saves.
- **Project map.** `.editorlm/PROJECT_MAP.md` is rendered from `resources/project-shell/PROJECT_MAP.md` with layout placeholders (`work/<document-id>.PLAN.md`, `sources/starter/` …) and the private Python command for the platform, then appended with the capability section (`capabilityMapSection`: hosts, enabled releases, reload pending, "This local record is not proof of current service entitlement").
- **Tools.** `refreshManagedTools` copies the 25 managed Python assets ([Chapter 6](06_MCP_and_Local_Tools.md#managed-python-tools)) into `.editorlm/tools/` and deletes the retired `extract-html.py` / `build_hebrew_docx.py` only when their content hash matches a known shipped version; `.editorlm/tools/README.md` is removed.

Workspace settings (`writeWorkspaceSettings`) establish:

- `files.exclude` for EditorLM-owned trees (`editorLmFileExclusionKeys` in `src/project/projectFileVisibility.ts`: `.editorlm`, `.agents`, `.claude`, `.codex`, `.vscode`, `AGENTS.md`, `CLAUDE.md`, `.mcp.json`, `.gitignore`, the `.editorlm/*` subtrees and `editorlm-*` skill folders); `clean` mode on first initialization, `preserve` on upgrades; `getProjectFileVisibilityState` reports `clean` / `show-editorlm` and whether inherited settings limit the result;
- `files.readonlyInclude` for routers, `.editorlm/PROJECT_MAP.md`, managed skill envelopes, `.editorlm/tools/**`, `.editorlm/templates/defaults/**` and `.editorlm/law/**` (`editorLmReadOnlyKeys`);
- `workbench.editorAssociations`: `*.md`/`*.markdown` → Markdown Preview (`vscode.markdown.preview.editor`), `*.pdf` → `editorlm.pdfView`, `*.html`/`*.htm` → `editorlm.htmlPreview`, `*.docx`/`*.xlsx`/`*.pptx` → `ooxmlViewer.*Editor`. Explicit Markdown editor choices take precedence. In Markdown Preview, a relative PDF link ending in `#page=N` opens the requested physical page or navigates the existing PDF tab. Verified evidence links retain their separate citation views;
- `ooxmlViewer.useGoogleFonts: false` and `ooxmlViewer.mcpServer.enabled: "never"` unless the user set them.

`restoreEditorLmWorkflowDefaults` and `refreshManagedProjectShell` repeat the asset/tool/template refresh for initialized projects; user skills and everything under `work/` and `sources/` are never touched. Layout version is read from `PROJECT_SETTINGS.md` (`readProjectLayoutVersion`, falling back to the legacy JSON, else 1).

When the medical capability is enabled, `registerMedicalSource` (`src/capabilities/medicalSource.ts`) publishes the signed retained law text `.editorlm/law/impairment-schedule/DisabilityStatue.html` as an ordinary source at `sources/regulations/DisabilityStatue.html` (or the digest-qualified name when that path holds other bytes), by exclusive atomic link, and registers it with the managed source identity (`readManagedSourceIdentities`).

## Source registration and processing state

This section describes the extension side of Automatic Parsing; the registry contract, the three domains, Python publication and the agent tools are in [Chapter 3](03_Technical_Architecture_and_Repository.md#source-lifecycle-and-local-data-contracts) and [Chapter 6](06_MCP_and_Local_Tools.md).

### Watcher and reconciliation batching

The single `**/*` watcher feeds `scheduleSourceReconciliation` (`src/sources/sourceReconciliation.ts`). Only paths equal to `sources` or under `sources/` are recorded (as `upsert` or `remove`); the pending map is coalesced with a **750 ms** timer, and batches run serially on one promise chain. A batch is skipped when the folder holds no `AGENTS.md`. Events are hints only: `processWatchedSourceChanges` (`src/sources/basicProcessing.ts`) treats a batch as *ordinary* when every path is a known registered file, and as *structural* when it contains removes, unknown paths, folders, or when the batch is empty but absences are pending. Ordinary batches register only the named paths; structural batches collect the settled inventory of `sources/` and run identity reconciliation before registering new or hinted paths.

Deletion uses a separate **60 s absence window** (`graceMs: 60_000`, `missingSince` map): a file that disappears is not committed as deleted until it has been absent for a minute, so a delete-and-recreate or a rename reported as create-before-delete keeps its identity. An absence timer re-runs reconciliation when the earliest window expires. After every batch the `onReconciled` hook resumes automatic source work and the panel refreshes. Errors surface as the VS Code message "EditorLM could not update the local source registry: …".

On project open `processExistingBasicTextSources` scans `sources/` once (`collectSupportedSourcePaths`), reconciles identities and registers every supported path. Registration excludes `sources/starter`, `sources/examples`, `sources/templates`, `sources/excluded` (reserved, `src/core/projectLayout.ts`), temporary Office files (`~$…`, `.~lock…`) and never inspects `work/`. A populated reserved folder triggers one notice per folder ("Files under sources/<folder>/ are not evidence"), recorded in `.editorlm/state/project-notices.json`.

### Registration and the direct-text route

`processBasicTextSourceAttempt` runs under `withRegistryLock` (`.editorlm/state/source-registry.lock`, shared with Python, 30 s → `registry_busy`) and is metadata-only when the record's baseline matches size and mtime (within 1 ms); the managed regulations description is still re-applied. Otherwise the file is hashed. Direct-text sources (Markdown, `.txt`, code and structured-text extensions from `src/shared/sourceFormats.ts`) are published in the same write: the file is its own canonical text (`canonicalTextSha256 = sourceSha256`, `kind: "text-validated"`, character/line/estimated-token counts, a `markdownImageInventory` for Markdown, and a literal `directTextCoverage`). Stability is enforced outside the lock (`observeStableSource`, `src/sources/sourceFileStability.ts`: two stat samples 200 ms apart, hash, third stat, four attempts with growing waits) and re-checked before and after reading; a source that keeps changing ends as `failed` with an explicit note and succeeds on the next registration. Every new content version calls `advanceSourceVersion`; a change that supersedes a direct-text correction records `supersededCorrection` and marks navigation stale. Failures allocate a version only when bytes were observed; otherwise only `.editorlm/state/processing-log.jsonl` receives the error. `saveSourceRegistry` validates the record, projects domain states (`src/sources/sourceStatePublication.ts`), publishes by atomic rename with a `.bak` and re-renders the corpus map.

Non-direct formats (HTML, RTF, CSV, XLS/XLSX, PDF, DOCX, PPTX, notebooks, images) receive metadata (`kind: "metadata-recorded"`) and readiness state; their canonical text comes from the automatic extraction queue.

### Identity reconciliation

`reconcileSourceIdentities` (`src/sources/sourceIdentity.ts`) applies the identity rules of [Chapter 3](03_Technical_Architecture_and_Repository.md#source-identity-versions-and-reconciliation) to the settled inventory, never to event order. The extension-side mechanics: a content change at the same path (including recreation inside the 60 s window) calls `advanceSourceVersion`; a unique `sourceSha256` + format match reconnects the identity at the new path through `relocateSourceArtifacts` (new bound metadata snapshots under `.editorlm/processed/identity-<uuid>/`; old files and original untouched) and `relocateRegisteredIndexSources` (`src/embedding/indexIdentity.ts`) for the index paths, flagging missing or damaged artifacts in `relocationRecovery` (`processing_recovery_needed`); ambiguous matches create the `unresolvedIdentities` inquiry that `resolveSourceIdentity` closes only with the exact inquiry revision and unchanged bytes (an identical retry is idempotent); after the absence window `removeRegistryPaths` moves the full record to `deletedSources[sourceId]` and journals the removal.

### Automatic extraction queue

After each reconciliation, on project open, on trust grant and on workspace change, `resumeAutomaticSourceWork` (`src/sources/automaticSourceExtraction.ts`) checks that the root is the single trusted workspace and initialized (`capabilities.json` valid), then `ManagedToolService.resumeSourceProcessing` calls `enqueueAutomaticSourceExtraction` and wakes the project's queue. A request is recorded for every registered evidence source that is supported, not direct-text, not under inquiry, whose current version's `extraction` is `pending`, that has no current canonical text (or needs relocation recovery) and has no request for the current version already: processor `ocr` for PDF and images, `extract` for everything else. OCR languages come from `ocrLanguageSelection`, else a previous request or publication, else project settings (`sourceOcrLanguages`). File-system errors and `source_registration_pending` for one source never delay the others.

Requests live on the source record (`extractionRequest`, `src/sources/sourceProcessingRequests.ts`: `id`, identity/version/hash binding, `requestedAt`, `processor`, `mode` `ocr`/`agent_vision`/`agent_vision_pages`, `languages`, `pages`, `notebookLimits`, `operationId`); an identical request coalesces, new input replaces a queued target but never a running run's right to publish, and enqueuing sets extraction `pending` "Extraction is queued for local processing." unless a worker is active. Agent requests (`editorlm_start_source_ocr`, `editorlm_extract_source`) enter the same queue through `queue.submit`, which returns `queued` or `started`.

`SourceProcessingQueue` (`src/sources/sourceProcessingQueue.ts`, one per resolved project root in `processingQueues`) is scheduling only; ownership is authoritative in the registry (`activeOperations`). Its pump order — interrupted-operation recovery, stale-worker abort, `requestedAt` walk, stability sampling, slot acquisition under the lock with the three-heavy-operation limit, retry backoff and bounded failure — is owned by [Chapter 6](06_MCP_and_Local_Tools.md#automatic-processing-queue-and-ownership). The extension side is the worker launch, `ManagedToolService.runQueuedSource`: the private Python (`%LOCALAPPDATA%\EditorLM\runtime\python-3.12.10\Scripts\python.exe` or `~/Library/Application Support/EditorLM/runtime/python-3.12.10/bin/python3`) executes `.editorlm/tools/extract-source.py` or `ocr-source.py` with `--source`, `--languages`, `--agent-vision[-pages]`, `--notebook-output-limits`, environment `EDITORLM_MANAGED_RUNTIME`, `EDITORLM_MANAGED_RUNTIME_VERSION` (exact `3.12.10` pin, checked by `runtime_guard.py`), `EDITORLM_SOURCE_OPERATION` (the ownership token Python verifies before publishing) and `OMP_THREAD_LIMIT=1`; timeouts are 15 min for OCR and 2 min for converters, `SIGKILL` on abort, stderr bounded to 64 KiB and reduced by `managedProcessDiagnostic`. `finishRegisteredSourceOperation` releases only its own operation, publishes `failed` with the diagnostic and `lastAttempt.errorCode`, and never overwrites a newer version. Disposal aborts workers, keeps ownership until the process closes and preserves unpublished requests. `ocrJob()` projects `running` (with `ownerPid`), `queued` or `failed` from the registry for status reads; there are no separate job files.

Canonical publication for these formats happens in Python (`registry_state.py`) under the same lock; the extension re-reads the registry, re-renders the corpus map (`refreshCorpus`) and, on the next reconciliation or registry-file event, wakes embedding maintenance.

### State publication and readiness

`synchronizePublishedSourceState` (`src/sources/sourceStatePublication.ts`) is called by registry writers under the lock and projects the committed `lastProcessed`/coverage into the three domains: extraction `finished`; completion `not_required` when coverage shows no gaps and no review items, `finished` when a review actually took place (`hasRecordedSourceReview`), otherwise `pending` with `pendingCompletionNote` ("Mandatory review remaining: OCR pages N; visual occurrences M …") plus the PDF `scanDetectionNote`. `inspectCanonicalTextReadiness` (`src/sources/canonicalTextReadiness.ts`) is the single read-only readiness check used by text reads, quotes, embedding and search: current canonical text bound to the current version and a valid location map, returning `usableText`, entries and a `reviewState` — an open review or coverage gap does not block; a changed original, broken fingerprint or relocation recovery does. Status reads never write; only `refresh: true`, publications and completion gates persist (`inspectSourceReadiness` vs `refreshSourceReadiness` in `src/sources/sourceRegistry.ts`).

### Panel counts

`collectSourceInventory` (`src/sources/sourceDiscovery.ts`) classifies workspace paths: `unprocessed` (supported evidence paths), `unsupported` (no built-in converter), `needsPlacementReview` (likely sources outside `sources/`, excluding known top-level folders, generated Markdown and reserved root files), `excludedCount` (reserved folders) and `pathCollisions` (spellings that collide on a case-insensitive file system). `getBasicProcessingSummary` counts, over supported plus unsupported paths, `registered` (record with `lastProcessed`), `failed` (`lastAttempt.outcome === "failed"`) and `pendingRegistration` (the remainder). The panel therefore shows only registration facts; domain states, review queues, approvals and queue positions are visible through the agent tools and the derived `CORPUS_MAP.md`.

## Capabilities and host setup

EditorLM connects the selected agent hosts without writing a default model or reasoning level. Model selection belongs to the user and the host; initialization and workflow reset preserve existing user-authored model settings.

Capability packages ([Chapter 3](03_Technical_Architecture_and_Repository.md#capability-architecture), [Chapter 7](07_Hosted_Services_Auth_and_Data.md#managed-skill-capability-and-schedule-service)) are `editorlm.core`, `provider.codex`, `provider.claude-code`, `medical.il-disability` and OCR-language packages such as `ocr.fra`. The extension side:

- **Contracts and trust** (`src/capabilities/contracts.ts`, `signatures.ts`, `trust.ts`): signed envelopes `{schemaVersion 1, keyId, payloadBase64, sha256, signatureBase64}` verified with the Ed25519 keys in `resources/capability-trust.json`; strict validation of ids, versions, dependencies, assets, skills, translations, targets and component types (`managed-skills`, `managed-data`, `project-assets`, `provider`, `node-handler`, `ocr-language`, all `@1`).
- **Catalog client** (`src/gateway/capabilityGatewayClient.ts`): `/v1/capabilities/catalog`, `/resolve`, `/authorize`, `/assets/{id}/{version}/{path}` on the pinned managed-service origin, no redirects, bounded bodies, local re-resolution (`src/capabilities/resolver.ts`) and signed response identity checks.
- **Manager** (`src/capabilities/manager.ts`): a transactional state machine per operation — `awaiting_confirmation`, `downloading`, `verifying`, `applying`, `awaiting_host_reload`, `completed`, `cancelled`, `failed` — with a journal, a profile-wide installation lock, staged downloads (`download.ts`, path/size/SHA-256 checks), cached releases under `<application data>/EditorLM/capabilities/<id>/<version>/` with `envelopes/<id>@<version>.json` (`state.ts`, re-verified on use, explicit repair), and resume/repair without repeating committed work.
- **Service** (`src/capabilities/service.ts`): the agent-facing `editorlm_manage_capabilities` / `editorlm_add_ocr_language` boundary (actions `status`, `catalog`, `install`, `enable`, `disable`, `update`, `repair`, `resume`; no URLs, commands or approval booleans accepted). Package effects: `provider` → host registration (replacement-first: a new host is configured before the last working one is removed; `restartRequired` and `pendingProvider` until the host reloads); `project-assets` → receipt-owned files under `.editorlm/law/` or `.editorlm/packages/` (`ownedAssets.ts`: safe targets, backups, rollback, commit); `ocr-language` → `<language>.traineddata` into the private Tesseract `tessdata` (`…/EditorLM/runtime/ocr/tesseract-5.5.3/tessdata`) verified by `verifyOcrLanguage` (`tesseract --list-langs`, never a shell); `node-handler` → the medical `sourceExtractor` used by `extractLawProvision`. Disabling an OCR language package is refused (`ocr_language_disable_unsupported_use_source_language_selection`); languages are selected per source instead.
- **Project state** (`src/capabilities/projectState.ts`): `.editorlm/state/capabilities.json` schema 1 — `hosts` (one or two of `codex`, `claude-code`), `enabled[id] = {version, enabledAt, operationId, skills[]}`, `pendingReload`, `lastOperationId`. Every bridge call requires it (`capability_project_not_configured`), and a host not listed gets `capability_provider_not_enabled`.
- **Setup UI** (`src/integrations/capabilityIntegration.ts`, `setupDefaults.ts`, `setupDraft.ts`, `setupProgress.ts`): defaults derived from the account and project (stable revision fingerprint), a pre-folder draft in `globalState` (`editorlm.pendingCapabilitySetup`, expiring and project-bound), a native modal confirmation listing releases, download size, project and the per-host consent text (`acceptHostConsent` adds `hosts.<host>.accountAndToolsAccepted` to the consent file), progress polling (`readSetupProgress`), and host verification after `awaiting_host_reload`: `verifyInstalledHostSetup` reads the registration back and `probeMcpRuntime` launches the trusted runtime over stdio (`initialize` with protocol `2025-06-18`, `tools/list`, `editorlm/setup-check`, 15 s deadline, 1 MB cap) — never a command read from configuration.
- **Host registration.** Codex: `src/integrations/codexMcpConfig.ts` owns exactly the `[mcp_servers.editorlm]` TOML section (`command` = private Node, `args` = `[server.js, "--bridge-registry", <registry>]`, `startup_timeout_sec = 30`, and `[mcp_servers.editorlm.tools.<tool>] approval_mode = "approve"` for the 28 tools in `editorLmMcpTools` plus `search_impairment_schedule` with medical); `codexMcpOwnership.ts` applies it with backup, lock, adoption of the exact legacy 1.3.17-era section and conservative recovery; `codexMcpRegistration.ts` exposes enable/disable/refresh. Claude Code: `claudeMcpConfig.ts` merges/removes one receipt-owned `mcpServers.editorlm` stdio entry (`args` add `--agent-host claude-code --project-root <project>`) in the project `.mcp.json`; `claudeMcpRegistration.ts` persists it under a lock; `claudeSetup.ts` checks trust, initialization, consent and the `anthropic.claude-code` extension. Both are reconciled on every activation.
- **Runtime** (`src/integrations/mcpRuntime.ts`, `nodeRuntime.ts`): the compiled server is retained per extension version under `globalStorage/mcp-runtimes/<version>/` (folders `mcp`, `embedding`, `gateway`, `shared`, `core`, `tools`, `sources`, a standalone `integrations/` cleanup set and the bundled `@dqbd/tiktoken`), marked by a `complete` file and pruned only when no registration references it. The Node executable must be a consented private runtime with `node:sqlite` (integrity receipt checked; no download).
- **Registration inventory** (`src/integrations/registrationInventory.ts`): `<application data>/EditorLM/state/registrations/inventory.json` (schema 2, entries keyed by host/owner with `installationId`) records every host registration before it is applied; `cleanupInstallation` (uninstall hook) removes owned registrations, keeps entries referenced by other installations and records per-entry failures.
- **Agent readiness** (`src/core/agentReadiness.ts`): the first real `get_skill` load per project/host/operation is recorded under `<application data>/EditorLM/agent-readiness/`, so setup can distinguish discovery from an agent actually using the tools.
- **Installer activation** (`src/integrations/installerActivation.ts`): the installer writes `%TEMP%/EditorLM-extension-activation-request.json` (schema 1, nonce, accepted when not older than 15 min or from the future by more than 1 min); the extension answers with `EditorLM-extension-activation-<nonce>.json` and removes the request ([Chapter 8](08_Testing_Build_Installation_and_Operations.md#windows-installation)).

## Embedding and semantic retrieval

Client-side embedding runs in two places with one code base (`src/embedding/`):

- **In the MCP server process** for the agent tools `editorlm_project_status`, `editorlm_quote_embedding`, `editorlm_embed_sources`, `editorlm_embedding_status` and `semantic_search_sources`: `src/mcp/server.ts` constructs `EditorLmEmbeddingService(projectRoot, bridge)` where the bridge (`LocalExtensionBridgeClient`) provides only `embed` and `account_snapshot`. Chunking, quotes, the SQLite index and ranking are local to that process (private Node with `node:sqlite`).
- **In the extension host** for automatic maintenance: `localEmbeddingBridge` wraps the same bridge handlers in-process, refusing when the workspace is untrusted or no longer active (`maintenance_paused`) and mapping account errors to `authentication_required`.

**Corpus and readiness.** `src/embedding/projectCorpus.ts` loads embeddable sources through `inspectCanonicalTextReadiness` (current usable canonical text with valid locations, independent of review), reads/writes the cached account snapshot and processing status, and for search computes per-source eligibility with `strictIo` (storage errors are failures, not exclusions). `chunkApprovedScope` (`scopedChunks.ts`) restricts an explicitly bounded request to its `source_locations` before chunking. Default quotes and estimates select all eligible sources even when the corpus is incomplete, with excluded paths and reasons. Pending reviews do not block; empty, stale or invalid canonical text/maps are excluded.

**Chunking and limits.** `chunkSource` (`chunker.ts`) produces deterministic overlapping chunks (target 1,500 characters, maximum 1,800, overlap 200) that preserve canonical line ranges, pages and page spans; chunk ids and fingerprints (`fingerprints.ts`, SHA-256 over normalized text) do not depend on the file name. Requests to the embedding gateway obey `src/gateway/embeddingInput.ts`: model `text-embedding-3-large`, at most 16 chunks, 8,000 characters per chunk, 24,000 per request, 8,192 tokens per chunk; `embeddingContract.ts` loads the pinned tokenizer (`@dqbd/tiktoken`) and counts exact tokens locally — the gateway recounts and never accepts a client count.

**Quotes and execution.** `quoteEmbedding` (`mode: quote`) computes changed input against the index, saves a quote with the account snapshot, allowance and expiry; `mode: estimate` is local and provider-free (`embeddingQuoteRequest`). `executeEmbeddingQuote` acquires `activeOperations.embedding` for every quoted source or none (`acquireRegisteredEmbeddingOperations`; a conflict is `embedding_in_progress`), reuses current vectors for identical text and model (`vector_inputs`), sends changed batches with stable request ids, recovers unsettled batches by request id before any new request (`request_already_completed` → `recoveryOfRequestId`), stores provider responses with usage before publishing, re-checks source, locations, approvals and account under the registry lock, and never lets a late response overwrite a newer publication.

**Index.** `EmbeddingIndexStore` (`indexStore.ts`) owns `.editorlm/index.sqlite` (`embeddingIndexSchemaVersion = 8`, `models.ts`): tables `metadata`, `sources` (`source_id` primary key, `source_path` current-path column, `source_revision_json`, `embedding_scope_json`), `chunks`, `vectors`, `vector_inputs`, `quotes`, `quote_chunks`, `job_batches`, `query_cache`, `query_requests`, `readiness_cache`. An index with another schema version is rejected ("Unsupported pre-release local index. Use a new test project; existing source files are unchanged."); there is no migration. `indexIdentity.ts` rebinds `source_path` on a verified rename under the registry lock and projects current paths for search.

**Search.** `semanticSearch` (query 1–4,000 characters, limit 1–20, default 8) filters candidates to eligible current chunks before ranking, embeds the query only when there is at least one eligible candidate (query vectors are cached by `sha256(model + query)` in `query_cache`, with request ids in `query_requests` for lost-response recovery, and usage appended to `.editorlm/query-usage.jsonl` by `queryUsage.ts`), re-checks eligibility after the remote call, ranks survivors by exact cosine similarity (`semanticRanker.ts`) and returns results with `sourceRevision`, canonical line range, pages/page spans, source locations, a 600-character excerpt, score, `reviewState` and matching `reviewSuggestions`, plus `searchedSourcePaths`, `excludedSources` (`not_indexed`, `stale_index`, `changed_during_search`, readiness reasons) and `partialSources` (`approved_locations_only`, `missing_current_chunks`).

**Automatic maintenance and budget waiting.** `SourceEmbeddingMaintenance` serializes publication/account events without polling or a second job store. With trust, installation consent, an initialized active root and a free embedding operation, it loads usable canonical sources in `pending` and deduplicates by `(revision, account epoch)`. Neither it nor `maintainSourceEmbedding` reads source approval records. The service claims the source slot, refreshes the account snapshot, internally quotes all usable text and rechecks enablement, identity and revision before provider calls and publication. Paid inputs remain durable if work is interrupted. Allowance exhaustion stays pending ("Waiting for budget."); account/consent failures await valid account state; revision or pause errors await current-source reconciliation; other errors remain failed with their recovery instruction. Account changes or reopening resume eligible pending work.

**Allowance warnings.** Every bridge `embed` and `account_snapshot` call updates a per-window allowance level (`src/core/allowanceWarnings.ts`: none, 75 % used, exhausted) and shows a notification on level change.

## Account and managed-service clients

### Account service

`EditorLmAccountService` (`src/gateway/accountService.ts`) owns the session (`SecretStorage`, reacting to secret changes from other windows), the passwordless flow, refresh serialization, the display snapshot and browser handoffs.

- **States** (`src/gateway/accountSnapshot.ts`): `invited`, `active`, `suspended`, `closing`, `deleted` from the server, plus client states `unconfigured`, `signed-out`, `missing` (account not found) and `unavailable` (with `statusError`).
- **Sign-in.** `startPasswordlessSignIn(email, locale)` requires the desktop callback `vscode://editorlm.editorlm/auth-callback?windowId=<n>` (`desktopCallback.ts`), waits up to 90 s for the account website's `/healthz` (the Render Free host may be asleep), creates a PKCE state/verifier (`SignInState`: 256-bit state, SHA-256 challenge, 15-minute expiry, one resend per 60 s → "Wait one minute before requesting another sign-in email."), and posts `/api/sign-in/start`. `completePasswordlessSignIn(uri)` consumes the one-time proof, redeems the 60-second code at `/api/sign-in/redeem`, validates the token shapes and stores `{accessToken, refreshToken, expiresAt}`; wrong-window, expired or replayed codes fail with `editorlm_sign_in_state_invalid` without touching an existing session.
- **Tokens.** `getActiveAccessToken` refreshes when the session expires within 30 s; refresh is serialized in-process and across windows through `<application data>/EditorLM/state/account-refresh.lock` (`acquireOwnedFileLock`; 15 s contention budget → `editorlm_account_refresh_busy`, 12 s request timeout → `editorlm_account_refresh_timeout`); a losing window re-reads the rotated session. The token is handed only to the gateway clients, never to MCP.
- **Snapshot.** `getAllowanceSnapshot` calls the RPC `get_current_editorlm_account` with one refresh-and-retry on 401; `parseAccountSnapshot` requires exactly one row with status, coherent non-negative integers (`allowance_tokens`, `used_tokens`, `reserved_tokens`, `reserved ≤ allowance`, `used ≤ allowance − reserved`), the approved model and a pricing version, and stamps `fetchedAt`/`expiresAt` (+5 min). The display cache is memory-only and credential-bound; identical reads do not notify; a stale snapshot is shown with its time and never authorizes work.
- **Sign-out** clears the session, sign-in proof and browser-link proof; local projects and the hosted account are untouched.
- **Browser handoff.** `startBrowserLink("account" | "admin")` creates a purpose-bound proof (`BrowserLinkState`) and returns the account-website URL; `completeBrowserLink` handles `/account-browser-callback` by asking the user to confirm the six-digit number shown in the browser (modal) and confirming with the site.
- **Identity helper.** `accountIdentity.ts` extracts the JWT subject structurally (not a signature check) for setup defaults and readiness keys.

### Transport policy

All remote clients share `src/gateway/transportPolicy.ts`: `trustedServiceUrl` accepts only `https://kggaqypblwbpttlovtns.supabase.co` (account), `https://app.editorlm.com` (account website) and `https://skills.editorlm.com` (managed service) with an empty path and no credentials, query or fragment (a test may inject a transport; workspace settings cannot opt out); `transportOptions` sets `redirect: "error"` and a timeout (default 120 s, combined with any managed-read deadline); `boundedJson` reads at most 1 MiB; `requireFreshManagedBody` accepts expiries between 5 minutes in the past and 24 hours ahead; `managedProjectContext` / `requireReturnedContext(WithDrops)` validate the echoed host and capability context and the typed drop reasons (`capability_entitlement_required`, `capability_release_not_found`, `capability_release_revoked`, `capability_release_unavailable`).

### Managed-content clients

`skillGatewayClient.ts` implements `/v1/skills/get` and `/v1/skills/references/get`; `projectWorkflowGatewayClient.ts` implements `/v1/project-workflow/get`. Requests use the signed-in account, client version and a request UUID. Responses are checked for identity, version, digest, client minimum and freshness; no bodies are cached on disk. Successful core reads bind the actual version per workspace/core in the MCP process. Reference calls expose only the core name and declared IDs to the model; transport adds that bound version and current capability authorization. Missing/stale bindings require reloading that core, and loading another core preserves existing bindings. The client rejects missing, reordered or duplicate reference IDs and changed bodies, and validates `remaining` before accepting partial delivery.

`managedContentCompatibility.ts` is the authority for client-side minimum body versions; the service manifest supplies client minimums. These are compatibility floors, not exact catalog pins. Both must advance with the joint contract release. References share the declaring core version, so a shared-reference change advances every consumer and the catalog. See [Chapter 4](04_Managed_Skills_and_Agent_Hosts.md) for the closed catalog and delivery budget.

**Outage handling.** The five non-billable read methods (`get_skill`, `get_project_workflow`, `get_skill_reference` → `guidance`; `lookup_impairment_schedule`, `extract_law_provision` → `schedule`) run under `withManagedReadDeadline` (`managedReadDeadline.ts`, 150 s, async-local cancellation covering authorization, refresh and body consumption; the MCP bridge client waits 155 s). `managedContentFetch` turns transport failures, HTTP 408 and 5xx into a typed `ManagedServiceUnavailableError` (`managed_guidance_unavailable` / `managed_schedule_unavailable`) and the bridge renders `managedServiceOutageMessage` in the window's language ("Managed guidance is temporarily unavailable. Your project, documents and local index are unchanged. This request used no tokens and incurred no charge. Try again in a few minutes."; schedule variant "Impairment-schedule lookup is temporarily unavailable."). Hostnames, status codes and exception text are never exposed.

### Embedding gateway and schedule clients

`embeddingGatewayClient.ts` posts validated chunk-only requests (`parseEmbeddingInput`) to the Supabase Edge Function with the publishable key and bearer token, refreshes once on 401, validates vector count/dimensions, `usage` (`totalTokens` nullable, `basis` `measured`/`unknown`, `chargedTokens`) and curated error codes (`allowance_exhausted`, `request_already_completed`, …), and retains no chunks or vectors. `impairmentScheduleGatewayClient.ts` sends bounded `query`/`chapter`/`provisionId`/`limit`/`view` fields with the installed medical capability version and validates the protected response; `src/impairmentSchedule/sourceExtractor.ts` verifies the retained law source version and hash and extracts only the server-located anchored provision for `source`/`both` views.

### The bridge

`startEditorLmBridge` (`src/integrations/editorLmBridge.ts`) listens on a per-window named pipe (`\\.\pipe\editorlm-<id>` on Windows, a socket file elsewhere), writes a descriptor (`pipeName`, 32-byte hex `secret`, workspace, host inventory, 7-day `expiresAt`) and handles newline-delimited JSON requests up to 20 MB. Every request is checked for the secret (`secureSecretMatch`, constant-time), single-root workspace, workspace identity, Workspace Trust and, except for `project_capabilities` discovery, that the calling host is enabled in `capabilities.json`. Methods: `project_capabilities`, `manage_capabilities`, `extract_law_provision`, `account_snapshot`, `embed` (usage consent required), `get_skill` (authorizes membership through the capability service and records agent readiness), `get_project_workflow`, `get_skill_reference`, `lookup_impairment_schedule` (medical capability required), `open_project_file`, and `managed_tool` with an `operation` dispatched to `ManagedToolService` (`read_source_text`, `check_references`, `correct_source_text`, `update_source_record`, `source_processing_status`, `extract_source`, `start_source_ocr`, `get_source_review_queue`, `submit_source_coverage`, `open_source_page`, `get_rendered_source_page`, `submit_source_page_review`, `complete_source_review`, `update_corpus_map`, `estimate_embedding_tokens`, `build_evidence_pdf`, `finalize_document`, `finalize_word`). Errors cross the bridge through `src/shared/publicError.ts` as curated codes and messages. `src/mcp/bridgeClient.ts` selects the live descriptor for the calling workspace and host and connects with a timeout.

## Local usage display

The usage subsystem (`src/usage/`) is separate from hosted embedding accounting and needs no account or network. `refreshProjectUsage` runs `usageWorker.js` in a worker thread (192 MiB heap, 45 s timeout, results cached 15 s per project generation) that calls `collectUsage`:

- **Identity.** `.editorlm/project-identity.json` (`projectIdentity.ts`: version 1, immutable UUID, creation time, origin path hash, directory hash) is created once (`wx`, mode 0600); the ledger is bound to it, and location windows (`metadata.locations`) record where the project lived so moves/restores replay history without duplicates; legacy path-only ledgers are migrated with an explanatory note.
- **Ledger.** `.editorlm/usage.sqlite` (`user_version 1`, WAL; tables `events`, `cursors`, `notes`, `metadata`) with hashed event ids; symlinked storage paths are refused.
- **Sources.** Codex history under `CODEX_HOME` or `~/.codex` (`sessions`, `archived_sessions`) and Claude Code history under `CLAUDE_CONFIG_DIR` or `~/.claude/projects`, scanned incrementally with cursors and budgets (64 MiB per pass, 8 MiB per line, depth 8, 20,000 directories, 10,000 files; `usageHistory.ts` probes headers and prioritizes matching/mixed sessions fairly); embedding batches from a separate read-only `index.sqlite` connection (`job_batches` × `quotes`, measured tokens only) and semantic-query observations from `.editorlm/query-usage.jsonl` (`usageRecords.ts` parses provider counters, deduplicates ids and keeps unknown values as unknown).
- **Output.** `summarize` groups by agent, model and day for the project's time zone; totals are explicitly partial local coverage without prices; Codex cache-write tokens are shown as unavailable, never zero; notes explain migrations and skipped records.

`isUsageStoragePath` keeps these files out of the source watcher, and `usageCacheKey` invalidates cached results when a project is recreated in the same folder. The Account page renders the table through `accountUsageHtml`/`accountUsageScript` with text-only DOM updates.

## Source-file map

Every file under `src/` appears exactly once (148 TypeScript files, including the ignored Dropbox conflict copy, plus one empty directory). The MCP server, managed tool service and Python tools are detailed in [Chapter 6](06_MCP_and_Local_Tools.md#files-and-implementation).

### Entry point

| File | Role |
| --- | --- |
| `src/extension.ts` | Composition root: activation sequence, commands, URI handler, panel provider, Setup/Getting Started/Account pages, bridge and MCP reconciliation, watcher, reconciliation hooks, embedding maintenance wiring, installer activation, PDF page opening, structure migration. |

### `src/core/`

| File | Role |
| --- | --- |
| `agentReadiness.ts` | Records the first real skill load per project/host/operation so setup can distinguish discovery from agent readiness. |
| `allowanceWarnings.ts` | Maps an allowance snapshot to the `none` / 75 %-used / `exhausted` warning level. |
| `clientVersion.ts` | Reads and validates the extension package version sent on wire requests. |
| `editorLmProfile.ts` | Names the `EditorLM` VS Code profile and builds the safe open-folder command. |
| `languages.ts` | English/Hebrew/French project language choices, ISO-639-3 OCR code validation, setup OCR defaults (`eng`, `heb`). |
| `projectLayout.ts` | Layout versions 1/2, canonical evidence paths, reserved `sources/` subfolders, evidence-path checks. |
| `projectSettings.ts` | Builds/parses `.editorlm/PROJECT_SETTINGS.md` and updates language fields while preserving other content. |
| `projectWorkflow.ts` | `defaultProjectFolders` and the single pre-initialization primary action. |
| `usageConsent.ts` | Application-data root per platform, `usage-consent.json` schema 3 (two acknowledgements plus per-host consent). |

### `src/project/`

| File | Role |
| --- | --- |
| `projectAssets.ts` | Receipt-owned routers, host skill envelopes (`.agents/`, `.claude/`), project map with capability section, managed-tool refresh and retirement, placeholder rendering. |
| `projectFileVisibility.ts` | EditorLM-owned `files.exclude` and `files.readonlyInclude` keys; clean/show-editorlm visibility state. |
| `projectInitializer.ts` | Creates/upgrades the project shell: folders, settings, `.gitignore`, work log, tools, DOCX templates, `user Skills/`, workspace settings and editor associations. |
| `projectStructureMigration.ts` | Plans and executes the layout 1 → 2 folder migration without silent overwrite. |
| `setupFolder.ts` | Accepts only a safe local project folder outside protected locations. |
| `userSkills.ts` | Validates root `user Skills/` and synchronizes receipt-owned host discovery stubs. |
| `projectAssets (Gilad Markman's conflicted copy 2026-09-10).ts` | Dropbox conflict copy excluded by `tsconfig.json` and `.gitignore`; not active source and not an implementation reference. |

### `src/sources/`

| File | Role |
| --- | --- |
| `acquisition.ts` | Validates `fields.acquisition` provenance (source/repository URL, commit, path, acquired hash); never downloads. |
| `automaticSourceExtraction.ts` | Records automatic extraction requests for registered sources without canonical text; host-boundary guard `resumeAutomaticSourceWork`. |
| `basicProcessing.ts` | Registration engine: watcher batches, project-open scan, metadata fast path, direct-text canonical publication, deletion to `deletedSources`, panel summary. |
| `canonicalTextReadiness.ts` | Single read-only readiness check (`usableText`, entries, `reviewState`) independent of review. |
| `linkedImageReview.ts` | Review-queue rows for Markdown/HTML linked images closed through coverage submissions. |
| `pdfEvidenceLink.ts` | Resolves identity-bound `open-pdf` links (`current`, `path_only`, deleted, `version_changed`, unresolved). |
| `pdfReview.ts` | Loads the committed PDF review snapshot and publishes appearance decisions under the OCR/registry locks. |
| `referenceChecker.ts` | `editorlm_check_references`: citations, versions, anchors, PDF page bounds; never verifies claim truth. |
| `retainedVisualEvidence.ts` | Validates retained visual evidence and linked-image derivatives bound to a review. |
| `sourceCoverage.ts` | `editorlm_submit_source_coverage` publication of version-bound coverage domains and results. |
| `sourceDiscovery.ts` | Classifies workspace paths (supported, unsupported, misplaced, excluded) and detects path collisions. |
| `sourceFileStability.ts` | Two-sample stability check with hash verification outside the registry lock. |
| `sourceIdentity.ts` | Settled-inventory identity reconciliation, relocation snapshots, inquiries and explicit identity decisions. |
| `sourceOperationRegistry.ts` | Claims/releases per-source run ownership, heavy-operation limit (3), embedding multi-source claims, interrupted-run recovery. |
| `sourceProcessingQueue.ts` | Per-project scheduling queue: stability, ownership, stale-worker abort, retry backoff, `queued`/`started`. |
| `sourceProcessingRequests.ts` | Persisted `extractionRequest` contract, OCR language persistence, enqueue/coalesce, bounded failure. |
| `sourceReconciliation.ts` | 750 ms watcher batching, serial runs, 60 s absence window, error reporting. |
| `sourceRegistry.ts` | Registry (schema 2) read/validate/lock/save, corpus map rendering, readiness inspection/refresh, navigation and approval updates, canonical-writer check. |
| `sourceStatePublication.ts` | Projects committed processing/coverage into the three domain states. |
| `sourceText.ts` | Bounded canonical text reads/searches with exact locations and identity links; direct-text corrections. |
| `regulationsDescription.ts` | Concise regulations description derived from a signed managed identity. |
| `visualReview.ts` | Unified visual review queue reads, batch submissions with format mappings, optional proposals and declines. |

### `src/embedding/`

| File | Role |
| --- | --- |
| `chunker.ts` | Deterministic overlapping character-bounded chunks preserving line and page spans. |
| `embeddingService.ts` | Project status, estimate/quote, execution and recovery, maintenance, status, semantic search. |
| `fingerprints.ts` | Text/path normalization and SHA-256 source/chunk/set fingerprints. |
| `indexIdentity.ts` | Rebinds index rows to `source_id` on renames; projects current indexed paths. |
| `indexStore.ts` | Schema-8 `node:sqlite` index: sources, chunks, vectors, inputs, quotes, batches, query cache, readiness cache. |
| `models.ts` | Model name, index schema version and shared embedding/search contracts. |
| `projectCorpus.ts` | Loads embeddable/search sources through readiness, account snapshot and processing status persistence. |
| `queryUsage.ts` | Appends deduplicated semantic-query usage records to `query-usage.jsonl`. |
| `scopedChunks.ts` | Location-scoped chunking and validation of explicit technical boundaries. |
| `semanticRanker.ts` | Vector (de)serialization and exact cosine ranking. |
| `sourceEmbeddingMaintenance.ts` | Event-coalescing coordinator that indexes and refreshes all usable canonical sources. |

### `src/capabilities/`

| File | Role |
| --- | --- |
| `contracts.ts` | Capability release types, id/version/asset/component validation, labels. |
| `download.ts` | Stages release assets with traversal, size and SHA-256 checks. |
| `managedSourceIdentities.ts` | Reads the signed medical release to derive the managed source identity for the regulations description. |
| `manager.ts` | Transactional install/update/repair/resume state machine with journal and lock recovery. |
| `medicalSource.ts` | Publishes the retained law HTML as an ordinary registered source without overwrite. |
| `ownedAssets.ts` | Installs, rolls back, commits and repairs package-owned project assets with receipts and backups. |
| `projectState.ts` | `.editorlm/state/capabilities.json` schema, medical id, project-map capability section. |
| `resolver.ts` | Selects exact compatible, dependency-ordered releases. |
| `service.ts` | Agent-facing capability actions, component validation and package effects (host, assets, OCR language, node handler). |
| `setupDefaults.ts` | Account/project-bound default setup selections with a revision fingerprint. |
| `setupDraft.ts` | Stores, validates and expires pre-folder setup choices. |
| `setupProgress.ts` | Operation progress plus host verification for UI polling. |
| `signatures.ts` | Ed25519 envelope verification and enclosed-release validation. |
| `state.ts` | Installed-capability cache, release file verification and repair. |
| `trust.ts` | Loads packaged trusted keys; verifies cached signed releases. |

### `src/integrations/`

| File | Role |
| --- | --- |
| `bridgeSecurity.ts` | Constant-time bridge secret comparison. |
| `capabilityIntegration.ts` | Setup/settings webview orchestration, confirmation, host consent, service construction, verification, pending-state recovery, Claude registration on activation. |
| `claudeMcpConfig.ts` | Pure merge/remove/validation of the receipt-owned `.mcp.json` entry. |
| `claudeMcpRegistration.ts` | Locked persistence/adoption/removal of the project `.mcp.json` registration. |
| `claudeSetup.ts` | Claude Code prerequisites: trust, initialization, consent, extension. |
| `codexMcpConfig.ts` | Owned Codex TOML section, complete tool allowlist, legacy section recognition. |
| `codexMcpOwnership.ts` | Receipt-owned Codex config changes with backup, lock, adoption and recovery. |
| `codexMcpRegistration.ts` | Enable/disable/refresh of the Codex registration and retained runtime. |
| `codexSidebar.ts` | Opens or installs-and-opens the Codex sidebar without owning it. |
| `editorLmBridge.ts` | Per-window authenticated bridge server and request dispatch; in-process embedding bridge for maintenance. |
| `installerActivation.ts` | Reads the installer activation request and writes the receipt. |
| `mcpRuntime.ts` | Retained versioned MCP runtime under global storage; prunes unreferenced versions. |
| `mcpSetupCheck.ts` | Reads back host registration and probes the trusted runtime over stdio. |
| `nodeRuntime.ts` | Finds the consented private Node runtime with `node:sqlite`. |
| `ocrReadiness.ts` | Verifies an installed OCR language with the private Tesseract. |
| `pdfPageNavigation.ts` | Builds and validates Unicode-safe exact-page PDF targets and links. |
| `pdfViewer.ts` | Read-only PDF custom editor with request/apply page protocol. |
| `projectAgentExtension.ts` | Opens only the two known agent extension detail pages. |
| `registrationInventory.ts` | Host/runtime registration inventory (schema 2) and uninstall cleanup. |
| `uninstall.ts` | `vscode:uninstall` entry that runs inventory cleanup. |

### `src/gateway/`

| File | Role |
| --- | --- |
| `accountIdentity.ts` | Structural JWT subject extraction (not signature verification). |
| `accountRefreshTransport.ts` | Applies one timeout to refresh headers and body parsing. |
| `accountService.ts` | Passwordless sign-in, session storage, cross-window refresh lock, snapshot cache, browser handoff, sign-out. |
| `accountSnapshot.ts` | Strict account snapshot parsing, states and display model. |
| `browserLinkState.ts` | One-time browser handoff proof in SecretStorage. |
| `capabilityGatewayClient.ts` | Catalog/resolve/authorize/asset client with bounded, identity-checked responses. |
| `desktopCallback.ts` | Restricts callback URIs to the exact EditorLM VS Code route. |
| `embeddingContract.ts` | Pinned tokenizer loading, request parsing and exact token counting. |
| `embeddingGatewayClient.ts` | Chunk-only embedding requests with one 401 retry and strict response validation. |
| `embeddingInput.ts` | Fixed model and chunk/character/token limits shared with the Edge Function. |
| `impairmentScheduleGatewayClient.ts` | Bounded schedule lookups validated against the protected response contract. |
| `managedContentCompatibility.ts` | Client-side minimum version floors for managed bodies. |
| `managedReadDeadline.ts` | 150 s async-local deadline and typed outage error for non-billable reads. |
| `managedServiceTransport.ts` | Outage classification, bounded JSON and localized outage message. |
| `projectWorkflowGatewayClient.ts` | Capability-filtered workflow retrieval and validation. |
| `signInState.ts` | One-time PKCE sign-in proof bound to callback and window. |
| `skillGatewayClient.ts` | Single named managed-skill retrieval with digest/freshness validation. |
| `transportPolicy.ts` | Pinned origins, request options, bounded JSON, freshness and context validation. |

### `src/mcp/` and `src/tools/`

| File | Role |
| --- | --- |
| `mcp/bridgeClient.ts` | Finds the live bridge descriptor for the workspace/host and exposes typed bridge methods with timeouts. |
| `mcp/server.ts` | Stdio JSON-RPC MCP server: tool definitions, validation, dispatch, structured content, image results. |
| `tools/evidenceSelection.ts` | Validates evidence-packet selection files (schema 4/3) and maps Python diagnostics. |
| `tools/managedToolService.ts` | Launches managed Python tools through the private runtime; owns status, records, OCR, queue dispatch, rendering, review, delivery. |
| `tools/renderedSourcePage.ts` | Validates render arguments and cache outputs; converts images to MCP content. |
| `tools/sourceReviewRequest.ts` | Validates review submission routing fields before crossing the bridge. |

### `src/shared/`

| File | Role |
| --- | --- |
| `atomicReplace.ts` | Crash-aware atomic replacement with Windows retry. |
| `atomicWrite.ts` | Temp-file rename publication. |
| `locationMap.ts` | Page-bound location metadata validation. |
| `markdownImages.ts` | Syntax-only inventory of Markdown/HTML image references. |
| `markdownReferences.ts` | Active Markdown line references, links, anchors and delivery-copy constraints. |
| `ownedFileLock.ts` | PID- and time-bound lock directories with dead-owner recovery. |
| `pdfReview.ts` | PDF inventory (version 2) and appearance-decision validation; read-only review projection. |
| `projectPaths.ts` | Existing-path resolution with case/identity cache and containment checks. |
| `publicError.ts` | Curated public error mapping and redaction. |
| `sourceCoverage.ts` | Coverage domains per format, adapter versions, completeness checks, direct-text coverage. |
| `sourceFormats.ts` | Supported and direct-text extensions, format detection, temporary Office file filter. |
| `sourceOperations.ts` | `activeOperations` contract: claim, assert, heartbeat, release, revision match. |
| `sourceState.ts` | Three-domain lifecycle: versions, revisions, approvals, maintenance and agent tasks. |
| `textLines.ts` | Canonical line splitting. |
| `visualSourceContract.ts` | DOCX/slide/cell mapping and inventory validation, notebook output limits. |
| `workspaceIdentity.ts` | Normalized real-path workspace comparison. |
| `writerEnvironment.ts` | LibreOffice Writer environment probe and validator. |
| `writerEnvironmentProbe.ts` | Generated Python probe source (from `scripts/generate-writer-probe.py`). |
| `xlsxInventory.ts` | XLSX inventory and extraction-map validation. |

### `src/ui/`

| File | Role |
| --- | --- |
| `accountPage.ts` | Nonce-protected Account page HTML. |
| `accountUsage.ts` | Usage table shell and text-only update script. |
| `capabilityMessages.ts` | Localized setup, effect, consent and confirmation text. |
| `capabilitySetup.ts` | Setup/settings form, confirmation and progress rendering. |
| `copilotDefault.ts` | Assistant-surface default for the `EditorLM` profile only. |
| `gettingStarted.ts` | Localized orientation page. |
| `interfaceLocale.ts` | Window-scoped locale state and listeners. |
| `microsoftWelcome.ts` | Suppresses/closes VS Code's built-in Welcome tabs. |
| `panel.ts` | Panel layout key, patch data and HTML: account, balance, direction, registration counts. |
| `signInForm.ts` | Inline e-mail form state, validation, retry and focus preservation. |
| `signOut.ts` | Serialized sign-out action and the missing-account message. |
| `welcome.ts` | Setup page gates and rendering. |

### `src/usage/`

| File | Role |
| --- | --- |
| `projectIdentity.ts` | Immutable project identity, location windows, legacy history migration. |
| `usageCollector.ts` | Worker-side incremental import of Codex, Claude and embedding records into the ledger. |
| `usageHistory.ts` | Budgeted history probing and fair prioritization. |
| `usageRecords.ts` | Provider record parsing, deduplication and summaries. |
| `usageService.ts` | Worker lifecycle, caching, background refresh and Account-page attachment. |
| `usageWorker.ts` | Worker-thread adapter. |

### `src/impairmentSchedule/` and `src/lawRag/`

| File | Role |
| --- | --- |
| `impairmentSchedule/sourceExtractor.ts` | Verifies the retained law source version/hash and extracts one anchored provision. |
| `lawRag/` | Empty directory retained in the tree; contains no source files. |

## Extension maintenance notes

- Add behaviour through a focused module and keep `src/extension.ts` as composition; it is the largest coupling point.
- Registry (schema 2), `capabilities.json`, the index schema (8), the usage ledger (`user_version 1`) and the registration inventory (schema 2) are versioned contracts: changes must be explicit and either migration-safe or explicitly rejected with a "new test project" message, as the registry and index do today.
- When a managed tool state format changes, update both the TypeScript contract (`src/shared/`) and the Python module (`resources/project-shell/tools/`); the Python pin `pythonVersion` in `managedToolService.ts` and the installer runtime pin must change together.
- Keep the tool allowlist in sync in three places: `src/mcp/server.ts`, `editorLmMcpTools` in `src/integrations/codexMcpConfig.ts` and the bridge dispatch in `src/integrations/editorLmBridge.ts`. Raise `managedContentMinimumVersions` only when the client's tool contract stops understanding an older body.
- Anything the MCP server needs must live in a folder copied by `installMcpRuntime` (`mcp`, `embedding`, `gateway`, `shared`, `core`, `tools`, `sources`); a new import from another folder breaks the retained runtime.
- Every registry writer must run under `withRegistryLock`, take the per-source review lock before it when relevant, and go through `saveSourceRegistry`; status reads must stay non-writing.
- Test multi-window, stale-session, interruption/recovery, watcher-batch and absence-window, identity-inquiry, path-collision, user-file collision and uninstall behaviour for cross-cutting changes.
- Do not treat conflict copies, `out/`, or packaged VSIX contents as editable source.


## Central agent-host registry

`src/core/agentHosts.ts` owns the extension's host identities, provider mappings, extension/panel commands, native skill/router paths and MCP result policy. It is data-only and included in the retained runtime. Callers preserve their own list-validation options; native installation, registration and cleanup remain in explicit, exhaustive host adapters. The Python service shares its host Literal and smoke-loop identities through `agent_hosts.py`. An omitted MCP host flag retains Codex compatibility; malformed, unknown or repeated host flags fail explicitly. Copilot is not registered by this change.

## GitHub Copilot integration

copilotMcpProvider.ts implements the native MCP definition provider, selection/consent/trust checks and lifecycle cleanup. Copilot is initially selected only for a new Windows setup; changing user/policy settings or copying credentials is not part of setup. Native acceptance remains outstanding.

[Implementation status and evidence](../Archive/Copilot/04_Copilot_Implementation_Verification_HE.md).

### Single setup review

A current account-bound draft targeted at the newly opened local project goes directly to the resolved confirmation after native Trust and usage consent. The choices page appears once before folder selection. The existing `installSetup` / `setSetupConfirmation` transaction handles review; the webview ready token starts preparation once, never acceptance. Back preserves choices, draft expiry after two hours returns to choices, and unavailable selections require review. The draft is cleared only after explicit approval. Saved unapproved operations resume their existing confirmation; approved or partial operations retain their normal recovery path. An untrusted project shows a short Manage Trust action once and resumes on the existing native Trust listener.

Windows activation requests use schema 2, binding a fresh nonce to the installed version and the shared extension-storage root plus the independently configured EditorLM profile id in an empty window. Other profiles and project windows leave the request untouched. State reports distinguish `activating` from `waiting_for_trust`; native `workspace.isTrusted` remains authoritative. The macOS schema-1 handshake and installer launch remain unchanged.

Selecting an existing EditorLM project from onboarding clears the new choices before opening it. An account/folder-bound one-time handoff notice preserves the existing settings and avoids a second setup form. Startup consumes that notice (or a matching saved draft) before the existing upgrade gate: a current project shows the preserved-settings notice; a project needing upgrade/recovery keeps only that existing route. Ordinary folder opening without a handoff and explicit Settings remain unchanged. No project-format adapters or upgrade behavior are added.


### Copilot on macOS — source support, publication pending (2026-10-04)

Copilot selection, native MCP provider registration/verification and the version-specific image-transport adapter now accept Windows and macOS. Trust, local single-folder scope, account/host consent, selected/enabled provider checks and definition-integrity checks remain required. The existing Mac initial selection stays unchanged; users explicitly select Copilot. Unsupported platforms remain blocked. No model or reasoning setting is written. The opt-in Mac capability builder includes Copilot for arm64 and x64 with minimum client 2.6.41; the already published Windows-only signed provider envelopes are unchanged. A new signed service release must be published before Mac setup can resolve this provider in production. Native Mac tool discovery, host approval, connection, removal/reload and Chat visibility are not yet certified. Installer packaging remains paused until the concurrent Word converter work finishes.

Validation: TypeScript compilation and 31 focused tests passed, including MCP/consent/definition checks on simulated win32 and darwin, JSONC ownership, explicit Mac selection, older-client rejection, and signed synthetic setup for all seven host combinations on arm64 and x64. These tests do not replace execution on a Mac.


### Cloud account connection visibility

Managed cloud editors monitor the existing account state on activation, account changes, window focus and once per minute. A signed-out account opens the EditorLM panel, displays a persistent red status-bar action and offers Reconnect in a notification, even when the panel was closed. A temporary service failure uses a warning and Retry connection instead of claiming that the account signed out. Repeated checks do not repeat a notice within the same outage. Reconnect rechecks state before using the existing account sign-in flow; recovery and disposal invalidate stale choices. Operator-owned workspace bindings preserve account ownership and explicit sign-out; no project files or agent choices participate in the check.

Cloud project management uses a flat native Explorer TreeView (src/ui/cloudProjectTree.ts), restricted to project folders. The native top-bar folder icon is before layout controls. The localized header actions stay visible, and the context menu includes New Project, Open, Rename and Delete. Actual source files remain in the normal workspace Explorer; Documents is never opened as a workspace. src/ui/cloudProjectManagement.ts retains validated creation and the active-project save/close handoff. Cloud-only pinned browser hooks are checked and reversible; desktop hosts do not show this tree.

Processing hover details follow the project interface locale. The pinned cloud native-hover renderer aligns EditorLM Hebrew processing text right-to-left and English text left-to-right, based on the localized status labels rather than the source filename. The reversible hook is infrastructure/azure/cloud-source-hover.cjs; ordinary hovers are unchanged. This request concerned source processing details, not project-tree alignment.

### HTML document viewing

Microsoft Live Preview (`ms-vscode.live-server`) owns HTML rendering and provides **Show Preview** in Explorer and the editor title. `src/integrations/htmlPreview.ts` supplies only a native readonly opening route, `editorlm.htmlPreview`: normal HTML opening invokes the existing preview with the requested URI, then retires its temporary routing input after the native resolve finishes. It closes only an empty group belonging to that routing input. It does not read or write document content, create a server, or implement a renderer. Missing or failed preview falls back explicitly to the native text editor. **Open With → Text Editor** remains available. The integrated browser is unavailable in the web host; Live Preview can use the native desktop browser where available.

New project settings select this route for `*.html` and `*.htm`. Only the former EditorLM-supplied `workbench.editor.browser` HTML defaults are replaced; explicit user choices remain preserved. Viewing does not modify originals, create Markdown copies, or complete recorded visual/HTML coverage obligations. The existing viewer serves files locally and retains document styles and links.

The extension pack and Windows/macOS installation source include Live Preview. All three current cloud workspaces and the controller's retained overlay/bootstrap include the default opening route. New cloud workspaces install the pinned, SHA-256-verified Microsoft 0.4.20 package through `infrastructure/azure/install-cloud-html-preview.sh` and the native code-server CLI, preserving an installed version and the existing profile. Clean-profile installation and replay were verified. Existing browser clients need a new tab or reload to load the updated extension; editor and agent services were not restarted. No new desktop installer release is implied.


### Cloud account disconnect visibility (implementation, 2026-10-08)

An operator-bound cloud editor observes account changes independently of panel visibility, rechecks on window focus and once per minute, and opens the existing EditorLM panel when signed out or temporarily unable to verify its account. A persistent status-bar action is red for confirmed sign-out and amber for an unavailable service; the notice offers the existing sign-in or retry route. Notices are deduplicated per connection episode and disappear on recovery. This does not diagnose generic local bridge failures as expired authentication. Cloud rollout to all four saved environments and the bootstrap bundle is verified. Existing clients activate the hook after reload; an actual live outage prompt was not induced for visual acceptance.

The cloud title bar shows the selected assistants' familiar native icons: Claude, ChatGPT/Codex and Copilot. Each action focuses its existing panel directly; tooltips identify the assistant in the interface language. Visibility follows the project's saved selection. The generic Agents picker remains available as a command, but is no longer the title-bar action.

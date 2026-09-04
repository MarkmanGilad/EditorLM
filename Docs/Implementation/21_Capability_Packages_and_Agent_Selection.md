# Capability Packages and Agent Selection

## Status

Implementation plan completed for review; product implementation has not started under this plan. This document replaces the assumption that every EditorLM installation and project receives the Israeli impairment-schedule assets, medical workflows, and Codex integration. The implementation entry checks below are concrete tasks, not claims that installed-host or macOS compatibility has already passed.

Revised after both 2026-09-04 reviews. The sections before “Second review — revised plan” are the current implementation contract. Both reviews are preserved as history; their recommendations are not automatically approved decisions. The target first package-capable release is 1.4.0, subject to reconciling the release number with other work before packaging. Completion includes Codex-only, Claude Code-only, and dual-host installations on Windows and supported macOS targets; internal work tracks do not defer Claude Code from that scope.

## Objective

Install a small, usable EditorLM core and let each customer select at least one supported agent host and any optional domain packages. The first optional package is **Israeli Disability and Medical Committees**. The same signed, server-backed mechanism must support selection during onboarding and later installation at the user's request or after a relevant suggestion from an agent.

The initial onboarding choices are:

1. Default conversation and artifact languages.
2. At least one agent host: **Codex**, **Claude Code in VS Code**, or both.
3. Optional capability packages, initially only **Israeli Disability and Medical Committees**.

Language is a default rather than a permanent machine-wide restriction: a new project may choose or override its conversation and artifact languages. Agent hosts and domain packages are installed per EditorLM profile/account and explicitly enabled in a project.

## Approved product decisions

- EditorLM core must operate without the medical package and must never copy its law assets, expose its lookup tool, or create its skill envelopes by default.
- At least one agent host is mandatory. The selection page requires one or both hosts before continuing to installation. Final setup completion requires at least one verified host and an explicit resolution of any other selected host's installation failure: retry it or deselect it while keeping a working host. These are separate gates, avoiding a requirement to finish installation before reaching the installation page.
- Codex and Claude Code are independent hosts. The user may install both, and no provider API key is collected or handled by EditorLM.
- Separate stubs for each selected agent are an explicit user decision, reaffirmed after review. A managed workflow installed for both hosts has one service skill identity and version, but two native host envelopes: one for Codex and one for Claude Code. The envelopes are separate owned files and may use host-specific activation syntax while loading the same authenticated managed body. Installing only one host creates only its stubs; adding the second host later creates its complete applicable stub set.
- The agent can describe an uninstalled relevant package and offer installation. It must obtain the user's explicit approval before calling the installation operation; standing consent for embeddings does not authorize package downloads or host-extension changes.
- The initialized project panel remains compact and does not turn into a workflow control center. The richer capability UI belongs to onboarding and a separate **Manage EditorLM Capabilities** view/command.
- EditorLM-managed paths remain hidden in VS Code Explorer. The initialized-panel "Show EditorLM files" switch is removed. Advanced users can inspect the project in Windows Explorer or Finder.

## Package model

### Core and initial packages

| ID | Default | Contents |
| --- | --- | --- |
| `editorlm.core` | Always installed | Source registration and processing, local retrieval, generic managed tools, generic workflow skills, project shell, and project initialization. |
| `provider.codex` | User-selected, one required provider | Codex extension installation/verification, Codex MCP registration, and Codex native skill-envelope renderer. |
| `provider.claude-code` | User-selected, one required provider | Claude Code extension installation/verification, Claude Code MCP registration, and Claude Code native skill-envelope renderer. |
| `medical.il-disability` | Optional | Medical-evidence classification and committee-argument skills; impairment-schedule lookup; signed law data; and local original-law assets only when the package is enabled for the project. |

`editorlm.core` has no medical skill, law-data, or provider-specific dependency. Each provider package depends on core. The medical package depends on core and can be installed once but enabled only for selected projects.

### Signed server catalog

The skill service gains one authenticated catalog with `category` values `provider`, `expertise`, and `ocr-language`. Only the expertise category initially contains `medical.il-disability`; provider entries cover both supported hosts, and language entries cover verified OCR data. The UI filters these categories into their respective setup steps. The following is a readable capability-payload example, not the wire-format signature envelope defined below:

```json
{
  "schemaVersion": 1,
  "id": "medical.il-disability",
  "version": "1.0.0",
  "defaultLocale": "en",
  "locales": {
    "en": {
      "title": "Israeli Disability and Medical Committees",
      "description": "Medical-evidence classification, committee arguments, and Israeli impairment-schedule navigation."
    },
    "he": {
      "title": "נכות וועדות רפואיות",
      "description": "מיון ראיות רפואיות, הכנת טיעונים לוועדות רפואיות וניווט בתקנות הנכות."
    }
  },
  "minimumClientVersion": "1.4.0",
  "dependencies": ["editorlm.core"],
  "components": {
    "managedSkills": [
      "editorlm-medical-evidence-classification",
      "editorlm-medical-committee-argument"
    ],
    "mcpTools": ["search_impairment_schedule"],
    "projectAssets": ["law/impairment-schedule"],
    "managedData": ["impairment-schedule-v1"]
  },
  "sha256": "...",
  "signature": "..."
}
```

All localized titles and descriptions belong to the signed record. The client selects the interface locale, then its base language, then `defaultLocale`; the default translation is mandatory. Display these fields as escaped plain text with the locale's text direction. Adding a future package or translation must not require a hard-coded client label. Provider selection remains a separate required setup section; the optional-expertise catalog initially contains only the medical package. Release records also declare supported OS/architecture targets and, for executable components, per-target asset hashes and runtime requirements; platform-independent skill stubs and law text may share assets.

The client accepts package IDs, not arbitrary URLs, paths, commands, skill text, or extension IDs. It verifies the returned manifest signature, package hashes, minimum client version, dependency graph, and per-file paths before writing an asset. Only a curated provider-package handler in the EditorLM client may install or configure a VS Code extension. Downloadable local tools and MCP components use versioned, explicitly supported handlers; adding a new component type requires a client update. Existing component types can be composed into new server packages without a new VSIX. Unsupported component types fail before any installation change. Package signing does not imply that today's VSIX or platform installers are already code-signed.

Detached signatures cover persistent cached manifests and their asset hashes, separately from per-session protected-skill delivery. Use Ed25519 with a release envelope `{schemaVersion, keyId, payloadBase64, sha256, signatureBase64}`. Sign the exact UTF-8 payload bytes once in the release pipeline; `sha256` covers those same bytes. The payload includes its `keyId`, package ID/version, category, compatibility/dependencies, localization, component types, and each asset's relative path, size, and SHA-256. Verify bytes before interpreting components; never reserialize on the client to reconstruct them. Embed trusted public keys in the client and keep signing keys in release-pipeline secrets. Ship the next public key before publishing releases signed with it, then retire the previous key after the supported-client overlap. Unknown/retired keys fail verification. Signatures prove integrity and provenance, not sandboxing of installed code.

Refresh release authorization before install, enable, update, or repair, and when calling protected domain skills or services such as medical lookup. Unavailable authorization returns `capability_authorization_unavailable` for that protected operation; a revoked release returns `capability_release_revoked`. Installed verified OCR-language data and core local processing require no per-job service call and remain usable offline. Known invalid/revoked assets are blocked when status is refreshed; unknown offline revocation cannot be instantaneous. Retain files for recovery and provenance. Already-read local content cannot be recalled. Offline first-time onboarding records resumable pending work for account/catalog access and missing downloads rather than declaring success.

The server stores account-level entitlements separately from the existing broad managed-skill entitlement. The data model includes `capability_catalog`, `capability_releases`, and `account_capability_entitlements`; a release can be published, revoked, superseded, or restricted without changing the VSIX. Access to a package's protected skills, managed data, and downloads checks both the base service entitlement and the package entitlement.

### Service and storage contracts

| Boundary | Initial contract |
| --- | --- |
| `GET /v1/capabilities/catalog` | Authenticated read with category/OS/architecture/locale filters, catalog version, eligible entries and signed release envelopes; no project paths/content. |
| `POST /v1/capabilities/resolve` | Package IDs and optional versions plus client/host/OS/architecture versions; return exact dependency closure, envelopes, authorized asset locations, total download size, and compatibility errors before writes. |
| `POST /v1/capabilities/authorize` | Verify exact package IDs/versions for protected operations using existing account authentication. The local bridge independently checks project activation. |
| Existing skill/lookup endpoints | Server-owned mapping from skill/tool to package; enforce entitlement and compatible release identity while preserving existing core requests. |
| Profile state | `capabilities/installed.json` schema 1 with versions, verified assets and owning profiles; `capabilities/transactions/<id>.json` with approved scope/recovery state. No credentials. |
| Project state | `.editorlm/state/capabilities.json` schema 1 for enabled releases, legacy choices, selected hosts and discovery-pending state; the existing envelope manifest migrates to schema 2. |
| Preferences | `.editorlm/PROJECT_SETTINGS.md` settings schema 2 adds locale identifiers and `ocr_languages`; layout version is independent. Explicitly map legacy English/Hebrew values and retain existing OCR defaults. Never replace unknown newer schemas with English defaults. |

Initial eligibility follows current active-account access without adding billing or a new paid tier. Eligibility does not enable a package. Provision/backfill records idempotently and reject inactive accounts. Retain old release metadata for rollback; do not rebuild the source registry, corpus or vector index during these migrations.

Resolve dependencies to immutable exact versions per approved transaction. Reject cycles, missing dependencies, unknown handlers, incompatible platforms and conflicting requirements. Validate download hosts including redirects, bound sizes, and verify streaming hashes. Reject absolute/traversing paths, links escaping storage, and duplicate/case-colliding extraction paths. Stage outside `sources/` and `work/`, verifying every component before promotion. New combinations of supported components remain publishable without a client update.

## Generic capability operation

Add one EditorLM MCP operation, named `editorlm_manage_capabilities`, with this closed request surface:

| Action | Purpose | Requires confirmation |
| --- | --- | --- |
| `status` | Installed hosts, packages, versions, and project activation state. | No |
| `catalog` | Available packages that the signed-in account may install. | No |
| `install` | Resolve, download, verify, and register selected catalog package IDs. | Yes |
| `enable_for_project` | Materialize package envelopes/assets for the active project. | Yes when it writes assets |
| `disable_for_project` | Stop future exposure without deleting user work. | Yes |
| `update` / `repair` | Apply a verified release of an installed package. | Yes |

`status` reports local installation/activation state and the timestamp of any cached authorization result without requiring a network call; it must not describe cached authorization as freshly verified. `catalog` contacts the authenticated EditorLM service and refreshes available-package entitlement information. Account setup discloses this read-only metadata access, so a relevant agent catalog request needs no additional installation confirmation. Send only account authentication and capability/client compatibility metadata, never project paths or document contents. A failed catalog request reports unavailability rather than an empty catalog. These rules do not authorize downloads or configuration changes.

The tool returns a structured result: requested IDs, versions, installed components, skipped/already-current components, restart requirements, and safe recovery instructions. It is idempotent and records an atomic transaction in profile state. A failed download or verification rolls back only the incomplete managed package version and leaves the prior working version active.

Implement the manager as a local service callable by the onboarding UI and the MCP bridge. Onboarding cannot depend on an already-installed agent, an MCP caller, or an initialized project. Requests distinguish profile installation from a validated project target. Installation may include activation for the selected project in the same transaction, with one confirmation covering both actions.

For agent-initiated mutations, the extension host presents a native confirmation showing the resolved packages, versions, target project/profile, downloads, and configuration changes. It records approval against that exact transaction; an agent-provided `confirmed: true` is never accepted as authority. Onboarding's explicit Install selection authorizes the same transaction without a second identical prompt. Changed scope requires renewed confirmation. `hasUsageConsent` alone never authorizes these mutations. Register the operation in the host adapters and the managed tool guide; MCP invocation approval and installation confirmation are distinct.

Serialize conflicting profile/project changes and persist a recoverable journal before writes. Promote a release only after checking its files, dependencies, host configuration, and envelopes. A restart-required result remains pending until the user reloads and readiness is checked. Do not restart a working agent session automatically.

Installation is asynchronous. Mutating actions and the language wrapper promptly return `operation_id` with state `awaiting_confirmation`, `downloading`, `verifying`, `applying`, `awaiting_host_reload`, `completed`, `cancelled`, or `failed`. Query progress via `status` with that ID; bind it to its originating profile/account and project where applicable. This avoids the existing 30-second bridge timeout during confirmation/downloads. Use a scoped idempotency key to resume after a lost response. After restart, retain approval only for the identical recorded transaction. Report external partial effects, such as a successfully installed provider extension followed by registration failure, rather than claiming all installer actions were rolled back.

`remove` is deferred from the first release unless its cleanup and recovery semantics are separately approved. Disabling a package never deletes sources, work products, user skills, or previous law copies. It only removes managed envelopes and tool exposure after a clear confirmation.

Disabled-but-installed packages retain their verified release in EditorLM profile storage under `capabilities/<id>/<version>/`; project law copies remain in the existing protected law directory. Status reports retained versions and disk usage. Failed staging directories are cleaned up after recovery; do not accumulate a new copy for an unchanged release. Removing or disabling the final working provider is rejected until another provider is ready.

### EditorLM uninstall

Uninstalling EditorLM itself is separate from disabling a package or provider, and is not blocked by the last-provider guard. Extend `src/integrations/uninstall.ts` into a standalone cleanup entry point that runs without an active extension bridge, capability service, network connection, or provider login. Its runtime and minimal dependencies must still be available when the uninstall hook runs on either OS.

Persist an ownership receipt for the host registrations and shared runtime references outside transient extension-version directories. On uninstall, remove only the EditorLM-owned registration/permission entries for Codex and Claude Code that belong to the removed installation. Preserve unrelated host configuration, provider extensions, credentials, and registrations still used by another EditorLM installation/profile. Serialize configuration edits with other setup processes; if ownership cannot be established or a file is locked, leave it intact and record an actionable cleanup failure locally. Support idempotent reruns and test the actual VS Code uninstall lifecycle.

Preserve downloaded verified package caches, private runtimes, and project-local law copies on normal uninstall, with their ownership receipts for later repair/reinstall. Do not traverse historical project folders to remove stubs, routers, sources, or documents. Reinstallation can reuse retained assets only after hash/authorization checks and can refresh owned project stubs when that project is opened. Status/setup must disclose retained data; full data purge remains outside this release. Successful uninstall means owned host registrations have been removed or explicitly reported as shared/failed cleanup, not that all data on disk has been erased.

## Host adapters and duplicate envelopes

Create a host-adapter interface responsible for installation checks, MCP registration, native-skill locations, envelope rendering, router documents, and reload/readiness checks. The project capability resolver calls every selected adapter for every enabled managed skill.

For a project that enables the medical package and has both hosts installed, it creates:

```text
<project>/.agents/skills/editorlm-medical-evidence-classification/SKILL.md
<project>/.agents/skills/editorlm-medical-committee-argument/SKILL.md
<project>/.claude/skills/editorlm-medical-evidence-classification/SKILL.md
<project>/.claude/skills/editorlm-medical-committee-argument/SKILL.md
```

The Codex envelopes preserve the existing meaningful native `editorlm-*` stubs. Claude Code receives equivalent native stubs through its adapter. Each envelope identifies the same managed skill name and asks the host to load the full authenticated body from EditorLM; it never duplicates protected body text locally. Envelope ownership and hashes are tracked per host and per package so that updates do not overwrite user-owned skills.

The official documentation checked during this review documents `.agents/skills` for Codex and `.claude/skills` for Claude Code; it does not establish a common automatically discovered project directory. Use those two native locations with separate stubs, as accepted by the user. Sources: [Codex skill locations](https://learn.chatgpt.com/docs/build-skills#where-codex-loads-local-skills) and [Claude Code skill locations](https://code.claude.com/docs/en/skills#where-skills-live), checked 2026-09-04. The original review's assertion of automatic cross-discovery is not a basis for implementation. An isolated test must still verify exactly-once skill discovery, MCP registration, permissions, and activation for the supported installed host versions on each OS. This documentation check does not substitute for that runtime test.

Migrate `.editorlm/state/managed-skill-stubs.json` from schemaVersion 1 to 2 with `host`, `packageId`, release version, path, name, and hash for each owned envelope. Adopt only paths with verified previous ownership/hashes. Existing Codex medical envelopes map to `medical.il-disability`; known generic envelopes map to `editorlm.core`. Unknown or modified files are preserved and reported as collisions, not adopted as core. Migration must be repeatable after interruption and must not turn adoption into package activation.

Generate `AGENTS.md` for Codex and `CLAUDE.md` for Claude from the same concise host-neutral routing source, pointing to `.editorlm/PROJECT_MAP.md`. Track router ownership and hashes independently of skill envelopes. Preserve user-authored router text and archive only verified managed replacements; collisions require resolution before overwriting. Add managed Claude paths to Explorer exclusions and read-only protection without hiding unrelated user content.

Claude Code uses user-scoped stdio MCP registration in the documented `~/.claude.json`. Use `claude mcp add --transport stdio --scope user editorlm -- <absolute-node> <absolute-server> --host claude-code --bridge-registry <absolute-registry>` as an argument array after inspecting existing ownership. Never replace a user-owned `editorlm` registration. Sources: [Claude MCP registration](https://code.claude.com/docs/en/mcp#user-scope) and [stdio project identity](https://code.claude.com/docs/en/mcp#option-3-add-a-local-stdio-server), checked 2026-09-04.

The VS Code extension does not put `claude` on PATH. Include the supported standalone Claude CLI as a disclosed provider dependency if absent, within the same installation confirmation; resolve its executable for registration rather than invoking undocumented extension internals. The user's working interface stays in VS Code. Test that extension/CLI pair at the adapter milestone. [Claude VS Code documentation](https://code.claude.com/docs/en/vs-code#run-cli-in-vs-code) documents the distinction. Claude owns native login/trust. Use its native per-tool consent initially, without translating Codex TOML approval settings; EditorLM's transaction confirmation still governs package mutations.

The present static `extensionDependencies` entry for Codex must be removed; the Office viewer and Print dependencies remain. Provider adapters replace automatic Codex installation, sidebar opening, and reload handling throughout `src/extension.ts`, both platform installers, and integration code. Keep `editorlm.enableCodexTools` and `editorlm.disableCodexTools` as compatibility aliases scoped to Codex, routed through the new manager and its last-provider guard. New UI uses host-neutral labels. Core welcome text, consent text, work-log templates, and managed workflow/tool guidance must support either host; host-specific authentication instructions appear only for the selected host.

Show the Codex aliases in the command palette only when Codex is installed in the active EditorLM profile. Keep their command identifiers registered for compatibility; a direct invocation when Codex is absent returns a clear provider-not-installed result and a route to capability management, without silently installing it. Include runtime error messages such as “Update Codex or install Node.js” in the host-neutral wording sweep.

A provider is considered installed/configured only after its extension and MCP integration are checked; ready-for-work additionally checks native account/trust requirements and skill discovery. Verify project envelopes when creating/opening the project, with an isolated probe where onboarding precedes a project. Do not label a successful extension download as successful authenticated agent use.

Core must supply and verify a Node runtime with `node:sqlite` independently of Codex. `src/integrations/nodeRuntime.ts` currently probes Codex runtime directories and then system `node`; neither can be assumed on a fresh Claude-only machine. Add a pinned EditorLM-owned runtime to Windows/macOS bootstrap and repair paths, with checksum/version validation and private invocation. Test runtime creation and MCP startup on a machine without Codex or system Node.

Keep the external tool name `search_impairment_schedule`; do not rename it or its existing host permissions. Maintain a profile-wide permission superset for installed supported tools so enabling one project does not rewrite another project's global Codex configuration. For fresh installations, optional medical permission entries are added only with the medical package. During legacy adoption, retain an existing verified EditorLM medical permission entry pending the migration choice; retaining it does not authorize project use. Compute the expected registration from the same installed/legacy-retained set for both writing and `hasCompleteEditorLmMcpRegistration` verification. Installing the medical package later changes that set and rewrites the owned section, returning `restartRequired`; per-project enablement alone does not rewrite it. Shared host registrations must preserve the union needed by other owning profiles. After no profile needs or retains the entry, retire only that owned entry with the normal reload notice.

The MCP process binds its advertised list to one validated project session and checks capability state again for every call. Cross-project `workspace_root` calls fail with `workspace_mismatch`. Register `--host codex` or `--host claude-code` explicitly. Codex resolves the initialized project from its launch working directory; Claude reads `CLAUDE_PROJECT_DIR` inside the spawned server and resolves the initialized project there. Validate against the matching active bridge before advertising optional tools. Missing/ambiguous identity exposes no project-specific tools and returns an actionable diagnostic. Verify both mechanisms in real VS Code sessions with two simultaneous windows; never fall back to the most recently active bridge.

Route only through unexpired schema-v2-or-later bridge descriptors with a matching validated workspace, including when `--bridge-registry` points directly to one descriptor file. Ignore unbound schema-v1 descriptors rather than trying them ahead of a valid matching connection. If no compatible descriptor exists, return an actionable extension-reload requirement. An unrelated or malformed descriptor must not prevent finding a valid matching bridge. Use one consistent platform-aware path comparison on the client and extension sides.

The first release supports one project folder per VS Code window; multiple independent windows are supported and tested. A multi-root workspace must return `multi_root_workspace_unsupported` for project operations and explain that each project should be opened in its own window, rather than silently selecting `workspaceFolders[0]`. Account and profile setup without a project remains available. Descriptor creation, project initialization, and bridge dispatch must use the same rule.

For the initial release, retain `listChanged: false` and return `restartRequired` after changes to visible tools or stubs. Inform the user to restart/reload the affected host session. Disablement takes effect immediately at the bridge even while a stale tool remains visible; after restart it disappears from the list. Enablement is not reported as agent-ready until refreshed discovery succeeds. Live list-change notifications can be added later after verifying both hosts support them.

## Project state and assets

Add a managed project capability record under `.editorlm/state/`, for example:

```json
{
  "schemaVersion": 1,
  "enabled": {
    "medical.il-disability": {
      "version": "1.0.0",
      "enabledAt": "2026-09-04T00:00:00Z"
    }
  }
}
```

The profile records installed package releases separately from this project record. Initialization writes only core assets and the envelopes for ready hosts. It uses the project record to materialize optional package assets. `refreshManagedProjectAssets`, `restoreEditorLmWorkflowDefaults`, and migration helpers must use the resolver rather than enumerate every directory under `resources/project-shell/skills/stubs`.

Generate a compact, owned capabilities section in `.editorlm/PROJECT_MAP.md` showing configured hosts, enabled package IDs/versions, and pending migration/reload states. Regenerate it from the canonical state after successful changes and during map refresh; do not maintain a second editable configuration source. It is local navigation context, not proof of current service entitlement. The agent can read it when resuming work, while execution still uses the capability manager's authoritative checks. Preserve user settings and unrelated map content according to existing ownership rules.

Remove all unconditional law provisioning from `initializeProject`, `restoreEditorLmWorkflowDefaults`, and `upgradeProjectSubjectStartGuidance`, and remove the law directory from `defaultProjectFolders`. Exclude `resources/Law` and medical envelopes from the core VSIX and both installer payloads; package inspection must verify their absence. Replace direct top-level resource copying with the capability resolver. Retain the existing project path `.editorlm/law/impairment-schedule/DisabilityStatue.html` for compatibility, but make its creation and ownership package-controlled. Centralize that locator instead of hard-coding it in the MCP handler.

The downloaded package installs the original law text plus its version/provenance record locally. Structured navigation JSON and lookup stay server-side; do not introduce offline local navigation or protected-skill-body caching. `view: source` or `both` returns `capability_assets_missing` if required local text is absent, and `capability_assets_invalid` if it fails verification. Suggest the explicit repair operation; never silently fetch law assets during a lookup. Core work continues when an optional package download fails.

Existing projects are migrated conservatively. The previous initializer copied medical assets to every project, so their presence is not evidence of medical use or user selection. Preserve existing files and record an unconfirmed `legacy-present` state, separately from `enabled`. Ask once in the migration/setup UI whether to activate the medical package for that project; do not scan user document contents to infer the answer. Until resolved, core work remains available and a medical request reports `capability_selection_required` with the activation route. Acceptance installs/adopts a verified compatible release under the same confirmation. Declining retires only verified managed medical envelopes, leaves original/user files intact, and disables medical tools. New projects start with core only unless the user selects the package.

This is an explicit transition for existing beta users: pending their choice, medical operations pause even though their old configuration permission may remain. On the first upgraded project opening, show a one-time migration notice with “Activate for this project” and “Continue without medical features”; closing the notice leaves it pending and the management command remains available. State that original files are retained and explain the activation/reload route before reporting upgrade setup as settled. Generic work is not blocked. Do not describe the migration as uninterrupted medical compatibility or assume that retaining a config entry restores tool access.

## Onboarding and panel design

### Language selection and OCR dependencies

Language support must include OCR readiness, not just translated labels or agent instructions. The current `resources/project-shell/tools/ocr-source.py` hard-codes `LANGUAGES = "eng+heb"` and verifies `eng`, `heb`, and `osd` data. Adding a language to a dropdown without updating installation, validation, and execution therefore does not add OCR support.

Distinguish interface language, conversation language, artifact language, and source/OCR languages. Offer one or more source languages in the language setup step; prefill a visible suggestion from the user's language choice and let the user adjust it before the existing Install confirmation. A French interface/output choice alone is not evidence that English source documents require French OCR. Once French is selected as a source language, include its OCR data in the same approved installation transaction and require its readiness before claiming French source processing is configured.

Publish OCR-language packages through the same signed server package mechanism, grouped under language support rather than the professional-expertise list. The latter still initially contains only the medical package. A record such as `ocr.language.fr` maps locale `fr` to Tesseract language `fra`, pins the compatible trained-data release/hash, declares the OCR engine dependency, and supplies localized labels. French uses `fra.traineddata`; Hebrew uses `heb` and English uses `eng`. These codes are documented in [Tesseract language data](https://tesseract-ocr.github.io/tessdoc/Data-Files-in-different-versions.html), checked 2026-09-04. Publish a language as available for OCR only after its data and representative extraction tests pass; French is the reference case for adding a new language, not a claim that its UI translation or package is already shipped.

Use the package resolver in both Windows and macOS OCR installation/repair paths, replacing fixed language lists in installer validation and `installer/ocr-runtime-manifest.json`. Install the selected data into the private runtime's `tessdata` directory and verify hashes and engine recognition. Preserve already-installed English/Hebrew data during upgrade. Keep `osd` as a separate orientation/script-detection dependency; it does not replace language recognition data. Do not download every language or silently remove data needed by another project.

Store project source/OCR-language defaults in canonical project settings and expose them in the readable settings summary. Pass the resolved, validated language list through the MCP request schema, bridge, managed tool service, and OCR script instead of the global `eng+heb` constant. A source-specific override can select French alone or the applicable mixed-language set for a document; only catalog-supported installed language codes are accepted. Record the actual selected languages, data versions/hashes, and engine version in OCR provenance and runtime signatures. Adding another language globally must not invalidate unrelated completed OCR, summaries, or embeddings. Reprocessing an affected source remains scoped to the user's request and existing processing rules.

If required data is absent or corrupt, return `ocr_language_missing` or `ocr_language_invalid` before running OCR, and offer installation/repair via the capability manager. Do not silently fall back to English/Hebrew, download during OCR, or mark the failed extraction complete. Later additions use the same install-and-configure transaction as onboarding. Preserve the existing requirement to visually review every OCR-queued page regardless of its language.

### Agent tool for adding an OCR language during work

Expose `editorlm_add_ocr_language` as a core MCP tool for both Codex and Claude Code. It is a small task-specific entry point into `editorlm_manage_capabilities`, using the same resolver, confirmation, downloads, verification, journal, and recovery logic. There is no second package installer. Its request contains a catalog language code such as `fr` and the existing validated `workspace_root` when needed; it accepts neither download URLs nor an agent-supplied approval flag. Resolve the code to the signed OCR-language package rather than guessing a filename or URL.

For example, in a Hebrew project with an approved French scanned source, the agent checks OCR readiness and offers: “This source needs French OCR data. May I download and install the French language package?” The tool presents the existing native transaction confirmation, including language, download size, and any missing engine dependency. The user's approval of that transaction is the download approval; do not add another identical confirmation in the installer. Cancelling returns `cancelled` without starting the download. If the verified package is already present, return `already_installed` without a download or installation prompt.

On success, return `installed` plus the verified OCR engine language code and data version. The agent can then resume the previously approved source-processing scope with that source's French language override. Installation alone does not authorize reading or processing an unrelated source. Preserve Hebrew as the conversation/artifact language and preserve existing project OCR defaults; adding French makes it available, without automatically running French OCR on every subsequent source. Changing project defaults requires a separate user request, not an implicit side effect of adding a language.

For a nontrivial download, `installed` is the terminal operation result returned by `status`; the initial language-tool response supplies the operation ID. Expose verified installed OCR languages in local capability status so an agent can check before proposing a download. Capture the chosen language set when an OCR job starts; later default changes cannot change a running job. Its cache signature includes only that job's language data and engine version, not every language installed on the machine. Vision-only jobs do not require Tesseract language data.

A request merely to write or translate an output into French does not require French OCR. Offer the download when recognition of a French scanned/image source actually requires it. Failed verification returns the existing defined language/package error and leaves current languages usable. Add this tool to both host adapters, registration expectations, the managed tool guide, and source-processing skill guidance. Language-data addition alone should be usable by the next OCR job without an agent restart, since the tool is already part of core; return a restart requirement only if another changed runtime/host component actually requires it.

The installer continues to bootstrap VS Code, the EditorLM VSIX, and core local runtime only. After account sign-in, the EditorLM panel shows an onboarding wizard supplied by the authenticated dynamic catalog:

1. **Welcome and account** — service consent and account state.
2. **Language defaults** — interface, conversation, and artifact language preferences plus visible source/OCR-language defaults and required language-data downloads.
3. **Choose your agent** — selectable Codex and Claude Code cards, with clear “at least one required” validation and an allowed dual selection.
4. **Add expertise** — dynamic package cards. Initially, one opt-in card: “Israeli Disability and Medical Committees,” with a concise description of its skills, law data, and lookup capability.
5. **Install and verify** — a progress view showing each selected provider/package, clear failure/retry states, and a final summary before project creation.

The panel should use a deliberate visual hierarchy rather than a plain status form: product header, numbered progress rail, card-based selections with selected states, provider readiness badges, a concise privacy/download notice before installation, and a single clear primary action. It must remain accessible with keyboard navigation, high-contrast VS Code themes, responsive narrow-sidebar layout, and no external webview resources.

Localize the setup labels and initial package title, including Hebrew RTL presentation and the title “נכות וועדות רפואיות”. Keep provider names recognizable. Separate interface/conversation/artifact preferences from installed OCR-language requirements: choosing an interface language must not silently remove another language's processing support. Existing usage acknowledgements and the explicit selected-package Install action have distinct purposes; show one concise transaction summary rather than repeated confirmations for each component. Catalog failure offers retry and preserves selections; it must not be presented as an empty valid catalog.

Once a project is initialized, remove the file-visibility controls and retain only account status, source registration counts, and **Ask the agent how to continue**. Capability changes remain available through a separate command or dedicated management view, not as workflow prompts in the initialized panel.

Migrate an existing `show-editorlm` project back to clean view by restoring only EditorLM-owned exclusion keys in `.vscode/settings.json`, retaining other settings. Remove reveal actions and UI state, but retain the exclusion/read-only helpers used by initialization. Replace toggle tests with clean-view and settings-preservation tests. This is Explorer filtering, not OS-level hiding or an access restriction on tools.

## Implementation order

The following work packages make the sequence executable. All are required for completion; the first package is a bounded compatibility check, not an open-ended design exercise. Work exclusively in dedicated test projects for installed-agent checks.

| Work package | Files/modules in scope | Completion evidence |
| --- | --- | --- |
| P0 — Baseline and host probe | Existing account deployment evidence; disposable VS Code project; host version/launch probes | New-account entitlement check; actual Codex/Claude project identity, skill activation, native consent, and extension/CLI findings recorded. External deployment remains a separately authorized release action. |
| P1 — Catalog contracts | New `src/capabilities/contracts.ts`; service catalog/release store; Supabase capability migration; release-signing script | Shared schema fixtures; signed locale/assets verification; new/existing-account access and core health independent of medical data. |
| P2 — Local manager | New `src/capabilities/manager.ts`, state/transaction/download helpers; gateway client; existing bridge/MCP | UI and MCP call the same manager; async confirmation, idempotency, interruption, rollback and both new tool schemas pass. |
| P3 — Provider adapters | New `src/integrations/agentHosts/`; existing Codex registration/sidebar/uninstall; runtime finder and both installers | Codex extraction; Claude CLI/extension registration; standalone uninstall; single/dual-host setup and ownership checks. |
| P4 — Project and medical split | Initializer/assets/settings/map; optional package build; MCP optional handler dispatch; skill store/workflow/tool guide; `.vscodeignore`/package verification | Core-only VSIX has no medical stubs/law/mandatory medical module import; enabled package restores the complete medical path; migrations preserve user files. |
| P5 — OCR languages | OCR script, runtime manifest, Windows/macOS installers, managed tool service, source-processing guidance and settings parser | End-to-end locale-to-engine-language propagation; French and mixed fixtures; offline verified-data use; source/job-scoped reuse and visual-review rules. |
| P6 — Setup UI | `src/ui/panel.ts`, welcome, `src/extension.ts`, package contributions, file visibility | Keyboard/RTL/theme review; required-provider states; dynamic cards/progress; clean-view migration and separate management command. |
| P7 — Release integration | Existing test suites, installers/build verification, overview/ledger and release evidence | Full host/platform matrix or explicitly blocked release gates; old/new-client service compatibility; controlled rollout and rollback rehearsal. |

Use normal unit/integration tests for P1–P6; do not require installed host sign-in for every unit test. P0/P3/P7 carry the real-host tests. Baseline relevant test results before changes and distinguish existing failures from new failures. Each work package records its exact result in the implementation log and [completion register](00_Overview.md); product code is not changed merely to make tests match an incomplete feature.

### Integration details that must land with the split

- Build medical client functionality into a signed optional package module, including local law extraction and its declared schemas. Load it only after package integrity/project activation checks through a fixed versioned Node handler interface, reusing the existing MCP server and bridge. Remove static imports such as `extractLawProvision` from the core server. Generic module loading must not accept executable text, arbitrary commands, or a path supplied by the agent. Unknown handler versions require a client update.
- `get_skill` enforces project capability membership in the bridge even if the caller guesses an optional skill name. Server entitlement is an additional check. `get_project_workflow` and `get_project_tool_guide` receive validated host/platform/capability metadata, and return complete appropriate bodies that do not route core-only users into medical workflows. Keep original project files, source text and patient information out of these requests.
- Base installation preserves existing general document tools and English/Hebrew OCR support; adding French uses the server language package. Implement native macOS OCR provisioning where still missing, rather than relying on the Windows-only engine entry in today's manifest. Settings, OCR arguments, installer verification, hashes, runtime guards and source-processing summaries must all agree on the selected languages.
- Derive client version from one build input for `package.json`, MCP server, service headers, and compatibility checks; remove independent hard-coded copies when this track changes version. Optional package releases have their own immutable versions.
- Keep the source registry, semantic-query behavior, embedding consent/pricing/model, evidence-packet semantics, and generic document finalization outside this refactor except for narrow host-neutral routing/configuration changes. Verify their existing regressions still pass.
- Fresh setup state is `bootstrap_ready → account_ready → selections_confirmed → installing → configured → project_ready`. Bootstrap cannot wait for an agent before the selection screen exists. Native agent login/trust remains visible when needed; unavailable authentication status is shown as unknown/pending rather than silently claiming readiness. Project-independent setup uses the local manager, not a workspace-bound MCP call.

0. Verify the current deployed service and new-account entitlement behavior; the repository ledger records unresolved deployment/provisioning work and is not proof of live state. Resolve and test the `on_auth_user_created`/`skill_entitlements` provisioning and backfill path before adding capability entitlements. Coordinate with the existing account/billing track. Check that missing optional schedule data cannot make the core service health check fail. In an isolated test project, establish Claude discovery/configuration evidence and project-bound MCP startup for both hosts before fixing adapter contracts.
1. Define capability types, profile/project state schemas, signature verification, and catalog/entitlement database migrations. Specify default/free package entitlement provisioning without granting optional activation automatically; test both existing and newly registered accounts.
2. Implement authenticated catalog and release-resolution endpoints, then unit-test authorization, invalid manifests, revoked releases, version compatibility, and path/hash verification.
3. Build the generic capability manager client and MCP operation with transaction journal, idempotency, rollback, read-only catalog/status behavior, and signed localization tests. Implement the independent uninstall helper and ownership receipts alongside registration lifecycle code.
4. Extract the current Codex integration into `provider.codex`; remove its static dependency; implement readiness verification and migration for existing Codex users.
5. Implement `provider.claude-code` as a separate VS Code/MCP/skill-envelope adapter, including installation and discovery verification.
6. Refactor project initialization, asset refresh, envelope ownership, readable capability summaries, MCP tool exposure, and bridge authorization to use active capabilities. Include schema-v1 bridge rejection, direct-descriptor routing, multi-root detection, and shared-registration ownership tests.
7. Package the present medical skills, schedule lookup, and law assets as `medical.il-disability`; delete their unconditional initialization path only after migration coverage exists. Split `managedSkillNames`, word budgets, envelope fixtures, and tool expectations in `test/projectWorkflow.test.ts`, `test/serverSkillAssets.test.ts`, and `test/mcpStage8.test.ts` into core and optional-package cases. Preserve medical service/skill assertions under package-enabled tests; add core-only absence checks rather than deleting medical coverage.
   Add the OCR-language component handler, `editorlm_add_ocr_language` wrapper and signed catalog mappings, refactor both installer language checks and the OCR execution/provenance path, and validate the new-language workflow with French fixtures before advertising additional source-language support.
8. Replace the pre-initialization panel with the onboarding wizard and add the separate capability-management command. Remove the hidden-file visibility selector, action handlers, state, and the Stage 1A behavior/tests.
9. Run migration and clean-install evaluations on Windows and macOS, then increment the VSIX version and package only the latest release artifact. Maintain separate internal tracks for server/catalog, the shared client manager, provider adapters, medical extraction/migration, and UI. The complete release gate covers all tracks and all three host selections; a Codex-only intermediate build is not completion of this plan.

## Acceptance tests

| Scenario | Required result |
| --- | --- |
| New core-only setup | Cannot finish until one agent is ready; creates no medical envelope, law asset, or schedule tool. |
| Codex only | Codex extension/MCP/stubs work; generic EditorLM workflows are available. |
| Claude Code only | Claude Code integration/stubs work; Codex is neither installed nor required. |
| Both hosts | Both receive their own core and enabled-package envelopes; each loads the same service-skill version. |
| Add medical package during onboarding | Only after explicit selection and confirmation are its assets, skill envelopes, and lookup tool enabled. |
| Add medical package later | Agent can list and recommend it; installation succeeds only after explicit confirmation and is available to the active project after enablement. |
| Disabled medical package | Bridge immediately rejects lookup; a stale visible tool is explained until restart, after which the list and discovered skills omit it. |
| Existing project update | Automatically copied medical files are preserved as `legacy-present`; one explicit migration choice determines activation without reading user documents. |
| Failed provider/package install | Onboarding reports the failure and cannot claim readiness; previously working packages remain intact. |
| Hidden files | The EditorLM panel offers no reveal switch; normal project functionality remains unaffected. |
| Fresh Claude-only machine | No Codex or system Node is needed; private Node, MCP startup, native trust/sign-in, router, and skill discovery are verified. |
| Mid-session activation | Result requests host reload and remains pending until tool/stub rediscovery succeeds. |
| Two simultaneous projects | A medical project and a core-only project have separate advertised tools and bridge checks; cross-project `workspace_root` calls fail. |
| Legacy envelope manifest | v1 upgrades to v2 with correct host/package attribution; modified or unowned stubs are preserved; repeated migration is harmless. |
| Router collision | Existing user `AGENTS.md` or `CLAUDE.md` is not overwritten; both hosts discover each managed workflow exactly once after resolution. |
| Missing/corrupt law text | `source` and `both` return defined asset errors and a repair route; no lookup-triggered download or uncaught extraction failure. |
| Revocation/offline service | Revoked releases fail authorization; unavailable authorization produces a defined optional-operation error; retained files and core local work survive. |
| Old reveal mode | Migration restores managed clean-view keys while preserving unrelated VS Code settings. |
| Confirmation boundary | Agent-supplied approval flags fail; onboarding grants only the selected transaction; install plus project activation does not prompt twice. |
| Interrupted/concurrent changes | Recovery preserves the prior release and user files, avoids duplicate writes, and rejects conflicting transactions. |
| Provider failure or removal | Zero-agent completion is impossible; a failed second selection requires retry or explicit deselection; the last working provider cannot be removed. |
| New account | Base and package entitlement provisioning succeeds for a newly registered eligible account, without silently enabling the medical package. |
| Core package inspection | No law payload, medical stubs, or unconditional medical runtime module dependency remains in the core VSIX/installer; generic evidence-packet/finalization skills still work. |
| Setup UI | English and Hebrew/RTL, keyboard-only interaction, narrow panels, high-contrast themes, error/retry, and both-provider selection are visually checked. |
| Uninstall with extension inactive | Standalone cleanup removes both owned host registrations without the manager/bridge/server; preserves provider apps, credentials, user files, package caches, and registrations still owned elsewhere. |
| Uninstall failure/reinstall | Locked or modified configuration produces an actionable cleanup record; reruns are harmless; reinstall revalidates retained assets and ownership. |
| Beta medical migration | Existing permission entry can remain pending, but calls explain the pause and activation route; accept/decline/dismiss behave as documented and do not alter other projects. |
| Dynamic translations | Both signed locales render correctly; missing requested locale falls back to the signed default; tampered labels fail verification; a new package label needs no client edit. |
| Existing test coverage | Core-only fixtures exclude medical assets; package-enabled fixtures retain medical behavior, word-budget, service, and lookup coverage. |
| Old bridge descriptors | A newer stale v1 descriptor cannot intercept a valid project call; direct-descriptor paths receive the same workspace/version checks as directory registries. |
| Multi-root window | Project operations explain the unsupported configuration and do not bind to the first folder; separate single-project windows work. |
| Agent capability summary | The project map reflects local canonical state after refresh; stale summaries cannot grant access or falsely claim fresh authorization. |
| Catalog/status and aliases | Status works locally with freshness labels; catalog uses only disclosed service metadata; absent-Codex palette entries are hidden and direct calls do not install anything. |
| Added source language | French source selection resolves verified `fra` data and executes French OCR; installing the data without passing the language to the engine fails the test. |
| Different output/source languages | French interface/output with English sources preserves English OCR; mixed French/English sources use the selected installed language set. |
| OCR data failures and repair | Missing/corrupt language data produces a defined error before OCR, without fallback or download; approved repair restores readiness on both OSes. |
| OCR migration/provenance | Existing English/Hebrew jobs remain valid; adding French does not invalidate unrelated work; processed sources record their actual language/data versions and retain visual-review requirements. |
| Agent adds French during Hebrew work | Both agents can offer the core language tool, obtain one transaction approval, install French, and resume an already-approved French scan using its language override without changing Hebrew project defaults. |
| Language-tool cancellation/idempotency | Cancellation starts no download; an already-verified language is a no-op; failure preserves current language data; adding data alone needs no host restart. |
| French output only | Writing/translating into French from readable or Hebrew sources does not trigger an unnecessary French OCR download. |
| Async install and lost response | An approval lasting over 30 seconds or a long download does not time out the operation; status resumes the same ID after disconnect; unchanged retries do not reinstall. |
| Offline installed OCR | Verified French data works without catalog/authorization requests; unknown online status is not represented as fresh; vision-only work has no unnecessary language dependency. |
| Hidden optional skill | Guessing a medical `get_skill` name in a core-only project is rejected; workflow/tool-guide bodies omit uninstalled optional instructions. |
| Existing source work | No package/settings migration rebuilds corpus or vectors; a new language leaves unrelated completed OCR and embeddings untouched. |
| Claude configuration dependency | A fresh machine without a `claude` command receives the disclosed CLI dependency; registration and the VS Code panel both work with the same selected provider. |

## Windows and macOS release matrix

The following matrix is a release requirement, not a claim of tested compatibility. Before selecting executable assets, record the supported minimum OS versions and architectures for the chosen versions of VS Code, both agent extensions, and all private runtimes. Windows x64 and macOS Apple Silicon are required targets. Evaluate Intel macOS separately; if any selected dependency does not support it, explicitly label that target unsupported before release rather than distributing an unverified package or silently relying on emulation.

| Target | Required host/package combinations | Required installed evaluation |
| --- | --- | --- |
| Supported Windows x64 | Codex only, Claude Code only, both; medical package off/on for each | Clean install and existing-profile upgrade, native runtime/MCP startup, migration, repair, uninstall, and reinstall. |
| Supported macOS Apple Silicon | The same six combinations | Native arm64 or verified compatible runtime assets, clean machine without system Node/Codex, Finder-launched installer, trust/sign-in, MCP, and both stub trees. |
| Intel macOS, if declared supported | The same six combinations | Native x64 assets and the same clean-install/upgrade and recovery gates; Apple Silicon results do not establish Intel support. |

On every declared target verify executable permissions, private runtime discovery outside a developer shell, paths with spaces/Hebrew, profile storage ownership, separate project windows, catalog failure, interrupted downloads, last-provider protection, and English/Hebrew setup layout. On macOS additionally verify application launch from Finder, shell quoting, Unix-socket paths/permissions, Gatekeeper behavior, and signing/notarization status as actually distributed; never bypass OS protections to pass a test. Keep package-manifest signatures distinct from platform installer signing. Preserve the existing Python/OCR/Pandoc/renderer installation and functionality gates while adding provider-independent Node.

Record OS version, architecture, provider/client versions, package hashes, executed cases, and failures in release evidence. A Windows syntax check or ZIP inspection cannot replace a real Mac run. Any unavailable Mac evaluation remains an explicit release gate; it does not count as a passed test. Update both installer documents with the supported matrix and actual results.

## Documentation and release updates

The [completion register](00_Overview.md) tracks this as planned work. When implementation changes the panel or setup flow, supersede Stage 1A's visibility-toggle specification and update the Windows and macOS installer documents. Update the architecture, project lifecycle, managed-skill, server deployment, and account/entitlement documentation as each contract lands. Every local VSIX build increments `package.json`; retain only the newest VSIX in `release/`.

Refresh the [completion register](00_Overview.md) and [Release Readiness](../Operations/Release_Readiness.md) in that documentation pass, preserving actual unfinished verification status. Refresh host-neutral core skill guidance and the server tool guide together with the client; generic evidence-review references must not require or load the optional medical workflow. This document update alone does not claim implementation, deployment, provider compatibility, or approval of the original review's proposed scope reductions.

Roll out additive schema/endpoints and backward-compatible core skill behavior before distributing the new client. Publish and verify signed language/medical releases before exposing them as installable. Existing 1.3.x clients must either retain explicitly supported legacy endpoint behavior during a documented transition window or receive a truthful update-required response; do not accidentally remove medical access for them by deploying new endpoint checks without compatibility handling. New clients use the explicit project selection contract. Do not weaken new-client activation checks to simulate legacy compatibility.

For rollback, restore the last compatible client/service/package set and preserve journals, migrated state backups and user files. Reconcile owned registrations and stubs to the restored set; do not downgrade by deleting source work or running an older initializer over unknown new settings. The rollback rehearsal includes a partially installed second provider and a migrated medical project. Package publication, server deployment and distribution are implementation/release actions, not performed as part of this plan review.

### Final review outcome and definition of done

The plan now specifies the entry-point APIs, signature wire format, state ownership, asynchronous operations, both host registration routes, OCR-language execution, migration/uninstall behavior, and file-level work packages. The product choices are settled. Actual executable versions/hashes and host/platform test results are produced and recorded in P0–P7; they are not invented here.

Completion requires all work packages and applicable acceptance cases to pass, both hosts to load their separate stubs against the same service skills, dynamic later French installation to work without changing Hebrew project defaults, and real macOS installation evidence. If a platform/host probe contradicts the documented mechanism, record the exact failure and compatible alternative before changing the approved product behavior. No implementation is considered complete based on documentation, static checks, or a Windows-only build.

## Second-review disposition — 2026-09-04

The current contract incorporates independent dual-host uninstall, retained-data ownership, explicit beta migration interruption/recovery, signed locale-keyed catalog text, core/package test-fixture separation, stale-descriptor rejection, and multi-root handling. It also defines readable local capability summaries, the network boundary of status/catalog, conditional Codex command visibility, and the Windows/macOS release matrix. Keeping legacy permissions is configuration continuity only; it does not override project activation checks. Native skill paths are now supported by the official documentation checked in this conversation; installed host integration still requires the stated runtime evaluation. Separate host stubs and both-agent release scope remain unchanged. The review text below is retained as historical feedback.

The subsequent user clarification is also incorporated: adding a source language requires matching OCR data installation, execution-language selection, validation, and provenance, with French as the reference extension case on Windows and macOS.

## Second review — revised plan, 2026-09-04

Read against the same working tree (1.3.21). Every point from the first review that the disposition accepted is now stated in the contract at a level that can be implemented and tested; the sections below cover only what the revision introduced, what it left out, and two claims worth confirming.

### Verified against the code

- `workspace_mismatch` is not a new error code to invent: `src/integrations/editorLmBridge.ts` already raises it when `request.projectRoot` does not match the active workspace folder. The contract reuses the existing guard correctly.
- The runtime-independence item is accurate. `findSqliteCapableNodeRuntime()` probes `codexNodeRuntimeRoots()` first and falls back to a bare `node`, and its failure message reads "Update Codex or install Node.js 22.5 or later" — a Claude-only user with no system Node hits a Codex instruction as the very first failure. Include that string in the host-neutral text sweep.
- Retaining `search_impairment_schedule` and the permission superset removes the config-churn problem the first review raised. Note that `hasCompleteEditorLmMcpRegistration` compares an exact generated section, so "aligned with the installed-package set" means the expected section is computed from that set on both write and verify, and installing the medical package later rewrites the Codex section and needs a Codex reload — the same `restartRequired` path.
- Correcting the legacy-migration rule to `legacy-present` is right and the first review was wrong on this point: the previous initializer copied both law assets and the two medical stubs into every project unconditionally, so their presence carries no user signal at all.

### Newly introduced gaps

1. **Uninstall is not in the contract.** `src/integrations/uninstall.ts` removes only the Codex section from `config.toml`, on a best-effort background call. With two hosts, per-profile package storage under `capabilities/<id>/<version>/`, and Claude registration at user scope, uninstall must clean both host registrations and state what happens to downloaded package assets and law copies. Add it to the plan and to the acceptance table; it is also the one path that runs while the extension is being removed, so it cannot depend on the new manager service being alive.

2. **Existing Codex beta users lose a working tool at upgrade.** Their `~/.codex/config.toml` lists all 24 tools today, and their projects already contain medical envelopes and law assets. Under the new rules those projects are `legacy-present`, not enabled, and optional permission entries are added only when the package is installed — so a 1.3.x → 1.4.0 upgrade would drop `search_impairment_schedule` from their configuration until they answer the migration question. Decide explicitly: either treat `legacy-present` as sufficient to retain the existing permission entry pending the choice, or state the removal and the recovery route in the migration UI. As written the plan silently regresses the only users who currently have this working.

3. **The signed catalog record has no localized fields.** The onboarding section requires the Hebrew RTL title "נכות וועדות רפואיות" and localized package descriptions on cards supplied by the authenticated catalog, but the capability record carries a single `title` and no descriptions. Either add locale-keyed titles and descriptions to the signed record — inside the signature, so they cannot be substituted — or state that the client owns localization for built-in packages, which contradicts "dynamic package cards" and does not extend to a future third package. This is the one place where two accepted requirements are still inconsistent.

4. **The pinned managed-skill test suite is not mentioned in any step.** `test/projectWorkflow.test.ts` enumerates `managedSkillNames`, holds a per-skill word budget, and asserts exact substrings for `medical-evidence-classification` and `medical-committee-argument`; `test/serverSkillAssets.test.ts` and `test/mcpStage8.test.ts` also reference medical and impairment assets. Moving the medical stubs out of `resources/project-shell/skills/stubs` breaks those suites. Step 7 requires migration coverage but nothing requires splitting the fixtures into core and package sets, which is the actual work.

5. **Stale bridge descriptors weaken the two-project isolation test.** `readDescriptors` filters by workspace only for `schemaVersion: 2` descriptors; a `schemaVersion: 1` descriptor is accepted for any project root and is only stopped later by the extension-side `workspace_mismatch`. So a stale v1 descriptor turns a valid cross-window call into a failure rather than routing it correctly. Add a stale-v1 descriptor case to the "two simultaneous projects" row. Separately, the bridge resolves the workspace as `workspaceFolders[0]`, so multi-root workspaces should be declared unsupported and fail closed rather than silently binding to the first folder.

### Smaller points

- The project capability record is placed in `.editorlm/state/`, which is right for machine state, but `.editorlm/state/project-settings.json` was deliberately retired in favour of the agent-readable `.editorlm/PROJECT_SETTINGS.md`. Consider surfacing the enabled-package list in that file or in `PROJECT_MAP.md` as well, so an agent resuming a session can see the active capabilities without calling a tool.
- `status` and `catalog` need no confirmation but do reach the service and refresh authorization. That is defensible, but say so, since it means an agent can enumerate the catalog for an account without any user-visible step beyond MCP invocation approval.
- The Codex compatibility aliases are kept and routed through the last-provider guard, which is correct; also decide whether they stay in the command palette for a profile with no Codex installed, where they are dead entries.

### Assessment

The revision is a genuine improvement: the parts that were previously under-specified — confirmation authority, permission scope, session reload semantics, envelope and router ownership, law-asset paths, entitlement prerequisites, failure and revocation states — are now written as testable requirements, and the acceptance matrix has grown from ten rows to a set that actually covers the failure surface. The pushback on separate host stubs is legitimate, and the plan handles it correctly by making the discovery behaviour a prerequisite evidence item rather than an assumption in either direction. The remaining risk is unchanged in shape and now correctly located: nothing about `provider.claude-code` can be fixed as a contract until the isolated-project verification in step 0 produces evidence.

## Review disposition — 2026-09-04

Accepted into the contract: external tool naming; permission/configuration scope; explicit session reload and per-call project isolation; transaction confirmation enforcement; v1-to-v2 envelope migration; router ownership; every law-copy path and VSIX exclusion; host-neutral core behavior; runtime independence; entitlement prerequisite; signed-cache rationale; failure/revocation states; and the expanded acceptance matrix.

The Claude discovery and exact native configuration claims remain verification prerequisites. Separate stubs for the selected hosts remain the approved requirement. Internal track separation is accepted for sequencing, without deferring Claude support. The recommendation to enable medical features merely because legacy files exist is corrected: those files were installed indiscriminately, so activation requires an explicit migration choice. Original review notes below are preserved verbatim for traceability.

## Review notes — 2026-09-04

Read against the working tree at version 1.3.21. The product decisions are not questioned here; these are correctness, sequencing, and completeness comments on the plan as an implementation contract.

### What the plan gets right

Package IDs instead of URLs, a closed action surface, independent bridge-side re-authorization, an atomic transaction with rollback to the previous working version, and conservative migration of existing legal projects are the correct load-bearing choices. Keeping `editorlm.core` free of medical and provider dependencies is stated precisely enough to test.

### Conflicts with the current code that must be resolved before implementation

1. **Wrong tool name in the capability record.** The manifest lists `lookup_impairment_schedule`. The shipped tool is `search_impairment_schedule` (`src/mcp/server.ts`, and the trusted-tool allowlist in `src/integrations/codexMcpConfig.ts`); only the internal bridge method is named `lookupImpairmentSchedule`. Either use the real name or state the rename explicitly, because renaming it invalidates every existing `~/.codex/config.toml` section and the server-side `TOOL_GUIDE.md`.

2. **The Codex trusted-tool allowlist is machine-global and statically generated.** `addEditorLmMcpSection` writes an explicit `[mcp_servers.editorlm.tools.<name>] approval_mode = "approve"` block for all 24 tools, and `hasCompleteEditorLmMcpRegistration` requires an exact match of that generated section. Capability enablement is per project, but this file is per machine, so one config must serve a project with the package and a project without it. Decide and record which: keep the config allowlist as the full superset and gate exposure only at `tools/list` and the bridge (recommended, no config churn), or rewrite and re-verify the config on every enable/disable.

3. **`tools/list` gating conflicts with `listChanged: false`.** The server advertises `capabilities.tools.listChanged: false` and hosts read the list once per session, so `enable_for_project` and `disable_for_project` cannot change the visible tool list in a live session. Either advertise `listChanged: true` and emit `notifications/tools/list_changed`, or state that a host restart is required — the acceptance row "Disabled medical package → MCP list and bridge reject schedule lookup" currently reads as if the list updates live. Separately: the MCP process infers its project from the working directory (`findProjectRoot`), but every tool accepts `workspace_root`, so one process can serve more than one project. Gating must key off the call's resolved project root, not a process-level descriptor.

4. **The "Requires confirmation" column does not say who enforces the confirmation.** The agent is the caller, so the confirmation has to be a VS Code modal raised in the extension host through the bridge; the MCP layer must not accept an agent-supplied `confirmed: true`, and there must be no remembered auto-approval. The new operation also has to be added to `editorLmMcpTools` with `approval_mode = "approve"`, to the Claude Code equivalent, and to the server-served tool guide.

5. **The envelope manifest has no host or package attribution and needs a migration.** `.editorlm/state/managed-skill-stubs.json` is `{schemaVersion: 1, catalogVersion: "2", skills: [{name, path, sha256}]}`. Per-host, per-package ownership means schemaVersion 2 plus adoption of existing v1 manifests (treat unattributed entries as core-owned Codex envelopes). Without that, `replaceManagedSkillsWithEnvelopes` raises its "skill-envelope collision" error on every upgraded project. Name the file and the migration in the plan.

6. **`.agents/skills/` is not a Codex-specific location.** Envelopes are written to `.agents/skills/editorlm-*`, which is the cross-agent convention Claude Code also reads. The example in *Host adapters and duplicate envelopes* creates both `.agents/skills/...` and a separate Claude-native tree, which would register each managed skill twice in Claude Code. Verify Claude Code's discovery behavior before committing to two envelope trees; if it reads `.agents/skills/`, one shared tree with host-specific activation is simpler, and "two native host envelopes" stops being a required invariant.

7. **No decision about the project-root router document.** `refreshManagedProjectAssets` writes `AGENTS.md` from `resources/project-shell/AGENTS.md`, and `archiveLegacyRouterOnce` tracks only that path. Claude Code's convention is `CLAUDE.md` (this repository keeps the two byte-identical for exactly this reason). The host-adapter interface needs a router-document responsibility with its own ownership and collision handling, not just skill envelopes.

8. **The law-asset removal is under-specified.** `resources/Law` is a top-level resource, not part of `project-shell`; the unconditional path is `refreshManagedImpairmentSchedule()` in `src/project/projectInitializer.ts`, called from `initializeProject`, `restoreEditorLmWorkflowDefaults`, **and `upgradeProjectSubjectStartGuidance`** — the third is not named in the plan. `.editorlm/law/impairment-schedule` is also a hard-coded entry in `defaultProjectFolders` (`src/core/projectWorkflow.ts`), and `src/mcp/server.ts` hard-codes `.editorlm/law/impairment-schedule/DisabilityStatue.html` when serving `view: "source" | "both"`. If the package owns a new directory, that constant moves with it, and the plan must define the error returned when the package is enabled but the local law file is missing (download incomplete, or an offline install). Note also that `.vscodeignore` does not exclude `resources/**`, so the 2.6 MB `DisabilityStatue.html` ships in every VSIX today; state that it leaves the VSIX and what a fresh install without network access does.

9. **Removing the static Codex dependency touches more than `extensionDependencies`.** `src/extension.ts` carries 39 Codex references, including the automatic `openCodexSidebar()` after MCP registration, `reloadCodexForChangedMcpRegistration()`, user-visible strings such as "Speak with Codex in English", and the two contributed commands `editorlm.enableCodexTools` / `editorlm.disableCodexTools`. `buildWorkLog()` and `upgradeWorkLogTemplate()` also write "maintained by Codex" into every project's `.editorlm/WORK_LOG.md` — a core asset with a host name inside it. The plan should say whether the two commands are kept as host-scoped aliases or replaced, and that core user-facing strings and templates become host-neutral. (The other two entries in `extensionDependencies`, `silurus.office-open-xml-viewer` and `pdconsec.vscode-print`, are unrelated and stay.)

10. **`provider.claude-code` is entirely greenfield and structurally different from Codex.** There is no Claude Code reference anywhere in `src/`. Codex has one global config file that EditorLM owns a section of; Claude Code's project-scoped MCP configuration is a user-visible file in the project root that requires in-app trust approval, or a user-level configuration instead. Implementation step 5 hides that asymmetry behind "a separate adapter". Specify the registration file and scope, the mechanism that replaces `approval_mode = "approve"`, and whether EditorLM writes a visible file into a project root that the plan elsewhere wants kept clean.

### Sequencing and dependency risk

- Stages 13 and 19 are deployed. Stage 13 nevertheless carries a known live defect: `on_auth_user_created` never inserts a `skill_entitlements` row, so accounts created after 2026-09-03 receive `entitlement_required`. `account_capability_entitlements` will reproduce that exact failure class unless entitlement provisioning is fixed first. Make that fix an explicit prerequisite of step 1 rather than an implied one.
- The plan stacks a catalog, release, and signing surface on a service that is not yet in production. Consider whether detached signatures are needed in v1: today's protection is HTTPS plus bearer auth plus a client-verified `sha256` of the body (`src/gateway/skillGatewayClient.ts`), and signatures add key storage, rotation, and revocation with no threat model stated here. If the justification is that package releases are cached on disk and reused offline — unlike skill bodies, which are fetched per session — say so; that is the argument that earns the cost.
- The plan is really five tracks: server catalog and entitlements, the client capability manager, the Codex extraction, a greenfield Claude Code adapter, and an onboarding rewrite. Splitting it into **21A** (core/provider split with Codex only, capability plumbing, medical package extraction, no new host) and **21B** (Claude Code adapter and dual-host envelopes) makes each independently shippable, and keeps the highest-uncertainty work — step 5 — from blocking the packaging work that has a known shape.

### Gaps in the acceptance table

- Enabling or disabling a package mid-session: what the user is told, and whether a host restart is required.
- Package enabled but law data absent or its download failed: `view: "source"` returns a defined error, not a crash in `extractLawProvision`.
- Envelope-manifest migration from schemaVersion 1, on a project that already has Codex envelopes.
- Revoked release for an already-installed package: blocked immediately, or working until the next update.
- Two projects open against the same host, one with the package enabled and one without.
- A project currently in `show-editorlm` visibility mode when the toggle is removed: define whether it is forced back to clean view, since `.vscode/settings.json` is itself hidden and there would no longer be UI to restore it.

### Smaller points

- `minimumClientVersion: "1.4.0"` against the current `package.json` 1.3.21 is fine, but say plainly that the first package-capable release is 1.4.0.
- `manage_editorlm_capabilities` inverts the existing `editorlm_*` prefix convention; `editorlm_manage_capabilities` is consistent with the other extension-side tools.
- Deferring `remove` while shipping `disable_for_project` leaves disk usage monotonic. At minimum define the disabled-but-installed state and where its assets live.
- Documentation hygiene: the [completion register](00_Overview.md) already records Stages 18, 20, and 21. Keep it, [Release Readiness](../Operations/Release_Readiness.md), and this plan synchronized as implementation evidence lands.
- The onboarding wizard should state that package installation is **not** covered by the existing installation usage consent (`hasUsageConsent`), matching the approved decision that standing embedding consent does not authorize downloads or host-extension changes.

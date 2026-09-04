# Capability Packages and Agent Selection

## Status

**Production update — 2026-09-04:** after separate user approval, applied only
`202609040001_editorlm_capabilities.sql` in an explicit transaction and published
the five verified 1.4.0 releases. No billing migration was applied. Production
catalog/authorization RPC checks under `authenticated` returned five visible
releases, all allowed for an eligible account; the verification transaction was
rolled back. GitHub service CI passed and the live capability endpoint responds
401 without credentials (not 404). The build is ready for a supervised user trial,
not certified end-to-end: signed-in HTTP asset downloads, native agent discovery
and French scan OCR still require evaluation. This supersedes earlier pending
database/publication statements below.

**Release preparation — 2026-09-04:** client version is now 1.4.0 as requested. All five initial packages were signed with the approved production key and verified, including every asset hash; publication SQL and read-only Docker asset storage are prepared. The local service image built and passed offline health/non-root/read-only/asset checks. Full automated tests: 253 Node passed, 2 skipped (255 total), 41 Python service tests passed. Production database migration/catalog publication and native Windows evaluation remain pending. The service and package publication are authorized; the deployment procedure requires separate approval for the capability-only production database migration.

**Key and backup status — 2026-09-04:** the production Ed25519 key `editorlm-capabilities-20260904` is outside the repository, protected by Windows CurrentUser DPAPI and a current-user-only ACL. Only the public key is included in the build trust ring. The password-encrypted portable backup passed local recovery and hash checks; the user reported finding it in Dropbox. Earlier references below to missing keys, unsigned packages or missing backups are historical, not current blockers.

**Scope update — 2026-09-04:** the user explicitly deferred macOS because no Mac test machine is available. The current deliverable targets Windows x64 with Codex, Claude Code, or both. All Mac implementation/evaluation requirements below are retained for future work, not current release gates. Package builders advertise only Windows x64 and `package:release` no longer builds the Mac installer. Existing Mac code and verified Node archive metadata are retained without a support claim.

Implementation started on 2026-09-04. The catalog, manager and UI/MCP integration are partially implemented and tested. The feature is not released or code-complete. The application has not been delivered to customers: all users will use the new installation path; old-client compatibility and beta-user migration are explicitly out of scope.

The resolved review comments have been removed; the requirements below are the current implementation contract, subject to the Mac deferral above. The target first package-capable release is 1.4.0, subject to reconciling the release number with other work before packaging. Completion includes Codex-only, Claude Code-only, and dual-host installations on Windows; Claude Code is not deferred.

## Execution status — 2026-09-04

### Latest implementation continuation

- Built the 1.4.0 VSIX and Windows EXE; the VSIX passed isolated module/tokenizer checks and installed successfully into a temporary VS Code user-data/extensions profile. Only the two generic document-viewing dependencies were installed, not either agent. This does not verify native agent authentication, setup completion, French image OCR, or running the EXE. The normal installation is untouched. Exact hashes and test locations are in `ImplementationLog.md`.

The code is **not yet complete or releasable**. This update supersedes older incremental rows below:

- Added a recovery guard to serialize dead-owner inspection/removal across concurrent resume requests, preventing a second recovery from deleting a newly active lock. Unknown/stale recovery guards fail closed and require inspection; no age-based lock stealing.
- Existing-project setup now applies conversation/artifact language changes transactionally, preserves user notes, refuses conflicting customized rules and restores exact prior settings on cancellation/failure. Later OCR-package additions preserve existing source-language defaults; new projects may select their initial OCR language set. Added concurrent recovery, settings rollback/customization and French-versus-Hebrew defaults tests.
- Windows completion continuation: standalone uninstall now uses a serialized installation inventory and the same ownership receipts as registration. It removes both hosts' owned entries, retains other installations' leases, preserves modified configuration, and records retryable cleanup failures. A copy of the helper remains in the private versioned MCP runtime. The actual VS Code uninstall lifecycle remains a release evaluation; the isolated hook test runs without VS Code/account access.
- Installed-state commits now carry the operation identity; interrupted final journal writes resume without repeating or rolling back committed effects. Unchanged installed dependencies are not reapplied when adding OCR data. Agent readiness uses separate atomic files per host. The panel's older create-project message routes through capability onboarding and cannot bypass provider selection.
- Added offline publication preparation: verify every signed envelope and asset before producing SQL. Database immutability guards reject changed bytes at the same release version, and retries do not un-revoke a release. Production signing keys and publication remain operator-controlled and have not been performed.
- OCR data is retained independently of project activation. A disable request for an OCR package returns a defined instruction to select source languages instead; it must not pretend that the language data was removed or made unusable.
- Added dedicated capability onboarding/management webview with localized signed cards, Hebrew RTL, provider validation, retained selections, progress/status and native confirmation. Removed mandatory Codex dependency and unconditional provider installation from both bootstrap installers; disabled unconditional sidebar opening.
- Added project capability state, separate Codex/Claude native stubs and schema-2 ownership records. New projects have twelve core skills and no law assets. Optional stubs are generated from package metadata. Retiring a stub preserves adjacent user files. Legacy law is retained rather than reprovisioned.
- Capability UI/MCP now supports installation, exact-version repair, update, enable/disable, saved-operation resume and readiness completion. Repair preserves damaged caches and receipt-owned modified assets; rollback restores managed asset bytes and OCR receipts. Provider effects are journaled before external changes. Cross-profile package operations share one installation lock.
- Settings schema 2 and source-specific OCR language propagation are implemented. Installed data is checked offline against signed metadata; language installation and OCR execution check the private engine's recognized languages. Source manifests/registry record actual language hashes and package versions. French real-image quality and Mac runtime evaluation remain release gates.
- Pinned private Node 24.20.0 for Windows x64/arm64 and macOS arm64/x64. With explicit download approval, all four archives matched the official SHA256 listing and passed bounded regular-executable/license-member inspection. Bootstrap retains the license and commits its hashed receipt atomically. No downloaded executable was run or installed. The capability public-key ring still needs approved publication keys; packaging remains blocked.
- Added the offline OCR-language package builder and pinned French tessdata inputs from the official repository. The actual verified French data and license produced a schema-valid unsigned package in a disposable audit directory. Signing, publication and real French OCR remain pending. The Windows Tesseract archive hash matched; Windows reported `UnknownError` for its Authenticode status, so this run does not certify its signature. The official Tesseract 5.5.3 release offers no macOS binary.
- Workspace-bound schema-2 bridge and MCP host checks reject disabled hosts and wrong projects. Provider aliases use the same asynchronous manager. Disabling a provider requires another installed, observed-ready host. Readiness completion checks the latest project operation and fresh successful skill loads, then clears project/profile reload state.
- Latest full test run: **252 Node passed, 2 skipped (254 total); 41 Python service tests passed**. Prior bootstrap tests: 5; prior isolated database assertions: 41 (not rerun). Generated publication SQL has not been applied. Real VS Code setup/uninstall and French image OCR remain unverified; Mac is deferred.

**Updated product decision — 2026-09-04:** the user confirmed that there are no existing customers. Removed the 1.3.x entitlement exception and legacy-medical state/selection flow. Every medical skill or schedule request requires an explicit exact package version and current server authorization; core skills remain independent. Do not implement old-client transition windows, beta-project adoption, or one-time migration notices.

**Remaining work / current blocker:** obtain the separately required production capability-migration approval, publish the prepared service/catalog/assets, and execute approved isolated Windows setup, both-host discovery, French image OCR, interruption and uninstall evaluations. Package signing is complete. Isolated Windows installation is authorized. Mac is deferred. This remains unreleased and must not be described as fully verified. No old-client migration is required.

| Work | Actual result | Remaining work |
| --- | --- | --- |
| P0 — Baseline | VS Code inventory confirms Claude Code and Codex extensions. The missing standalone Claude CLI is no longer an installation prerequisite: the approved path is project-local MCP configuration. | Actual VS Code session discovery, connection, native trust and exactly-once skill activation remain unverified. |
| P1 — Release contract | Portable paths, exact versions, localized labels, component-specific fields, asset references and provider/OCR category checks are enforced by the client/publisher. | Shared server/publication integration fixtures and production configuration. |
| P1 — Signature verification | Added `src/capabilities/signatures.ts` and `scripts/sign-capability-release.cjs`: bounded encoding, exact-byte Ed25519/SHA-256 verification and signing. Round-trip publisher/client test passes. | Production embedded public-key ring and publication pipeline. No production key or package was published. |
| P1 — Dependency resolution | Added `src/capabilities/resolver.ts`: exact dependency-first resolution, missing-version/cycle/conflict rejection and client/platform checks. | Authenticated gateway verifies signatures before resolution. Production publication metadata and deployment remain. |
| P1 — Database | All migrations applied successfully to isolated `editorlm-capability-tests` using Supabase CLI 2.116.0/Postgres 17.6.1.165. **41 pgTAP assertions passed**: 18 capability lifecycle/security assertions and 23 existing embedding assertions. Includes invitation preservation, active-account provisioning, expiry, suspension, idempotency, base eligibility and irreversible revocation. | Not deployed to the live database. Live account validation and A0H rollout coordination remain. Local database was stopped with backup retained; `.test-supabase` is excluded from Git and VSIX. |
| P1 — Server delivery | Catalog/authorization plus `/resolve` and authenticated declared-asset delivery are implemented in `capability_routes.py`, `capability_resolution.py` and `capability_assets.py`. Resolution chooses exact eligible dependencies; downloads verify size/hash and stay under configured release storage. HTTP tests now run successfully. | Production signature-verified publication, storage provisioning, full shared-schema validation and actual database integration. Server transport validation does not replace client signature verification. |
| P2 — Manager and recovery | Async scoped operations, shared cross-profile locking, signed cache, exact-version repair/quarantine, managed-asset ownership/pending receipts/rollback, OCR receipt rollback and pre-effect provider journaling implemented. Resume rollback runs while locked. | Full process-interruption and native external-effect recovery evaluation; preserve conflicts rather than claim complete rollback. |
| P6 — Clean Explorer view | Initialized panel has no hidden-file reveal selector. Owned clean-view exclusions preserve unrelated user settings. Dedicated setup UI is implemented separately. | Installed-VSIX and native UI evaluation remain. |
| Verification | **252 Node passed, 2 skipped (254 total); 41 Python service tests passed**. Prior bootstrap: 5; prior SQL: 41 assertions. | Windows native UI, agent discovery/uninstall and French OCR remain unverified. SQL was not rerun; publication requires authorization, not another key. Mac is deferred. |
| P3 — Provider selection | Aliases route through the manager. Last-provider and alternative-ready checks protect disablement. Codex ownership receipts preserve the shared project/profile permission union and unrelated config. Claude uses project-local owned MCP config; both use one shared bridge registry. | Native discovery/login/MCP consent, complete uninstall wiring and interruption tests on Windows/Mac. |
| P3 — Claude registration foundation | Added portable project-bound MCP configuration and `claudeMcpRegistration.ts` persistence: external ownership receipt, exclusive operation lock, atomic file replacement, pending-write recovery and removal of only the owned entry. Six tests cover persistence, edits, schema/lock rejection, recovery and a spawned MCP process. Returns awaiting-native-connection, never connected. | Native extension connection and uninstall integration remain; provider setup and separate router/stub generation are wired. A stale lock after process death requires explicit recovery; no automatic lock stealing. Concurrent external edits are checked before replacement, but filesystem-wide compare-and-swap and power-loss durability are not guaranteed. No user registration was modified and no Claude application/CLI was installed. |
| P4–P5/P7 | Unsigned package builder emits separate core, provider and medical releases. Medical executable is excluded from core VSIX/runtime and loaded from the signed, hash-verified, currently authorized optional cache. OCR language readiness/provenance implemented. | Approved signing keys, verified runtime artifacts, Mac provisioning, package publication and release/uninstaller validation. |

No VSIX/installer was built or installed, no package version was changed, and no server/database deployment or provider installation was performed. Detailed work is recorded in [Implementation Log](ImplementationLog.md).

**Next step:** obtain authorization for service/catalog publication and isolated Windows installation/agent evaluations. Keys are already configured and backed up; do not recreate them. Do not distribute a build while release gates are open. Resume Mac work separately when a test machine is available.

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
| Project state | `.editorlm/state/capabilities.json` schema 1 for enabled releases, selected hosts and discovery-pending state; envelope ownership uses schema 2. No legacy customer state. |
| Preferences | `.editorlm/PROJECT_SETTINGS.md` settings schema 2 adds locale identifiers and `ocr_languages`; layout version is independent. Preserve configured OCR defaults during later package changes. Never replace unknown newer schemas with English defaults. |

Initial eligibility follows current active-account access without adding billing or a new paid tier. Eligibility does not enable a package. Provision records idempotently and reject inactive accounts. Retain old release metadata for rollback; do not rebuild the source registry, corpus or vector index when packages change.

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

Claude Code uses project-scoped stdio registration in `<project>/.mcp.json`, written by EditorLM through its VS Code extension. Merge only the `mcpServers.editorlm` entry and track its canonical hash in an EditorLM ownership receipt; never adopt or replace a user-owned entry merely because its name matches. Use an absolute private Node executable and an argument array containing the MCP server, bridge registry and explicit `--project-root`. Preserve unrelated servers and other configuration fields; malformed JSON or edited owned entries require resolution rather than overwrite. The client needs neither Claude Desktop nor a separately installed Claude CLI. Source: [Claude project MCP configuration](https://code.claude.com/docs/en/mcp#project-scope), checked 2026-09-04.

The extension bundles its own runtime; absence of `claude` on PATH is not a blocker for the file-based path. Do not invoke undocumented extension internals. Claude owns native login, project trust and MCP approval; use `/mcp` in its VS Code panel to verify connection, without bypassing native consent. Test project-file discovery and connection in an actual extension session before claiming readiness. [Claude VS Code documentation](https://code.claude.com/docs/en/vs-code#connect-to-external-tools-with-mcp) describes management through the panel. EditorLM's transaction confirmation remains separate from native per-tool consent.

Keep `.mcp.json` out of the ordinary project Explorer view alongside the managed routers, without hiding unrelated MCP files elsewhere. Project paths are local configuration, not data sent to the catalog. Project-scoped registrations stay with retained projects on ordinary extension uninstall; do not scan historical folders. Explicit project-provider removal removes only a receipt-owned entry. Reinstall/repair refreshes owned paths when that project is opened. Shared Codex user-registration cleanup is unchanged. Store the MCP runtime at a stable retained EditorLM path before wiring this adapter into setup.

The present static `extensionDependencies` entry for Codex must be removed; the Office viewer and Print dependencies remain. Provider adapters replace automatic Codex installation, sidebar opening, and reload handling throughout `src/extension.ts`, both platform installers, and integration code. Keep `editorlm.enableCodexTools` and `editorlm.disableCodexTools` as compatibility aliases scoped to Codex, routed through the new manager and its last-provider guard. New UI uses host-neutral labels. Core welcome text, consent text, work-log templates, and managed workflow/tool guidance must support either host; host-specific authentication instructions appear only for the selected host.

Show the Codex aliases in the command palette only when Codex is installed in the active EditorLM profile. Keep their command identifiers registered for compatibility; a direct invocation when Codex is absent returns a clear provider-not-installed result and a route to capability management, without silently installing it. Include runtime error messages such as “Update Codex or install Node.js” in the host-neutral wording sweep.

A provider is considered installed/configured only after its extension and MCP integration are checked; ready-for-work additionally checks native account/trust requirements and skill discovery. Verify project envelopes when creating/opening the project, with an isolated probe where onboarding precedes a project. Do not label a successful extension download as successful authenticated agent use.

Core must supply and verify a Node runtime with `node:sqlite` independently of Codex. `src/integrations/nodeRuntime.ts` currently probes Codex runtime directories and then system `node`; neither can be assumed on a fresh Claude-only machine. Add a pinned EditorLM-owned runtime to Windows/macOS bootstrap and repair paths, with checksum/version validation and private invocation. Test runtime creation and MCP startup on a machine without Codex or system Node.

Keep the external tool name `search_impairment_schedule`. Maintain a profile-wide permission superset for installed supported tools so enabling one project does not rewrite another project's global Codex configuration. Optional medical permission entries are added only with the medical package. Compute the expected registration from the same installed set for both writing and `hasCompleteEditorLmMcpRegistration` verification. Installing the medical package later changes that set and rewrites the owned section, returning `restartRequired`; per-project enablement alone does not rewrite it. Shared host registrations preserve the union needed by other owning profiles. After no profile needs an entry, retire only that owned entry with the normal reload notice.

The MCP process binds its advertised list to one validated project session and checks capability state again for every call. Cross-project `workspace_root` calls fail with `workspace_mismatch`. Codex resolves the initialized project from its launch working directory; Claude's project-file registration supplies an explicit absolute `--project-root`, independent of cwd. Host attribution remains part of the adapter integration. Validate against the matching active bridge before advertising optional tools. Missing/ambiguous identity exposes no project-specific tools and returns an actionable diagnostic. Verify both mechanisms in real VS Code sessions with two simultaneous windows; never fall back to the most recently active bridge.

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

The profile records installed package releases separately from this project record. Initialization writes only core assets and the envelopes for ready hosts. It uses the project record to materialize optional package assets. `refreshManagedProjectAssets`, `restoreEditorLmWorkflowDefaults` must use the resolver rather than enumerate every directory under `resources/project-shell/skills/stubs`.

Generate a compact, owned capabilities section in `.editorlm/PROJECT_MAP.md` showing configured hosts, enabled package IDs/versions, and pending reload states. Regenerate it from the canonical state after successful changes and during map refresh; do not maintain a second editable configuration source. It is local navigation context, not proof of current service entitlement. The agent can read it when resuming work, while execution still uses the capability manager's authoritative checks. Preserve user settings and unrelated map content according to existing ownership rules.

Remove all unconditional law provisioning from `initializeProject`, `restoreEditorLmWorkflowDefaults`, and `upgradeProjectSubjectStartGuidance`, and remove the law directory from `defaultProjectFolders`. Exclude `resources/Law` and medical envelopes from the core VSIX and both installer payloads; package inspection must verify their absence. Replace direct top-level resource copying with the capability resolver. Retain the existing project path `.editorlm/law/impairment-schedule/DisabilityStatue.html` for compatibility, but make its creation and ownership package-controlled. Centralize that locator instead of hard-coding it in the MCP handler.

The downloaded package installs the original law text plus its version/provenance record locally. Structured navigation JSON and lookup stay server-side; do not introduce offline local navigation or protected-skill-body caching. `view: source` or `both` returns `capability_assets_missing` if required local text is absent, and `capability_assets_invalid` if it fails verification. Suggest the explicit repair operation; never silently fetch law assets during a lookup. Core work continues when an optional package download fails.

All installations use the new capability state from the outset. Medical features start disabled unless selected. Existing files in a development/test folder never imply activation and are not deleted. No legacy medical state, adoption prompt, or customer-migration workflow is required.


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
| P1 — Catalog contracts | New `src/capabilities/contracts.ts`; service catalog/release store; Supabase capability migration; release-signing script | Shared schema fixtures; signed locale/assets verification; account eligibility and core health independent of medical data. |
| P2 — Local manager | New `src/capabilities/manager.ts`, state/transaction/download helpers; gateway client; existing bridge/MCP | UI and MCP call the same manager; async confirmation, idempotency, interruption, rollback and both new tool schemas pass. |
| P3 — Provider adapters | Provider setup adapters; existing Codex registration/sidebar/uninstall; runtime finder and both installers | Codex extraction; Claude Code extension/project `.mcp.json` registration without a standalone CLI; standalone uninstall; single/dual-host setup and ownership checks. |
| P4 — Project and medical split | Initializer/assets/settings/map; optional package build; MCP optional handler dispatch; skill store/workflow/tool guide; `.vscodeignore`/package verification | Core-only VSIX has no medical stubs/law/mandatory medical module import; enabled package restores the complete medical path; subsequent package changes preserve user files. |
| P5 — OCR languages | OCR script, runtime manifest, Windows/macOS installers, managed tool service, source-processing guidance and settings parser | End-to-end locale-to-engine-language propagation; French and mixed fixtures; offline verified-data use; source/job-scoped reuse and visual-review rules. |
| P6 — Setup UI | `src/ui/panel.ts`, welcome, `src/extension.ts`, package contributions, file visibility | Keyboard/RTL/theme review; required-provider states; dynamic cards/progress; clean-view behavior and separate management command. |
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
1. Define capability types, profile/project state schemas, signature verification, and catalog/entitlement database migrations. Specify default/free package entitlement provisioning without granting optional activation automatically; test signup provisioning and active/inactive-account eligibility.
2. Implement authenticated catalog and release-resolution endpoints, then unit-test authorization, invalid manifests, revoked releases, version compatibility, and path/hash verification.
3. Build the generic capability manager client and MCP operation with transaction journal, idempotency, rollback, read-only catalog/status behavior, and signed localization tests. Implement the independent uninstall helper and ownership receipts alongside registration lifecycle code.
4. Extract the current Codex integration into `provider.codex`; remove its static dependency and implement readiness verification for selected hosts.
5. Implement `provider.claude-code` as a separate VS Code/MCP/skill-envelope adapter, including installation and discovery verification.
6. Refactor project initialization, asset refresh, envelope ownership, readable capability summaries, MCP tool exposure, and bridge authorization to use active capabilities. Include schema-v1 bridge rejection, direct-descriptor routing, multi-root detection, and shared-registration ownership tests.
7. Package the present medical skills, schedule lookup, and law assets as `medical.il-disability`; remove their unconditional initialization path with core-only and package-enabled coverage. Split `managedSkillNames`, word budgets, envelope fixtures, and tool expectations in `test/projectWorkflow.test.ts`, `test/serverSkillAssets.test.ts`, and `test/mcpStage8.test.ts` into core and optional-package cases. Preserve medical service/skill assertions under package-enabled tests; add core-only absence checks rather than deleting medical coverage.
   Add the OCR-language component handler, `editorlm_add_ocr_language` wrapper and signed catalog mappings, refactor both installer language checks and the OCR execution/provenance path, and validate the new-language workflow with French fixtures before advertising additional source-language support.
8. Replace the pre-initialization panel with the onboarding wizard and add the separate capability-management command. Remove the hidden-file visibility selector, action handlers, state, and the Stage 1A behavior/tests.
9. Run clean-install and subsequent package-change evaluations on Windows and macOS, then increment the VSIX version and package only the latest release artifact. Maintain separate internal tracks for server/catalog, the shared client manager, provider adapters, medical extraction, and UI. The complete release gate covers all tracks and all three host selections; a Codex-only intermediate build is not completion of this plan.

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
| Failed provider/package install | Onboarding reports the failure and cannot claim readiness; previously working packages remain intact. |
| Hidden files | The EditorLM panel offers no reveal switch; normal project functionality remains unaffected. |
| Fresh Claude-only machine | No Codex or system Node is needed; private Node, MCP startup, native trust/sign-in, router, and skill discovery are verified. |
| Mid-session activation | Result requests host reload and remains pending until tool/stub rediscovery succeeds. |
| Two simultaneous projects | A medical project and a core-only project have separate advertised tools and bridge checks; cross-project `workspace_root` calls fail. |
| Router collision | Existing user `AGENTS.md` or `CLAUDE.md` is not overwritten; both hosts discover each managed workflow exactly once after resolution. |
| Missing/corrupt law text | `source` and `both` return defined asset errors and a repair route; no lookup-triggered download or uncaught extraction failure. |
| Revocation/offline service | Revoked releases fail authorization; unavailable authorization produces a defined optional-operation error; retained files and core local work survive. |
| Confirmation boundary | Agent-supplied approval flags fail; onboarding grants only the selected transaction; install plus project activation does not prompt twice. |
| Interrupted/concurrent changes | Recovery preserves the prior release and user files, avoids duplicate writes, and rejects conflicting transactions. |
| Provider failure or removal | Zero-agent completion is impossible; a failed second selection requires retry or explicit deselection; the last working provider cannot be removed. |
| New account | Base and package entitlement provisioning succeeds for a newly registered eligible account, without silently enabling the medical package. |
| Core package inspection | No law payload, medical stubs, or unconditional medical runtime module dependency remains in the core VSIX/installer; generic evidence-packet/finalization skills still work. |
| Setup UI | English and Hebrew/RTL, keyboard-only interaction, narrow panels, high-contrast themes, error/retry, and both-provider selection are visually checked. |
| Uninstall with extension inactive | Standalone cleanup removes both owned host registrations without the manager/bridge/server; preserves provider apps, credentials, user files, package caches, and registrations still owned elsewhere. |
| Uninstall failure/reinstall | Locked or modified configuration produces an actionable cleanup record; reruns are harmless; reinstall revalidates retained assets and ownership. |
| Dynamic translations | Both signed locales render correctly; missing requested locale falls back to the signed default; tampered labels fail verification; a new package label needs no client edit. |
| Existing test coverage | Core-only fixtures exclude medical assets; package-enabled fixtures retain medical behavior, word-budget, service, and lookup coverage. |
| Old bridge descriptors | A newer stale v1 descriptor cannot intercept a valid project call; direct-descriptor paths receive the same workspace/version checks as directory registries. |
| Multi-root window | Project operations explain the unsupported configuration and do not bind to the first folder; separate single-project windows work. |
| Agent capability summary | The project map reflects local canonical state after refresh; stale summaries cannot grant access or falsely claim fresh authorization. |
| Catalog/status and aliases | Status works locally with freshness labels; catalog uses only disclosed service metadata; absent-Codex palette entries are hidden and direct calls do not install anything. |
| Added source language | French source selection resolves verified `fra` data and executes French OCR; installing the data without passing the language to the engine fails the test. |
| Different output/source languages | French interface/output with English sources preserves English OCR; mixed French/English sources use the selected installed language set. |
| OCR data failures and repair | Missing/corrupt language data produces a defined error before OCR, without fallback or download; approved repair restores readiness on both OSes. |
| OCR language changes/provenance | Existing English/Hebrew jobs remain valid; adding French does not invalidate unrelated work; processed sources record their actual language/data versions and retain visual-review requirements. |
| Agent adds French during Hebrew work | Both agents can offer the core language tool, obtain one transaction approval, install French, and resume an already-approved French scan using its language override without changing Hebrew project defaults. |
| Language-tool cancellation/idempotency | Cancellation starts no download; an already-verified language is a no-op; failure preserves current language data; adding data alone needs no host restart. |
| French output only | Writing/translating into French from readable or Hebrew sources does not trigger an unnecessary French OCR download. |
| Async install and lost response | An approval lasting over 30 seconds or a long download does not time out the operation; status resumes the same ID after disconnect; unchanged retries do not reinstall. |
| Offline installed OCR | Verified French data works without catalog/authorization requests; unknown online status is not represented as fresh; vision-only work has no unnecessary language dependency. |
| Hidden optional skill | Guessing a medical `get_skill` name in a core-only project is rejected; workflow/tool-guide bodies omit uninstalled optional instructions. |
| Existing source work | No package/settings change rebuilds corpus or vectors; a new language leaves unrelated completed OCR and embeddings untouched. |
| Claude configuration without CLI | A machine with only the Claude Code VS Code extension discovers EditorLM's owned `.mcp.json` entry and connects after native approval; no Claude Desktop/standalone CLI installation is required. |

## Windows and macOS release matrix

The following matrix is a release requirement, not a claim of tested compatibility. Before selecting executable assets, record the supported minimum OS versions and architectures for the chosen versions of VS Code, both agent extensions, and all private runtimes. Windows x64 and macOS Apple Silicon are required targets. Evaluate Intel macOS separately; if any selected dependency does not support it, explicitly label that target unsupported before release rather than distributing an unverified package or silently relying on emulation.

| Target | Required host/package combinations | Required installed evaluation |
| --- | --- | --- |
| Supported Windows x64 | Codex only, Claude Code only, both; medical package off/on for each | Clean install, native runtime/MCP startup, package updates, repair, uninstall, and reinstall. |
| Supported macOS Apple Silicon | The same six combinations | Native arm64 or verified compatible runtime assets, clean machine without system Node/Codex, Finder-launched installer, trust/sign-in, MCP, and both stub trees. |
| Intel macOS, if declared supported | The same six combinations | Native x64 assets and the same clean-install/upgrade and recovery gates; Apple Silicon results do not establish Intel support. |

On every declared target verify executable permissions, private runtime discovery outside a developer shell, paths with spaces/Hebrew, profile storage ownership, separate project windows, catalog failure, interrupted downloads, last-provider protection, and English/Hebrew setup layout. On macOS additionally verify application launch from Finder, shell quoting, Unix-socket paths/permissions, Gatekeeper behavior, and signing/notarization status as actually distributed; never bypass OS protections to pass a test. Keep package-manifest signatures distinct from platform installer signing. Preserve the existing Python/OCR/Pandoc/renderer installation and functionality gates while adding provider-independent Node.

Record OS version, architecture, provider/client versions, package hashes, executed cases, and failures in release evidence. A Windows syntax check or ZIP inspection cannot replace a real Mac run. Any unavailable Mac evaluation remains an explicit release gate; it does not count as a passed test. Update both installer documents with the supported matrix and actual results.

## Documentation and release updates

The [completion register](00_Overview.md) tracks this as implementation in progress. When implementation changes the panel or setup flow, supersede Stage 1A's visibility-toggle specification and update the Windows and macOS installer documents. Update the architecture, project lifecycle, managed-skill, server deployment, and account/entitlement documentation as each contract lands. Every local VSIX build increments `package.json`; retain only the newest VSIX in `release/`.

Refresh the [completion register](00_Overview.md) and [Release Readiness](../Operations/Release_Readiness.md) as integration evidence lands, preserving unfinished verification status. Refresh host-neutral core skill guidance and the server tool guide together with the client; generic evidence-review references must not require or load the optional medical workflow.

Publish and verify the new service endpoints and signed language/medical releases before distributing the first package-capable client. All clients use explicit project selection and exact-version authorization. No old-client compatibility endpoint, authorization exception, transition window, or beta-user migration is required.

For rollback, restore the last compatible client/service/package set and preserve journals, managed state backups and user files. Reconcile owned registrations and stubs to the restored set; do not downgrade by deleting source work or running an older initializer over unknown new settings. The rollback rehearsal includes a partially installed second provider and a new project with the medical package enabled. Package publication, server deployment and distribution are implementation/release actions, not performed as part of this plan review.

### Final review outcome and definition of done

The plan now specifies the entry-point APIs, signature wire format, state ownership, asynchronous operations, both host registration routes, OCR-language execution, package-change/uninstall behavior, and file-level work packages. The product choices are settled. Actual executable versions/hashes and host/platform test results are produced and recorded in P0–P7; they are not invented here.

Completion requires all work packages and applicable acceptance cases to pass, both hosts to load their separate stubs against the same service skills, dynamic later French installation to work without changing Hebrew project defaults, and real macOS installation evidence. If a platform/host probe contradicts the documented mechanism, record the exact failure and compatible alternative before changing the approved product behavior. No implementation is considered complete based on documentation, static checks, or a Windows-only build.

## Independent implementation review — 2026-09-04 (Claude)

Scope of this review: static inspection of the 1.4.0 working tree, verification of the built capability releases in `release/capabilities-1.4.0/`, and a full compile plus Node test run executed in a Linux sandbox that mounts the repository. No VSIX/installer was built, nothing was installed, no key or package was created, and no server or database action was performed.

### Verified as claimed

- **Package signing and assets.** All five envelopes (`editorlm.core`, `provider.codex`, `provider.claude-code`, `medical.il-disability`, `ocr.fra`) verify against the single embedded trust key `editorlm-capabilities-20260904` using the shipped `verifyCapabilityRelease`, and every declared asset hash matches the bytes on disk (`DisabilityStatue.html`, `SOURCE_VERSION`, `sourceExtractor.js`, `fra.traineddata`, `tessdata-LICENSE`). Dependencies resolve to `editorlm.core@1.4.0`; targets are Windows x64 only, consistent with the deferred-macOS decision.
- **Client version single source.** `package.json` is 1.4.0 and no hard-coded `1.4.0` literal remains under `src/`.
- **Optional-payload exclusion.** `.vscodeignore` excludes `resources/Law/**`, `out/src/impairmentSchedule/**` and `resources/project-shell/skills/stubs/medical-*`; the built `editorlm-1.4.0.vsix` contains no law data and no medical stub templates, and the law extractor is delivered only as a signed package asset.
- **Bridge gating.** `lookup_impairment_schedule` calls `requireProjectCapability(workspace, medicalCapabilityId)` before any gateway call.
- **P6 surface.** The reveal/visibility selector is gone from `src/ui/panel.ts` and the command contributions; `editorlm.manageCapabilities` and `src/ui/capabilitySetup.ts` exist as the separate management surface. `editorlm_manage_capabilities` and `editorlm_add_ocr_language` are both exposed by the MCP server, and `registrationInventory.ts` / `uninstall.ts` implement the serialized standalone uninstall.
- **Tests.** `tsc -p .` compiles clean. `node --test out/test/*.test.js`: 255 tests, 246 pass, 3 skipped, 6 fail — all six failures are sandbox-environment artifacts (no Pandoc, no `xlwt`, no `pytest`, and a non-executable temporary fixture), not product regressions. This is consistent with, but does not independently reproduce, the recorded Windows result.

### Findings that need action

1. **Medical skill envelopes ship inside the core VSIX.** `extension/.agents/skills/editorlm-medical-committee-argument/SKILL.md` and `extension/.agents/skills/editorlm-medical-evidence-classification/SKILL.md` are present in `release/editorlm-1.4.0.vsix`. They come from the repository's own `.agents/skills/` tree, which `.vscodeignore` does not exclude. This contradicts the **Core package inspection** acceptance case ("no medical stubs ... remain in the core VSIX"). `scripts/verify-vsix.py` does not catch it because its forbidden list covers only `resources/Law/`, `resources/project-shell/skills/stubs/medical-` and `out/src/impairmentSchedule/`. Fix: exclude `.agents/**` and `.claude/**` from the VSIX and extend the forbidden list to any packaged path matching `editorlm-medical-`.
2. **Unconditional medical runtime import in the core bridge.** `src/integrations/editorLmBridge.ts` statically imports `ImpairmentScheduleGatewayClient`. Access is correctly gated, so this is not an authorization defect, but the plan requires that no unconditional medical runtime module dependency remain in core. Load it dynamically after the capability check, as the law extractor already is.
3. **`get_skill` membership is decided by a name prefix.** The bridge requires the medical capability only when the requested name starts with `editorlm-medical-`. The plan requires capability membership enforcement "even if the caller guesses an optional skill name". A future optional package whose skill names lack that prefix would pass the client check and rely solely on server entitlement. Derive membership from the installed package's signed `managed-skills` component list instead of a string prefix.
4. **`release/` retains superseded artifacts.** It holds `EditorLM-Setup-1.3.21.exe` and `EditorLM-Setup-1.3.21-macOS.zip` alongside the 1.4.0 EXE and VSIX. The stated rule is to keep only the newest release artifact, and the macOS ZIP also carries a support claim that the current scope explicitly defers.
5. **Test-count drift between documents.** This file records "253 Node passed, 2 skipped (255 total)"; `00_Overview.md` row 21 still records 252 passed. One of the two is stale — reconcile against `ImplementationLog.md`.

### Assessment

The signing, catalog, manager, provider-adapter, OCR and UI work is materially in place and internally consistent, and the four open release gates named in the status section (publication approval, isolated Windows setup, both-host discovery, French image OCR and uninstall evaluation) remain the real blockers. Findings 1–3 are code-level gaps against already-approved acceptance criteria and should be closed before the isolated Windows evaluation, so the evaluated build is the one that satisfies the core-package boundary. Findings 4–5 are hygiene. Nothing reviewed here changes the conclusion that the track is unreleased and must not be described as verified.

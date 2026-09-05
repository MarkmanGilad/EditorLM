# Capability Packages and Agent Selection

> **Archived review history.** This is the detailed record of the thirteen review
> rounds completed on 2026-09-04. The concise current contract and status are in
> [Stage 21 — Capability Packages and Agent Selection](../Implementation/21_Capability_Packages_and_Agent_Selection.md).
> Keep this file for traceability only; do not implement from its historical status
> statements or work lists.

## Status

**Current source version: 1.4.2; changes are not packaged.** Review rounds two through thirteen
are implemented with per-topic correction tracking and regression coverage, ready for another code review.
Folder-independent onboarding and visible custom skills are implemented in source.
Native Windows evaluation remains open.
No version bump, VSIX/EXE
build, installation, publication, deployment, commit or push occurred in this pass.
Existing 1.4.2 binaries predate these corrections and are unchanged.

**Current verification:** compile passed; 285 Node tests passed, 2 skipped
(287 total), and 46 Python service tests passed on Windows. The optional live
database and installed-Word tests were not enabled. The Windows DPAPI test passed
with approved local permission after its sandbox-restricted attempt failed.

Historical 1.4.2 Windows checks: 256 Node passed, 2 skipped (258 total), 41 Python service tests passed;
VSIX exclusion/module/tokenizer checks and Windows EXE build passed. The local UI
preview confirmed Hebrew switching and inline confirmation/cancellation. Signed-in
host discovery and full installation remain unverified. These historical results
do not describe the current code pass; its results are above.

### User trial corrections — 2026-09-04

- Fixed the post-review clean-folder blocker: capability setup now treats a missing
  project capability record as the expected initial state, loads the dynamic catalog,
  and starts with no implicitly selected host. A malformed record, or a missing record
  in an already initialized EditorLM shell, still fails closed with a repair message.
  A catalog without any provider is rejected rather than rendered as an empty valid
  choice. The regression verifies that the catalog is requested only for a genuinely
  new folder. No release artifact was built.
- Fix the reproduced duplicate core-skill registration failure before another trial.
- The spacious capability page now opens before folder selection. It saves an
  account-bound, two-hour setup draft, asks for the project folder next, and resumes
  automatically in that folder. Package resolution, confirmation, download and
  project creation still occur only in the selected project context. Sidebar remains
  compact during normal work.
- Display English and Hebrew OCR as included in the Windows installer, alongside
  optional French data; do not equate installer inclusion with fresh runtime verification.
- Apply interface-language changes immediately, including Hebrew RTL, and preserve
  current selections. Explain interface, conversation and document language separately.
- Initial setup shows one review/install path. Show its exact resolved transaction
  summary and confirmation on the same page, not in a second modal. Agent-requested
  later installations still require native confirmation. Show Retry, Resume and
  connection verification only when relevant; group maintenance actions separately.
- **Visible user skills (implemented in source):** the canonical custom user-skill
  folder `.editorlm/skills/user/` is accessible in the normal project Explorer so
  users can add predefined skills.
  Managed `.agents/skills/editorlm-*` and `.claude/skills/editorlm-*` remain hidden and
  protected. Do not restore a general hidden-file reveal switch or add another file
  explorer. Resolve the visible folder name/location and native discovery for both
  agents while preserving the current `.editorlm/skills/user/` contents and ownership;
  do not silently move or delete existing skills. Acceptance: a user can open the
  folder from Explorer, add a custom skill, and have the selected host discover it;
  managed updates/repair/uninstall must preserve it. EditorLM now creates separate
  hash-owned discovery stubs in `.agents/skills/` and `.claude/skills/` for each
  selected host while keeping one editable canonical body. A workspace watcher
  refreshes valid additions, edits and removals. Incomplete skill bodies remain in the
  canonical user folder but are excluded from native discovery; foreign native-name
  collisions are preserved and reported without blocking the other host. A damaged
  ownership receipt preserves existing native files and is rebuilt safely.

**Production update — 2026-09-04:** after separate user approval, applied only
`202609040001_editorlm_capabilities.sql` in an explicit transaction and published
the five verified 1.4.0 releases. No billing migration was applied. Production
catalog/authorization RPC checks under `authenticated` returned five visible
releases, all allowed for an eligible account; the verification transaction was
rolled back. GitHub service CI passed and the live capability endpoint responds
401 without credentials (not 404). These are publication results, not approval for
another user trial: round-two blockers must be fixed and reviewed first.
Signed-in HTTP asset downloads, native agent discovery
and French scan OCR still require evaluation. This supersedes earlier pending
database/publication statements below.

**Historical 1.4.0 preparation — 2026-09-04:** all five initial packages were signed with the approved production key and verified, including every asset hash. The local service image passed offline health/non-root/read-only/asset checks. That run recorded 253 Node passed, 2 skipped (255 total), and 41 Python service tests passed. The subsequent production update above supersedes the then-pending database/publication work. The client is now 1.4.2; the independently versioned signed packages remain 1.4.0.

**Key and backup status — 2026-09-04:** the production Ed25519 key `editorlm-capabilities-20260904` is outside the repository, protected by Windows CurrentUser DPAPI and a current-user-only ACL. Only the public key is included in the build trust ring. The password-encrypted portable backup passed local recovery and hash checks; the user reported finding it in Dropbox. Earlier references below to missing keys, unsigned packages or missing backups are historical, not current blockers.

**Scope update — 2026-09-04:** the user explicitly deferred macOS because no Mac test machine is available. The current deliverable targets Windows x64 with Codex, Claude Code, or both. All Mac implementation/evaluation requirements below are retained for future work, not current release gates. Package builders advertise only Windows x64 and `package:release` no longer builds the Mac installer. Existing Mac code and verified Node archive metadata are retained without a support claim.

Implementation started on 2026-09-04. The catalog, manager and UI/MCP integration are partially implemented and tested. The feature is not released or code-complete. The application has not been delivered to customers: all users will use the new installation path; old-client compatibility and beta-user migration are explicitly out of scope.

The requirements below are the implementation contract, subject to the Mac deferral above and the current round-two disposition at the end. Local builds do not establish completion. Completion includes Codex-only, Claude Code-only, and dual-host installations on Windows; Claude Code is not deferred. A future release requires a separate decision after code review.

## Execution status — 2026-09-04

### Historical implementation continuation (superseded status)

The entries and work table in this subsection record earlier implementation
checkpoints, not current blockers or fresh verification. In particular, old
statements about missing keys, pending publication, test totals and no builds are
superseded by **Status** above and the dated implementation log. Use the round-two
action matrix below for the next code pass; do not repeat completed deployment.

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

**Current remaining work:** perform separately scheduled isolated Windows setup, both-host discovery, custom-skill discovery, French image OCR, interruption and uninstall evaluations. Coordinate the context-aware service deployment and verify state-bearing email callbacks before another trial. Signing and initial capability publication are already complete. Mac and old-client migration are out of scope. No release is authorized in this review pass.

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

The earlier no-build/no-deployment statements apply only to their historical checkpoints. Actual subsequent builds and production changes are recorded in [Implementation Log](../Implementation/ImplementationLog.md); none are performed by this plan review.

**Next step:** re-review the implemented round-two corrections without producing a release. Keys and published packages must not be recreated. Resume Mac work separately when a test machine is available.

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
- Usage consent must be host-neutral before selection. After selection, request only the chosen hosts' account/tool acknowledgements; Claude-only setup must never require ChatGPT or Codex consent. Preserve EditorLM embedding/token-cost disclosure and native host trust controls.
- Separate stubs for each selected agent are an explicit user decision, reaffirmed after review. A managed workflow installed for both hosts has one service skill identity and version, but two native host envelopes: one for Codex and one for Claude Code. The envelopes are separate owned files and may use host-specific activation syntax while loading the same authenticated managed body. Installing only one host creates only its stubs; adding the second host later creates its complete applicable stub set.
- The agent can describe an uninstalled relevant package and offer installation. It must obtain the user's explicit approval before calling the installation operation; standing consent for embeddings does not authorize package downloads or host-extension changes.
- The initialized project panel remains compact and does not turn into a workflow control center. The richer capability UI belongs to onboarding and a separate **Manage EditorLM Capabilities** view/command.
- EditorLM-managed paths remain hidden in VS Code Explorer. The initialized-panel "Show EditorLM files" switch is removed. Advanced users can inspect the project in Windows Explorer or Finder.
- The editable custom user-skill folder is the deliberate visibility exception. It must be accessible in normal VS Code Explorer without exposing managed/internal directories or adding a second explorer. Its final visible path and host discovery mechanism remain to be implemented and verified; preserve existing `.editorlm/skills/user/` contents.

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

The setup surface should use a deliberate visual hierarchy: product header, card-based selections with selected states, provider readiness badges, a concise privacy/download notice before installation, and a single clear primary action. A progress rail must reflect actual progress; a single-page layout may omit it rather than display static step chips. It must remain accessible with keyboard navigation, high-contrast VS Code themes, responsive layout, and no external webview resources.

Localize the setup labels and initial package title, including Hebrew RTL presentation and the title “נכות וועדות רפואיות”. Keep provider names recognizable. Separate interface/conversation/artifact preferences from installed OCR-language requirements: choosing an interface language must not silently remove another language's processing support. Existing usage acknowledgements and the explicit selected-package Install action have distinct purposes; show one concise transaction summary rather than repeated confirmations for each component. Catalog failure offers retry and preserves selections; it must not be presented as an empty valid catalog.

Once a project is initialized, remove the file-visibility controls and retain only account status, source registration counts, and **Ask the agent how to continue**. Capability changes remain available through a separate command or dedicated management view, not as workflow prompts in the initialized panel.

Remove reveal actions and UI state, but retain the exclusion/read-only helpers used by initialization. Apply only EditorLM-owned exclusion keys in `.vscode/settings.json`, retaining unrelated settings and the visible custom-skill exception. Replace toggle tests with clean-view and settings-preservation tests. No legacy-customer migration is required. This is Explorer filtering, not OS-level hiding or an access restriction on tools.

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
| P7 — Release integration (after separate release decision) | Existing test suites, installers/build verification, overview/ledger and release evidence | Current Windows host matrix; signed-package/client compatibility; controlled rollout and rollback rehearsal. Mac deferred; no legacy-client migration. |

Use normal unit/integration tests for P1–P6; do not require installed host sign-in for every unit test. P0/P3/P7 carry the real-host tests. Baseline relevant test results before changes and distinguish existing failures from new failures. Each work package records its exact result in the implementation log and [completion register](../Implementation/00_Overview.md); product code is not changed merely to make tests match an incomplete feature.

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

The [completion register](../Implementation/00_Overview.md) tracks this as implementation in progress. When implementation changes the panel or setup flow, supersede Stage 1A's visibility-toggle specification and update the Windows and macOS installer documents. Update the architecture, project lifecycle, managed-skill, server deployment, and account/entitlement documentation as each contract lands. Every local VSIX build increments `package.json`; retain only the newest VSIX in `release/`.

Refresh the [completion register](../Implementation/00_Overview.md) and [Release Readiness](../Operations/Release_Readiness.md) as integration evidence lands, preserving unfinished verification status. Refresh host-neutral core skill guidance and the server tool guide together with the client; generic evidence-review references must not require or load the optional medical workflow.

Publish and verify the new service endpoints and signed language/medical releases before distributing the first package-capable client. All clients use explicit project selection and exact-version authorization. No old-client compatibility endpoint, authorization exception, transition window, or beta-user migration is required.

For rollback, restore the last compatible client/service/package set and preserve journals, managed state backups and user files. Reconcile owned registrations and stubs to the restored set; do not downgrade by deleting source work or running an older initializer over unknown new settings. The rollback rehearsal includes a partially installed second provider and a new project with the medical package enabled. Package publication, server deployment and distribution are implementation/release actions, not performed as part of this plan review.

### Final review outcome and definition of done

The plan now specifies the entry-point APIs, signature wire format, state ownership, asynchronous operations, both host registration routes, OCR-language execution, package-change/uninstall behavior, and file-level work packages. The product choices are settled. Actual executable versions/hashes and host/platform test results are produced and recorded in P0–P7; they are not invented here.

Completion of the current Windows scope requires all applicable work packages and acceptance cases to pass, both hosts to load their separate stubs against the same service skills, and dynamic later French installation to work without changing Hebrew project defaults. Real macOS installation evidence belongs to the explicitly deferred Mac scope, not this release gate. If a host probe contradicts the documented mechanism, record the exact failure and compatible alternative before changing the approved product behavior. Documentation, static checks or merely building a Windows installer do not establish completion; native Windows evaluation is still required.

## Review comments — 2026-09-04 (Claude)

These comments are maintained as one section and rewritten on each review rather than appended, so the list below is always the current one. Method for every round: the working tree is read directly, the built capability releases are verified against the embedded trust key, and `tsc` plus the Node test suite are run in a Linux sandbox that mounts the repository. Nothing is installed, built, signed or published, and no VS Code session is run — these are code, packaging and copy reviews, never installed-host evidence.

### Round one — against the 1.4.0 candidate (closed)

Verified then: all five signed envelopes matched the embedded key with correct asset hashes; no hard-coded client version remained in `src/`; law data, medical stub templates and the law extractor were absent from the core VSIX; `lookup_impairment_schedule` was capability-gated; the reveal switch was gone and the separate management command, both MCP capability tools and the standalone uninstall inventory existed. Five findings were raised; their dispositions in the 1.4.2 candidate are recorded immediately below.

### Findings and disposition — corrected in the 1.4.2 candidate

1. **Development medical envelopes in core VSIX — fixed.** Excluded both repository-native skill trees (`.agents/**`, `.claude/**`) and extended archive validation to reject medical envelopes anywhere in the package. The intermediate 1.4.1 archive passed this stronger inspection; the final 1.4.2 build reruns it.
2. **Unconditional medical client import — fixed.** The bridge loads the schedule client dynamically only after the project's medical capability and usage-consent checks.
3. **Prefix-based skill membership — fixed.** The bridge now resolves each requested skill against enabled packages' verified signed `managed-skills` declarations and authorizes its exact owning release. Local metadata is only a candidate index, never authority. Unknown, disabled, ambiguous or locally forged names fail closed. Unrelated damaged optional caches are not consulted for core skills. A non-medical-prefixed optional-skill regression covers the boundary.
4. **Superseded artifacts — resolved.** Previous VSIX/EXE/Mac ZIP files were moved outside `release/` to a named temporary archive, preserving them for recovery; its path is in the implementation log. Only the 1.4.2 VSIX/EXE remain as top-level release binaries. No new Mac package was produced.
5. **Test-count drift — reconciled through current release evidence.** Older counts are historical. The current Windows run and exact package results are recorded in the implementation log and completion register; Linux environment-limited results above remain a separate review record.

### Additional user-trial failure

Reproduced `capability_skill_collision` using the published core manifest: its skill list duplicated the bundled core envelopes during project refresh. The fix keeps one bundled activation envelope per core skill per selected host, while continuing to reject cross-package collisions. Regression setup exercises the actual published core/provider declarations for Codex only, Claude Code only and both, rather than only a provider-only fixture.

### Remaining evaluation

Native signed-in agent discovery, full installer lifecycle and representative French OCR remain open. The project-independent choice flow and visible custom user skills are implemented in source but still need installed-VS Code evaluation. Do not describe passing unit tests or a browser preview as full installed VS Code validation.


## Review comments, round two — setup and installation flow

Scope: the 1.4.2 working tree read end to end along the user's path — activation, `src/ui/welcome.ts`, `src/ui/panel.ts`, `src/ui/capabilitySetup.ts`, `src/integrations/capabilityIntegration.ts`, `src/capabilities/manager.ts` and `service.ts`, `src/core/usageConsent.ts`.

**Disposition after implementation — 2026-09-04:** the seven confirmed code findings
have corrections and passing regressions, detailed below. Review the changed code
before packaging. Finding 8's claimed Windows maximum was incorrect because the
DPAPI test skips on Linux but runs on Windows; actual current results appear in
Status. The original observations below describe the pre-correction tree.

### Implemented corrections and evidence

| Finding | Implemented result | Evidence / limitation |
| --- | --- | --- |
| 1 — Consent | Schema 3 separates host-neutral local-tools/token acknowledgement from each selected host's account/tool acknowledgement. Windows installer and welcome no longer require Codex. Inline or later native installation confirmation records only the applicable host approvals. Automatic Codex registration also checks explicit Codex consent and activation. | Consent tests cover Claude-only, adding Codex and retaining both; webview/message tests check host-specific copy. Native host trust/sign-in remains required. The deferred Mac bootstrap is not updated or certified by this Windows pass. |
| 2 — Provider recovery | Explicitly classified extension-install/reload failures produce a durable partial commit with `pendingProviders`, without enabling the failed provider. Retry uses a new transaction containing only pending providers; its rollback baseline preserves already committed work. Retry is bound to the prior pending operation and stale retries cannot supersede a deselection. | Either provider failing first/second, retry, explicit deselection, neither ready, and fatal retry preserving the first host pass. Lost final journal write plus a dead-owner lock is covered. Integrity, authorization, ownership and unclassified handler errors still fail closed with normal rollback; they are not treated as successful installations. |
| 3 — Pending connection | Per-host readiness remains visible and refreshes while waiting. Explicit deselection is available when another host is ready, including a failed retry; an enabled host uses the normal transactional disable path. No zero-host completion. | Service and executed-webview regressions cover the readiness guard, explicit host action and completion; real signed-in VS Code evaluation remains open. |
| 4 — Safe failure guidance | Extension installation exceptions/reload-needed results use the bounded `provider_installation_pending` code. UI supplies localized reload/retry guidance; arbitrary exception text is not displayed. | Manager/service and bilingual message tests pass. |
| 5 — Localization | Shared English/Hebrew safe messages cover setup validation/status and pending errors; both later native confirmations use the selected locale. Removed the redundant Codex-registration success notification. | Message/host-consent tests pass; fresh visual and native-dialog review remains to be done. |
| 6 — Dead paths | Removed panel language controls and handlers, `setupLanguages`, `welcomeSetupInProgress`, `selectLanguages()` and the unused initializer wrapper. Both commands enter the same account-gated wizard. | Updated account/consent route tests and panel/welcome regressions pass. |
| 7 — UI state | Included English/Hebrew OCR is informational, with pointer styling only on selectable labels. Removed static step chips. Verification uses installed state, not checkbox choices. Draft restoration requires the same account/project/canonical-state revision and survives same-revision locale/catalog retry. | The actual generated webview script runs in a minimal DOM test harness; stale revision and checkbox-independent verification tests pass. This is not visual QA. |
| 8 — Results | Compile and full Windows suite rerun: 262 passed, 2 skipped, 0 failed out of 264; 41 Python service tests passed. | No packaging or deployment. The historical 258-test results remain historical. |

### Round-one findings re-checked

All five are fixed in the tree, not only in the text: `editorlm-1.4.2.vsix` contains no `.agents/`, `.claude/`, law, medical-envelope or `impairmentSchedule` entries, and `verify-vsix.py` now rejects `editorlm-medical-` anywhere in the archive; the schedule gateway client is loaded by dynamic `import()` inside the gated branch; `get_skill` resolves membership through `CapabilityService.authorizeSkill` against verified signed `managed-skills` declarations, with no name prefix left anywhere in `src/`; `release/` holds only the 1.4.2 VSIX and EXE. Re-verified independently: the five envelopes still verify with matching asset hashes, and `minimumClientVersion` is a `>=` comparison, so the 1.4.0 packages remain compatible with the 1.4.2 client. Sandbox run: `tsc` clean, 258 tests, 249 pass, 3 skipped, 6 environment-only failures (no Pandoc, `xlwt`, `pytest`; non-executable temp fixture).

### What the flow does correctly

Install is gated on at least one provider checkbox; the plan summary is confirmed inside the page with a one-time `confirmationId` and re-checked against the approved account subject, and closing the panel resolves the pending approval as declined; a catalog failure preserves the selection, downloads nothing and offers retry; an in-flight operation survives a window reload through `workspaceState` plus the webview's `ready` message; multi-root windows are rejected before any state is touched; `disable` refuses to remove the last host and requires another host observed ready; disabling an OCR package returns the defined "select source languages instead" instruction; catalog card labels come from the signed locales, so a new package needs no client edit.

### Original findings (before this correction)

| # | Finding | Priority |
| --- | --- | --- |
| 1 | Codex-specific consent blocks the Claude-only user | Before the next trial |
| 2 | A failed second host discards the working first one | Before the next trial |
| 3 | No in-page exit when one selected host never connects | Before the next trial |
| 4 | The likeliest first-run failure loses its instruction | Before the next trial |
| 5 | Host-side status, errors and both native modals are English-only | Same pass |
| 6 | Three superseded onboarding paths still speak to the user | Same pass |
| 7 | Smaller UI defects in the wizard | Same pass |
| 8 | Platform-dependent test counts conflated | Documentation corrected; rerun after code fixes |

1. **The consent gate is Codex-specific, and it blocks the Claude-only user.** `hasUsageConsent()` returns true only when the stored record carries `chatGptAccountAccepted`, `codexToolsAccepted` **and** `editorLmTokenCostsAccepted`, and `capabilityService()` refuses to construct without it — so the capability wizard cannot open until the user has accepted, in `welcome.ts`, that "Codex uses my ChatGPT account" and that EditorLM may register "EditorLM's five local Codex tools". The same page tells every user "Codex needs its own sign-in too". A Claude-Code-only customer must consent to a product they did not select, contradicting the approved decision that the hosts are independent and no provider is mandatory. Fix: make the ChatGPT/Codex clauses conditional on the selected hosts, store a host-neutral consent record (schema 3, recording the Codex clause only when Codex is chosen), and ask for host-specific consent after host selection rather than before it.
2. **A failed second host discards the working first one.** If either provider throws during `apply`, the manager's catch runs `handler.rollback`, which restores `receipt.before` and calls `disableHost` for every host not present before — so a dual-host setup where Codex succeeded and Claude failed ends with zero configured hosts and a `failed` operation. The approved behavior is the opposite: keep the working host and require the user to retry or explicitly deselect the failed one. The wizard offers only "Resume installation", which retries the same pair.
3. **No in-page exit when one selected host never connects.** `completeSetup` requires *every* host in project state to be observed ready, while the "Manage installed capabilities" block renders only when `!state.pendingReload` — exactly false in that state. The only escape, `EditorLM: Remove Tools from Claude Code`, is in the command palette. Show per-host readiness in the wizard and expose retry/deselect for the host that has not connected.
4. **The likeliest first-run failure loses its instruction.** `installHost` calls `workbench.extensions.installExtension` and re-checks `vscode.extensions.getExtension`, which typically still returns undefined until a reload, so it throws `provider_installation_pending:<host>:reload VS Code and retry`. That message is not in the manager's `safeErrors` set, so the journal records the generic `capability_installation_failed` and the page shows "Installation failed." with no next step — on the path a new user is most likely to take. Add the pending-installation code to the allowed set (it carries no secret) and render a localized instruction for it.
5. **The wizard is bilingual; everything around it is not.** Text produced outside the page is English-only — "Catalog unavailable…", "Select at least one supported agent.", "There is no saved operation to resume.", "Install the selected packages first.", "Open one local project folder per VS Code window.", "Selected agent connections observed…" — as are both native modals in `capabilityIntegration.ts`, including the one a Hebrew user must approve to authorize a download. The page's `states` map localizes states but not errors, so raw contract codes such as `capability_agent_connection_required` and `capability_installation_failed` are shown verbatim. Map codes to localized sentences and localize the modals.
6. **Three superseded onboarding paths still speak to the user.** `EditorLmPanelProvider.setupLanguages` is never assigned, so the panel's language dropdowns and "Create EditorLM Project" button can never render and `set-conversation` / `set-artifact` / `create-project` are unreachable; `welcomeSetupInProgress` is only ever set to `false`, so the welcome screen instructing the user to "Choose the conversation and artifact languages in the EditorLM panel, then click Create EditorLM Project" is unreachable and describes a UI that no longer exists; `selectLanguages()` in `extension.ts` is dead code whose quick-pick text still says "Speak with Codex". The plan asks for the Stage 1A behavior to be removed, not stranded — delete all three and keep the wizard as the single language surface.
7. **Smaller UI defects.** The two "included" OCR entries render as `.card` elements with `cursor:pointer` but no checkbox, so they look selectable and are not. The four step chips in `nav` are static and never indicate the current step. The `verify` handler re-validates `message.hosts` from the current checkboxes rather than the installed project state, so unchecking a provider after installing blocks "Check connections and finish" with "Select at least one supported agent." The page prefers `api.getState()` over the freshly rendered defaults, so a stale webview selection can outrank the real installed state after a reload.
8. **Record accuracy — corrected.** The historical Windows run recorded 256 passed and 2 skipped out of 258; the Linux review recorded 249 passed, 3 skipped and 6 failures out of 258. `test/protectedSigningKey.test.ts` skips its DPAPI test only when `process.platform !== "win32"`. The live-database and installed-Word tests have separate opt-in gates. Thus three Linux skips do not imply a maximum of 255 Windows passes. The Windows evidence in `ImplementationLog.md` is retained as historical, not freshly verified here. After code corrections, rerun the available suites and record actual pass/fail/skip totals, OS and opt-in configuration; do not relabel uninvestigated failures as environment-only.

### Required correction pass and acceptance evidence

The following remains the acceptance checklist for review of this code pass.
Implemented evidence is recorded above; unavailable native/visual evaluations are
not counted as passed. Keep signing, exact-version authorization, ownership checks,
account-bound confirmation and user files intact.

| Order / finding | Implementation boundary | Required regression evidence |
| --- | --- | --- |
| 1 — Consent | `usageConsent.ts`, welcome, extension handlers and setup integration: introduce schema 3 with host-neutral EditorLM acknowledgements and explicit per-selected-host consent. Do not infer a new host's approval from a prior host or an agent-supplied flag. No legacy-customer migration is required; absent/insufficient consent asks again. | Fresh Claude-only setup reaches installation without Codex/ChatGPT approval; Codex-only and dual-host setup require their applicable clauses; adding a host later requests only missing consent; declined consent produces no download or registration. |
| 2 — Recoverable provider failure | Manager/service transaction model: distinguish requested, successfully configured and observed-ready hosts. Checkpoint successful independent provider work and required core assets durably; retain failed-host status rather than falsely enabling it. Retry only unfinished work. Define recovery across journal, project state, registrations and stubs before implementation. | Fail either host first or second; working host survives retry/reload; failed host is not marked ready. Simulate interruption around each checkpoint and repeated resume. Integrity, authorization or ownership errors must not be converted into partial success. |
| 3 — Resolve pending host | Setup integration/UI: show each selected host's actual state and a contextual retry or explicit deselect action while connection is pending. A failed host may not yet be enabled, so deselecting a request must not assume the installed-package disable path can handle it. Reconcile the operation's requested set and canonical project/profile state. | Both configured/one connected, second install failed, and both unready cases. Deselecting the pending host permits completion only with another observed-ready host; removing the last working host is rejected. Unchecking a draft checkbox alone does not disable or complete anything. |
| 4 — Actionable safe errors | Normalize the provider-pending condition to a bounded code plus validated host enum. Localize reload/retry guidance; do not expose arbitrary exception text, credentials or untrusted paths. | Missing extension after an install request yields reload/retry guidance, survives journal resume, and is not shown as a generic failure. Unknown exceptions retain a safe fallback. |
| 5 — Localization | Share English/Hebrew messages across webview and host-side validation/status/native confirmation. Apply current locale to later agent-requested changes as well. Keep setup confirmation inline and native host trust outside EditorLM's control. | Hebrew and English catalog failure, missing operation, invalid selection, pending connection, success, and later install/disable confirmation. Error codes remain diagnostic data; visible messages explain the next action without leaking raw errors. |
| 6 — Remove dead onboarding | Remove unassigned `setupLanguages`, never-active `welcomeSetupInProgress`, unused `selectLanguages()`, and their dead UI branches/message handlers/tests. Preserve the live route into the capability wizard and required account/trust checks. | Welcome, panel and command-palette entry paths reach the same wizard. No obsolete panel language/Create instruction or universal Codex sign-in copy remains. |
| 7 — State and affordances | Give included English/Hebrew OCR informational styling. Use a real progress indicator or omit the static step chips. Verify canonical installed state independently of draft selections. Preserve drafts for locale changes/catalog retry only when scoped to the same account/project and unchanged canonical revision; installed state wins after an operation changes it. | Unchecked draft hosts cannot block checking installed connections; locale/retry retains valid edits; reload after install/disable cannot resurrect stale selections; included OCR cards do not look clickable. Include keyboard, RTL and high-contrast checks. |
| 8 — Evidence | Compile and run relevant regressions followed by the full available Windows suite; keep live-database/Word opt-ins explicit. Update this plan's dispositions and counts from actual output. | Each finding has a named regression/result. No VSIX/EXE build, version increment, installation or deployment; installed-host tests remain separate from mocks/browser previews. |

Visible custom skills were completed in the subsequent source-only pass. The normal
Explorer exposes only `.editorlm/skills/user/` from the internal skill tree; one
editable skill body produces separately owned native discovery stubs for each
selected host. Automated coverage verifies addition, modification, removal, invalid
content, name collisions and dual-host behavior. Managed refresh/reset preserves the
canonical folder. Installed-host discovery remains evaluation work.

### Assessment

The round-two corrections now have automated Windows regression evidence, not
native-host certification. Re-review the changed code before deciding whether to
build another Windows candidate. Visible custom skills and folder-independent
onboarding are implemented in source; macOS remains deferred. Existing binaries do not
contain this pass, and no new release was made.

## Review comments, round three — service connection, account registration and skill activation

Scope: the 1.4.2 source tree plus the service side — `src/gateway/*.ts`, `gateway/skill-service/app.py`, `capability_routes.py`, `capability_assets.py`, `manifest.json`, `workflow/WORKFLOW.md`, `tool-guide/TOOL_GUIDE.md`, and `gateway/supabase/migrations/`. Nothing was deployed, no request was sent to the live service, and no database was touched; the service findings are read from the code and content that the service serves.

The findings below describe the pre-correction source snapshot, not verified live
behavior. The disposition table at the end supersedes their implementation status.

### Round-two dispositions verified

All seven code corrections are present in the tree, not only in the table: consent is schema 3 with a host map and `hostConsentText`; `pendingProviders` carries a classified provider failure so an already configured host survives, with retry bound to the pending operation; per-host readiness rows and "Deselect and use connected agent" are rendered while waiting; `provider_installation_pending` is a bounded `CapabilityContractError` and is in the manager's safe-error set; `capabilityMessages.ts` maps every surfaced code to English and Hebrew, and `capabilityMessage` falls back rather than printing exception text; the panel language controls, `setupLanguages`, `welcomeSetupInProgress` and `selectLanguages()` are gone; draft restoration is gated on a `revision` token and `verify` no longer reads the checkboxes. Sandbox run on this tree: `tsc` clean, 264 tests, 255 pass, 3 skipped, 6 environment-only failures — consistent with the recorded Windows result of 262 passed, 2 skipped.

### What the service path does correctly

Capability traffic is the strong part: the client's base URL must be HTTPS with no credentials, query, fragment or path; every catalog and resolve entry is Ed25519-verified against the embedded ring before it is read, resolution is recomputed locally and `totalBytes` cross-checked, asset URLs are derived from verified identities rather than taken from the response, and requests use `redirect: "error"`, a 120-second timeout, a bounded 16 MB JSON read and a single 401 refresh-and-retry. On the service, `/v1/capabilities/*` requires a bearer token, base skill entitlement and a per-release `authorize_capability_request`; asset delivery re-checks authorization, refuses symlinks and any path escaping the release root, and verifies size and SHA-256 before streaming. Supabase RPCs use a 10-second timeout and the error handlers return only `{"error": code}`. The MCP tool list correctly hides `search_impairment_schedule` in a core-only project, and `authorizeSkill` fails closed for unknown, disabled or ambiguous skill names.

### Findings

1. **Managed skill bodies are unsigned; their digest proves nothing about origin.** `get_skill`, `get_project_workflow` and `get_project_tool_guide` return a body plus a `sha256` computed over that same body, and the client recomputes it — which detects truncation, not authenticity. Capability packages are signed with the release key, but the instructions the agent actually executes are trusted on TLS and a bearer token alone. Sign skill, workflow and tool-guide bodies with the same trust ring, or pin the expected version and digest for each skill in the signed package manifest so the client can reject a body the catalog did not declare.
2. **The service and account endpoints are workspace-overridable settings, and the extension supports untrusted workspaces.** `editorlm.supabaseUrl`, `editorlm.supabasePublishableKey` and `editorlm.skillServiceUrl` declare no `scope` in `package.json`, so they default to window scope and a `.vscode/settings.json` in any opened folder overrides them; `capabilities.untrustedWorkspaces.supported` is `true`, so this also applies in Restricted Mode. The skill, workflow, tool-guide and schedule clients would then send `Authorization: Bearer <token>` to that host — their own guard explicitly permits `localhost`, `127.0.0.1` and `::1` — and `accountService` would post OTP and refresh-token traffic there. Set `"scope": "machine"` on all three and validate the resolved host against a pinned allowlist.
3. **`/auth-callback` accepts any tokens with no state binding.** `startPasswordlessSignIn` sends a fixed `email_redirect_to` with no nonce, and `completePasswordlessSignIn` stores whatever `access_token` / `refresh_token` appear in the URI fragment as the user's session. Any local process able to open `vscode://editorlm.editorlm/auth-callback#access_token=…` can silently move the user onto an attacker's account, after which their managed-skill and embedding traffic — and the token spend — belong to that account. Generate a random state at sign-in start, keep it in `SecretStorage`, require and consume it on callback.
4. **Only the capability client sets a timeout and refuses redirects.** `skillGatewayClient`, `projectWorkflowGatewayClient`, `projectToolGuideGatewayClient`, `impairmentScheduleGatewayClient` and `embeddingGatewayClient` pass neither `AbortSignal.timeout` nor `redirect: "error"`, so an unresponsive service leaves `get_skill` pending inside the agent's turn with no error the user can act on, and a redirect is followed silently. Add both to all five.
5. **Server-side optional-skill entitlement is a hardcoded two-name list.** `/v1/skills/get` calls `authorize_medical_capability` only when the requested name is one of the two literal medical skill names, and that function hardcodes `medical.il-disability`; `manifest.json` records no owning capability per skill. The plan's "server entitlement is an additional check" therefore holds for exactly those two names — any future optional-package skill published to the store is served to every account that passes the base check. Record the owning capability id per skill in the manifest (absent means core) and derive the gate from it, exactly as the client now derives membership from the signed declaration.
6. **The served workflow and tool guide route core-only users into medical work.** `workflow/WORKFLOW.md` lists `editorlm-medical-evidence-classification` and `editorlm-medical-committee-argument` in its task table, and `tool-guide/TOOL_GUIDE.md` documents `search_impairment_schedule` with "Prerequisites: None" and tells every reader to verify law section IDs with it. Neither request carries host or capability metadata — `get_project_workflow` sends only client version and request id, the tool guide adds `platform` — so the service cannot vary the body. In a core-only project the agent follows those instructions into a hidden tool and a `capability_skill_not_enabled` rejection. This is the plan's explicit "do not route core-only users into medical workflows" requirement, unimplemented, and it is what the deployed service returns today. Send the active capability ids and selected host with both requests, and serve a body assembled for that set.
7. **Service error codes are flattened before the user sees them.** `CapabilityGatewayClient.request` cancels the response body and maps every 403 to `capability_not_authorized` and everything else to `capability_service_unavailable`, discarding the `{"error": code}` the service returns. So `client_update_required` (409), `capability_release_revoked`, `skill_entitlement_required` and `skill_rate_limited` are indistinguishable in the wizard, even though `capabilityMessages.ts` can now localize each of them. Read the bounded JSON error, accept only known codes, and map them through the message table.
8. **The signup provisioning repair is inside the migration that is still awaiting approval.** `create_editorlm_account_for_user` still inserts only `editorlm_accounts` and `embedding_entitlements`; what repairs the missing `skill_entitlements` row is the `on_editorlm_account_capability_eligibility` trigger added by `202609040001_editorlm_capabilities.sql`, together with its one-off backfill for active accounts. Until that migration is applied in production, every newly activated account still receives `entitlement_required` from `authorize_skill_request` and loads no managed skills. The capability migration is therefore also the account-provisioning fix and should be sequenced and announced as such rather than treated as independent of the A0H track.
9. **Smaller items.** The `expiresAt` returned with every skill, workflow and tool-guide body is validated as a parseable date and then ignored — nothing caches or expires on it, so the 15-minute freshness contract is decorative. `gateway/skill-service/skills/hebrew-docx-generation/` exists on disk but is not in `manifest.json`, so `get_skill` answers 404 for it; either register it or remove it. `download_asset` re-reads and re-hashes the whole file on every request, which is fine for `fra.traineddata` and will not be for a larger asset. In the wizard, the two informational OCR entries still render as cards next to selectable ones — the pointer styling is fixed, the shape still reads as a choice.

### Assessment

### Round-three disposition — 2026-09-04, source only

| Finding | Decision and implementation |
| --- | --- |
| 1 — Independent body signatures | Valid trust limitation, but not a new regression: track 13 explicitly approves request-time assembly and deployment/TLS trust, and accepts that the response digest is not an authenticity proof. Retain that approved decision. Independent signatures or signed digest pins require a separate architecture/publishing decision, including tailored workflow variants. No signing key was moved online and no packages were re-signed. |
| 2 — Workspace endpoint override | Fixed. The three settings are machine-scoped; account and all gateway clients pin exact production HTTPS origins before credentials are obtained or sent. Alternate origins require explicitly injected test transport, never a user/workspace setting. |
| 3 — Callback session replacement | Fixed locally. Random 256-bit state is stored in SecretStorage with a 15-minute expiry; the exact callback requires the matching state and valid token fields. State is consumed before session storage; duplicate callbacks are serialized and rejected. Superseded, expired, unsolicited and replayed callbacks have regression coverage. Native email redirect configuration and cross-window behavior still require evaluation. |
| 4 — Unbounded legacy transport | Fixed. All five clients and account requests refuse redirects and have 120-second timeouts. JSON reads are bounded; a single 401 refresh remains. Embedding permits a bounded 16 MiB response for vector batches. |
| 5 — Hardcoded optional-skill names | Fixed. Manifest ownership determines the server capability gate; missing ownership means core. A future non-medical optional skill is covered by allow/deny/version regression tests. |
| 6 — Unconditional medical routing | Fixed locally. Workflow/tool-guide requests send only host and enabled capability id/version metadata; the server authorizes each release and filters marked optional sections. Core-only bodies omit medical routing. Responses echo the authorized context and the client rejects missing/mismatched context, including an old unfiltered service. Shared workflow/tool-guide revisions were updated; no server deployment occurred. |
| 7 — Flattened errors | Fixed. Read bounded error JSON and preserve only allowlisted contract codes, with English/Hebrew messages. Unknown response content stays hidden behind a safe fallback. |
| 8 — Signup migration pending | Corrected review premise: the production update recorded above already applied this capability migration after approval. Its eligibility trigger/backfill is also the A0H skill-entitlement provisioning dependency. Do not reapply it or claim a new live signup check from this source review. |
| 9 — Smaller items | Enforce the managed-body acceptance expiry (not eviction from an agent's already-read context). Included English/Hebrew OCR now use informational rows, distinct from selectable cards. The Hebrew DOCX directory is empty, not an unregistered skill body; authoritative guidance remains in Finalize references. Keep per-request asset integrity hashing until measured performance justifies a safe optimization. No source file was deleted. |

Verification: compile and the full Windows suite passed: **267 Node passed,
2 skipped, 0 failed (269 total); 44 Python service tests passed**. Tests include
origin pinning, redirects/timeouts, bounded reads, freshness, callback replay,
error-code filtering and context/entitlement tailoring. Live database and installed
Word opt-ins stayed disabled. Windows DPAPI fixtures required approved local access.
The managed shared-guidance edits followed `skill-creator`; no new skill was added.

Before a future trial, review this code, deploy the context-aware client/service as
a coordinated change, verify the account redirect allowlist preserves the state
query, and exercise actual email sign-in and both native hosts. An older service
will fail closed for workflow/tool-guide context rather than serve unfiltered
instructions. OCR row styling has not had a fresh visual evaluation. Independent
body signatures remain a separate hardening decision, not a completed correction.
Visible custom skills and folder-independent onboarding were implemented in later
source-only passes; native installed-flow evaluation remains open.
No version bump, release build, installation, publication, deployment, commit or
push was performed.

## Review comments, round four — session, identity binding, sign-in callback, settings scope and managed-body trust

Scope: the five audit topics agreed for this pass, read in the current tree — `src/gateway/accountService.ts`, `signInState.ts`, `transportPolicy.ts`, `src/integrations/capabilityIntegration.ts`, `src/capabilities/manager.ts`, `src/integrations/editorLmBridge.ts`, `src/integrations/pdfPageNavigation.ts`, `package.json` contributions, `gateway/skill-service/app.py` and `gateway/supabase/migrations/202609040001_editorlm_capabilities.sql`. No other subject was searched. Nothing was run against the live service or database.

### Round-three items confirmed fixed

Origins are now pinned in `trustedServiceUrl` and the three service settings are `"scope": "machine"`, so neither a workspace setting nor an untrusted folder can redirect account or skill traffic; the escape hatch is reachable only when a `fetchImplementation` is injected, and no production call site injects one. `transportOptions()` applies `redirect: "error"` and a 120-second timeout to every account, skill, workflow, tool-guide, schedule and embedding request, and `boundedJson` caps each response. Sign-in is state-bound: `SignInState` issues a 32-byte state, stores it with a 15-minute expiry, and `consume` serializes callbacks, requires exactly one state parameter, compares with `timingSafeEqual`, caps token length and count, and deletes the pending record on success. `requireFreshManagedBody` enforces the 15-minute window, and `get_project_workflow` / `get_project_tool_guide` now send the host and the project's own enabled capabilities — read from local state, never from agent parameters — with `requireReturnedContext` rejecting a body that answers a different context; the service authorizes each claimed capability and selects the body accordingly, and `store.capability_for` replaces the hardcoded two-name gate. The bridge rejects any request whose host is not a selected host before that context is built, and `resolvePdfPageTarget` keeps the other URI-handler path inside the workspace root.

### Findings requiring correction

1. **Token refresh is neither serialized nor compare-and-set, and a losing refresh signs the user out.** `refreshSession` is reachable concurrently from `state()`, `getActiveAccessToken()` and the 401 retry, and several callers run in parallel by design — the setup wizard polls `status` every 1.5 seconds while an install is downloading. Two concurrent refreshes present the same rotated refresh token; the loser receives 400 or 401, and that branch calls `secrets.delete(sessionSecretKey)` unconditionally, discarding whatever session is stored at that moment — including the newer one another window or another in-flight refresh has just written. The user is told "EditorLM sign-in expired" in the middle of an installation. Serialize refresh per service instance the way `SignInState` serializes callbacks, re-read the stored session inside the critical section, and delete only when the stored refresh token is still the one that failed.
2. **There is no sign-out or account switch.** The only path that clears `editorlm.accountSession` is the failed-refresh branch above; no command, panel control or wizard action ends the session or changes account, and the pending sign-in state is likewise only cleared by a successful callback or expiry. A user who registered with the wrong address, or who is handing the machine to someone else, has no supported way to clear it, while capability state stays partitioned under the old subject. Add an explicit sign-out that clears both records and refreshes the panel.
3. **`readSession` accepts a record with an invalid expiry.** It validates only that the two tokens are strings, so a truncated or hand-edited record with a missing or non-numeric `expiresAt` makes `session.expiresAt <= Date.now()` false: the extension then presents a stale access token and depends on the 401 path to recover, and `getActiveAccessToken` never pre-refreshes. Require `Number.isFinite(session.expiresAt)` and treat anything else as signed out.
4. **A running operation is not bound to the account that approved it.** The journal is safe — `status()` requires `operation.scope === this.options.scope`, and the scope contains the account subject, so another account cannot read, resume or complete someone else's operation — and the wizard re-checks the subject when the confirmation returns. What is not bound is the work after confirmation: the service keeps one shared `sessionProvider`, so if the stored session is replaced while a download or apply is in flight, the subsequent `authorize` calls and asset downloads run on the new account's token and entitlement while the result commits into the original scope's profile. Record the approving subject in the operation journal and assert it on every token fetch for that operation, failing with a defined code rather than silently continuing on another account.
5. **The access token is decoded without a structural guard.** `capabilityService()` derives the subject with `JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"))`. A stored value that is not a three-part JWT throws a raw `TypeError` or `SyntaxError` that escapes the defined-code discipline everywhere else in this surface and reaches the wizard as a generic failure. Guard the split and parse and return `capability_account_unavailable`.
6. **The sign-in redirect now carries a query string, which the Supabase redirect allowlist must accept.** `SignInState.start()` returns `vscode://editorlm.editorlm/auth-callback?state=<64 hex>`. GoTrue matches `email_redirect_to` against the project's allowed redirect URLs and silently falls back to the Site URL when it does not match — which, as the comment in `startPasswordlessSignIn` records, is localhost in this project. If the allowlist still holds only the bare callback, every registration email will point at localhost and no one can sign in, and no client change will reveal it. Add the query form to the allowlist and make it an explicit release gate, not a code task.
7. **A revoked or unpublished optional release now breaks the core workflow.** Both context-aware endpoints send every enabled capability, and `authorize_project_context` authorizes each one in turn: a single `capability_release_revoked` or `capability_release_not_found` raises 403/404 and fails the whole request, so a project whose optional package was revoked — or whose locally recorded version is no longer the published one — loses `get_project_workflow` and `get_project_tool_guide` entirely, including all core guidance. That contradicts the revocation acceptance case, which requires core local work to survive. Authorize the claimed set, drop the entries that fail, serve the body for the surviving set, and report the dropped ones so the client can prompt for repair.
8. **Managed bodies remain the one unsigned executable path.** With origins pinned, freshness enforced and context echoed, the only remaining gap from round three is authenticity of the body itself: `sha256` is still computed over the same response, so it proves integrity of the transfer, not origin. Either sign skill, workflow and tool-guide bodies with the release key ring, or record in this plan that TLS plus bearer authentication is the accepted trust boundary for managed content and that package signing deliberately does not extend to it.

### Observed while reading, outside the five topics

Each context-aware workflow or tool-guide request now performs one Supabase RPC per enabled capability, sequentially, after the base entitlement RPC — four to five round trips at a 10-second timeout each for a project with core, a provider and an optional package, on a call an agent makes at the start of a turn. Consider authorizing the set in one RPC.

### Assessment

The security-shaped items from round three are genuinely closed, and the sign-in state machine is now the strongest part of this surface. What remains in these five topics is concentrated in session lifecycle rather than in cryptography: refresh races can sign a working user out mid-install (1), there is no way to leave or change an account (2), and an approved installation can silently finish on a different account's authorization (4). Items 6 and 7 are the two that will be visible to a real user first — 6 would break every registration email if the allowlist was not updated with the state parameter, and 7 turns a revoked optional package into a core outage. I would close 1, 4, 6 and 7 before the next trial, 2, 3 and 5 in the same pass, and decide 8 explicitly rather than leaving it implied.

### Round-four correction tracking — source only

| Item | Status |
| --- | --- |
| 1 — refresh race | **Fixed.** Refreshes are serialized per account-service instance, re-read the stored session inside the critical section, reuse a session another refresh already rotated, and use compare-and-set checks before deleting or storing. Sign-out/account replacement during an in-flight refresh is not undone. |
| 2 — sign-out/account switch | **Fixed.** A command and panel action clear both the account session and pending callback state while preserving local projects and installed capabilities. Signing in again selects another account. |
| 3 — invalid expiry | **Fixed.** Non-finite expiry records read as signed out. Refreshed expiry is also bounded to 1–86400 seconds. |
| 4 — operation/account binding | **Fixed.** The operation scope already records the approving subject; its gateway session provider now verifies that subject on every token fetch and fails with localized `capability_account_changed` if the account changes. Confirmation rechecks the same guarded JWT parser. |
| 5 — unsafe JWT decode | **Fixed.** A shared fail-closed parser requires exactly three JWT segments and a non-empty string `sub`, mapping all structural/JSON failures to `capability_account_unavailable`. |
| 6 — redirect allowlist | **Release gate, not repository code.** Before deployment, verify the Supabase redirect configuration accepts the state-bearing callback and that the returned URI preserves its query. No live configuration was changed in this pass. |
| 7 — revoked optional context | **Fixed locally.** Context endpoints retain the core body, omit an unauthorized/revoked/missing optional release, and return its exact id, version and bounded reason. The client verifies that accepted plus dropped entries exactly partition its request, so omission cannot be hidden. A failed `editorlm.core` authorization remains fatal. |
| 8 — body authenticity | **Decision already recorded.** Track 13 explicitly accepts request-time assembly and TLS/deployment authority; response digests are transfer-integrity checks, not signatures. Changing this requires a separate approved publishing architecture. |

Focused evidence: TypeScript compile passed; 9 account/context gateway tests and
3 managed-context service tests passed. Full-suite totals are updated only after
the remaining audit groups are handled. No release, deployment or live redirect
change was made. The next correction group is round five, managed-content behavior.

## Review comments, round five — managed-content channel (audit topics 5–9)

Scope: only the second audit group — the trust model of returned managed bodies, consistency across the five gateway clients, `expiresAt` semantics, `authorizeSkill` behaviour against real local state, and how host readiness is recorded and consumed. Files read: `src/gateway/skillGatewayClient.ts`, `projectWorkflowGatewayClient.ts`, `projectToolGuideGatewayClient.ts`, `impairmentScheduleGatewayClient.ts`, `embeddingGatewayClient.ts`, `transportPolicy.ts`, `src/capabilities/service.ts`, `trust.ts`, `src/core/agentReadiness.ts`, `src/integrations/editorLmBridge.ts` and the matching service routes. The first audit group (session, identity binding, callback, settings scope) was covered in round four; re-checked at 17:49, all five of those findings are still open in the tree.

### Confirmed good in this group

All five clients now share the same transport policy — pinned origin, `redirect: "error"`, a 120-second timeout, a bounded read, one 401 refresh-and-retry — and four of them check the content type before parsing. Managed bodies are digest-checked, version-checked against `minimumClientVersion`, and matched to the request id; workflow and tool guide additionally require the service to echo the exact host and capability set that was sent, and that set is read from local project state rather than from agent parameters. `authorizeSkill` isolates damage correctly: a package's envelope is verified only when that package claims the requested name, so a corrupt optional cache cannot block core skills, and a name claimed by two packages fails as `capability_skill_collision`. Readiness is stored in separate per-host files, so two hosts cannot overwrite each other, and it is recorded only after a managed skill actually returns.

### Findings requiring correction

1. **`boundedJson(...).catch(() => ({}))` on the success path hides transport and size failures.** The skill, workflow, tool-guide and schedule clients swallow every read error — an oversized body, a truncated stream, invalid JSON — into `{}`, which then fails shape validation and is reported as "EditorLM received an invalid … response". A real "response too large" or a dropped connection is therefore indistinguishable from a malformed service payload, in the one path where the agent needs to know whether to retry. In the schedule client this also makes the explicit `JSON.stringify(payload).length > 2_000_000` guard unreachable, because the reader caps at the 1 MB default first — two different intended limits in one function. Tolerate an unparseable body only on the error path, and pass one deliberate limit per endpoint.
2. **The embedding client is the only one that does not check the response content type** before parsing, although it applies the rest of the shared policy. Align it with the other four.
3. **`requireFreshManagedBody` hard-codes the service's current TTL.** It rejects any body whose expiry is more than 16 minutes ahead while the service issues exactly 15, and it rejects an already-expired body outright. A future increase of the service TTL, or a client clock a few minutes behind the server, turns every skill, workflow and tool-guide load into `managed_content_expired` — a client-side outage produced by a server-side constant, with no negotiation between them. Bound the acceptance by the response's own age or by a generous skew, and keep the hard rejection for genuinely expired bodies. Note also that nothing caches these bodies, so the managed channel is online-only by design; that is fine, but it should be stated in the plan rather than inferred.
4. **A missing optional envelope surfaces as a raw filesystem error.** `authorizeSkill` calls `verifyCachedRelease`, which reads `envelopes/<id>@<version>.json`; when the version recorded in project state has no envelope — a pruned cache, a project folder restored onto another machine, a profile belonging to another account — the `ENOENT` escapes `get_skill` unmapped, carrying a local path, instead of the defined repair route the plan requires for damaged or missing assets. Map missing and invalid caches alike to `capability_cache_integrity_invalid` and point the user at repair.
5. **Every skill load requires a live capability authorization for its owning release, including core.** `authorizeSkill` ends with `gateway.authorize(owners)` unconditionally, so loading any core skill depends on `editorlm.core@<version as recorded in the project>` still being published at that moment. If core is superseded and the previous release revoked before a client has updated its packages, skill loading stops in every project of that client — not only optional work. Decide the intended coupling and record it: either core skills ride on the base skill entitlement only, or a supersede must never revoke a release that clients may still hold.
6. **Host readiness is proven by a file the agent itself can write.** `recordAgentReadiness` writes `.editorlm/state/agent-readiness-<host>.json` inside the project, and `completeSetup` and `isHostReady` treat that file as evidence that the host loaded a managed skill through the bridge. Both agents have ordinary write access to the project tree, so the "verified host" completion gate can be satisfied by writing one JSON file, with no skill load and no MCP connection at all. Keep the observation in extension-owned storage — global storage keyed by project — so that only the extension can produce it.
7. **Readiness is compared as wall-clock time on one machine.** `skillLoadedAt`, `enabledAt` and `applyingAt` are all `Date.now()` values, and completion requires the observation to be at or after the operation. A backward clock correction between apply and the first skill load makes a genuine observation look stale, and the user can never finish setup; the only feedback is `capability_agent_connection_required`. Record the operation id alongside the observation and compare identities, or use a monotonic counter, rather than comparing timestamps.
8. **A malformed readiness file fails the flow instead of reading as "not ready".** `readAgentReadiness` rethrows anything that is not `ENOENT`, and `isHostReady` calls it without a guard, so a truncated file — an interrupted write, a user edit — breaks completion and the disable path with an unmapped error rather than simply reporting the host as not yet connected.
9. **Managed bodies are still unsigned.** Restated only to keep the decision visible: with origins pinned, freshness enforced and context echoed, the body digest still proves transfer integrity rather than origin, and this is now the only unsigned content the agent executes. The round-four request stands — sign the bodies or record the accepted trust boundary in this plan.

### Assessment

This group is in better shape than the session group: the transport policy is genuinely uniform and the skill-membership logic behaves correctly against damaged and forged local state. The two findings I would not ship past are 6 and 5 — the completion gate is currently satisfiable by the very agent it is meant to verify, and core skill loading is coupled to the publication status of an exact core release. Items 1, 3 and 7 are the ones most likely to produce a confusing support case: a user whose skills stop loading because of a clock, a TTL change, or a size limit will see the same generic "invalid response" text in each case.

### Round-five correction tracking — source only

| Item | Status |
| --- | --- |
| 1 — swallowed success-read errors | **Fixed.** Success responses preserve bounded-read, truncation and JSON errors. Only error-response bodies may fall back to an empty safe object. Schedule has one deliberate 2 MB byte bound rather than conflicting 1/2 MB checks. |
| 2 — embedding content type | **Fixed.** A successful embedding response must be JSON before shape parsing. |
| 3 — hard-coded 16-minute TTL | **Fixed.** Acceptance allows five minutes of clock skew and service TTLs up to 24 hours; genuinely stale or effectively permanent bodies fail. Bodies are not cached: managed content remains intentionally online-only. |
| 4 — missing envelope path leak | **Fixed.** Missing, malformed or unverifiable cached envelopes map to `capability_cache_integrity_invalid`, never a raw filesystem/JSON error. |
| 5 — exact core release authorization | **Publishing policy.** Core skill loading continues to authorize the signed release recorded by the project. A core release supported by any distributed client must not be revoked until that client is retired; emergency revocation intentionally fails closed. This must be part of publication/revocation review, not bypassed in client code. |
| 6 — project-writable readiness | **Fixed.** Observations moved to extension-owned application storage keyed by project identity. The project contains no readiness proof. |
| 7 — wall-clock comparison | **Fixed.** Each provider release records its installing operation id; readiness records that identity and completion compares ids, so clock corrections and partial-provider retries do not invalidate a genuine observation. |
| 8 — malformed readiness | **Fixed.** Missing or malformed extension-owned observations read as not ready and route through the existing connection instruction. |
| 9 — body signatures | **Same approved decision as round four item 8.** No duplicate work or changed claim. |

Focused compile and gateway/readiness/capability-service tests are run before this
group is closed. The next correction group is round six, managed-service behavior.

## Review comments, round six — the managed service (audit topics 10–14)

Scope: audit group ג only — package-based entitlement on the service, context-aware bodies, manifest-versus-package consistency, health, and the asset surface. Files read: `gateway/skill-service/app.py`, `skill_store.py`, `capability_routes.py`, `capability_store.py`, `capability_resolution.py`, `capability_assets.py`, `manifest.json`, `workflow/WORKFLOW.md`, `tool-guide/TOOL_GUIDE.md`, plus `authorize_skill_request` and `authorize_capability_request` in the migrations. The body-selection behaviour below was checked by rendering the workflow and tool guide through `SkillStore` for a core-only project and for a medical one; nothing was deployed and no request was sent to the live service.

### Confirmed good in this group

Capability-scoped body selection works as intended: `capability_sections` strips every `<!-- capability:… -->` block whose id is not in the authorized set and fails the load if any marker survives, and a core-only render of both documents contains no medical routing and no `search_impairment_schedule` reference at all — the round-three defect is genuinely closed, not just re-worded. The client no longer decides which skills need a capability header: `capability_for` resolves the owner from the manifest and the bridge always sends the resolved release version. Catalog transport validation re-checks base64 canonicality, payload size, SHA-256, signature length, key-id agreement, identity, category and release status, and fails the whole response rather than silently returning fewer packages; resolution compares versions numerically, orders dependencies post-order, and rejects cycles, conflicts and incompatible targets; asset paths reject traversal, control characters, trailing dots and Windows reserved names, and the download handler re-authorizes, refuses symlinks, and verifies size and digest before streaming. The service logs no request content, disables the docs endpoints, and returns only `{"error": code}`.

### Findings requiring correction

1. **Per-skill `minimumClientVersion` is dead configuration.** `SkillStore.load` reads `minimum = self.manifest["minimumClientVersion"]` — the manifest-global value — and never looks at the per-skill field, although both medical entries declare one and although `load_project_workflow` and `load_project_tool_guide` do honour their per-record value. Today the two values coincide at 1.3.0, so nothing is visibly wrong; the moment one skill needs a newer client, the declaration will be ignored, `client_update_required` will not fire, and old clients will receive a body they cannot execute. Read the per-skill value with the global as fallback, exactly as the two document loaders do.
2. **An optional skill without a `capability` field is served to everyone.** `capability_for` returns `editorlm.core` whenever the field is absent, so the entitlement gate depends on remembering to annotate each new skill. That is the same fail-open shape as the hardcoded name list it replaced, only quieter — a publication that forgets one line hands an optional package's instructions to every entitled account. Require an explicit owner for every manifest entry (or validate against a fixed core allowlist at load time) and raise `invalid_skill_manifest` when it is missing.
3. **"catalogVersion" means three unrelated things and nothing detects drift.** The skill manifest carries `catalogVersion: "21"`, which `/healthz` reports; the capability catalog computes its own `catalogVersion` as a content SHA-256 of the entitled entries; and the client writes a hardcoded `catalogVersion: "2"` into each project's `managed-skill-stubs.json`, where it has never changed and is compared to nothing. So there is no mechanism anywhere that notices when the skill set the service serves diverges from the envelopes a project advertises — which is the class of failure that produced the duplicate-envelope trial bug. A skill added on the service is invisible to existing projects, and one removed is discovered only when the agent gets a 404 mid-task. Give the three fields distinct names and make one of them a real comparison the client performs at refresh.
4. **Core health depends on optional dataset contents, and covers only one skill.** A missing `law/` directory is handled — `schedule_store` becomes `None` and health reports `"unavailable"` — but a present-and-damaged schedule manifest whose `datasetVersion` is not a string raises and turns `/healthz` into 503 for the entire service, including core skills that do not touch the schedule; that is the same coupling the plan explicitly asked to avoid, one level deeper. In the other direction, health loads exactly one skill (`editorlm-project-subject`) plus the workflow and the Windows tool guide, so a body that has grown past `MAX_BODY_CHARACTERS`, an unreadable file or a bad `directory` entry in any other skill stays invisible until a user asks for that skill. Make the optional dataset non-fatal in every branch, and load every manifest-declared skill in a readiness check.
5. **Capability traffic and agent skill loads share one 60-per-minute budget, and failures count.** Every capability endpoint runs `validate()` → `authorize_skill_request`, which increments the same per-account counter used by `get_skill`, and that includes the catalog, `/resolve`, `/authorize` (called twice per operation) and *each asset download*. A multi-package install with several assets can therefore exhaust the budget the agent needs to load skills, and the resulting 429 `skill_rate_limited` is mapped by the capability client to `capability_service_unavailable`, so neither the user nor the log says "rate limited". Give installation traffic its own bucket or exempt it, do not count rejected requests, and surface 429 as its own localized message.
6. **Content faults are reported as outages.** Every `RuntimeError` from the store — `skill_body_too_large`, `invalid_skill_manifest`, `skill_body_unavailable` — becomes 503 `skill_unavailable`, indistinguishable in the client and in monitoring from the service being down. An editorial change that pushes one skill past the size limit will look like an infrastructure incident. Separate content errors from availability errors.
7. **`skills/hebrew-docx-generation/` is still unregistered.** It exists on the service but has no manifest entry, so `get_skill` answers 404 for it and no other skill includes it by reference. Register it or delete it; leaving unreachable instruction content in the served tree invites it being edited as if it were live.
8. **`host` is authorized and echoed but selects nothing.** Both documents are host-independent today, yet each body announces itself as "for agent host `X`", and the client enforces the echo — so the contract implies a host-specific variation that does not exist. Either add host-conditional sections where the guidance actually differs (Codex palette entries, the Claude `.mcp.json` route) or drop the claim from the preamble until it does.

### Smaller observations

`compatible()` tests `{"os": os, "arch": arch} in payload["targets"]` by exact dictionary equality, so adding any field to a target entry in a future envelope silently hides that release from resolution rather than failing loudly. `/resolve` returns a `relativeUrl` per asset that the client deliberately ignores in favour of deriving the path itself — worth keeping that comment in the client, since the field's presence invites the opposite. The catalog sorts entries lexicographically before fingerprinting, which is fine for a hash but must not be reused as version ordering.

### Assessment

The service side of the capability channel is well built, and the context-aware bodies now behave as the plan requires — I verified that by rendering, not by reading. What is left in this group is mostly fail-open defaults and mislabelled failures: an unannotated skill is treated as core (2), a per-skill compatibility declaration is ignored (1), content faults look like outages (6), and rate limiting silently borrows from the agent's budget (5). Item 3 is the one I would treat as structural rather than cosmetic — three fields named `catalogVersion` with three meanings, and no drift check between the served skill set and installed project envelopes, is how the last user-trial failure reached a user. I would close 2, 3 and 5 before the next trial and take 1, 4, 6, 7 and 8 in the same service pass.

### Round-six correction tracking — source only

| Item | Status |
| --- | --- |
| 1 — per-skill minimum | **Fixed.** A skill's `minimumClientVersion` overrides the manifest-wide fallback, matching workflow/tool-guide behavior. |
| 2 — missing owner defaults to core | **Fixed.** Every current entry declares an explicit owner, including core; a missing/invalid owner is `invalid_skill_manifest`. |
| 3 — three catalog versions/drift | **Partly fixed and linked to round ten item 4.** The service field is now `skillCatalogRevision`; the local file names its `envelopeFormatVersion`; signed package `catalogVersion` remains the capability-catalog fingerprint. The substantive signed-declaration/envelope comparison is implemented with project activation, where both inputs are available, rather than duplicated here. |
| 4 — health coupling/coverage | **Fixed.** Health loads every declared skill and both shared documents. Optional schedule construction and malformed dataset metadata remain non-fatal and report `unavailable`. |
| 5 — shared request budget | **Fixed in source, deployment pending.** Capability transport now uses a separate entitlement-only RPC and never consumes the 60/minute managed-skill budget; exact per-release authorization still applies. New migration `202609040002_capability_transport_authorization.sql` is mirrored in the test Supabase tree. It was not applied live and must deploy with the service change. |
| 6 — content fault as outage | **Fixed.** Known manifest/size/section faults return bounded `managed_content_invalid` with status 500; content availability failures retain their endpoint-specific 503 code. No filesystem detail is returned. |
| 7 — Hebrew DOCX directory | **No code correction.** The directory is empty and therefore is not unreachable instruction content or a repository artifact. DOCX guidance is intentionally owned by the Finalize skill references. Do not manufacture a duplicate skill. |
| 8 — host claim | **Clarified.** Host remains security/context input and is echoed for binding. The wrapper now says the current body text is shared by both hosts rather than claiming host-specific selection. |

Service evidence: 45 Python tests pass after adding explicit-owner and per-skill
minimum coverage. The new migration is source only; production still uses the
previous capability route until a separately approved coordinated deployment.
The next correction group is round seven, database authorization and publication.

## Review comments, round seven — database and entitlements (audit topics 15–18)

Scope: audit group ד only — the provisioning chain, RLS and `security definer` exposure, immutability and revocation, and production migration ordering. Files read: all nine migrations under `gateway/supabase/migrations/`, `gateway/supabase/tests/capabilities.sql`, the generated `release/capabilities-1.4.0/publication.sql`, and the two service functions that consume them. Nothing was executed against any database; the `.test-supabase` copy was compared byte-for-byte with `gateway/supabase` and is currently identical, so the recorded pgTAP results describe the schema that would be deployed.

### Confirmed good in this group

The capability tables are closed twice over: row-level security is enabled and no policy exists, and every grant to `anon` and `authenticated` is revoked, so the only read path is the two `security definer` functions, each with `set search_path = public`. `authorize_capability_request` and `list_capability_releases` both require an active account, an enabled and unexpired `skill_entitlements` row, an active catalog entry, and an eligible and unexpired entitlement before they consider release status, and both exclude anything not `published` or `superseded`. Release rows are immutable against UPDATE and DELETE — identity, envelope and `published_at` cannot change, and a revoked release cannot return to published — and the pgTAP suite asserts exactly those properties plus expiry, suspension, idempotent re-provisioning, and that re-provisioning never re-enables an eligibility an operator disabled. The provisioning trigger fires on insert *and* on a status change to active, so an invited account that is later activated is provisioned without a manual step; the invitation-only signup behaviour is preserved and asserted.

### Findings requiring correction

1. **The immutability guard is row-level only, so `TRUNCATE` bypasses it.** `guard_editorlm_capability_release` is declared `before update or delete … for each row`; `truncate public.capability_releases` is not an UPDATE or a DELETE and fires no row trigger, so the whole release history can be removed by the same owner or service role that runs deployments — the role that actually applies migrations. The pgTAP assertions cover UPDATE and DELETE only, which is why the gap is invisible. Add a `before truncate … for each statement` trigger that raises the same `capability_release_immutable`.
2. **Nothing in the repository can revoke or supersede a release.** The status column accepts `revoked`, `superseded` and `restricted`; the guard makes revocation irreversible; both service functions honour it. But the generated publication SQL always writes `published` and never marks the previous version of the same capability `superseded`, and the only statement anywhere that sets `revoked` is inside the pgTAP test. The plan's revocation acceptance case and its rollback rehearsal both assume an operator can revoke a release, so this is a missing tool rather than missing prose: write a revoke/supersede script with the same verify-then-emit shape as `prepare-capability-publication.cjs`, and name it in the release runbook alongside publication.
3. **A new capability's entitlement backfill exists only in generated SQL.** The account trigger grants every capability that is active in the catalog *at the moment the account becomes active*, and `publication.sql` separately backfills active accounts for the capability it publishes; between them the normal path is covered. Nothing enforces that at the database level, though — a catalog row inserted by any other means leaves every existing account without an entitlement, and the only symptom is `capability_entitlement_required` with no indication of why. Mirror the account trigger with an `after insert on public.capability_catalog` trigger that backfills active accounts, so the invariant lives with the data rather than in a script.
4. **Signup provisioning is split across two migrations and coupled only by a trigger.** `create_editorlm_account_for_user` still writes `editorlm_accounts` and `embedding_entitlements` and nothing else; the `skill_entitlements` row that every managed-skill request requires is produced by the capability migration's `on_editorlm_account_capability_eligibility` trigger. Read on its own, the signup function looks complete and is not, and any later edit that recreates it or the accounts table can break the coupling while the pgTAP suite — which asserts the outcome, not the mechanism — still passes for the wrong reason. Consolidate provisioning into one function, or at minimum add a pointer comment in the signup migration.
5. **The publication script's safety is a property of a trigger in another file.** Each release is written with `on conflict (capability_id, version) do update set signed_envelope = excluded.signed_envelope`. This is in fact safe today — identical bytes make it a no-op, changed bytes are rejected by the guard, and a revoked release stays revoked because `status` is not in the SET list — but a reader of the script sees an unconditional overwrite of signed release bytes, and any future weakening of the trigger turns it into one. Make the intent local: `do nothing`, or a `do update … where capability_releases.signed_envelope = excluded.signed_envelope`.
6. **Every active account is eligible for every active capability, including the medical package.** That matches the approved beta decision — eligibility is not activation, and the law assets still require local project activation — but it means the download entitlement for the medical data is granted to every account that reaches active, and `eligible` is the only lever: there is no column distinguishing a default-free capability from one that requires purchase. When the medical package becomes a paid add-on, the change will be a rewrite of the provisioning trigger plus a corrective backfill over accounts already granted, not a policy setting. Record that dependency in the Accounts and Billing track now, while there are no customers to migrate.

### Smaller observations

`.test-supabase/supabase` is currently byte-identical to `gateway/supabase`, which is what makes the pgTAP evidence meaningful; nothing enforces that, so a drift check belongs in the release procedure. The pgTAP suite asserts table privileges for `capability_releases` and `account_capability_entitlements` but not for `capability_catalog`. The trigger on `editorlm_accounts` fires for every status change, not only activation, which is harmless because the function returns early, but it means an account row updated frequently re-runs two inserts.

### Assessment

This is the most carefully built layer reviewed so far: the authorization functions are conservative, the tables are closed by two independent mechanisms, and the assertions cover the properties that matter. The open items are about completeness of the guarantees rather than their correctness — immutability that a `TRUNCATE` can undo (1), a revocation model with no way to invoke it (2), and an entitlement invariant that lives in a generated script instead of the database (3). Items 1 and 2 should be closed before the production migration is approved, since both concern what happens after something goes wrong; 3, 4 and 5 belong in the same migration pass, and 6 is a decision to record rather than code to write.

### Round-seven correction tracking — source only

| Item | Status |
| --- | --- |
| 1 — TRUNCATE bypass | **Fixed in migration source.** A statement-level trigger blocks `TRUNCATE` with `capability_release_immutable`; pgTAP covers it. Deployment is pending. |
| 2 — revoke/supersede operation | **Fixed.** `prepare-capability-status.cjs` verifies a signed local release identity and emits only a guarded one-way transaction. It never connects to the database. The Windows operations runbook now places it beside publication and requires post-change verification and the core compatibility gate. |
| 3 — catalog entitlement invariant | **Fixed in migration source.** An `after insert` catalog trigger idempotently provisions every active account. Generated publication SQL is no longer the only enforcement point. Deployment is pending. |
| 4 — split signup provisioning | **Clarified without rewriting deployed migration history.** The new migration adds a database comment on `create_editorlm_account_for_user` pointing to the account-status eligibility trigger. PgTAP continues to assert the combined outcome. |
| 5 — publication overwrite syntax | **Fixed.** Retrying publication now uses `on conflict ... do nothing`; it cannot rewrite bytes or reactivate/change status even if a trigger is later weakened. |
| 6 — universal beta eligibility | **Approved beta behavior, future dependency recorded.** The Accounts and Billing A1 plan now requires an explicit product/grant model and deliberate migration before any paid capability. Local activation remains opt-in today. |

Smaller observations also closed where useful: pgTAP now asserts catalog table
privacy, and a Node release test requires the test Supabase tree to be byte-for-byte
identical to the deployable tree. Database corrections share the source-only
`202609040002` migration; nothing was applied live. The next correction group is
round eight, host registration, locks and uninstall.

## Review comments, round eight — host registration, ownership, locks and uninstall (audit topics 19–22)

Scope: audit group ה only. Files read: `src/integrations/claudeMcpRegistration.ts`, `claudeMcpConfig.ts`, `codexMcpRegistration.ts`, `codexMcpConfig.ts`, `codexMcpOwnership.ts`, `registrationInventory.ts`, `uninstall.ts`, `src/shared/atomicReplace.ts`, and the bridge pair `src/integrations/editorLmBridge.ts` / `src/mcp/bridgeClient.ts`. Nothing was registered, written or uninstalled; no VS Code or agent host was run.

### Confirmed good in this group

Both registration paths use the same discipline and it is a good one: a pending receipt naming the before-hash, the after-hash and the resulting ownership state is written *before* the host configuration is touched, so an interrupted write is reconciled on the next run by hashing what is actually on disk — matching either side resolves, matching neither raises a conflict rather than clobbering. Ownership is an external receipt, never inferred from the server name; a foreign `editorlm` entry, or one whose hash does not match the receipt, fails as a collision instead of being overwritten. Writes are staged and renamed with `wx` temporaries at mode 0600, with an fsync and a Windows retry loop, and a concurrent external edit is detected between preparation and write. The shared Codex registration is genuinely lease-based: each project holds a lease, the medical tool permission is the union of live leases, a disabling project cannot rewrite another project's command or executable, and the entry survives while any lease remains. Uninstall runs without VS Code, an account, the bridge or the server; it removes only entries belonging to the same installation, keeps a Claude registration while another entry references the same project, never recreates a project directory that no longer exists, and records actionable failures in `cleanup-result.json`. On the bridge, every request is checked for the shared secret, a single-root workspace, workspace identity against the request's `projectRoot`, workspace trust, and a host that the project has actually selected; the client rejects schema-1 descriptors, honours the expiry, filters by workspace and tries the newest live bridge first, and the server caps an inbound line at 20 MB.

### Findings requiring correction

1. **Uninstall ownership is keyed to the version-specific extension path.** `trackRegistration` stores `context.extensionPath`, which VS Code makes version-specific (`…/editorlm.editorlm-1.4.2`), and `cleanupInstallation` removes only entries whose stored path resolves to the path it was given. The stable identity — host plus owner, where the owner contains the global-storage path — is already correct; only the cleanup key is not. Two consequences follow, in opposite directions, and both need a real-host check rather than an assumption: an installation updated from one version to the next leaves every entry recorded before the update pointing at a folder that no longer exists, so a later uninstall skips them and leaves both hosts registered against a removed extension; and if VS Code runs the old version's `vscode:uninstall` hook while replacing it, that hook matches those same entries and removes registrations the updated extension still needs. Key cleanup on a stable installation identity and keep the current path as data.
2. **Stale locks are undiagnosable and have no recovery path.** `claude-mcp.lock` in the project, `inventory.lock` in the registration root, and `config.toml.editorlm.lock` beside the user's Codex configuration are all bare `wx` files with no contents. A crash or a killed extension host leaves any of them in place permanently, after which every registration, deselection and uninstall for that scope fails with a raw `EEXIST` that names a path the user has never heard of. The capability manager already solves this properly — it writes an `owner.json` with the pid and operation id and has an explicit recovery guard — so the fix is to reuse that shape here, not to invent one. Deliberately refusing to steal a lock is right; leaving the user no way to see who holds it is not.
3. **The registration error codes never reach the user.** `claude_mcp_registration_collision`, `claude_mcp_recovery_conflict`, `claude_mcp_concurrent_edit`, `claude_mcp_unsafe_file`, `claude_mcp_receipt_invalid` and `codex_mcp_recovery_conflict` are all defined, thrown at exactly the right moments, and absent from both the manager's safe-error set and `capabilityMessages.ts` — only `claude_router_collision` and `codex_mcp_ownership_conflict` are listed. So the two most likely real-world outcomes, a user who edited `.mcp.json` and a machine that crashed mid-registration, both present as "Installation failed." Add them to the safe set with localized text that names the file and the action.
4. **A lost ownership receipt strands the registration in both directions.** If `.editorlm/state/claude-mcp.json` is gone while `.mcp.json` still carries our entry — a cleaned project, a folder copied to another machine, a restored backup — removal takes the `!receipt.ownedHash` branch and reports `{status: "removed"}` while the entry stays in the file, and a fresh registration fails as a collision because the key exists with no previous hash. The user is told the registration was removed when it was not, and cannot re-register without hand-editing. Adopt an existing entry when it is byte-identical to what we would write, and return a distinct "not owned" result instead of "removed" when the receipt is missing.
5. **EditorLM leaves its own files in the user's Codex directory after uninstall.** `updateOwnedCodexRegistration` keeps `config.toml.editorlm-receipt.json` next to the user's configuration after the last lease is removed, and a crashed run also leaves `config.toml.editorlm.lock` there. The plan's uninstall case requires that provider applications and their configuration are preserved, which they are — but leaving two EditorLM-named files in `~/.codex/` after the product is gone is not clean removal. Delete the receipt when the owners map becomes empty, and remove a lock the same run creates.
6. **Bridge descriptors from a crashed extension host linger for their full seven days.** `dispose()` unlinks the descriptor on a graceful shutdown only; after a crash the file stays in the shared registry and every subsequent MCP call walks it, attempts a connection to a pipe that no longer exists, and moves on. Nothing is unsafe — the secret is inert once the pipe is gone and the file is 0600 — but each agent call pays for it and the registry accumulates. Remove descriptors whose owning pid is gone when the bridge starts.

### Smaller observations

`project_capabilities` is answered before the host-enabled check, so a caller with the secret can read the project's capability state for a host the project has not selected; that is harmless today but is the one method that skips the gate. Registering with Claude rewrites the whole `.mcp.json` through `JSON.stringify(…, null, 2)`, so the user's own formatting of that file is normalized on first use. Removing the Codex section also removes any comment lines the user placed inside our table, since TOML makes them part of it. `atomicReplace` syncs the file but not its directory, so the receipt-before-config ordering the recovery protocol relies on is not guaranteed across a power loss — already acknowledged in this plan, and worth leaving acknowledged rather than implied.

### Assessment

This is careful work: the two-phase receipt, the lease model and the collision-over-clobber default are exactly right for editing files that belong to the user and to other tools. Everything I found sits around the edges of that core rather than inside it. Item 1 is the one that can silently produce a wrong end state on a normal upgrade path and should be settled with a real-host observation before the next trial; item 3 is the cheapest large improvement, since the machinery to explain these failures already exists and simply is not wired to them; 2, 4, 5 and 6 are recovery and hygiene, and all four are the kind of thing a user only meets after something else has already gone wrong.

### Round-eight correction tracking — source only

| Item | Status |
| --- | --- |
| 1 — version-specific uninstall identity | **Fixed locally.** Inventory schema 2 stores a stable installation-family id derived from the registration root and extension id with the version suffix removed; it keeps the exact path as diagnostic data. Cleanup from a later version matches earlier registrations, while an unrelated extension path does not. Native VS Code update/uninstall-hook ordering remains an evaluation gate. |
| 2 — opaque stale locks | **Fixed.** The three registration locks use a shared owner record (`pid`, operation, timestamp), serialize recovery with a second guard, reclaim only dead/ownerless unchanged locks, and never steal a live one. User-facing failures expose a code, not a path. |
| 3 — hidden registration codes | **Fixed.** Claude/Codex collision, recovery, concurrent-edit, unsafe-file, invalid-receipt and busy codes are preserved by the manager and localized in English/Hebrew. |
| 4 — lost Claude receipt | **Fixed.** Registration adopts only a byte-equivalent canonical EditorLM entry. Removal without a receipt returns `not-owned`; cleanup retains the intent as a failure instead of claiming removal or editing the file. |
| 5 — Codex residue | **Fixed.** The final Codex lease removes the ownership receipt after the configuration transaction commits; locks created by a completed run are removed. User configuration remains untouched outside the owned table. |
| 6 — crashed bridge descriptors | **Fixed.** Bridge startup removes only regular, correctly named descriptors whose recorded owning PID is demonstrably gone. Live, malformed, linked and concurrently changed entries are not guessed at and still expire normally. |

Focused compile/registration tests cover dead versus live locks, stable versioned
cleanup identity, exact Claude adoption and not-owned removal. The host-gate smaller
observation is handled with the agent-boundary group (round twelve). Native VS Code
upgrade/uninstall and provider discovery are still required. The next correction
group is round nine, transactions and recovery.

## Review comments, round nine — transactions, state and recovery (audit topics 23–27)

Scope: audit group ו only. Files read: `src/capabilities/manager.ts`, `state.ts`, `ownedAssets.ts`, `projectState.ts`, `download.ts` and the handler side of `service.ts`. Nothing was installed or executed; the state transitions below were traced by reading the journal, the installed-state commit and the asset receipts together.

### Confirmed good in this group

The commit point is unambiguous and correctly placed: `installed.json` is written under the profile lock, and an operation that crashes after the commit but before its journal save is recognised on the next run and reported from the committed state instead of being repeated or rolled back. Rollback is re-attempted rather than assumed: a failed rollback records `managed-rollback-requires-repair`, and the next execution of the same operation retries it under the same lock. Cross-profile serialization is real — one lock directory for the whole capabilities root, with an `owner.json` carrying pid and operation id — and dead-owner recovery is itself serialized by a second lock so two recoveries cannot delete each other's freshly acquired lock; no age-based stealing anywhere. Asset ownership is the strongest part: a file is only replaced when its bytes still match the receipt, a user-modified managed file fails as `capability_asset_modified` unless the operation is an explicit repair, an unowned file is never adopted, a backup is taken before any replacement, a concurrent edit is detected between staging and rename, and rollback refuses to delete or restore anything whose hash does not match the recorded before-state. Cache repair quarantines the damaged copy rather than deleting it, and restores it if the replacement cannot be put in place.

### Findings requiring correction

1. **Deselect-then-retry dead-ends on an idempotency conflict.** A retry after a pending-provider failure is created as `install(pending, "<operationId>_retry", …)`, and the operation id is `digest({scope, idempotencyKey})` — so the retry id depends only on the original operation, not on which providers are still pending. The approved flow is exactly the one that breaks it: two hosts selected, both pending, the user retries once, then deselects one and presses "Resume installation" again. The second retry computes the same operation id, finds the existing journal entry, compares `requestDigest` — which now covers one provider instead of two — and fails with `capability_idempotency_conflict`, from which the wizard offers no way forward. Include the pending set in the retry key.
2. **A lock directory without `owner.json` can never be reclaimed.** `execute` creates the lock with `mkdir` and then writes `owner.json`; a crash between those two calls leaves a lock with no owner. Recovery reads `owner.json`, treats `ENOENT` as "nothing to reclaim", and returns without removing the directory, after which every future operation for that machine — every profile, every project, every window — fails as `capability_installation_busy` for ever. The window is small but the consequence is total and no message tells the user which directory to delete. Publish the lock atomically (write the owner into a temporary directory and rename it into place) or let recovery reclaim an owner-less lock under the recovery guard.
3. **Asset transaction records and backups are never pruned.** `installOwnedAsset` appends to `receipt.transactions[operationId]` on every install, update and repair, and only `rollbackOwnedAssets` ever pops entries — a successful operation leaves its record permanently, and `rollbackOwnedAssets` leaves the emptied array behind as well. Every replacement also writes a full copy of the previous bytes to `.editorlm-asset-backups/<uuid>` and nothing ever deletes one. For the medical package that is a 2.6 MB copy of the law file per update, inside the user's project; for OCR data it is a 1.1 MB copy per update, inside the shared Tesseract runtime directory, where EditorLM also keeps its receipt file. Prune committed transactions and their backups after a successful commit, keeping at most the last one per asset.
4. **Nothing reconciles the two state authorities.** The profile's `installed.json` holds the released packages and the pending flags; the project's `.editorlm/state/capabilities.json` holds hosts, enabled packages and its own `pendingReload` and `lastOperationId`. They are written in the same operations but never compared, and both are ordinary files a user can copy, restore or lose independently. A project restored onto a machine whose profile has no matching envelope produces a raw `ENOENT` out of `authorizeSkill` (already noted in round five); a profile that still holds the releases while the project state is gone silently reverts the project to core-only while its skill envelopes remain on disk advertising skills that will now be refused. Add a reconciliation check when the panel opens or a project refreshes, and route a divergence to repair rather than to whichever error surfaces first.
5. **`deselectPending` does not map lock contention.** It acquires the installation lock with a bare `mkdir` and no `EEXIST` handling, so pressing "Deselect and use connected agent" while another window is installing throws a raw `EEXIST` instead of the `capability_installation_busy` message that already exists for exactly this case.
6. **Recorded external effects are never shown.** Every handler carefully appends effects such as `provider:codex:configured-native-approval-pending` and `assets-and-installed-provider-extensions-retained` to the journal, and no surface reads them. After a failed or partially rolled-back operation the user is told only that installation failed, while the journal holds the precise list of what was left in place. Surface them in the wizard's failure state, at least behind a details toggle.

### Smaller observations

`commitInstalledState` merges releases by id and never removes one, so a disabled package remains in the profile's installed list — intended for retained caches and offline OCR, but it means `installed()` answers "installed" for packages a project has disabled, and any future logic that treats that list as "active" will be wrong. `readInstalledState` validates every stored release against the full contract on each read, so a single corrupt profile entry fails the whole file for every profile on the machine.

### Assessment

The transactional core does what the plan claims, and the asset layer in particular is the most defensive code in this repository — it consistently prefers refusing to act over guessing, which is the right instinct for files that belong to the user. The two findings I would fix before another trial are the ones where the product's own approved recovery path is what breaks: deselect-then-retry cannot complete (1), and a badly timed crash locks the whole machine out of installation with no diagnosis (2). Item 3 is a slow leak that only becomes visible after several updates, which is precisely when nobody will connect it to this code; 4 and 6 are about telling the user what the system already knows.

### Round-nine correction tracking — source only

| Item | Status |
| --- | --- |
| 1 — retry idempotency after deselection | **Fixed.** Retry identity hashes the original operation plus the current sorted pending-provider set, so changing that set creates a new, correctly scoped transaction without colliding with the prior retry. |
| 2 — ownerless installation lock | **Fixed.** Under the existing recovery guard, a lock directory whose owner publication was interrupted is reclaimed. A live or mismatched recorded owner is still never stolen. |
| 3 — transaction/backup accumulation | **Fixed.** After the installed-state commit, each handler removes that operation's rollback records and backups. Rollback removes its consumed backups and empty transaction map. Cleanup failure is non-destructive and recorded for repair rather than reversing a committed install. |
| 4 — profile/project reconciliation | **Linked to round ten items 2–4.** Reconciliation is implemented once at project-state/asset refresh, where missing state and signed declarations can be evaluated together; no second competing authority check is added here. |
| 5 — raw deselect lock contention | **Fixed.** `EEXIST` maps to `capability_installation_busy`. |
| 6 — invisible external effects | **Fixed.** Failure status appends localized, path-free descriptions of retained extensions/assets and required repair. Exact internal effects stay only in the local journal. |

Focused transaction/asset tests cover committed cleanup in addition to existing
crash, rollback and partial-provider cases. The next correction group is round ten,
project skill activation and state reconciliation.

## Review comments, round ten — project skill activation (audit topics 28–31)

Scope: audit group ז only. Files read: `src/project/projectAssets.ts`, `src/project/projectInitializer.ts`, `src/capabilities/projectState.ts`, and the refresh call sites in `src/capabilities/service.ts`. Nothing was written to any project.

### Confirmed good in this group

Envelope retirement is safe by construction: a previously written envelope is removed only when its path matches the managed pattern *and* its current bytes still hash to what EditorLM wrote, so a user's edits to a managed SKILL.md, and any file they added beside it, survive a package change. The Claude router is receipt-owned — `.editorlm/state/claude-router.sha256` — and a `CLAUDE.md` that is neither ours nor identical to what we would write raises `claude_router_collision` instead of being overwritten. Each host gets its own envelope tree (`.agents/skills` for Codex, `.claude/skills` for Claude Code) rendered from the same skill identity, so a workflow is advertised once per host. The project map is fully regenerated rather than parsed back, and its capability section states plainly that the local record is not proof of current service entitlement. Core envelopes shipped with the client are not registered a second time from the package's own declaration, which is the fix for the duplicate-registration trial failure, and it is in place.

### Findings requiring correction

1. **`AGENTS.md` is overwritten with no ownership check, on every capability operation.** For a Codex project, `refreshManagedProjectAssets` copies the packaged router straight over `AGENTS.md`; there is no receipt, no hash comparison and no collision error — the exact protections `CLAUDE.md` has. The one mitigation, `archiveLegacyRouterOnce`, runs only when the caller passes `archiveLegacyRouter`, which only `projectInitializer` does, and it writes the archive with `wx`, so it captures at most one earlier version and never again. Every capability install, enable, disable and rollback calls the refresh without that flag. A Codex user who keeps their own instructions in `AGENTS.md` — the normal place for them — loses that content silently and unrecoverably the next time they add a package. The plan's own acceptance case says an existing user `AGENTS.md` or `CLAUDE.md` is not overwritten; half of it is not implemented. Give the Codex router the same receipt and collision path as the Claude one.
2. **A missing `capabilities.json` silently means "Codex".** `readProjectCapabilities` returns `{hosts: ["codex"], enabled: {}}` when the file is absent, and `refreshManagedProjectAssets` immediately writes that value back to disk. So a Claude-only project whose state file is lost — a restored backup, a cleaned `.editorlm`, a folder copied between machines — becomes a Codex project on disk: the bridge starts rejecting `claude-code` as not enabled, `AGENTS.md` is created, and `.agents/skills` envelopes are generated for a host the user never chose. An absent state should be an explicit "not configured" that routes to setup, never an assumed host.
3. **Retirement depends entirely on `managed-skill-stubs.json`.** The removal loop iterates the previous manifest; nothing scans the envelope directories for managed files that are no longer expected. If that manifest is lost or fails its schema check — the same events as finding 2 — every envelope written earlier becomes permanent. After disabling the medical package the agent keeps discovering `editorlm-medical-*`, calls `get_skill`, and is refused by `authorizeSkill`; the plan's "disabled medical package" case assumes the opposite. Reconcile against the directories as well as the manifest, using the same hash-ownership rule.
4. **The bundled stub directory, not the signed declaration, decides which core envelopes exist.** Envelopes for core skills are generated by listing `resources/project-shell/skills/stubs`, while `authorizeSkill` grants only what the signed package declares. The two agree in this build, so nothing is visibly wrong; the moment a published core release drops or renames a skill, existing projects keep advertising the old envelope and the agent meets `capability_skill_not_enabled` mid-task. This is the client-side half of the drift problem raised for the service in round six — derive the core envelope set from the enabled package's signed declaration, or fail the refresh loudly when the two lists differ.

### Smaller observations

Three initialization decisions — the layout version, whether the legacy router is archived, and whether workspace settings are written as "clean" or "preserve" — are all keyed on whether `AGENTS.md` exists, which is a Codex-only artifact and never true for a Claude-only project; the paths that could act on that are currently guarded by the settings file, so this is a latent inconsistency rather than a live defect. Legacy language recovery likewise reads only `AGENTS.md`, so a Claude-only project with a lost settings file falls back to English instead of its previous policy. Whether both hosts really discover each workflow exactly once also depends on what the installed Claude Code reads: if it consumes `AGENTS.md` as well as `CLAUDE.md`, a both-hosts project hands it a second router pointing at a skills directory it cannot use — that belongs on the real-host trial checklist, since it cannot be settled by reading this repository.

### Assessment

The parts of this area that were rebuilt for the capability model are sound — hash-owned retirement, per-host envelopes, the regenerated map. The problems are all in what was inherited: the Codex router never received the ownership treatment the Claude router was given (1), and an absent project state still falls back to the pre-capability assumption that Codex is the host (2). Those two are related — both are places where "Codex" is still the implicit default — and both can destroy or misrepresent user state without an error. I would fix 1 before the next trial regardless of the rest, because a user's own `AGENTS.md` is not something the product can afford to overwrite, and 2 and 3 together in the same pass, since both are triggered by the same class of event: a project whose `.editorlm` state was lost.

### Round-ten correction tracking

| Finding | Resolution | Verification/status |
|---|---|---|
| 1 — unowned `AGENTS.md` overwrite | **Fixed.** Codex and Claude routers now use separate hash receipts and identical collision/removal rules. A user-modified router is preserved and refresh/reset stops with a defined collision instead of overwriting it. | Focused project and capability tests cover both selected-host layouts, owned updates and modified-router refusal. |
| 2 — missing state defaults to Codex | **Fixed.** Missing capability state is now `capability_project_not_configured`; only the trusted setup transaction may create the initial state from the user's selected hosts. Extension activation first identifies an initialized project and never invents a host. | Focused setup tests cover Claude-only, Codex-only and both-host initialization; ordinary uninitialized folders remain untouched. |
| 3 — retirement after manifest loss | **Fixed fail-closed.** Refresh also scans both native envelope trees. An unexpected `editorlm-*` envelope with no ownership receipt raises `managed_skill_manifest_missing`; it is never silently retained as active or deleted without ownership proof. | Focused envelope retirement tests cover owned removal and preservation of files beside a managed envelope. A missing receipt intentionally requires repair rather than unsafe guessing. |
| 4 — bundled list versus signed declaration | **Fixed.** Core envelopes are emitted only after the signed core declaration is installed, and refresh requires the declaration and bundled envelope names to match exactly. | Published core/provider fixtures pass for either host and both hosts. A mismatch fails with `capability_skill_declaration_mismatch`. |
| Profile/project reconciliation | **Fixed.** Host readiness additionally requires every enabled project package/version to exist in the matching installation profile; drift returns `capability_state_repair_required`. | Source-only implementation complete; final full-suite verification remains to be recorded after the remaining review groups. |

The two legacy-language observations require no compatibility path: the application has not shipped, and every initialized customer project starts with the new explicit capability state and project settings. Real-host discovery remains a release-evaluation gate rather than a source-code claim.

## Review comments, round eleven — OCR languages (audit topics 32–34)

Scope: audit group ח only. Files read: `src/core/languages.ts`, `src/integrations/ocrReadiness.ts`, the OCR entry points in `src/tools/managedToolService.ts`, the language handling in `resources/project-shell/tools/ocr-source.py`, and the OCR branches of `src/capabilities/service.ts`. No OCR was run and no language data was installed.

### Confirmed good in this group

The separation the plan insists on is implemented: output language and source recognition are independent, an agent-supplied language set is validated and applies to one job without touching project defaults, and installing language data never rewrites the project's language policy. Before any recognition, the runtime checks that each requested language file exists, matches its expected digest and is actually loadable by the private engine (`--list-langs`, including `osd`), and it fails with `ocr_language_missing` or `ocr_language_invalid` and a repair instruction — no silent fallback and no download from the OCR path. Each processed source records provenance for every language it used — code, file digest, owning package and version — and the runtime signature folds the engine version, the language set, the DPI and the language digests together, so adding a language cannot retroactively change what earlier work claims. Disabling an OCR package is refused with the defined "select source languages instead" instruction, which also removes any path by which one project could delete language data another project is using.

### Findings requiring correction

1. **The installed-language manifest can override the pinned digests of the bundled languages.** `verify_runtime` starts from `EXPECTED_TESSDATA_HASHES` — the built-in digests for `eng`, `heb` and `osd` — and then overwrites any entry the manifest declares: `expected_hashes[code] = record["sha256"]`. `editorlm-languages.json` is an ordinary file in the shared tessdata directory, written by the extension but not signed and not receipt-verified at read time, so anything able to write it (the user, the agent, any process running as them) can substitute `eng.traineddata` and register the substitute's digest, and the integrity check will pass. The manifest exists to describe languages the built-in map cannot know about; let it add entries and never let it replace one.
2. **A test hook disables the digest check through the ambient environment.** `test_override` is true whenever `EDITORLM_OCR_TEST_MODE=1` and `EDITORLM_TESSERACT_COMMAND_JSON` are set, and the OCR job inherits the user's environment, so the language integrity check can be turned off in a shipped installation by two environment variables. Gate it on something that cannot be present on a customer machine — a marker file inside the test fixture tree, or a build-time constant — rather than on `os.environ`.
3. **Selecting French on a new project silently replaces English and Hebrew.** `setupOcrLanguages(existing, selected)` returns `selected` whenever the project has no previous setting, and `selected` contains only the languages of the OCR packages ticked in the wizard. A new project that ticks French therefore gets `ocrLanguages: ["fra"]` — while the same wizard shows English OCR and Hebrew OCR as cards labelled "Included in the Windows installer", which reads as a promise that they remain. The first Hebrew scan in that project then fails, or is recognised as French. A new project's set should be the bundled languages plus whatever was selected.

### Smaller observations

Language data lives in one machine-wide tessdata directory shared by every project and profile, which is right for data of this size and is serialized by the same cross-profile installation lock; the only removal path is a rollback of a failed install, so a project cannot pull data out from under another project, but there is also no reference counting if a removal path is ever added. EditorLM writes its receipt and its asset-backup directory inside the Tesseract runtime folder (also noted in round nine), so a user inspecting that directory sees EditorLM state mixed with engine data.

### Assessment

The language chain itself is correct end to end — settings to engine arguments to installed-data verification to recorded provenance — and the refusal to remove OCR data avoids a whole class of shared-state problems. The two integrity findings matter more than they look: together they mean the digest check that is supposed to prove the recognition data was not swapped can be bypassed by a file in the same directory (1) or by two environment variables (2), which turns a verified pipeline into a nominal one. Finding 3 is smaller but is the one a user meets first, on their first French project, and it contradicts what the wizard tells them.

### Round-eleven correction tracking

| Finding | Resolution | Verification/status |
|---|---|---|
| 1 — manifest overrides bundled digests | **Fixed.** The installed-language manifest may add hashes only for package-supplied languages; it can no longer replace the pinned `eng`, `heb` or `osd` hashes. Malformed receipt records fail explicitly. | Focused OCR tests pass; full-suite verification remains pending. |
| 2 — ambient environment bypass | **Fixed.** The shipped OCR code no longer recognizes `EDITORLM_OCR_TEST_MODE`. A command override requires a dedicated fixture marker and a test script in that same marked directory; two ambient variables alone cannot disable verification. | The test harness now creates the marker explicitly, and the unsupported-override test removes it. |
| 3 — French replaces bundled defaults | **Fixed.** A new project's OCR selection is the union of bundled English and Hebrew plus selected optional languages. Existing project defaults remain unchanged by later package installation. | Regression expects a new French selection to produce `eng`, `heb` and `fra`; all focused language/OCR tests pass (16/16). |

## Review comments, round twelve — agent input boundaries and error surfaces (audit topics 35–37)

Scope: audit group ט only. Files read: `src/mcp/server.ts` (argument parsing, tool dispatch, error mapping), the request-validation helpers in `src/integrations/editorLmBridge.ts`, `CapabilityService.dispatch`, and the places that write state or review files into a project. No tool was invoked.

### Confirmed good in this group

Agent input is narrow by construction. Capability requests are allow-listed by key — `dispatch` rejects any field outside `action`, `ids`, `operation_id`, `idempotency_key`, `language` — so an unknown or injected property fails rather than being ignored, and approval flags cannot be supplied by the caller at all: confirmation comes only from the trusted UI. `workspace_root` is resolved and compared against the registration's own project, so a cross-project call fails before anything is read. The schedule tool bounds every field it forwards, rejects unknown request fields, and requires a provision id for source views. `tools/list` degrades safely: if the bridge cannot be reached, the optional medical tool is omitted rather than advertised. Nothing in the managed-content requests carries project text — the workflow and tool-guide calls send only host, capabilities, client version and a request id, and `get_skill` sends only the skill name — and OCR provenance records digests rather than content.

### Findings requiring correction

1. **Raw exception text is returned to the agent, including local paths.** Every tool failure ends in `safeMessage(error)`, which returns `error.message` verbatim, and the bridge does the same over the socket. The messages that reach it are often filesystem errors: a missing capability envelope produces `ENOENT … C:\Users\<name>\AppData\Local\EditorLM\capabilities\envelopes\medical.il-disability@1.4.0.json`, a stale lock produces `EEXIST` with its path, and the Claude registration errors name the user's `.mcp.json`. That text goes into the agent's context and, for a hosted agent, off the machine — carrying the account name and local directory layout. The name `safeMessage` describes the intent, not the behaviour. Return a defined code with text from the message table, and keep the detail in a local diagnostic file.
2. **A project with no capability state gets no host check at all.** `callTool` reads `.editorlm/state/capabilities.json` only `if (fs.existsSync(...))`; when the file is absent every tool is available to whichever agent holds the registration. The extension side of the same question defaults to Codex (round ten, finding 2), so the two halves disagree about what an unknown project means, and both choose a permissive answer. Treat missing state as "not configured" and refuse the call with the same message the wizard shows.
3. **An unparseable capability state fails as a raw parser error.** The same block does `JSON.parse(readFileSync(...))` with no guard, so a truncated `capabilities.json` — the file an interrupted write or a partial sync leaves behind — surfaces to the agent as a `SyntaxError` quoting the file position, rather than as a repair instruction. Wrap it and route to the same "reopen setup" path used elsewhere.
4. **`limit` is unbounded on `semantic_search_sources`.** `optionalInteger` checks only that the value is an integer, so zero, a negative number or a very large value passes through to the search; the schedule path bounds the same field to 1–20. Give the search the same bounds.

### Assessment

The input side is genuinely tight — the allow-listed capability request and the impossibility of an agent-supplied approval are the two places where it matters most, and both are right. The weakness is the way out rather than the way in: the product spends real care keeping project content out of service requests and then returns unfiltered `ENOENT` strings containing the user's home directory to the agent (1). Findings 2 and 3 are the same missing-state case seen from the MCP side, and both resolve into the fix already recommended in round ten — an absent or damaged project state must mean "not configured", never a default host and never an unguarded call.

### Round-twelve correction tracking

| Finding | Resolution | Verification/status |
|---|---|---|
| 1 — raw local exception text | **Fixed.** MCP and bridge responses now pass through one public-error allow-list. Stable lowercase error codes are retained, but arbitrary exception messages, OS errors and paths are replaced by fixed public text. | Behavioural test confirms a missing state response does not contain the temporary project path. Local detailed logging remains a separate diagnostics enhancement; no detail is sent to the agent. |
| 2 — missing state permits tools | **Fixed.** Every MCP tool call now requires a valid local capability state and the calling host in its selected hosts. Missing state returns `capability_project_not_configured`. | Behavioural MCP subprocess test passes. `tools/list` still safely hides optional tools when the live bridge cannot prove activation. |
| 3 — parser error leaks | **Fixed.** Capability JSON parsing and shape checks are guarded; malformed state returns `capability_state_repair_required` with fixed text. | Behavioural truncated-state test passes without parser details. |
| 4 — unbounded semantic limit | **Fixed.** Runtime validation and the published MCP schema both require 1–20 results; schedule search uses the same bounded helper. | A request for 21 is rejected as `invalid_tool_request`. MCP/bridge focused tests pass (19/19). |

## Review comments, round thirteen — versions and compatibility (audit topics 38–39)

Scope: audit group י only, closing the list. Files read: `src/core/clientVersion.ts`, `src/integrations/mcpRuntime.ts`, `codexMcpRegistration.ts`, the Claude registration call site in `capabilityIntegration.ts`, the version checks in the gateway clients and in `gateway/skill-service/app.py`, and the manifest and envelope version fields. Nothing was built or installed.

### Confirmed good in this group

There is one build input: both derivations — `clientVersion()` in the MCP process and `context.extension.packageJSON.version` in the extension host — resolve to `package.json`, and no hard-coded version literal remains in `src/`. Every compatibility comparison is numeric and in the right direction: the resolver refuses a release whose `minimumClientVersion` exceeds the client, the skill service answers `client_update_required` rather than serving a body an old client cannot execute, and the managed-content clients re-check the returned `minimumClientVersion` themselves instead of trusting the service. The private MCP runtime is content-addressed by version, published by rename, and tolerates two hosts publishing the same immutable version concurrently.

### Findings requiring correction

1. **A Claude registration keeps pointing at the runtime of the version that created it.** The registration written into a project's `.mcp.json` contains an absolute path into `mcp-runtimes/<version>/mcp/server.js`, and `persistClaudeMcpRegistration` is called only from `installHost` during a capability operation. Codex has exactly the reconciliation this needs — `applyInstallationMcpRegistration` runs on every activation with the comment "Reconcile on every activation so upgrades can replace an older bridge path" — and Claude has nothing equivalent. So after an extension update, a Claude project keeps launching the previous version's MCP server indefinitely: the agent reports the old client version to the service, runs the old tool set, and misses every fix shipped since, while the extension host reports the new version for capability operations. The same installation then presents two different client versions to the same service, which is precisely what the "one build input" requirement exists to prevent, and the acceptance case that both hosts load the same service-skill version cannot hold. Reconcile the Claude registration on activation as well.
2. **Old private runtimes are never pruned.** Each version publishes a full copy of `out/src` plus the bundled tokenizer under `mcp-runtimes/<version>/`, and nothing removes an earlier one. Combined with finding 1 the old copies cannot simply be deleted either, because a stale registration may still be pointing at one. Reconcile first, then remove versions no registration references.
3. **The service still admits pre-capability clients, and the resulting behaviour is undocumented.** The skill manifest's global `minimumClientVersion` remains `1.3.0` while every published package requires `1.4.0`, so an existing 1.3.x installation continues to load core skills from the live service, but its medical requests now fail with `capability_selection_required` because that client sends no capability version header. The plan states that no old-client transition window is required; what it does not state is that old clients keep working for core and silently lose the optional package. With no customers this is a decision, not an incident — record it, and if old clients are not meant to be served at all, raise the global minimum with the deployment rather than leaving the behaviour implicit.

### Smaller observations

`clientVersion()` prefers the `complete` marker written beside the private runtime and falls back to the extension's `package.json`, which is correct for both launch locations — but it also means the MCP process reports the version of the runtime copy it was launched from, which is what makes finding 1 invisible from inside that process. The three `minimumClientVersion` scopes now in play (manifest-global for skills, per-record for the workflow and tool guide, per-release in the envelopes) are all honoured except the per-skill field, which is ignored — recorded in round six, finding 1.

### Assessment

The version model is sound wherever it is compared, and wrong wherever it is cached. Finding 1 is the one that matters: an ordinary extension update leaves a Claude project running the previous MCP server with no error, no prompt and no visible symptom until something depends on a newer behaviour, and it is the last remaining place where the two hosts are not treated alike. It should be fixed in the same pass as round ten's finding 1, since both are Codex-only reconciliation that Claude never received.

### Round-thirteen correction tracking

| Finding | Resolution | Verification/status |
|---|---|---|
| 1 — stale Claude runtime registration | **Fixed.** Extension activation now reconciles each selected installed host. Claude's owned project-local `.mcp.json` is regenerated against the current immutable runtime just as Codex registration is reconciled; collisions still fail without adoption. | Focused registration/MCP tests pass, including activation-source coverage. Native Claude reload/discovery remains a Windows release-evaluation gate. |
| 2 — old runtimes never pruned | **Fixed conservatively.** After registration reconciliation, EditorLM reads the validated registration inventory and retains the current runtime plus every version still referenced by any tracked Codex or Claude configuration. Only complete, version-named, unreferenced runtime directories are removed; malformed or unsafe candidates are left alone. | Regression retains a referenced old runtime and the current runtime while removing one complete unreferenced version. |
| 3 — undocumented pre-capability service access | **Decision applied: unsupported.** Because the application has not shipped and no customer migration is required, the managed skill, workflow, tool-guide and medical schedule minima are now `1.4.0`. The service rejects an older client with `client_update_required` before protected capability authorization. | Service tests explicitly cover rejection of a 1.3.x client and supported 1.4.0 authorization. Deployment must publish the client and service changes as one coordinated release; no deployment was performed here. |

## Audit list — coverage status

All ten groups of the agreed audit list have now been read. Groups א through י are covered by rounds four through thirteen. Each justified source correction is recorded in the tracking table following its audit assessment; policy choices and release-only checks are marked as such rather than represented as code fixes. The complete Windows source suite passes, but native-host, live-database and coordinated deployment checks remain release gates. No further audit topic was searched beyond the agreed list.

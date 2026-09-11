# 8. Testing, Build, Installation, and Operations

## Contents

- [Build system](#build-system)
- [Test architecture](#test-architecture)
- [Book-review verification](#book-review-verification)
- [Continuous integration](#continuous-integration)
- [Windows installation](#windows-installation)
- [macOS package](#macos-package)
- [Packaging and release](#packaging-and-release)
- [Operational safety](#operational-safety)
- [Installer-file map](#installer-file-map)
- [Script-file map](#script-file-map)
- [Maintainer runbook](#maintainer-runbook)

## Build system

The extension is strict TypeScript targeting ES2022 with Node16 module resolution. `npm run compile` deletes `out/` through a safe allowlisted cleaner and runs `tsc`. Tests compile into `out/test/` and run with Node's built-in test runner.

Key package commands:

| Command | Result |
| --- | --- |
| `npm run compile` | Clean TypeScript build of `src/` and `test/` |
| `npm test` | Compile, then run all compiled Node tests |
| `npm run check:embedding-edge` | Verify generated Edge parser/tokenizer mirror without rewriting |
| `npm run package:vsix` | Tests, VSIX build, and structural/runtime verification |
| `npm run package:rtf` | Build/package the maintained RTF Markdown editor dependency |
| `npm run package:office` | Build/package the maintained Office viewer dependency |
| `npm run package:installer` | Build Windows Inno installer for package version |
| `npm run package:macos` | Build macOS ZIP for package version |
| `npm run package:release` | RTF, Office, VSIX, then Windows installer |

The only npm runtime dependency is pinned `@dqbd/tiktoken` 1.0.22. Build tooling uses TypeScript and VS Code/Node types. Production packages bundle tokenizer runtime so the Edge function and desktop do not download it at runtime.

## Test architecture

The repository uses several layers:

- TypeScript/Node tests under `test/` for extension/domain/integration/packaging contracts;
- Python unit tests beside the account and managed services;
- Python managed-tool tests under `test/` for PDF evidence and source rendering;
- Deno offline tests for the Edge handler;
- SQL/PostgreSQL and real local Supabase Auth/PostgREST/SMTP tests driven by scripts;
- package inspectors for VSIX, viewer VSIX, capability containers, and installers;
- targeted installed-host and human visual acceptance gates documented under Operations.

Tests emphasize negative boundaries: paths, stale versions, signatures, locks, cross-window routing, retries, uncertain billing, user-file ownership, origin/CSRF/CSP, body bounds, redirects, credentials, and partial publication.

The 2.2.4 release record reports 588 Node tests (584 passed, four optional skips) and all 114 managed-service Python tests passed. This evidence applies to that release commit, not automatically to later working-tree edits.

## Book-review verification

During the 2026-09-11 review used to prepare this book, the current working tree compiled successfully and the book's internal Markdown links resolved. The full Node run reported 589 tests: 580 passed, four skipped, and five failed. Three failures were sandbox-only Windows DPAPI failures and passed when rerun in the normal Windows environment. A fourth came from launching managed-service tests with the system Python; with the repository's `.test-runtime` Python, all 120 currently discovered managed-service tests passed.

The initial review also found one stale assertion: `test/mcpStage8.test.ts` still required prose describing the “more than 20% low-confidence content tokens” implementation threshold after the managed-guidance cleanup deliberately removed tool-method detail. The test was aligned with the approved cleanup contract: it now verifies the user-visible asynchronous OCR and recovery behavior, while `test/serverSkillAssets.test.ts` verifies that the removed threshold prose does not return. The focused test set then passed completely.

The final full rerun used the normal Windows environment and `.test-runtime` Python: **589 tests discovered, 585 passed, four optional tests skipped, and zero failed**. The nested managed-service run executed all 120 currently discovered Python tests successfully.

## Continuous integration

### Accounts and billing workflow

`.github/workflows/accounts-billing.yml` runs on relevant account/gateway/capability/client changes. It:

- validates Windows-only key setup and DPAPI behavior;
- builds pinned Supabase Auth and PostgREST test binaries;
- runs account-service Python tests;
- checks generated Edge code;
- compiles client tests;
- assembles/checks reproducible database handoffs;
- runs account, embedding, gateway, capability, bridge, and outage tests;
- runs Deno Edge failure tests;
- starts isolated PostgreSQL and executes database/reset/auth suites.

### Managed-service workflow

`.github/workflows/skill-service.yml` runs wording-publisher, Python/unit/content tests, schedule reproducibility, byte-diff checks, compilation, and production-container build. Its deployment job is additionally repository/branch/variable/environment gated, non-cancelling, and disabled unless explicitly activated.

## Windows installation

The canonical Windows installer is an Inno Setup wrapper around a PowerShell worker. It creates/updates an independent `EditorLM` VS Code profile and installs fixed verified components in a deliberate order:

1. private Python 3.12.10 runtime and pinned document libraries;
2. private SQLite-capable Node runtime;
3. local OCR/renderer prerequisites and language data;
4. maintained Office and RTF viewer extensions;
5. EditorLM VSIX;
6. selected agent extensions/capability setup and activation handoff.

The installer records consent, validates downloads/hashes/versions, avoids system `PATH` and user Python mutation, keeps progress visible without fake percentages, handles UAC/restart/controlled failure, closes only installer-owned tabs, and writes an activation request consumed by the extension.

The resettable Windows Sandbox harness uses explicit read-only snapshots and does not mount or erase the host's real VS Code/account/project state.

## macOS package

The macOS builder creates a single-window ZIP with the main VSIX and supporting packages plus a JavaScript consent dialog and shell installer. Packaging and archive integrity can be tested on Windows, but native OCR runtime, Word automation, clean Apple-silicon/Intel execution, signing, and notarization remain deferred. It must not be advertised as verified support.

## Packaging and release

Every local VSIX update increments `package.json`. A release build:

1. verifies signed capability publication and managed assets;
2. compiles and runs relevant/full tests;
3. builds maintained dependency VSIX files once;
4. packages and verifies the EditorLM VSIX;
5. builds and verifies Windows EXE and optional macOS ZIP;
6. records artifact sizes/hashes and actual limitations;
7. removes superseded installer binaries after verification while preserving independent capability/viewer packages still in use;
8. updates release/current documentation and commits source/version/verification changes;
9. deploys services only under a separate explicit approval and records the exact commit/deployment checks.

`Docs/Operations/Release_2.2.4.md` is the latest matching release record. `Docs/Operations/Release_Readiness.md` contains older snapshot text in some opening sections; use its standing evaluation checklist, not its outdated version claims.

## Operational safety

- Preview is the default for database reset, account reset, and publication preparation tools.
- Production secrets are loaded from protected environment/DPAPI stores, not command arguments or repository files.
- Scripts validate expected repository, account UUID/e-mail, commit, database identity, and output directory before acting.
- Render auto-deploy is off; the optional controller verifies and can restore the previous live build.
- Account/database tests target isolated local services, never production.
- Capability releases are immutable and signed; preserved releases are not re-signed during runtime deployment.
- Cleaners and package builders use explicit allowlists and refuse unexpected paths.

## Installer-file map

| File | Responsibility and implementation |
| --- | --- |
| `installer/EditorLM.iss` | Native Inno wizard, consent/flow pages, progress integration, elevation, worker launch, exit handling, and uninstall registration. |
| `installer/Install-EditorLM.ps1` | Main Windows provisioning engine: prerequisites, hashes/downloads, runtimes, extensions/profile, OCR/renderer, activation request, verification, and rollback-safe failure. |
| `installer/Install-Progress.ps1` | Supervises worker output/elapsed/quiet/user-wait state and publishes native progress without fabricated percentages. |
| `installer/configure-editorlm-profile.py` | Parses and updates VS Code profile registry/settings while preserving JSONC, backups, and unrelated profiles. |
| `installer/install-node-runtime.py` | Validates archive inventory/hashes and atomically installs private Node runtime. |
| `installer/node-runtime-manifest.json` | Pinned Node runtime URL/version/hash/inventory/provenance. |
| `installer/ocr-runtime-manifest.json` | Pinned Windows Tesseract engine/language/runtime/library sources and hashes. |
| `installer/python-requirements-runtime.txt` | Exact private runtime libraries for extraction, OCR, PDF, Office, and DOCX work. |
| `installer/test_node_runtime.py` | Node archive/inventory/atomic installation negative and positive tests. |
| `installer/macos/EditorLM-Consent.js` | Native installer consent UI. |
| `installer/macos/Install-EditorLM.command` | macOS profile/package installation and verification shell flow. |
| `installer/macos/README.txt` | User instructions and unverified-support boundary. |

## Script-file map

### Build and package scripts

| File | Purpose |
| --- | --- |
| `scripts/clean-output.cjs` | Deletes only approved generated build paths. |
| `scripts/build-installer.ps1` | Stages verified release inputs and invokes Inno for the requested package version. |
| `scripts/build-macos-installer.py` | Creates deterministic macOS ZIP and normalizes text/permissions. |
| `scripts/build-rtf-editor.cjs` | Builds/packages the maintained RTF editor fork. |
| `scripts/build-office-viewer.cjs` | Builds/packages the maintained Office viewer fork. |
| `scripts/build-embedding-edge.cjs` | Generates/checks Edge parser/tokenizer assets from canonical desktop/runtime sources. |
| `scripts/build-capability-packages.cjs` | Builds deterministic core/provider/medical package release inputs. |
| `scripts/build-ocr-language-package.cjs` | Builds a license-preserving signed OCR-language package. |
| `scripts/stage-capability-assets.cjs` | Copies only declared verified release assets into service image staging. |
| `scripts/sign-capability-release.cjs` | Signs a validated capability envelope with the protected release key. |
| `scripts/prepare-capability-publication.cjs` | Produces reviewed immutable SQL/publication handoff from signed releases. |
| `scripts/prepare-capability-status.cjs` | Produces controlled capability status-change SQL. |
| `scripts/verify-capability-publication.cjs` | Prepackage check for release/signature/asset/publication consistency. |
| `scripts/verify-capability-container.py` | Confirms container assets match declared immutable releases. |
| `scripts/verify-vsix.py` | Inspects EditorLM VSIX contents, version, module loading, tokenizer/WASM, and forbidden files. |
| `scripts/verify-office-vsix.py` | Verifies Office viewer package identity/content. |
| `scripts/verify-rtf-vsix.py` | Verifies maintained RTF viewer package and fixes. |

### Account/database/key operator scripts

| File | Purpose |
| --- | --- |
| `scripts/account-service-setup.cjs` | Creates/validates restricted account-service database role and encrypted settings payload without exposing password. |
| `scripts/account-service-login.sql` | Fixed restricted role/login setup transaction template. |
| `scripts/Account-Service-Setup.cmd` | Safe Windows launcher for account setup. |
| `scripts/account-setup-clipboard.ps1` | Private clipboard helper for setup data. |
| `scripts/embedding-key-setup.cjs` | Creates/validates independent embedding HMAC and alert setting payload. |
| `scripts/Embedding-Key-Setup.cmd` | Safe launcher for embedding key setup. |
| `scripts/protected-signing-key.cjs` | Creates/loads DPAPI-protected signing material. |
| `scripts/windows-key-protection.ps1` | Narrow Windows DPAPI adapter. |
| `scripts/backup-signing-key.cjs` | Password-encrypted portable backup/restore for signing key. |
| `scripts/backup-password-dialog.ps1` | Native hidden password input helper. |
| `scripts/Create-Signing-Key-Backup.cmd` | Safe signing-backup launcher. |
| `scripts/prepare-accounts-baseline.cjs` | Assembles/checks reproducible eight-module baseline deployment handoff. |
| `scripts/prepare-accounts-beta-reset.cjs` | Assembles/checks the historical reviewed beta reset handoff; not a repeatable production action. |
| `scripts/reset-owner-test-account.cjs` | Preview-first exact UUID/e-mail owner test-account reset with rollback rehearsal. |
| `scripts/accounts-deployment-inventory.sql` | Read-only installed database/module/release inventory. |
| `scripts/accounts-enable-beta-signup.sql` | Explicit reviewed activation of signup/grant flags. |
| `scripts/accounts-legacy-data-check.sql` | Checks old schema/data before baseline decisions. |
| `scripts/accounts-reset-state-check.sql` | Verifies reset prerequisites/current state. |
| `scripts/accounts-reset-verification.sql` | Verifies post-reset invariants. |
| `scripts/accounts-restore-fingerprint.sql` | Restores reviewed deployment fingerprint metadata. |

### Tests, smoke, publication, and developer utilities

| File | Purpose |
| --- | --- |
| `scripts/test-accounts-db.cjs` | Large isolated PostgreSQL baseline/accounting/authority/retention/capability test suite. |
| `scripts/test-accounts-auth.cjs` | Starts isolated Auth, PostgREST, SMTP, account service; tests real passwordless/admin/browser/closure contracts. |
| `scripts/test-accounts-reset.cjs` | Verifies reset handoff and preserved accounting/release invariants. |
| `scripts/test-skill-publisher.cjs` | Tests wording publication with disposable repositories/remotes. |
| `scripts/test-office-viewer.cjs` | Viewer build/runtime regression checks. |
| `scripts/test-rtf-editor.cjs` | RTF/Markdown conversion, RTL/link, save, and host behavior tests. |
| `scripts/test-rtf-save.cjs` | Focused save-lifecycle harness. |
| `scripts/validate-skill-service.ps1` | Runs managed service build, tests, and Python compile checks. |
| `scripts/smoke-managed-service.ps1` | Invokes full authenticated managed-service smoke with safe inputs. |
| `scripts/publish-server-skills.ps1` | Validates/versions/commits/pushes approved wording-only skill changes. |
| `scripts/evidence-packet-rendering-trial.py` | Experimental renderer/version/link/page-signature performance and fidelity trial. |
| `scripts/codex-usage.py` | Standalone local Codex token/cost report utility; separate from extension usage UI. |
| `scripts/preview-setup.cjs` | Generates local setup-page preview for review. |
| `scripts/preview-capability-setup.cjs` | Generates capability setup preview. |
| `scripts/ocr-language-sources.json` | Approved OCR language source/version/hash/license inventory. |
| `scripts/sandbox/Start-Guest-Test.ps1` | Guest-side clean Windows Sandbox initialization and keyboard/language verification. |
| `scripts/Start-Clean-Install-Test.ps1` | Validates explicit snapshots and starts isolated clean-install harness. |
| `scripts/Start-Clean-Install-Test.cmd` | Convenience launcher for the PowerShell harness. |

## Maintainer runbook

For a normal code/document change:

1. inspect `git status` and preserve unrelated user changes;
2. identify the current contract in this book, current-state docs, code, and tests;
3. make the smallest source change and update tests/docs together;
4. run `npm run compile` and focused tests, then the full applicable gate;
5. for Python services/tools, run their unit/compile checks in the pinned environment;
6. for database/Edge changes, run isolated PostgreSQL/Auth/PostgREST/Deno checks;
7. increment package version only when building a new VSIX;
8. package and verify every affected artifact;
9. record exact tests, hashes, limits, and remaining manual acceptance;
10. keep deployment and user installation as separate explicitly authorized actions.

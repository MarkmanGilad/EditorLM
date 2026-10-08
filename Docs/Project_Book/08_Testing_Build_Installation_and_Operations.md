# 8. Testing, Build, Installation, and Operations

**Active delivery policy — 2026-10-08:** EditorLM is cloud-only in the browser on Azure. The owner confirmed that desktop installations have only been used for testing and retired Windows/macOS development and distribution. Desktop installation/release/parity text below is retained historical material, not a supported product or active acceptance requirement. “Local” processing and project storage in the current product mean the personal Azure workspace. Company-owned Azure deployment is a discussion only, not implemented self-hosted support. See [the approved decision](../Implementation_Plans/Cloud_Only_Product_Decision_2026-10-08_HE.md).

The account database runner includes `scripts/test-trial-recovery.cjs`, invoked while populated trial fixtures still exist. It dumps and restores those fixtures to a separate disposable localhost database, compares complete data/schema/privilege fingerprints, verifies activation replay without another grant, and checks retained trial eligibility after account closure with missing, changed and valid identity-key sets. Both the full runner and `node scripts/test-accounts-db.cjs --billing-only` execute this check. Synthetic keys supplied separately in memory do not prove recovery of production secrets or the hosted Supabase platform.


## Contents

- [Build system](#build-system)
- [Test architecture](#test-architecture)
- [Continuous integration](#continuous-integration)
- [Windows installation](#windows-installation)
- [Tester handoff notes](#tester-handoff-notes)
- [macOS bundle](#macos-bundle)
- [Managed-service deployment](#managed-service-deployment)
- [Release procedure and checklist](#release-procedure-and-checklist)
- [RTF editor maintenance](#rtf-editor-maintenance)
- [Operational safety](#operational-safety)
- [Installer-file map](#installer-file-map)
- [Script-file map](#script-file-map)
- [Maintainer runbook](#maintainer-runbook)

## Build system

The extension is strict TypeScript targeting ES2022 with Node16 module resolution, compiled by `tsc -p .` into `out/` (`out/src/` for the extension, `out/test/` for the Node tests). `package.json` version `2.3.1` declares engine `vscode ^1.101.0`, the single runtime dependency `@dqbd/tiktoken` `1.0.22` (pinned exactly; its WASM and ranks are bundled under `resources/runtime-dependencies/tiktoken/` so neither the desktop nor the Edge Function downloads a tokenizer at run time) and the development dependencies `typescript ^5.8`, `@types/node ^22` and `@types/vscode ^1.100`.

### Package scripts

| Script | Command | Role |
| --- | --- | --- |
| `clean` | `node scripts/clean-output.cjs` | Removes only `out/` with bounded retries on `EBUSY`/`ENOTEMPTY`/`EPERM`. |
| `compile` | `npm run clean && tsc -p .` | Clean build of `src/` and `test/`. |
| `watch` | `tsc -watch -p .` | Incremental build. |
| `test` | `npm run compile && node --test out/test/*.test.js` | The full Node gate (see [Test architecture](#test-architecture)). |
| `test:accounts-db` | `node scripts/test-accounts-db.cjs` | Real local PostgreSQL suite for the accounts baseline. |
| `test:accounts-reset` | `node scripts/test-accounts-reset.cjs` | Rehearsal of the historical replacement handoff on a disposable old-schema copy. |
| `test:accounts-auth` | `node scripts/test-accounts-auth.cjs` | Real local Supabase Auth, PostgREST, SMTP sink and account-service suite. |
| `test:skill-publisher` | `node scripts/test-skill-publisher.cjs` | Windows-only wording-publisher scenarios against disposable local bare remotes. |
| `prepare:accounts-baseline` | `npm run compile && node scripts/prepare-accounts-baseline.cjs` | Assembles the eight-module database baseline handoff (see [Chapter 7](07_Hosted_Services_Auth_and_Data.md)). |
| `prepare:accounts-reset` | `npm run compile && node scripts/prepare-accounts-beta-reset.cjs` | Assembles the historical replacement handoff; refused by the installed schema. |
| `build:embedding-edge` | `node scripts/build-embedding-edge.cjs` | Regenerates the Edge Function's generated parser/tokenizer modules from the desktop sources. |
| `check:embedding-edge` | `node scripts/build-embedding-edge.cjs --check` | Verifies the generated Edge modules without rewriting them. |
| `prepackage:vsix` | `node scripts/verify-capability-publication.cjs` | Runs automatically before `package:vsix` (npm pre-hook): refuses to package unless `resources/capability-trust.json` holds at least one Ed25519 key and `installer/node-runtime-manifest.json` holds a verified `win32/x64` Node release. |
| `package:vsix` | `npm test`, create `release/`, `npx --yes --package=@vscode/vsce vsce package --allow-missing-repository --no-dependencies --out release\editorlm-<version>.vsix`, then `python scripts/verify-vsix.py release/editorlm-<version>.vsix` | Test gate, VSIX build and structural/runtime verification. |
| `package:rtf` | `node scripts/build-rtf-editor.cjs` | Builds `release/rtf-editor/editorlm-rtf-3.3.5.vsix` from `vendor/rtf-markdown-editor`. |
| `package:office` | `node scripts/build-office-viewer.cjs` | Builds `release/office-viewer/editorlm-office-0.86.5.vsix` from `vendor/office-viewer-build`. |
| `package:installer` | `powershell -File scripts\build-installer.ps1 -Version <version>` | Compiles the Windows EXE from existing packages only. |
| `package:macos` | `python scripts\build-macos-installer.py --version <version>` | Assembles the macOS test ZIP from the same VSIX set; native Mac acceptance remains separate. |
| `package:release` | `package:rtf` â†’ `package:office` â†’ `package:vsix` â†’ `package:installer` â†’ `package:macos` | Builds Windows and macOS at the same version. |
| `install:local` | `npm run package:vsix && code --install-extension release\editorlm-<version>.vsix --force` | Developer path: test, package and force-install the VSIX into the current VS Code. |
| `vscode:uninstall` | `node ./out/src/integrations/uninstall.js` | VS Code's uninstall hook; performs registration cleanup (see [Uninstall and registration cleanup](#uninstall-and-registration-cleanup)). |

Packaging reuses one extension build. `package:release` builds the RTF editor, the Office viewer and the main VSIX once and then assembles both Windows and macOS at the same version; `package:installer` only assembles from the packages already in `release/` and refreshes nothing; `package:macos` consumes the same three VSIX files so both bundles carry identical extension bytes.

### Bundled viewer packages

`scripts/build-installer.ps1` and `installer/EditorLM.iss` require exactly `release/rtf-editor/editorlm-rtf-3.3.5.vsix` and `release/office-viewer/editorlm-office-0.86.5.vsix`; the installer asserts `editorlm.office-open-xml-viewer` at `0.86.5` in the profile after installation.

- **RTF editor builder** (`scripts/build-rtf-editor.cjs`): bundles `vendor/rtf-markdown-editor` (`src/extension.ts` â†’ `dist/extension.js` with `vscode`, `pdfjs-dist`, `tesseract.js`, `canvas` external; `media/editor.ts` â†’ `media/editor.bundle.js`) into a temporary staging directory with `package.json`, `LICENSE`, a generated README and a `.vscodeignore` that drops source maps; excludes upstream resources; packages with VSCE and verifies with `scripts/verify-rtf-vsix.py`; writes `release/rtf-editor/build.json`. Environment: `EDITORLM_RTF_NODE_MODULES` (an existing dependency tree), `EDITORLM_VSCE_PATH` (an installed VSCE; nothing is downloaded implicitly), `EDITORLM_TEST_SERVICE_PYTHON` (interpreter for the verifier).
- **Office viewer builder** (`scripts/build-office-viewer.cjs`): runs the Vitest suite, `tsc` and `build.mjs` in `vendor/office-viewer-build`, packages `vendor/office-viewer-build/extension`, then `scripts/verify-office-vsix.py` compares every packaged `dist/` byte with the fresh build (a stale package is rejected) and, on Windows, `scripts/test-office-viewer.cjs` runs the browser regression directly against the output VSIX using the installed Edge runtime.

## Test architecture

### Layers

| Layer | Location and runner | What it covers |
| --- | --- | --- |
| Node tests | `test/*.test.ts`, compiled to `out/test/`, run by `node --test` | Extension, domain, gateway-client, capability, installer-script, packaging and webview-security contracts; fixtures in `test/fixtures/` and helper modules (`projectFixture.ts`, `renderFixtures.ts`, `coverageFixture.ts`). |
| Managed-tool Python tests | `test/*_test.py` (for example `evidence_pdf_test.py`, `docx_validation_test.py`, `pdf_source_inventory_test.py`, `registry_publish_test.py`, `xlsx_renderer_test.py`) | The `resources/project-shell/tools` Python tools: extraction, inventories, validation, rendering, registry publication. |
| Probes | `test/*_probe.py`, `test/*_probe.cjs`, `test/plan14_host_*.cjs` | Reproducible pipeline and host-acceptance probes launched by the Node tests against the private runtime. |
| Managed-service Python suite | `gateway/skill-service/test_*.py`, `python -m unittest discover -p "test_*.py"` | Skill store, schedule store and app, capability store/resolution/routes, release tooling, smoke checker, deployment controller. |
| Account-service Python suite | `gateway/account-service/test_*.py`, `python -m unittest` | Account website routes, handoff, admin, security. |
| Edge tests | `deno test --no-config --no-npm --no-remote gateway/supabase/functions/embedding-gateway/handler_test.ts` | Offline Edge handler runtime and failure paths. |
| Real-service suites | `scripts/test-accounts-db.cjs`, `test-accounts-auth.cjs`, `test-accounts-reset.cjs`, `test-skill-publisher.cjs` | Real local PostgreSQL, Supabase Auth, PostgREST, SMTP sink, FastAPI service and Git remotes; never Docker, never production. |
| Package inspectors | `scripts/verify-vsix.py`, `verify-rtf-vsix.py`, `verify-office-vsix.py`, `verify-capability-container.py`, `installer/test_node_runtime.py` | VSIX identity/exclusions/module loading, viewer packages, container assets, Node archive installation. |
| Installed-host and visual acceptance | The standing evaluations in [Release procedure and checklist](#release-procedure-and-checklist) | Human-run checks on installed hosts. |

Tests emphasise negative boundaries: paths, stale versions, signatures, locks, cross-window routing, retries, uncertain billing, user-file ownership, origin/CSRF/CSP, body bounds, redirects, credentials and partial publication.

### Commands

- **Full gate:** `npm test`. The Node suite also launches the managed-service Python suite and, on Windows, the publisher scenarios. Set `EDITORLM_TEST_SERVICE_PYTHON` to the absolute path of `.test-runtime/Scripts/python.exe` (the ignored test environment that has `httpx` and the service requirements); the system Python without `httpx` fails the nested service tests.
- **Focused:** `npm run compile && node --test out/test/<name>.test.js â€¦`.
- **Managed service alone:** from `gateway/skill-service`: `python build_schedule_release.py`; `python -m unittest discover -p "test_*.py"`; `python -m py_compile app.py skill_store.py schedule_store.py build_schedule_release.py release_skill.py smoke_service.py deployment_guard.py deployment_smoke.py deployment_snapshot.py deployment_render.py deployment_main.py`. `scripts/validate-skill-service.ps1` (VS Code task **EditorLM: validate managed service**) runs the unittest and py_compile steps with `EDITORLM_TEST_SERVICE_PYTHON`, else `.test-runtime\Scripts\python.exe`, else `python`.
- **Account service alone:** `python -m unittest discover -s gateway/account-service -p 'test_*.py'` with the same interpreter.
- **Real-service suites:** `npm run test:accounts-db` (portable PostgreSQL 17 on loopback; eight-module baseline, exactly-once grant, worker-only accounting, concurrency, recovery/anomalies, closure, holds, retention, operations/caps, first-activation script, direct-alert claims, restricted-role privileges, `pg_dump`/`pg_restore` rehearsal with `scripts/accounts-restore-fingerprint.sql`); `npm run test:accounts-auth` (upstream GoTrue v2.196.0, PostgREST 16.2, loopback SMTP sink, the FastAPI account service and PostgreSQL; e-mail PKCE, window-routed callback, browser handoff, OAuth sessions with `client_secret_basic`, TOTP admin MFA, grants, credit requests, closure, operator Auth cleanup, smoke-session adapter); `npm run test:accounts-reset`. Each creates and drops only its own randomly named database on `127.0.0.1` and refuses remote hosts, URLs, passwords or existing databases. Environment: `EDITORLM_TEST_PSQL` (default `.test-postgres/pgsql/bin/psql.exe`; `pg_dump` and `pg_restore` must sit beside it), `EDITORLM_TEST_PGPORT` (default `55439`), `EDITORLM_TEST_AUTH_BIN` (default `.test-runtime/auth-tools/auth.exe`), `EDITORLM_TEST_POSTGREST` (default `.test-runtime/auth-tools/postgrest-v16.2/postgrest.exe`), `EDITORLM_TEST_PYTHON` (default `.test-runtime/Scripts/python.exe`).
- **Viewer harnesses:** `node scripts/test-rtf-editor.cjs <patched upstream checkout> [<markdown folder>]` (conversion cycles, RTL/link/host routing, save/reload in the installed Edge; installs nothing, modifies no document; `EDITORLM_RTF_MEDIA` overrides the media bundle), `node scripts/test-rtf-save.cjs [<checkout>]` (save lifecycle through `workspace.save`), `node scripts/test-office-viewer.cjs [<vsix>]` (synthetic DOCX with regulation and PDF links rendered in the browser; output under `output/playwright/office-navigation`).
- **UI previews:** `npm run compile` then `node scripts/preview-setup.cjs` and open `http://127.0.0.1:4173` with `?locale=he`, `?welcome=email`, `?welcome=consent`, `?stage=failed` or `?stage=awaiting_host_reload` (plus `?preproject`, `?maintenance`); it reads local catalog envelopes only and simulates every action. `node scripts/preview-capability-setup.cjs` previews the capability page alone.

### Environment-dependent tests

- **Windows DPAPI** (`accountSetup`, `embeddingKeySetup`, `protectedSigningKey`): require a normal Windows user context; they fail only inside restricted tool sandboxes that block DPAPI. Run the gate from a normal PowerShell window when they fail in an agent sandbox.
- **Installed Word rendering** (`wordRender`, `wordOpenMode`): opt in with `EDITORLM_TEST_WORD_RENDER=1` on a Windows machine with desktop Word; otherwise skipped. The Word route automates COM invisibly and saves through `SaveAs2`.
- **Real evidence-PDF rendering** (`evidencePdfTool`): opt in with `EDITORLM_TEST_EVIDENCE_RENDER=1` and the private renderer runtime; `EDITORLM_EVIDENCE_ACCEPTANCE_DIR` preserves artifacts in a new dedicated directory.
- **Deployed-accounting integration** (`gatewayDatabaseIntegration`): two concurrent reservation RPCs against a disposable test account, run only when `EDITORLM_TEST_SUPABASE_URL`, `EDITORLM_TEST_SUPABASE_PUBLISHABLE_KEY` and `EDITORLM_TEST_ACCESS_TOKEN` are set; otherwise skipped.
- **Publisher scenarios** (`test-skill-publisher.cjs`): Windows PowerShell only.

A complete release run therefore uses a normal Windows session with `EDITORLM_TEST_SERVICE_PYTHON`, `EDITORLM_TEST_WORD_RENDER=1` and `EDITORLM_TEST_EVIDENCE_RENDER=1` set; only the deployed-accounting test remains an optional skip.

## Continuous integration

### Accounts and billing workflow

`.github/workflows/accounts-billing.yml` runs on pull requests and pushes to `main` that touch `gateway/supabase/**`, `gateway/account-service/**`, `gateway/skill-service/deployment*.py`, `src/gateway/**`, `src/embedding/**`, `src/capabilities/**`, `src/extension.ts`, the bridge/public-error modules, the account/embedding/gateway tests, the operator scripts, `resources/capability-trust.json`, `gateway/skill-service/capability-releases/**`, `render-accounts.yaml`, `package*.json`, `resources/runtime-dependencies/tiktoken/**` and the workflow itself, plus `workflow_dispatch`. `permissions: contents: read`; concurrency group `accounts-billing-<ref>` cancels in-progress runs.

- Job `windows-setup-secrets` (windows-latest, Node 24): `npm ci`, `npm run compile`, then `node --test out/test/accountSetup.test.js out/test/embeddingKeySetup.test.js out/test/protectedSigningKey.test.js` with disposable fixtures and no production secrets.
- Job `contracts-and-database` (ubuntu-24.04, Node 24, Deno 2.9.6, Python 3.12, Go 1.27.1): installs `gateway/account-service/requirements.txt` and `installer/python-requirements-runtime.txt`; runs the account-service unittests; builds pinned Supabase Auth v2.196.0 from a hash-checked source zip (`CGO_ENABLED=0`) and downloads hash-checked PostgREST v16.2; `npm ci`, `npm run check:embedding-edge`, `npm run compile`; assembles and `--check`s both database handoffs (`prepare-accounts-baseline.cjs`, `prepare-accounts-beta-reset.cjs`) in the runner's temporary directory; runs the client accounting and persistence tests (`embedding*`, `gatewayDeployment`, `gatewaySecurity`, `account*`, `managedServiceOutage`, `publicError`, `capabilityService`, `mcpBridgeRegistry`); runs the Deno Edge tests; starts a private PostgreSQL cluster (`initdb`, `pg_ctl` on `127.0.0.1:55439` with sockets inside the cluster directory) and runs `test:accounts-db`, `test:accounts-reset` and `test:accounts-auth` with `EDITORLM_TEST_PSQL`, `EDITORLM_TEST_AUTH_BIN`, `EDITORLM_TEST_POSTGREST` and `EDITORLM_TEST_PYTHON` pointing at the built binaries.

The workflow deploys nothing.

### Managed-service workflow

`.github/workflows/skill-service.yml` runs on pull requests and pushes to `main` that touch `gateway/skill-service/**`, `scripts/smoke-managed-service.ps1`, `scripts/validate-skill-service.ps1`, `scripts/publish-server-skills.ps1`, `scripts/test-skill-publisher.cjs`, `.gitattributes`, `render.yaml` or the workflow itself, plus `workflow_dispatch`. Concurrency cancels in-progress runs only for pull requests, never for a push.

- Job `wording-publisher` (windows-latest, Node 24, Python 3.12): `node scripts/test-skill-publisher.cjs`.
- Job `test` (ubuntu-latest, Python 3.12, working directory `gateway/skill-service`): `pip install -r requirements.txt`; `python build_schedule_release.py`; `git diff --exit-code -- law/editorlm_manifest.json law/source_locators.json` (schedule reproducibility); `python -m unittest discover -p "test_*.py"`; `py_compile` of the eleven modules; `docker build --file Dockerfile .`.
- Job `deploy` (needs both; runs only for repository `MarkmanGilad/EditorLM`, `refs/heads/main`, push or dispatch, and repository variable `EDITORLM_MANAGED_DEPLOY_ENABLED == 'true'`; environment `managed-service-production`; 70-minute timeout; concurrency group `editorlm-managed-service-production` without cancellation; checkout of the exact SHA with `fetch-depth: 0` and no persisted credentials; env `EDITORLM_MANAGED_RENDER_PLAN`, `EDITORLM_MANAGED_MEDICAL_VERSION`, secrets `EDITORLM_RENDER_API_KEY`, `SUPABASE_PUBLISHABLE_KEY`, `EDITORLM_SMOKE_USER_ID`, `EDITORLM_SMOKE_EMAIL`, `EDITORLM_SMOKE_PASSWORD`): `python gateway/skill-service/deployment_main.py`. The variable is unset, so this job never runs; Render's native auto-deploy is the active path ([Managed-service deployment](#managed-service-deployment)).

Both workflows are the "applicable GitHub checks" that Render's **After CI Checks Pass** integration waits for.

## Windows installation

The Windows delivery is one unsigned Inno Setup executable, `release/EditorLM-Setup-<version>.exe`, wrapping the matching `release/editorlm-<version>.vsix` and a PowerShell worker. Distribution is by the owner sending the installer; there is no store listing, public download page or invitation code. Windows x64 only.

### Prerequisites and pinned components

| Component | Pinned value and behaviour | Location |
| --- | --- | --- |
| VS Code | Resolved from `%LOCALAPPDATA%\Programs\Microsoft VS Code\bin\code.cmd` and other candidates; if absent, downloads `https://update.code.visualstudio.com/latest/win32-x64-user/stable`, checks the Authenticode signature and installs with `/VERYSILENT /MERGETASKS=!runcode`. | User install |
| VS Code profile `EditorLM` | A missing named profile is created by opening one visible window (`--profile EditorLM --skip-welcome --skip-release-notes --new-window`, without a file or folder), waiting up to 15 seconds for it to appear. New-profile settings are written with `CreateNew` semantics (no Microsoft start page, no sidebar-visibility override). `chat.disableAIFeatures` is deliberately not written by the installer: the extension writes `false` at first activation only when no explicit user value exists, and EditorLM never hides the native Chat surface after agent setup. Portable VS Code (a `data` folder beside the executable) is skipped. | `%APPDATA%\Code\User\profiles\<id>\settings.json` |
| Private Python | 3.12.10 from `python.org` (`/quiet InstallAllUsers=0 Include_launcher=0 PrependPath=0 AppendPath=0 AssociateFiles=0 Shortcuts=0 Include_test=0 Include_doc=0 Include_tcltk=0 Include_pip=1`, Authenticode checked) or an existing 3.12; `python -m venv --copies`; `pip install -r python-requirements-runtime.txt`; import check of `bs4`, `openpyxl`, `pypdf`, `pypdfium2`, `docx`, `pptx`, `xlrd`, `PIL`. | `%LOCALAPPDATA%\EditorLM\runtime\python-3.12.10\Scripts\python.exe` |
| Runtime libraries | `beautifulsoup4==4.13.4`, `openpyxl==3.1.5`, `pypdf==5.9.0`, `pypdfium2==5.13.0`, `Pillow==12.3.0`, `python-docx==1.2.0`, `python-pptx==1.0.2`, `xlrd==2.0.1`. | `installer/python-requirements-runtime.txt` |
| Private Node | 24.20.0 `win-x64` zip, SHA-256 `6cac9ffbâ€¦e545ba` from `installer/node-runtime-manifest.json` (metadata source `nodejs.org/dist/v24.20.0/SHASUMS256.txt`; `win-arm64`, `darwin-arm64` and `darwin-x64` entries are also listed), installed atomically by `installer/install-node-runtime.py --manifest â€¦ --runtime-root %LOCALAPPDATA%\EditorLM\runtime\node`. | `%LOCALAPPDATA%\EditorLM\runtime\node` |
| OCR | Tesseract 5.5.3 (UniversitÃ¤t Mannheim build `tesseract-ocr-w64-setup-5.5.3.20260724.exe`, SHA-256 `BEE9E343â€¦70AE4`, signer `CN=Universitaet Mannheim`), silently installed; vendor language files replaced by hash-verified `eng`, `heb` and `osd` from `tessdata_fast` commit `87416418657359cb625c412a48b6e1d6d41c29bd`; `--version` and `--list-langs` verified. | `%LOCALAPPDATA%\EditorLM\runtime\ocr\tesseract-5.5.3` (`tessdata\` beneath it); pins in `installer/ocr-runtime-manifest.json` |
| Pandoc | 3.10.2 `windows-x86_64` zip, SHA-256 `52487FAAâ€¦0278C`, extracted and version-checked (`pandoc 3.10.2`). | `%LOCALAPPDATA%\EditorLM\runtime\pandoc-3.10.2\pandoc.exe` |
| LibreOffice (PDF renderer) | Reused if `soffice.exe` exists under `%ProgramFiles%\LibreOffice`, `%ProgramFiles(x86)%\LibreOffice` or `%LOCALAPPDATA%\Programs\LibreOffice`; else the official 26.8.0 x64 MSI is downloaded, SHA-256 `4AA6C6E1â€¦9DB95` and Windows signature verified, and installed with an administrator prompt (winget not required); exit 3010 accepted only if the renderer is then found; log `%LOCALAPPDATA%\EditorLM\logs\libreoffice-26.8.0.log`; Office associations unchanged; no automatic restart. | System install |
| Extensions | `pdconsec.vscode-print`, `editorlm.copilot-rtl`, `editorlm-rtf-3.3.7.vsix`, `editorlm-office-0.86.5.vsix` (version asserted with `--list-extensions --show-versions`), `editorlm-email-0.2.7.vsix`, then the single `editorlm-<version>.vsix`; legacy `victorchen.email-reader`, `imfing.office-viewer-vscode` and `silurus.office-open-xml-viewer` are removed after their replacements are installed; bootstrap verification requires all six base extensions. Agent extensions are installed later by capability setup. | Profile `EditorLM` |

The installer's Python pin and `pythonVersion` in `src/tools/managedToolService.ts` (`3.12.10`) must change together: managed tools receive `EDITORLM_MANAGED_RUNTIME_VERSION` and compare the running interpreter version exactly, so a patch mismatch fails the runtime check.

### Product flow

1. **Inno wizard** (`installer/EditorLM.iss`: `AppId=EditorLM`, `PrivilegesRequired=lowest`, `Uninstallable=no`, `CreateAppDir=no`, `ArchitecturesAllowed=x64compatible`, `lzma2/max` solid compression, English only). It requires both usage acknowledgements â€” "Allow EditorLM local tools, including embedding and semantic search, for my projects. Native agent trust controls still apply." and "Embeddings and semantic search consume EditorLM tokens; any applicable token charges are paid to EditorLM under my EditorLM plan." â€” and at `ssPostInstall` writes `%LOCALAPPDATA%\EditorLM\state\usage-consent.json`:

   ```json
   {
     "schemaVersion": 3,
     "localToolsAccepted": true,
     "editorLmTokenCostsAccepted": true,
     "hosts": {}
   }
   ```

   Per-host acknowledgements are added to `hosts` later by capability setup. Silent installation (`WizardSilent`) is rejected because the acknowledgements require interaction.
2. **Worker launch.** Inno extracts the payload to `{tmp}` (`Install-EditorLM.ps1`, `Install-Progress.ps1`, `install-node-runtime.py`, `node-runtime-manifest.json`, `python-requirements-runtime.txt`, the three VSIX files) and runs hidden `powershell.exe -NoProfile -ExecutionPolicy Bypass -File Install-EditorLM.ps1 -Monitor -LogPath %LOCALAPPDATA%\EditorLM\logs\install-<version>.log`. `-Monitor` starts the real worker (with `-ProgressPath %TEMP%\EditorLM-progress-<guid>.json`) as a hidden child and supervises it (`Install-Progress.ps1`): once per second it reads the worker's status record (current component, elapsed time, downloaded megabytes when a download path is known, waiting flag) and prints `EDITORLM_STATUS`/`EDITORLM_DETAIL`/`EDITORLM_WARNING` lines that the wizard shows in its marquee page. Downloads show received bytes versus the same response's Content-Length and a percentage only when that total is known. Silent installation is not labeled stalled based on quiet logs. Python uses a unique explicit log and its MSI sibling logs for component activity; LibreOffice uses its explicit MSI log. A waiting stage displays the prominent Restricted Mode/Trust instruction; observation failures never cancel a healthy installation; a non-zero worker exit is a failure.
3. **Worker steps.** Runtime preparation, supporting extensions, EditorLM installation, extension verification and activation report to the installer progress window and transcript. Windows no longer writes or opens `WELCOME.md`; existing files from earlier runs are preserved.
4. **Activation request.** Before the EditorLM VSIX, the worker writes `%TEMP%/EditorLM-extension-activation-request.json` with `CreateNew`: schema 2, fresh nonce, timestamp, expected VSIX version and the shared extension-storage root plus the independently configured EditorLM profile id. No URL or extra window is used.
5. **Window timing.** On a clean install the profile window was opened earlier to create the profile; on an update the window opens after the extensions are installed. The wizard stays on top during automatic installation so the early VS Code window cannot cover live progress. The supervisor's `EDITORLM_WAITING:1` signal releases this state when VS Code needs user action; the transition back to `EDITORLM_WAITING:0` restores the installer above VS Code when automatic work resumes. The validated activation receipt publishes a non-waiting finishing status. Opening the log also releases it, and a `finally` block restores normal window ordering on success, failure or an exception. Progress updates never repeatedly activate the wizard or re-pin it over an explicitly opened log.
6. **Receipt.** Only the matching installed version in the expected empty profile handles the fresh request. It reports `activating` or `waiting_for_trust` from actual native Trust, then opens EditorLM and writes a schema-2 receipt bound to nonce/version/storage/profile-id. The worker checks these fields and `activated`, polls for up to ten minutes and cleans up protocol files. A generic window title is never a focus target; when no uniquely bound handle is available, the wizard stays accessible and asks the user to switch to the EditorLM setup window. macOS retains schema 1.
7. **Failure.** The worker publishes the failed step and error, preserves the transcript and returns non-zero. Inno offers the log in Notepad; a missing transcript is reported separately. No welcome document is created.
8. **Onboarding continues in EditorLM** ([Chapter 5](05_VS_Code_Extension.md)): inline e-mail registration (Spam/Junk and resend guidance), return to the originating window from the e-mail link, interface language (English default), assistant and optional-package choices, native folder chooser, capability installation with the automatic local MCP check (`editorlm/setup-check`, 15-second deadline, trusted private Node runtime only), Getting Started. At completion EditorLM closes only the generated `WELCOME.md` and non-dirty Microsoft Welcome/walkthrough tabs.

### Runtime-only repair

`Install-EditorLM.ps1 -RuntimeOnly` (optionally with `-LogPath`) repairs the five private runtimes â€” Python, Node, OCR, Pandoc and the PDF renderer â€” and exits. It creates no progress file, writes no welcome document and opens no VS Code window.

### Safety

- Workspace Trust is never disabled; EditorLM declares only its own Restricted Mode support and the Trust action is a documented user step.
- Nothing is added to the system `PATH`; the user's own Python is never modified.
- Every download is hash-pinned or signature-checked before use; cached verified bytes are reused.
- Installer payload and UI are English-only. `scripts/build-installer.ps1` rejects non-ASCII text and any Windows PowerShell 5.1 parse error in `Install-EditorLM.ps1` and `Install-Progress.ps1`, requires the two viewer VSIX files and the main VSIX in `release/`, locates `ISCC.exe` (Inno Setup 6 under `%LOCALAPPDATA%\Programs`, `%ProgramFiles%` or `%ProgramFiles(x86)%`), deletes any previous EXE of the same version and compiles with `/DVersion=<v> /DRepositoryRoot=<root>` to `release/EditorLM-Setup-<v>.exe`.
- Failures keep the log under `%LOCALAPPDATA%\EditorLM\logs` and return non-zero to Inno.

### Uninstall and registration cleanup

The EXE is not registered as an uninstallable program (`Uninstallable=no`): removing EditorLM means uninstalling the `editorlm.editorlm` extension from the `EditorLM` profile. VS Code then runs the `vscode:uninstall` hook, `out/src/integrations/uninstall.js`, which is also retained in each versioned private MCP runtime under global storage. It reads `%LOCALAPPDATA%\EditorLM\state\registrations\inventory.json` (schema 2, keyed by installation-family id; a valid schema-1 inventory is upgraded additively), uses owned receipts for both hosts, preserves other installations and edited or unowned files, keeps a Claude registration referenced by another entry, never recreates a missing project, and records per-entry failures in `cleanup-result.json` with a `retry` instruction. To retry after resolving an ownership or lock conflict, run the retained helper with the private Node executable and `--extension-root <exact removed extension path>` from that result. No provider application, credential, project source or package cache is deleted; package caches, runtimes and project law copies are retained with receipts.

### Clean-machine Windows Sandbox harness

`scripts/Start-Clean-Install-Test.cmd` (wrapping `scripts/Start-Clean-Install-Test.ps1`) needs the Windows Sandbox feature (`Containers-DisposableClientVM`, an administrator-approved feature that requires a restart). At every launch it selects the highest numeric `EditorLM-Setup-X.Y.Z.exe` version from `release/` and `release/candidates/` (published copy wins equal versions), then snapshots that EXE into `%LOCALAPPDATA%/EditorLM/SandboxRuns/<guid>/input/` together with `installer.json` (name and SHA-256) and the guest bootstrap; writes `EditorLM-Clean-Test.wsb` (`VGpu` enabled, networking on, audio/video/printer/clipboard redirection off, 8192 MB, the single read-only mapped folder `C:\EditorLM-Test-Input`, a logon command that runs the guest script) and starts Windows Sandbox. Options: `-PrepareOnly` (no VM), `-InstallerPath` (another versioned EXE), `-OutputRoot` (snapshot parent). Paths through junctions or symbolic links are refused; Dropbox/OneDrive placeholders are allowed.

The guest script `scripts/sandbox/Start-Guest-Test.ps1` refuses to run unless the user is `WDAGUtilityAccount` and the script sits in `C:\EditorLM-Test-Input`; it verifies the checksum, registers `en-US` and `he-IL` keyboards with English default, creates `Desktop\EditorLM Test Project`, and opens the verified installer before optional keyboard configuration; instructions are saved on the desktop without opening Notepad over the installer. Reset is closing the sandbox and discarding it; host snapshots remain. Server accounts, grants and audit records persist across sandbox runs, so the same e-mail exercises an existing account; first-ever registration needs a separate identity or the owner test-account reset ([Chapter 7](07_Hosted_Services_Auth_and_Data.md)). Keep Settings Sync and browser sync off (`Install (Do not sync)`). The harness is a test environment, not an installer or a repair of the host.

### Capability signing key

The capability signing key `editorlm-capabilities-20260904` (Ed25519) has its public key embedded in `resources/capability-trust.json`; the private key exists only at `%LOCALAPPDATA%\EditorLM\release-signing\capabilities-2026-09-04\signing-key.dpapi.json`, encrypted with Windows CurrentUser DPAPI in a directory restricted to the owner's Windows user (`scripts/windows-key-protection.ps1 protect|unprotect|secure-directory`). `scripts/sign-capability-release.cjs payload.json private-key.pem envelope.json` decrypts through an in-memory pipe; no plaintext key or password is placed in arguments or temporary files. `scripts/protected-signing-key.cjs NEW_EXTERNAL_DIRECTORY KEY_ID` creates a new key only and refuses an existing directory or a repository path; never rerun it to "repair" a key. Same-user processes can decrypt the key: this is local protection, not a hardware vault.

A portable backup, `EditorLM Backups/Signing Keys/editorlm-capabilities-20260904.backup.json` under the owner's Dropbox root, is created by `scripts/backup-signing-key.cjs PROTECTED_KEY NEW_BACKUP_PATH [--console]` (scrypt `N=131072, r=8, p=1`, AES-256-GCM, header-bound AAD; restoration verified with a signing challenge; existing files never overwritten). `scripts/Create-Signing-Key-Backup.cmd` runs it with hidden console password entry (`scripts/backup-password-dialog.ps1` is the native dialog variant). Recovery does not require the original Windows account; the password lives in a separate password manager.

### Capability publication tooling

All of it is offline; none of these commands connects to production.

| Command | Role |
| --- | --- |
| `node scripts/build-capability-packages.cjs NEW_OUTPUT KEY_ID VERSION` | Builds deterministic `editorlm.core`, `provider.codex`, `provider.claude-code` and `medical.il-disability` release inputs. |
| `node scripts/build-ocr-language-package.cjs INPUT NEW_OUTPUT LANGUAGE KEY_ID VERSION` | Builds a license-preserving OCR-language package (`ocr.fra`) from an entry in `scripts/ocr-language-sources.json`. |
| `node scripts/sign-capability-release.cjs payload.json private-key.pem envelope.json` | Signs a validated payload into the `{schemaVersion: 1, keyId, payloadBase64, sha256, signatureBase64}` envelope. |
| `node scripts/prepare-capability-publication.cjs INPUTS_JSON TRUST_JSON NEW_SQL` | Verifies every envelope and asset against the trust file and emits idempotent publication SQL (`on conflict â€¦ do nothing`). |
| `node scripts/prepare-capability-status.cjs revoke\|supersede ENVELOPE_JSON TRUST_JSON NEW_SQL` | Emits a guarded one-way status transaction; checking core-client compatibility before revoking core is a runbook step. |
| `node scripts/stage-capability-assets.cjs INPUTS_JSON TRUST_JSON NEW_OUTPUT_DIRECTORY` | Copies only declared, verified release assets into the managed-service image staging directory (`/app/capability-releases`). |
| `node scripts/verify-capability-publication.cjs` | The `prepackage:vsix` gate (trust ring present, private Node metadata verified). |
| `python scripts/verify-capability-container.py` | Confirms container assets match the declared immutable releases. |
| `python scripts/verify-vsix.py <vsix>` | Rejects `extension/.agents/`, `extension/.claude/`, `extension/resources/Law/`, medical stub templates, `extension/supabase/`, `extension/gateway/`, `extension/scripts/`, `extension/.test-runtime/`, `extension/.test-supabase/`, `extension/render*.yaml` and any `editorlm-medical-` name; checks version and identity; loads the extension module, tokenizer and WASM in isolation. |

Signed envelopes and assets live under `gateway/skill-service/capability-releases/<id>/<version>/` (historical immutable releases are preserved); publication inputs and SQL under `release/capabilities-<version>/`, independently versioned and preserved. A locally signed package does not update any installed catalog by itself: publication SQL is applied to the database after the service that serves the assets is live ([Chapter 7](07_Hosted_Services_Auth_and_Data.md)).

## Tester handoff notes

Text to send with the installer.

**What the beta includes.** Free e-mail registration started inside EditorLM; 2,000,000 embedding tokens for each eligible verified signup, more on request from **My Account** (added manually by the owner), no daily or weekly cap and no automatic refill; Codex, Claude Code in VS Code, or both; the optional disability/medical-committee package; interface, chat, document and OCR language choices; editable user skills under `user Skills/`; balance, usage history and credit requests in **My Account**; local per-project agent and embedding token usage on the Account page. EditorLM is free; Codex and Claude subscriptions are paid to their providers; payments and company billing are not enabled; Windows x64 only.

**Install and sign in.** (1) Get the installer from the person who invited you; it is unsigned and Windows SmartScreen may warn â€” stop if the file or its origin is unexpected. (2) Run it, read and accept both usage acknowledgements, approve VS Code Workspace Trust only for the setup window; if LibreOffice is missing the installer downloads it and asks for administrator permission. (3) In EditorLM enter your e-mail and select **Send sign-in link**. (4) Keep that window open; check Inbox and Junk, open the link and choose **Open EditorLM**; setup continues in the same VS Code window. (5) Choose languages, assistant(s), optional package and a project folder; setup verifies the local tool connection; then open your assistant's panel, sign in to it and approve EditorLM's tools when asked. (6) If an old account is displayed, use **Sign out or change account** first; never reuse a sign-in link from a deleted account. Start sign-in inside EditorLM, not on the account website. Never send passwords, API keys, confirmation links or authentication codes to anyone. Do not use the EditorLM development repository as a document project.

**Files and privacy.** Original sources, processed files, drafts and the local search index stay in the project folder. Embedding and semantic search send the necessary text or query to EditorLM's gateway and its embedding provider: local storage does not mean that no text leaves your computer. The chosen AI assistant handles its own requests under that provider's terms. EditorLM stores account, security and usage records to operate the service. Share only material you are allowed to process with the selected services.

**Support.** Contact the person who supplied the installer; report the app version, the action tried and the visible error; leave private documents and secrets out. Keep project files if work fails; do not delete the local project to retry sign-in.

**Release identity.** Client and installer share one version; the standalone `editorlm-<version>.vsix` is for developers, testers use the EXE; capability packages keep their independent versions.

## macOS bundle

`npm run package:macos` (`scripts/build-macos-installer.py --version <v>`) writes `release/candidates/EditorLM-Setup-<version>-macOS.zip`, with normalized text and `0755` on the command file. It contains the installer command, native consent dialog, README, main/RTF/Office VSIX files, Python requirements and the private Node installer/manifest. It consumes the existing main VSIX under `release/candidates/` and viewers under `release/rtf-editor/` and `release/office-viewer/`; it rebuilds nothing and publishes nothing.

The command resolves or downloads universal VS Code, uses one `EditorLM` profile window, provisions isolated Python 3.12.10, private Node 24.20.0, Pandoc 3.10.2 and LibreOffice 26.8.0 when absent. The native dialog accepts local processing and EditorLM token costs; the installer writes schema-3 base consent with no approved hosts. After sign-in and folder selection, the existing shared Setup UI selects Codex, Claude Code or both, records host-specific consent and performs transactional capability installation and the local MCP connection check. The installer itself installs no agent extension. Activation retains the temporary UUID request, exact nonce-bound receipt, ten-minute wait, Workspace Trust prompt and `~/Library/Logs/EditorLM/install-<version>.log`.

For local Mac capability candidates, run `node scripts/build-capability-packages.cjs NEW_OUTPUT KEY_ID VERSION --include-macos` after compilation. Only `editorlm.core`, `provider.codex` and `provider.claude-code` gain `darwin/arm64` and `darwin/x64`; their existing `win32/x64` target remains. The minimum client is at least 2.5.4. Medical and OCR packages remain Windows-only. The default builder remains Windows-only. All exact-version dependencies must be published together, including rebuilding the Windows OCR language package against the new core version. Use `build-ocr-language-package.cjs ... --minimum-client-version 2.5.4` for that set; both medical and OCR releases must inherit the new core client floor so older Windows clients keep resolving the previous coherent set. The client verifies every catalog signature before filtering out other platforms, and independently checks target compatibility during resolution.

The signed 2.3.1 capability set was published on 22 September 2026; see Chapter 11 for deployment and authenticated catalog evidence. The 2.5.4 installer remains a candidate without native macOS acceptance. Existing signed releases must never be rewritten. Windows-host tests exercise test-key-signed candidate resolution, isolated setup transactions for both architectures and all three host selections, incompatible-package rejection, corrupt catalog entries, the actual Bash consent writer and archive checks. The host installers and native MCP checks are mocked in the setup matrix; it is not a Mac execution result. OCR provisioning, native Word automation, Apple signing/notarization and clean-Mac acceptance remain open; see [Chapter 9](09_Future_Planning_and_Known_Gaps.md#platform-and-packaging).

## Managed-service deployment

The managed service (`https://skills.editorlm.com`; Render Docker service `editorlm-managed-service`, `srv-dach3sifngtc73dfthc0`, plan `0.5c-512mb`, Frankfurt, root `gateway/skill-service`; environment `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` only) is described in [Chapter 7](07_Hosted_Services_Auth_and_Data.md). This section is the operating procedure.

### Deployment policy

- The managed service deploys automatically through Render's native **After CI Checks Pass** integration linked to `main` (`render.yaml`: `branch: main`, `autoDeployTrigger: checksPass`). Render deploys an eligible `main` commit that touches the service root once both GitHub workflows have passed.
- The account service (`editorlm-account-service`, `render-accounts.yaml`) remains a manual exact-commit deployment. Blueprint Auto Sync stays off on both services; the Blueprint's historical `free` plan declaration must never be synced over the live `0.5c-512mb` plan.
- The GitHub deployment controller stays disabled so there is exactly one deployment writer.
- Server before client: a server change that accepts new fields ships first and stays compatible. Database migrations, entitlement decisions, secret placement or rotation, hosting-plan and DNS changes are gated by a person.

### Deploying a reviewed change

1. Push the development branch and open a pull request into `main`; require the applicable GitHub checks; merge; keep the development branch.
2. Wait for Render to deploy the merged commit; verify the exact deployed commit and **Live** state in the dashboard. Do not issue a parallel manual deploy and do not enable the controller.
3. Verify `GET /healthz` (`status`, `skillCatalogRevision`, `datasetVersion`), then anonymous rejection (a correctly shaped anonymous `POST /v1/skills/get` returns HTTP 401), then the authenticated check below. A successful build is not behavioural acceptance.
4. For a semantic failure that passes health, use Render **Rollback** and correct the source in Git. A dashboard rollback or a specific-commit manual deploy can switch off native auto-deployment â€” verify and deliberately restore **After CI Checks Pass** afterwards. (Render's API rollback does not switch it off.)
5. Client installers, account-service changes and database migrations follow their own procedures.

Manual exact-commit deployment (the account service, or a fallback for the managed service): Render dashboard â†’ deploy the exact commit â†’ verify Live and health; change no plan, environment, Blueprint or trigger.

### Authenticated post-deployment check

Use a local checkout matching the deployed release. Run the VS Code task **EditorLM: smoke deployed managed service** or:

```powershell
./scripts/smoke-managed-service.ps1 -MedicalCapabilityVersion <installed medical version> -PythonPath ./.test-runtime/Scripts/python.exe
```

The wrapper accepts only `https://skills.editorlm.com` as `-ServiceUrl`, requires Python 3.10+ with `httpx` (installs nothing), reads the test-account access token with hidden input and passes it through stdin only (`--token-stdin`), never as an argument, environment variable or file. `gateway/skill-service/smoke_service.py` refuses every redirect, reads the client version from `package.json`, bounds response sizes (2,000,000 bytes) and waits, requires `application/json` and `no-store`, and prints a concise result or a fixed failure code (`smoke_origin_invalid`, `smoke_http_failure`, â€¦). It verifies health identifiers; workflow for both hosts in core-only and medical contexts; all cores and their complete declared references with binding, continuation, bodies, versions, request IDs, expiry and digests; and schedule lookup, chapter/section navigation and original-source access against the local law store. The test account needs base and medical entitlement; the checker changes no account state, performs no embedding and submits no project data.

### Wording publisher

For Markdown-only changes under `gateway/skill-service/skills/` or `gateway/skill-service/workflow/WORKFLOW.md`:

1. Edit the Markdown.
2. Optionally run **EditorLM: validate managed service**.
3. Run **EditorLM: publish server skill changes** (`scripts/publish-server-skills.ps1 -Message "<short message>"`).

The publisher requires branch `main` tracking `origin/main`, one matching fetch/push URL, an empty index and HEAD equal to freshly fetched `origin/main`. It runs `python gateway\skill-service\release_skill.py --bump-changed` (increments each changed skill's version, the workflow version when `WORKFLOW.md` changed, and `skillCatalogRevision` in `manifest.json`; rejects any other changed file), then `validate-skill-service.ps1`, re-verifies branch and HEAD, `git diff --check`, stages only `skills/**/*.md`, `shared-references/*.md`, `workflow/WORKFLOW.md` and `manifest.json`, verifies the committed tree equals the reviewed tree and its parent is the base commit, re-fetches and pushes `<commit>:refs/heads/main` with `push.followTags=false`. A rejected or uncertain push keeps the local commit; inspect the remote before retrying. Shared-reference changes increment every declaring core and the catalog. Python and other service files use the normal reviewed commit/PR flow. After the push, Render deployment and the authenticated check follow.

### Rollback and failure handling

- A container that fails `/healthz` is never promoted; Render keeps the previous healthy instance.
- Semantic problems: Render Rollback, then Git correction; never edit skill files inside a running container (Git plus `manifest.json` are the source of truth).
- Health validates the core store and reports missing optional medical data as `datasetVersion: unavailable` without disabling core workflows â€” which is why the authenticated check is required.
- A rollback cannot undo ledger or schema changes; local files and the local index are never affected.

### Disabled deployment controller

`deployment_main.py` and its companions are kept tested and never activated. `deployment_main.py` requires `EDITORLM_MANAGED_DEPLOY_ENABLED == "true"`, GitHub Actions, repository `MarkmanGilad/EditorLM`, `refs/heads/main`, a push or dispatch event, a clean checkout of the exact SHA and passing service/container and publisher jobs, and prints only bounded codes and validated identifiers. `deployment_guard.py` verifies the previous release before any write, verifies the candidate after it is live and rolls back only its own confirmed failed candidate, never on observation timeouts, never retrying a write blindly. `deployment_snapshot.py` exports the committed `package.json`, manifest, `PROTECTION.md`, skills, workflow, shared references and law data through read-only `git archive` (no `extractall`; rejects links, traversal, duplicates, more than 2000 files or 64 MiB). `deployment_smoke.py` authenticates a separately provisioned, UUID-pinned, non-admin test account against `https://kggaqypblwbpttlovtns.supabase.co`, rejects privileged keys and closes its own session. `deployment_render.py` targets only `srv-dach3sifngtc73dfthc0` in owner `tea-dacgv2qfngtc73dfc160`, checks repository, branch `main`, root `gateway/skill-service`, Docker, health path, region `frankfurt`, the approved plan and that `autoDeploy` is `no`, scans bounded paginated history and performs one deploy or one rollback POST.

Activation would need a dedicated smoke identity with core and medical entitlement (never the owner's administrator account and never by enabling public signup), the secrets and variables in the protected `managed-service-production` environment (`EDITORLM_MANAGED_RENDER_PLAN` = `0.5c-512mb`, `EDITORLM_MANAGED_MEDICAL_VERSION` = the installed medical release), a reconciled `render.yaml` and a hosted deploy/rollback rehearsal. Because `deployment_render.py` requires `autoDeploy: no`, activating it means deliberately switching from the native auto-deploy model; the two are never enabled together.

## Release procedure and checklist

### Client release

1. **Version.** Increment `package.json` for every local VSIX or installer update. Bump the managed manifest (`skillCatalogRevision`, skill versions, `minimumClientVersion` where a skill needs the new client) through the wording publisher or a reviewed commit when guidance changed, and the capability release versions only when packages are rebuilt and re-signed.
2. **Build.** `npm run package:release` â€” the full test gate, the `verify-capability-publication.cjs` preflight, the VSIX exclusion and isolated module/tokenizer/WASM checks in `verify-vsix.py`, the PowerShell ASCII/parse checks and Inno compilation. Set `EDITORLM_TEST_SERVICE_PYTHON`, `EDITORLM_TEST_WORD_RENDER=1` and `EDITORLM_TEST_EVIDENCE_RENDER=1` in a normal Windows session so the optional tests run. The chain also runs `package:macos` from the same VSIX set. Both platforms must be packaged for every client version, including shared installation error diagnostics.
3. **Diff review.** Confirm the release diff contains substantive changes only and that `.gitattributes` still preserves LF for the managed Python tools and byte-exact signed capability assets.
4. **Verify and record.** Record each artifact's bytes and SHA-256, the checks run and any remaining manual acceptance in the release-history appendix of [Chapter 11](11_Current_State_Verification.md).
5. **Housekeeping.** Remove the superseded main EXE/VSIX pair only after the replacement pair is verified (a locked EXE is left until its process closes; never terminate a user's process). Preserve the independently versioned capability packages (`release/capabilities-<version>/`) and viewer packages (`release/rtf-editor/`, `release/office-viewer/`).
6. **Commit** source, version and evidence; ignored binaries and private operator data are never committed.
7. **Distribute.** When distribution is intended, publish the Windows EXE and VSIX as a GitHub prerelease on the exact commit and send the link. Service deployment and database publication are separate approved actions.

### VSIX-only upgrade path

On a working installation, install `release/editorlm-<version>.vsix` over the existing extension (`code --profile EditorLM --install-extension â€¦ --force`, or `npm run install:local` on the development machine) and reload VS Code. Activation refreshes the managed project assets and tools in initialized projects (`refreshManagedProjectShell` and the asset distribution in `src/project/projectAssets.ts`); start a new agent conversation so the agent host obtains the current tool catalog. A VSIX update does not update the bundled viewers and installs no missing runtime â€” use the full EXE for those; the installer verifies the viewer versions and fails with "updating only the EditorLM VSIX does not update its bundled viewers" otherwise.

### Standing evaluations

These verify delivered behaviour before a release is offered beyond the closed beta; they are not workflow stages. Results are recorded in [Chapter 11](11_Current_State_Verification.md).

1. **Source processing and writing entry.** From a clear request after registration: reproducible real-session Source Processing across readable and complex formats (difficult CSV/HTML included) and a document above 30,000 tokens, with bounded canonical-range reads, current locations, required review coverage, a concise description, unchanged originals and one registry record. For a new Draft or medical argument, verify one planning offer combined with any readiness warning and one pause; “write now” skips only the offer. Test requested writing and interruption/resume in ordinary work documents with valid full references.
2. **OCR corpus** on Windows: scanned and mixed Hebrew/English PDFs, text-heavy images, rotation, columns, poor contrast, empty output, low-confidence text and an overconfident failure; original hashes, page and bounding-box provenance, raw/reviewed separation, review of every flagged region, honest unresolved reporting, interruption/resume, independent completion and embedding readiness; record engine and language-data versions, hashes, timing and accuracy.
3. **Retrieval** on a human-labelled corpus: page-aware chunks and candidate-page recall.
4. **Writing and rendered deliverables**: a DOCX starter whose hash stays unchanged while a working copy and final DOCX are developed; a non-editable base used as reference only; several `sources/examples/` files whose structure influences the result while their claims never become evidence; an inherited unsupported claim that stays unsupported until corrected; final DOCX and PPTX rendered and inspected for clipping, overflow, broken multilingual text, missing content and unreadable references; source/reference checks resolving to registered evidence; registry and corpus-map proof that `sources/starter/`, `sources/examples/`, `sources/templates/`, `.editorlm/excluded/` and `work/` never became sources, chunks or embeddings while same-named nested evidence folders still do. In the installed VSIX, open several links to different pages of the same Unicode-named PDF in changing order and confirm exact page navigation.
5. **Evidence PDF**: scanned Hebrew/English pages, rotation, annotations, forms, layers and digital signatures; every output page compared visually with its original.
6. **Installer matrix**: VSIX-only setup, upgrade, uninstall and MCP cleanup; EXE fresh install, existing profile, runtime-only, controlled failure (useful-log and pre-log messages), LibreOffice MSI/UAC, live progress, in-window Restricted Mode approval, e-mail send/receipt/link/callback to the originating window with Spam/Junk and resend guidance, inline e-mail form, native folder selection, automatic panel opening, English/Hebrew interface, Codex-only, Claude-only and both-host setup with MCP checks, account tab and sign-out/switching, project creation from a folder without `.vscode/`, existing-project upgrade; no startup mutation or registry error in an uninitialized folder; no console window appears or remains; the English-only PowerShell payload parses under Windows PowerShell 5.1. The Windows Sandbox harness is the clean-machine environment.
7. **Installed-host capability evaluation**: Codex-only, Claude-only and both-host discovery and activation; a fresh Claude-only machine; mid-session activation and reload; router discovery exactly once per host; live optional-entitlement withdrawal and restoration; French scanned-source OCR; VS Code update and uninstall-hook ordering; two simultaneous project windows; the setup wizard reviewed in English and Hebrew RTL, keyboard-only and high-contrast.
8. **Hosted account acceptance**: installed-client registration and grant, browser handoff, administrator bootstrap and MFA, manual grant, real alert delivery, provider usage comparison, closure; the accounts contract stays covered by `test:accounts-db` and `test:accounts-auth`.
9. **macOS clean-Mac matrix** (deferred with the bundle).

Housekeeping, not a gate: replace the bundled PDF viewer when an upstream `mathematic-inc/vscode-pdf` release contains the exact-page fix (PR #61); verify EditorLM's exact-page links against it before removing the bundled viewer and its copied assets.

### Privacy and packaging checks

Verify on every release: installers and the extension collect no passwords, API keys, agent credentials or source documents (the agent's own sign-in stays in its own panel); only normalized chunks or focused query text reach the embedding gateway â€” no paths, names, vectors or conversations (gateway contract tests plus a hosted request inspection); managed-service requests carry only the minimum query or provision identifier and schedule lookups never contain patient identifiers, medical narrative or project documents; production logs on the account website, managed service and Edge Function retain no request bodies, authorization headers or source content.

Packaging boundary: one unsigned `EditorLM-Setup-<version>.exe` around the matching VSIX; developers may use the VSIX directly. Code signing, offline VS Code bundles, enterprise-managed installation, automatic updates, Linux packaging and a standalone Code - OSS application are later work ([Chapter 9](09_Future_Planning_and_Known_Gaps.md)).

## RTF editor maintenance

EditorLM bundles a maintained fork of the NextGenPowerToys RTF Markdown Editor as `editorlm.rtf-markdown-editor` (source `vendor/rtf-markdown-editor`; provenance, MIT licence and patches in `resources/rtf-editor/`: `LICENSE.txt`, `rtf-3.3.1-editorlm.patch`, `upstream-links-save.patch`, `upstream-save-lifecycle.patch`; the upstream fixes were filed as upstream issue #8 with those patches). Independent extension, command (`editorlm-rtf-markdown-editor.*`), configuration and view identifiers (`editorlm-rtf-markdown-editor.editor`) prevent Marketplace collisions; upstream AI PDF conversion, chat participants and third-party skill resources are excluded, and `scripts/verify-rtf-vsix.py` enforces that.

Version 3.3.5 provides: a toolbar with a visible Save button, Ctrl+S/Cmd+S bound to the physical `KeyS` (works on Hebrew layouts), Hebrew direction controls, saves through the `workspace.save` lifecycle (dirty tracking paired with VS Code-managed saves; blur, hide and unload saves gated on an actual pending edit; byte-identical writes skipped), link preservation through table conversion, the bounded EditorLM PDF URI scheme routed through the extension host with single click dispatch, local `.html`/`.htm` links opened with `vscode.openWith` + `workbench.editor.browser` with the fragment preserved, Markdown anchor navigation (`editorlm-rtf-markdown-editor.openAnchor`) queued until content loads, hidden source comments and metadata preserved through editing, external-change conflict blocking and stale-webview rejection. New projects associate `.md`/`.markdown` with the editor and `.html`/`.htm` with VS Code's built-in browser ([Chapter 5](05_VS_Code_Extension.md)).

Maintenance procedure: patch under `vendor/rtf-markdown-editor`, run `scripts/test-rtf-save.cjs` and `scripts/test-rtf-editor.cjs`, bump the fork's `package.json` version, run `npm run package:rtf`, update the pinned file name in `scripts/build-installer.ps1`, `installer/EditorLM.iss` and `installer/macos/Install-EditorLM.command`, then build the full installer (a VSIX-only client update cannot carry a new viewer). The Office viewer (`editorlm.office-open-xml-viewer` 0.86.5, source `vendor/office-viewer-source`, build shims in `vendor/office-viewer-build`) follows the same pattern with `npm run package:office`, `scripts/verify-office-vsix.py` and the installer's exact-version assertion.

## Operational safety

- Preview is the default for the owner test-account reset, purge and cleanup functions and every publication or handoff preparation tool; execution needs explicit flags or typed confirmations.
- Production secrets are loaded from protected environments (Render, Supabase Edge secrets) or CurrentUser DPAPI bundles, never from command arguments, repository files or chat.
- Operator scripts validate the expected repository, account UUID and e-mail, commit, database identity and output directory before acting, and refuse existing output directories.
- The managed service deploys automatically after CI on `main`; the account service is deployed manually from an exact commit; Blueprint Auto Sync and the GitHub controller stay off.
- Account, database and Auth tests target isolated local services on loopback, never production; the smoke checker pins the production origin, refuses redirects and changes no state.
- Capability releases are immutable and signed; preserved releases are never re-signed; empty production trust blocks distribution.
- Cleaners and package builders use explicit allowlists (`clean-output.cjs` removes only `out/`; `stage-capability-assets.cjs` copies only declared assets) and refuse unexpected paths.
- The installer never disables Workspace Trust, never touches the system `PATH` or the user's Python, and never deletes provider applications, credentials, project sources or package caches.

## Installer-file map

| File | Responsibility |
| --- | --- |
| `installer/EditorLM.iss` | Inno wizard: consent page and JSON, silent-install refusal, payload extraction, hidden worker launch with `-Monitor`, live status lines, log opening, exit handling. `Uninstallable=no`, `PrivilegesRequired=lowest`, x64 only. |
| `installer/Install-EditorLM.ps1` | The Windows provisioning worker: VS Code resolution/installation, profile creation and default, private Python/Node/OCR/Pandoc/LibreOffice provisioning with pinned hashes, extension installation and version assertion, legacy viewer removal, activation request/receipt, welcome checklist, failure reporting, `-RuntimeOnly` and `-Monitor` modes. |
| `installer/Install-Progress.ps1` | Shared status publisher and the read-only supervisor: per-second status, elapsed/download detail, response-sized download percentages, vendor component logs and waiting state; never fabricates installation percentages or cancels the worker. |
| `installer/install-node-runtime.py` | Validates the Node archive inventory and hash from the manifest and installs the private runtime atomically. |
| `installer/node-runtime-manifest.json` | Pinned Node 24.20.0 URLs, hashes and executable members per platform. |
| `installer/ocr-runtime-manifest.json` | Pinned Tesseract engine, signer, `tessdata_fast` commit and language-file hashes; Python renderer/image library pins. |
| `installer/python-requirements-runtime.txt` | Exact private-runtime libraries. |
| `installer/test_node_runtime.py` | Positive and negative tests for the Node archive installer. |
| `installer/macos/Install-EditorLM.command` | Deferred macOS installer flow. |
| `installer/macos/EditorLM-Consent.js` | macOS JXA consent dialog. |
| `installer/macos/README.txt` | macOS user instructions and the unverified-support boundary. |

## Script-file map

### Build and package

| File | Role |
| --- | --- |
| `scripts/clean-output.cjs` | Deletes only `out/` with bounded retries on transient Windows errors. |
| `scripts/build-installer.ps1` | Checks the three VSIX inputs, ASCII/parse-validates both installer scripts, locates Inno Setup 6 and compiles `release/EditorLM-Setup-<v>.exe`. |
| `scripts/build-macos-installer.py` | Assembles the deterministic macOS ZIP with normalized text and permissions. |
| `scripts/build-rtf-editor.cjs` | Bundles, packages and verifies the maintained RTF editor VSIX. |
| `scripts/build-office-viewer.cjs` | Tests, builds, packages and verifies the maintained Office viewer VSIX, including the byte comparison and Windows browser gate. |
| `scripts/build-embedding-edge.cjs` | Generates (or with `--check` verifies) the Edge Function's parser/tokenizer modules from the desktop sources and pinned WASM/ranks. |
| `scripts/build-capability-packages.cjs` | Builds deterministic core/provider/medical package release inputs. |
| `scripts/build-ocr-language-package.cjs` | Builds a licence-preserving OCR-language package from an approved source. |
| `scripts/ocr-language-sources.json` | Approved OCR language source, version, hash and licence inventory. |
| `scripts/stage-capability-assets.cjs` | Copies only declared, verified release assets into the service image staging directory. |
| `scripts/sign-capability-release.cjs` | Signs a validated payload with the DPAPI-protected release key through an in-memory pipe. |
| `scripts/prepare-capability-publication.cjs` | Verifies signed releases and emits idempotent publication SQL. |
| `scripts/prepare-capability-status.cjs` | Emits a guarded one-way revoke/supersede SQL transaction. |
| `scripts/verify-capability-publication.cjs` | `prepackage:vsix` gate for the trust ring and private Node metadata. |
| `scripts/verify-capability-container.py` | Confirms container assets match declared immutable releases. |
| `scripts/verify-vsix.py` | Inspects the EditorLM VSIX: version, identity, forbidden content, isolated module/tokenizer/WASM loading. |
| `scripts/verify-office-vsix.py` | Verifies Office viewer identity (`editorlm`/`office-open-xml-viewer`/`0.86.5`), licences, WASM parsers, navigation commands and fresh-build byte equality. |
| `scripts/verify-rtf-vsix.py` | Verifies RTF editor identity, custom-editor contribution, exclusions and isolated module loading. |
| `scripts/generate-writer-probe.py` | Regenerates `src/shared/writerEnvironmentProbe.ts` from the canonical `find_soffice`/font/renderer helpers in `resources/project-shell/tools/office_renderer.py`. |

### Account, database and key operator scripts

| File | Role |
| --- | --- |
| `scripts/account-service-setup.cjs` | Windows-only interactive menu (`menu <dir>`): generates the restricted-login SQL with a SCRAM verifier, the Render key fields and the pooler URL into a CurrentUser DPAPI bundle; no network, no plaintext files, no secret stdout. |
| `scripts/Account-Service-Setup.cmd` | Launcher: `account-service-setup.cjs menu %LOCALAPPDATA%\EditorLM\account-service\beta-20260905`. |
| `scripts/account-service-login.sql` | Fixed restricted-role login transaction template. |
| `scripts/account-setup-clipboard.ps1` | Copies one secret from stdin to the clipboard with history/cloud-sync exclusion and clears it on Enter; refuses captured execution; prints nothing. |
| `scripts/embedding-key-setup.cjs` | Interactive menu for the `EDITORLM_INPUT_HMAC_*` key bundle (first-key tool, not rotation). |
| `scripts/Embedding-Key-Setup.cmd` | Launcher: `embedding-key-setup.cjs menu %LOCALAPPDATA%\EditorLM\embedding-security\beta-20260905`. |
| `scripts/protected-signing-key.cjs` | Creates a new DPAPI-protected Ed25519 signing key in a new external directory. |
| `scripts/windows-key-protection.ps1` | Narrow DPAPI adapter (`protect`, `unprotect`, `secure-directory`). |
| `scripts/backup-signing-key.cjs` | Password-encrypted portable backup and verified restore of the signing key. |
| `scripts/backup-password-dialog.ps1` | Native hidden password dialog for the backup. |
| `scripts/Create-Signing-Key-Backup.cmd` | Launcher for the backup with console password entry and the owner's Dropbox target path. |
| `scripts/prepare-accounts-baseline.cjs` | Assembles or `--check`s the eight-module baseline handoff (`accounts-baseline.sql` + manifest) offline. |
| `scripts/prepare-accounts-beta-reset.cjs` | Assembles or `--check`s the historical replacement handoff; refused by the installed schema. |
| `scripts/reset-owner-test-account.cjs` | Preview (default), `--rehearse` or `--apply` reset of the owner's test account by exact UUID and e-mail through the Supabase CLI under `.test-runtime/supabase-cli-2.116.0/`. |
| `scripts/accounts-deployment-inventory.sql` | Read-only installed database, module and release inventory. |
| `scripts/accounts-enable-beta-signup.sql` | The one-time first-activation script (refused after first execution). |
| `scripts/accounts-legacy-data-check.sql` | Read-only check of old schema/data before baseline decisions. |
| `scripts/accounts-reset-state-check.sql` | Read-only prerequisites/current-state check for the historical reset. |
| `scripts/accounts-reset-verification.sql` | Read-only post-reset invariant check. |
| `scripts/accounts-restore-fingerprint.sql` | Fingerprint query used to compare a restored database with its source in the restore rehearsal. |

The procedures that use these scripts (first activation, administrator bootstrap, configuration, retention, purge, cleanup, Edge deployment, owner reset) are in [Chapter 7](07_Hosted_Services_Auth_and_Data.md).

### Tests, smoke, publication and developer utilities

| File | Role |
| --- | --- |
| `scripts/test-accounts-db.cjs` | Real loopback PostgreSQL suite: baseline, accounting, authority, retention, capability publication, restore rehearsal. |
| `scripts/test-accounts-auth.cjs` | Starts isolated Auth, PostgREST, SMTP sink and the account service; tests passwordless sign-in, handoff, admin MFA, closure and operator cleanup. |
| `scripts/test-accounts-reset.cjs` | Rehearses the historical replacement on a disposable old-schema database. |
| `scripts/test-skill-publisher.cjs` | Windows-only publisher scenarios against disposable local bare remotes. |
| `scripts/test-office-viewer.cjs` | Browser acceptance of the built Office renderer or a supplied VSIX with a synthetic DOCX. |
| `scripts/test-rtf-editor.cjs` | RTF/Markdown conversion, RTL, link and host-routing regression harness. |
| `scripts/test-rtf-save.cjs` | Save-lifecycle harness for the RTF provider. |
| `scripts/validate-skill-service.ps1` | Managed-service unit tests and `py_compile` with the test interpreter. |
| `scripts/smoke-managed-service.ps1` | Authenticated production smoke wrapper with hidden token entry. |
| `scripts/publish-server-skills.ps1` | Validates, versions, commits and pushes wording-only managed-skill changes to `main`. |
| `scripts/evidence-packet-rendering-trial.py` | Local synthetic renderer/link/page-signature feasibility trial (`--soffice PATH --output NEW_DIRECTORY`); never installed into projects. |
| `scripts/codex-usage.py` | Standalone per-project Codex usage and cost report from `~/.codex/sessions`; separate from the extension's usage UI. |
| `scripts/preview-setup.cjs` | Local setup-page and welcome-page preview server on `127.0.0.1:4173`. |
| `scripts/preview-capability-setup.cjs` | Local capability-page preview server. |
| `scripts/Start-Clean-Install-Test.ps1` | Snapshots the current EXE and starts the Windows Sandbox harness (`-PrepareOnly`, `-InstallerPath`, `-OutputRoot`). |
| `scripts/Start-Clean-Install-Test.cmd` | Launcher for the harness. |
| `scripts/sandbox/Start-Guest-Test.ps1` | Guest-side bootstrap: checksum, keyboards, test project folder, installer launch. |

## Maintainer runbook

**A code or guidance change.**

1. Inspect `git status` and preserve unrelated changes.
2. Identify the current contract in this book, the code and the tests.
3. Make the smallest source change and update tests and the book together.
4. `npm run compile` and the focused tests, then `npm test` with `EDITORLM_TEST_SERVICE_PYTHON` set (outside an agent sandbox when DPAPI tests are involved).
5. For managed-service Python: `scripts/validate-skill-service.ps1`. For the account service: its unittest suite. For database or Edge changes: `npm run check:embedding-edge`, the Deno tests, `test:accounts-db`, `test:accounts-auth`.
6. Increment `package.json` only when a new VSIX or installer is built.

**Publish a managed-skill wording change.** Edit the Markdown â†’ **EditorLM: validate managed service** â†’ **EditorLM: publish server skill changes** â†’ wait for CI and Render â†’ `/healthz`, anonymous 401, authenticated smoke.

**Change a managed skill together with client code.** Reviewed PR into `main` (the publisher refuses mixed change sets); if the skill needs the new client, raise its `minimumClientVersion` in `manifest.json`; deploy the service first, then release the client.

**Change a managed Python tool** (`resources/project-shell/tools/*`). Update the tool and its `test/*_test.py`; keep LF endings; bump `package.json`; build and install the VSIX (activation refreshes tools in initialized projects); update the MCP description/schema and compatibility floors when the tool contract changes; shared-reference changes bump every declaring core and the catalog.

**Build and distribute a client release.** Follow [Client release](#client-release): bump version â†’ `npm run package:release` â†’ record hashes â†’ remove the superseded pair â†’ commit â†’ GitHub prerelease when distribution is intended.

**Install or repair a machine.** Full EXE for a new machine or a viewer/runtime change; `Install-EditorLM.ps1 -RuntimeOnly` to repair runtimes; VSIX-only for an extension-only update; `code --profile EditorLM --uninstall-extension editorlm.editorlm` to remove (the uninstall hook cleans registrations; retry with the retained helper and `--extension-root` after a conflict).

**Test a clean install.** `scripts/Start-Clean-Install-Test.cmd`; observe in the sandbox; discard; use a separate identity or the owner reset for first-ever registration.

**Publish a capability package.** Build (`build-capability-packages.cjs` / `build-ocr-language-package.cjs`) â†’ sign (`sign-capability-release.cjs`) â†’ `prepare-capability-publication.cjs` â†’ stage into the service (`stage-capability-assets.cjs`, then the reviewed service commit and deployment) â†’ apply the publication SQL to the database â†’ verify with the capability catalog route and an installed client. Revoke or supersede only through `prepare-capability-status.cjs` after checking client compatibility.

**Rotate or recover keys.** Never rerun a setup or key-creation tool against an existing directory; create a new key in a new directory, add it to the trust ring or key map alongside the old one, re-sign or re-deploy, then retire the old entry. Recover the signing key from the encrypted backup with `backup-signing-key.cjs` and the password from the password manager.

**Deploy the account service or the database.** Follow the procedures in [Chapter 7](07_Hosted_Services_Auth_and_Data.md): manual exact-commit Render deploy for the website; offline baseline assembly and `--check` for the database; Edge Function upload only after `npm run check:embedding-edge`.

## Installer publication gate (2.5.0)

VSIX, Windows EXE and macOS ZIP packaging produces candidates under `release/candidates/`, always at the same version and with one shared verified VSIX. After deploying the required server/catalog, run `npm run publish:installers -- --project <open-EditorLM-project>`. The publisher verifies live health and authenticated signed declarations, resolves core/provider setup for both Mac architectures, validates the VSIX, Windows EXE version and Mac archive/shared-VSIX identity, then records the three files and their hashes under `release/`.

The same command automatically uploads only those three receipt-bound files to `MarkmanGilad/EditorLM-Downloads`. It uses the workstation's existing `gh` login, creates a draft beta release, checks GitHub's SHA-256 values and publishes only the complete set. It never pushes source or changes repository visibility. The downloads repository remains private at the owner's request, so downloads require an authorized GitHub login. Native Mac/clean-machine acceptance remains separate from archive verification and is stated in the release notes. GitHub's automatic source archives contain only the downloads repository's README/images.

On upload failure, the verified local set and remote draft are retained. `npm run upload:installers` resumes that upload from the verification receipt; it does not promote candidates or overwrite different bytes of an existing version. Missing, altered, unexpected or partial assets stop publication. Retain the prior published installer set until the replacement is verified and promoted; remove superseded EXE/macOS ZIP/VSIX files afterward, preserving capability packages and caches.

Setup also checks the resolved core declaration against the bundled envelopes before any project or provider changes. A mismatch is rejected without partial setup or a rollback attempt; the signature and normal refresh checks remain strict.

Sandbox startup hardening (22 September 2026): optional keyboard failure cannot block installer launch. Guest-only startup diagnostics are saved as `Desktop/EditorLM Sandbox Startup.log`; fatal startup errors remain visible. vGPU is enabled to allow hardware acceleration. TypeScript compilation and all six Sandbox tests passed, including mocked keyboard failure and launch ordering. The reported guest startup failure and perceived slowness were not reproduced directly; native responsiveness must be checked in a newly opened Sandbox. This updates the host test harness, not the versioned Windows/macOS installer payloads.

Installer Trust handoff and logging (2.5.7): the wizard requests foreground activation of the matching VS Code window once on entry to the user-action phase, displays blue bold Restricted Mode â†’ Trust instructions, and returns to the foreground only on the matching activation receipt. The shared extension never writes that receipt before `onDidGrantWorkspaceTrust` or an already-trusted workspace. macOS activates VS Code at the waiting phase and carries the same blue webview. Windows supervisor diagnostics start before the worker, retain its actual exit code and stdout/stderr, and provide a `.monitor.log` fallback even without a flushed transcript. The trap flushes the transcript without a terminating `Write-Error`; unreadable logs no longer imply installation never started. Native foreground handoff and clean-machine Pandoc extraction still require interactive acceptance.


Installer startup now prepares local runtimes before creating the named profile on Windows and macOS. Windows profile bootstrap starts minimized with `--skip-welcome --skip-release-notes`. The earlier candidate hid the secondary sidebar and closed the built-in Chat surface during some first-install activations; that behavior is superseded. Current source neither writes a sidebar-visibility default nor invokes `workbench.action.closeAuxiliaryBar`. Trust instructions use large dark text on a light-blue background in both the wizard and shared webview. Since 2.6.18, activation never guesses a Code handle from a title; the wizard remains accessible for manual switching when no uniquely bound handle is available. Native Trust remains mandatory. Full clean-machine focus acceptance is still required.


Windows and macOS wait up to 60 minutes for the activation receipt. The extension accepts a pending request for 65 minutes, including a five-minute launch allowance; nonce, target profile/version, Trust and receipt checks remain required. Windows labels this interval as a setup action, directs the user to the EditorLM setup window and releases the wizard's topmost state until activation completes. A missing receipt still fails with an explicit timeout and never counts as successful installation.

Delayed registration/capability startup awaits the pending installer activation promise. This prevents the welcome timer from replacing the Trust instruction before native approval. Actual download percentages describe transferred bytes only, not the progress of unpacking or installing files. Unknown download totals show received bytes without a percentage. Python component labels are an allowlisted mapping from the latest log in this run's own log family; component log contents are not displayed as UI instructions. File size and modification time both count as observed activity. Quiet installation continues to show a neutral running message; a quiet download reports waiting for more data rather than a failed install.


The Windows installer displays a forward-only estimated percentage using phase-duration weights for the 13-step installation and 5-step repair paths. Active phase time advances the estimate, waiting for user action pauses it, and known download progress may advance up to half a phase. The estimate stays below 99% until worker success; `EDITORLM_PROGRESS` drives the determinate wizard bar and the detail line explicitly labels the percentage as estimated. Native clean-install timing calibration remains separate from estimator and package checks. The Hyper-V delivery helper copies the newest local installer without restoring checkpoints; the clean-test helper requires one typed START confirmation before its documented test-account reset and Pre-EditorLM restore.

The bundled Markdown editor 3.3.6 uses `unicode-bidi: isolate` for explicitly RTL/LTR blocks so the selected paragraph direction controls Hebrew caret placement. It preserves native keyboard handling. Browser acceptance covers Hebrew and English Home/End, arrows, insertion, mixed-direction paragraphs and saving; native macOS acceptance is separate.

### Ordered-list save correction (included in 2.5.21)

The Markdown editor save converter now preserves complete ordered/unordered list trees using its existing Turndown dependency, including start numbers, mixed nesting, indentation and multi-paragraph items. Existing EditorLM metadata and named anchors remain preserved inside lists. Eight disk fixtures passed three save/reload cycles each; the real Edge editor also passed three edit/save/reload cycles for a nested Hebrew list starting at 7. Existing link, save-lifecycle and direction regression checks passed. Included in published 2.5.21; installation in the owner's working profile is separate.

### SaveAs2 argument diagnosis (included in 2.5.21)

On 2026-09-24, isolated Windows PowerShell 5.1 tests reproduced a non-returning Word SaveAs2 call using an untyped Join-Path result. The same edited-template sequence saved in PowerShell 7. Explicit by-reference invocation with the untyped path exposed a PSObject-to-Object conversion error. Declaring the filename as string and format as int, then passing both by reference, saved the same synthetic edited template in approximately 0.24 seconds and a private copy of the current project draft in approximately 0.20 seconds. The latter reopened in Word. The exact historical in-memory document was not preserved unchanged, so this establishes a reproduced invocation defect rather than proof that every prior hang had that cause. The default Word instance, a /a instance without connected add-ins, an untouched template and a blank Temp-path document all reproduced the untyped invocation issue; changing template content, Dropbox location or COM apartment mode did not resolve these controls.

The managed Word saver now supplies typed by-reference SaveAs2 arguments, and the DOCX agent reference documents that calling contract. The patched managed saver passed a native Word HTML import, SaveAs2 and DOCX reopen check. Focused finalization tests: five passed, one optional rendered-Word test skipped. Diagnostic scripts and logs are private under .test-runtime/saveas-diagnostic; no user project documents or installed tools were changed. Included in published 2.5.21; installation in the owner's working profile is separate.

### Retired automatic Chat hiding: shared extension storage correction (24 September 2026)

VS Code supplies the default profile's `globalStorageHome` to extension hosts, including hosts in named profiles. The 24 September candidate used `editorlm.installationProfileId` to scope an automatic Chat preference. The marker remains useful for the first-activation `false` default, but the automatic post-setup write to `chat.disableAIFeatures: true` has been removed. Agent completion now only opens the ready native panels; explicit user preferences remain untouched. No existing-profile backfill or migration is included.

The historical validation established the old behavior. On 28 September 2026 the owner retired automatic Chat hiding after a project reload hid Copilot despite its selection. Current regression coverage requires both installers to omit the secondary-sidebar default and installer activation to leave the assistant sidebar unchanged. Packaging and native clean-install verification remain pending for this source change.


## Native macOS setup candidate

The source for a native AppKit progress window is `installer/macos/EditorLMSetup.swift`. It runs the existing installer worker as the console user and displays actual steps, elapsed time, approval waits, logs and exit outcome. `EditorLM-Admin.applescript` requests administrator authorization for individual system operations without a Terminal password prompt. `scripts/build-native-macos-installer.py` builds universal arm64/x86_64 code, constructs a PKG, checks its exact shared VSIX payload and supports explicit Developer ID signing and notarization through a local Keychain profile. The bootstrap ZIP includes the native build inputs; its publication contract remains unchanged. Native compilation, UI, clean installation and signing acceptance remain open. Operator instructions and the separate PKG/publication boundary are in [native macOS installer preparation](../Installation/02_MacOS_Native_Installer.md).

## Copilot candidate â€” not released

The Copilot acceptance matrix includes all seven nonempty host combinations, shared asset removals, local notices, per-request rejections, Windows-only defaults, consent, settings ownership, full MCP bodies and retained-runtime cleanup. Automated results do not substitute for native VS Code, Hyper-V or authenticated-service acceptance.

[Implementation status and evidence](../Copilot/04_Copilot_Implementation_Verification_HE.md).

Email viewing uses `editorlm.email-reader` 0.2.7, an EditorLM-maintained MIT distribution of `VictorChen.email-reader` 0.2.6 kept in `vendor/email-reader` (see its `UPSTREAM.md`). It fixes Hebrew MSG bodies that exist only as RTF-encapsulated HTML (the upstream viewer did not decode their code pages and fell back to left-aligned plain text) and gives plain-text fallbacks automatic direction. `npm run package:email` builds `release/email-reader/editorlm-email-0.2.7.vsix`, which `package:release` includes; the Windows and macOS installers install that bundled VSIX, remove `victorchen.email-reader` from the EditorLM profile and verify `editorlm.email-reader`. The extension pack lists `editorlm.email-reader`; project settings default `*.msg` and `*.eml` to `editorlm-email-reader.msg|eml`, migrate the former `emailReader.*` associations and preserve other explicit user associations. This is a local viewer integration, not MSG source-processing support. On 2026-09-28 the patched viewer displayed three Hebrew Outlook messages right-to-left with their original formatting on Windows; a clean-install acceptance of the bundled VSIX and native macOS acceptance remain pending.

Copilot Chat RTL presentation temporarily uses editorlm.copilot-rtl 2.3.2, a maintained GPL-3.0-only distribution of NabiKAZ Copilot Chat RTL Support 2.3.0. Its Copilot rendering and font assets are retained; the script also right-aligns Hebrew native notifications and custom dialog messages, even when they start with an English product name. Notification actions and links retain their native behavior. English messages keep their original direction; [source provenance](../../vendor/copilot-rtl/UPSTREAM.md) and [usage](../../vendor/copilot-rtl/README.md) describe the compatibility changes. Both installers bundle the same RTL VSIX and complete corresponding source, prepare the workbench before opening the first profile window, and replace the original extension in the EditorLM profile. If preparation is needed, the installer waits for the user to save work and close VS Code; it never terminates the user's process.

The compatibility helper validates all existing integrity entries, accepts only original HTML or the exact known RTL modification, and updates the expected checksum of that deliberate HTML customization. It preserves all integrity entries, refuses unrelated file damage and restores the exact original HTML/checksum on Disable. This remains a local VS Code customization; it is not a Microsoft-provided RTL feature. Manual Enable/Disable or automatic reapplication after a VS Code update requires a full exit and reopen because the main process caches product metadata; until that restart, a running window may still show the old warning. The installer also detects changed script bytes and requests close/reopen for script-only updates. Reload Window is insufficient for integrity metadata changes. Remove this dependency when Copilot provides native RTL. No Claude or Codex extension files are modified.


## Assistant setup in a fresh profile

A fresh VS Code profile can initially disable its bundled `github.copilot-chat` until native Chat setup runs. EditorLM treats that state as pending setup, preserves successful Codex/Claude installations, and verifies each committed host independently. The setup page and background follower both run these local checks. Ready hosts remain usable; the overall operation stays incomplete until pending hosts are configured or explicitly deselected. Retry creates a new transaction for pending providers only. Integrity and ownership conflicts retain transactional rollback.

The pending Copilot row offers **Set up Copilot**, invoking VS Code's native setup only after that explicit action. VS Code owns enablement, sign-in and policy checks; EditorLM does not edit the profile's extension-disable records. Successful native setup retries the pending installation. Older hosts without that command open Copilot's extension details instead. Installation readiness is not evidence of an authenticated assistant session.

Windows downloads make at most three attempts with connection/read timeouts. An interrupted response resumes only with a strong ETag, `If-Range` and a consistent `Content-Range`; a full replacement response truncates the partial file. Existing signature/SHA-256 checks still gate execution. Failed installation shows a failure completion page and exits nonzero, rather than displaying success after an error. Only inside a validated empty installer window, welcome-tab cleanup also closes empty editor groups, preserving all nonempty user tabs and the active setup panel.

Print reuse is checked before any staging download. An existing selected-profile registration is preferred; otherwise a validated stable copy registered in another profile is prepared and attached through the native VS Code gallery CLI by exact version, without `--force`. That route reuses the shared directory instead of replacing it with a VSIX. The selected-profile registration is verified afterwards. Corrupt/ambiguous registrations or unknown Print 1.6.0 code fail closed. If no reusable registered copy exists, Print is downloaded from Marketplace into isolated CLI-only user-data and extension directories. Before it can activate in the open EditorLM window, `prepare-print-vsix.py` prepares that copy and repacks its original cached VSIX, preserving all other entries and adding the original JavaScript backup. For that fresh-install path, this temporary local archive is installed into the active profile; it is removed afterwards and no Print package is redistributed with EditorLM. This ordering prevents first-activation errors before a post-install patch can run. The post-install preparation helper resolves its exact registration from the EditorLM profile inventory, including an explicitly shared extensions profile and portable/custom extension roots. It does not depend on `--locate-extension`, which scans the default profile in the current VS Code CLI even when a named profile is supplied. Missing, ambiguous or mismatched registrations fail with a diagnostic; no other installed version is substituted. Both installer payloads include `installer/prepare-print.cjs`, a guarded startup correction for the exact known Print 1.6.0 bundle: its settings copier must skip unregistered destinations instead of writing the current `alternateBrowser` namespace to the obsolete `print.browser.useAlternate` key. The helper checks extension identity/version/SHA-256, retains the original file, writes atomically and is idempotent; unknown code at that version is refused, and different versions are left untouched. No user settings or VS Code core files are changed by this helper. A future Print update replaces its extension files and must be evaluated again.

### Setup verification boundary

Automated coverage includes the real setup controller's single review, explicit consent, Back/reload/account-change handling, draft eligibility, native-Trust gate and PowerShell launch/receipt protocol. The earlier Hyper-V Trust preflight verified the native empty-window behavior only. Full clean-install acceptance through selected assistant installation and local MCP checks, with default and disabled empty-window Trust, remains pending. The paired candidate is suitable for that acceptance run; archive verification is not native Windows/macOS acceptance.


Repeated VSIX installation first verifies the selected profile registration, identity, version and every packaged payload file with `verify-installed-vsix.py`. Only VS Code's installation metadata in `package.json` is excluded from comparison. An exact installed copy is reused; missing or changed files and different versions still require installation. Ambiguous or unsafe registrations fail rather than being accepted. This applies to all bundled extensions and both installers. Print's known-version startup guard also prepares an existing matching copy before reuse; reinstalling a loaded identical Print version can otherwise fail with VS Code's restart requirement. Windows captures the child CLI stdout/stderr explicitly so that diagnostic reaches the supervisor log. No running VS Code window is terminated by this correction.

An untrusted project folder's welcome page displays a prominent localized Trust notice and disables Continue setup. Its Open Folder Trust button opens VS Code's native trust management; only the native user grant unlocks setup. The welcome rendering refreshes on that grant, and the sidebar Settings entry also explains the prerequisite instead of silently doing nothing. Initial empty-window trust and the saved-setup resume gate remain unchanged.

The Windows installer uses an explicit wait reason for closing VS Code versus granting Trust. A close request is emitted only for an actual window in the targeted installation; background-only processes receive a progress status, and no matching process means immediate continuation. Trust instructions originate only from the bound EditorLM activation state. The blue notice measures wrapped text and fits its font to the remaining page space, keeping the log button visible. macOS requests Cmd+Q only while the targeted VS Code process exists.

### Completing a folder with saved settings only (2.6.27)

A current-format `.editorlm/PROJECT_SETTINGS.md` with no other EditorLM records is recognized as unfinished setup. The welcome page and settings page show a persistent localized notice and a **Complete setup** action. Saved language choices are preselected, and the normal review and approval remain mandatory before installation. The previous settings bytes are recorded in the transaction; the existing layout, user notes and user files are preserved. A changed settings snapshot or a newly added EditorLM record invalidates approval before project effects. Cancellation makes no project changes; ordinary rollback and retry also cover completion failures.

This path does not reset damaged installed records or upgrade older formats. Other EditorLM records keep the existing fail-closed behavior and the separately approved Plan 17 upgrade gate. Startup/source reconciliation require the project map instead of treating a standalone `AGENTS.md` as an initialized project. Managed-shell refresh does not create settings without capability state. This prevents an unrelated instruction file from creating partial EditorLM metadata.

The disability capability 2.3.4 supplies two protected formatting templates under .editorlm/law/templates/: Hebrew-Template.dotx for ordinary Hebrew output and Claim-Template.dotx for a user-selected court pleading. The latter preserves the owner-provided layout after approved removal of personal/office details and document metadata; templates are not evidence. The copied template was opened and rendered in native Word and its page visually checked. Copilot RTL 2.3.3 leaves Monaco input geometry untouched while retaining rendered-output and Hebrew-notice alignment.

### Word recovery ownership guard (2026-10-02)

The September 24 SaveAs diagnostic scripts could leave unsaved synthetic documents behind when SaveAs blocked before Close/Quit. Word later restored their AutoRecover files. The managed saver now closes its own documents in independent finally guards, records Word process identity, and marks generated documents with a unique invocation variable. After that owned process exits, only recovery files containing the exact variable token are copied to the private local EditorLM word-recovery directory, verified, and removed from Word recovery locations. Unrelated recovery files and user Word processes remain untouched. The marker is removed from successful DOCX outputs.

Validation: native Word generation and marker removal passed; an injected failure with a marked native Word binary recovery fixture passed. The hidden-instance automatic AutoRecover trial did not produce a recovery file, so real automatic recovery/restart acceptance remains unverified. Regression tests cover exact ownership, concurrent file changes, and preservation of unrelated document variables. Native diagnostic scripts must use the owned-process wrapper and mark generated documents; do not change global AutoRecover settings. No capability minimum-client requirement changes are part of this fix.

### Optional macOS PDF renderer and approval helper

Windows also treats LibreOffice as optional in both full setup and runtime repair. A failed renderer attempt leaves the remaining installation running, records the reason in the installation log and saves `libreoffice-warning.txt` under `%LOCALAPPDATA%/EditorLM/logs/`. The wizard retains the PDF-export limitation and retry direction on its final page. A successful retry or an existing renderer removes the warning. The pinned Windows MSI retains its official download URL, SHA-256 and Windows signature checks; invalid bytes are never executed. Local renderer/progress regression tests passed; matched 2.6.38 candidates are packaged, while native Hyper-V acceptance remains pending.

Candidate 2.6.35 makes LibreOffice optional during Mac installation: explicit
skip or a failed attempt allows remaining setup to continue, while the final
window retains a PDF limitation and a retry direction. Hash/signature checks
remain intact; the pinned download uses the official archive host. The bundled
`native/approve-macos-installer.py` runs the existing signed native builder,
Apple submission, stapling, validation and Gatekeeper with existing Keychain
credentials. See the [native Mac operator instructions](../Installation/02_MacOS_Native_Installer.md).

### Native Mac permission and Unix bridge preparation

Candidate 2.6.36 reports macOS App Management denial with Hebrew/English settings
instructions, Retry and an actionable final window on cancellation. It probes a
unique temporary file before app preparation; it does not grant permissions or
relax validation. Unix local bridge sockets use unique private short /tmp
directories instead of potentially overlong globalStorage paths, with a native
byte-limit check and endpoint cleanup. Windows named pipes remain unchanged.
The owner reported no warning on reopening via two VS Code icons; their exact
application paths remain to be identified. No integrity warning is hidden or
checksum check disabled; acceptance of the installer-targeted copy remains open.


### Bundled LibreOffice, Pandoc and Print

The matched 2.6.39 installer candidates carry original LibreOffice 26.8.0, Pandoc 3.10.2 and Print 1.6.0 packages. Windows carries x64 packages; the single macOS ZIP carries Intel and Apple Silicon DMGs and Pandoc archives. Build gates verify every package against installer/third-party-manifest.json before packaging. Runtime setup prefers the bundled bytes and retains hash and platform-signature checks; invalid bundled files are rejected instead of replaced by a network download. Legacy standalone runtime repair can still download when no payload is supplied. Print is installed in a private CLI stage and prepared from its bundled original VSIX before activation, without requiring a Marketplace download/cache. Licenses, corresponding-source pointers and derivative attribution are retained in THIRD_PARTY_INSTALLERS.txt and the original packages.

Raw verified packages are operator cache under release/third-party/, outside Git. Python, VS Code, Python libraries, Node, Windows OCR/languages and user-selected assistant extensions retain their existing download behavior. The existing optional LibreOffice warning/retry behavior remains. No installer publication or native-platform acceptance is implied by local packaging.


### Copilot Chat view visibility (2.6.41 candidate)

When the saved project host selection excludes GitHub Copilot, EditorLM removes only `workbench.panel.chat.view.copilot` through its idempotent `removeView` command, then reveals ready selected assistants. It never closes the secondary sidebar, disables AI features, or removes Codex/Claude views. The installed VS Code command implementation was inspected locally: materialize the Chat view first because removal operates only on a visible view; selecting Copilot uses the normal open command to restore it. Startup applies this only in the independently configured installer-owned profile. Completion reads the complete saved selection so a selected but pending Copilot is retained. If commands are unavailable, setup continues without guessing another command. Native Windows and macOS UI acceptance remains pending.

Validation: TypeScript compilation and 16 focused tests passed. Full suite: 1,084 passed, five skipped; the single golden-asset failure was caused by checkout line endings and passed both host-baseline tests after matching the existing fixture bytes, without changing fixture expectations. Packaging is explicitly paused pending the concurrent Word converter fix.


### Owner-operated macOS test-user cleanup (2026-10-06)

`installer/macos/Reset-EditorLM-Test-User.command` is a separate Bash utility for the explicitly approved `gilad` test account, never part of automatic installation. Double-click/default execution displays the plan and continues to confirmation in the same Terminal; `--preview` remains read-only. Cleanup requires that exact logged-in account/home, a non-root interactive Terminal, two typed confirmations and administrator authorization for the approved shared applications. It removes the listed EditorLM runtimes and state, all VS Code profiles/extensions and the test user's Codex/Claude state. Shared VS Code, Setup and LibreOffice are bundle-identity checked; shared python.org Python is limited to 3.12.10, with only matching symlinks and package receipts. It rejects unexpected paths, symlink redirection, custom runtime/profile paths and nonempty Codex worktrees. Running affected applications block cleanup rather than being killed. Source/project folders, signing Keychains, SSH keys, browsers, Xcode, Homebrew and other Python versions are preserved; app-specific TCC reset failures are warnings. Historical installer ownership cannot be inferred, so all shared paths must be reviewed. This is not an OS/cloud-account reset and alternative Python can still be reused by Setup.

Hebrew instructions: `installer/macos/Reset-EditorLM-Test-User-README.txt`. Transfer bundle: `release/Reset-EditorLM-gilad-macOS.zip` (not part of the application release). Ten fixture tests passed via `python scripts/test_macos_test_user_reset.py -v`, including actual removal only inside temporary directories, outside-path/symlink rejection and preserved documents. ZIP CRC, source-byte equality and Unix executable modes passed. No native macOS cleanup or installation was run.

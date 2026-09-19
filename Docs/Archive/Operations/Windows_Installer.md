> **Archived 2026-09-19.** Historical record only; superseded by the Project Book (`Docs/Project_Book/`, Hebrew edition in `Docs/Project_Book_Hebrew/`). Do not implement, plan or cite current behaviour from this document.
> **הועבר לארכיב ב־19.09.2026.** מסמך היסטורי בלבד; ספר הפרויקט (`Docs/Project_Book/`, ובעברית `Docs/Project_Book_Hebrew/`) מחליף אותו. אין לממש, לתכנן או לצטט ממנו התנהגות נוכחית.

# Windows Installer

The private Python version pinned by the installer and `pythonVersion` in
`src/tools/managedToolService.ts` must be updated together. Managed tools compare
the running Python version exactly with `EDITORLM_MANAGED_RUNTIME_VERSION`; a
patch-version mismatch also fails the runtime check.

Release 2.0.26 applies the Copilot-off setting to existing independent EditorLM profiles as well as new ones, with a settings backup. See [Release 2.0.26](Release_2.0.26.md) for scope and verification.

The 2.0.25 candidate now bundles the maintained RTF editor and sets it as the Markdown default. See [Release 2.0.25](Release_2.0.25.md) for package verification and VSIX-only update instructions. Clean-machine interactive acceptance remains pending.

The canonical Windows installer is the single-window Inno Setup executable
`release/EditorLM-Setup-<version>.exe`, built around the matching VSIX. It is
unsigned; Windows SmartScreen may show an unknown-publisher warning. The current
verified development-test pair is EXE 2.1.1 and VSIX 2.1.1 (see [Release Readiness](Release_Readiness.md)).
Release history for the 2.0.x candidates is archived in
[Release History 2.0.x](../Archive/Release_History_2.0.x_2026-09-05_06.md).

## Product flow

1. The Inno Setup wrapper requires the user to accept both usage acknowledgements and writes that consent (schema 3: host-neutral local-tools/token acknowledgement; per-host account acknowledgements are collected later in capability setup for the selected hosts) before extension activation. Silent installation is rejected because the acknowledgements require explicit interaction.
2. PowerShell resolves or installs VS Code. On a clean install it opens the one visible `EditorLM` profile window needed to create the profile; on an update it delays that window until the extensions are installed. When it creates a missing named EditorLM profile it writes that profile's settings with `chat.disableAIFeatures: true` so VS Code's built-in Copilot Chat surface stays hidden; existing settings files, shared/default profiles, portable VS Code and ambiguous metadata are left unchanged, and the write uses `CreateNew` so a concurrently created file is never overwritten. (This profile default is in source; it will be in the next EXE after 2.0.22.)
3. The installer provisions the private runtimes (hash-pinned private Node 24.20.0, the isolated Python extraction runtime, the pinned Tesseract 5 OCR runtime with hash-verified English, Hebrew and orientation data) and force-installs the required Office viewer, Print and EditorLM extensions while updating the progress document. It neither installs nor requires Codex or Claude; capability setup installs and verifies the agent(s) the user selects after sign-in. Bootstrap verification requires only the Office, Print and EditorLM extensions.
4. If LibreOffice is absent, setup downloads the official LibreOffice 26.8.0 x64 MSI, validates its pinned SHA-256 (`4aa6c6e1895f4055104effcb556bd3362d20c6ad707c149543304f395ef9db95`, from the [vendor checksum](https://download.documentfoundation.org/libreoffice/stable/26.8.0/win/x86_64/LibreOffice_26.8.0_Win_x86-64.msi.sha256)) and Windows signature, and requests administrator permission for the MSI. Existing renderers and verified cached MSI bytes are reused; winget is not required. Office file associations are not changed and Windows is never restarted automatically; MSI exit 3010 is accepted only if the renderer is then found, and other failures keep the MSI log under `%LOCALAPPDATA%\EditorLM\logs\`.
5. The native wizard reads a supervised worker's status once per second: current component, elapsed time and downloaded megabytes when available. It invents no percentage. After two minutes without log growth, download growth or a new stage it reports a lack of observed progress, not a hang. VS Code activation waits identify the possible Trust prompt, and the installation log can be opened while setup runs. Status-observation failures never cancel a healthy installation; a non-zero worker exit remains a failure.
6. Before installing the EditorLM VSIX, it writes a fresh UUID-bearing activation-request file in the user's temporary directory. It does not dispatch a VS Code URL or launch another window.
7. If VS Code presents Restricted Mode, the English progress document explains how to review the Trust prompt and approve only the trusted EditorLM setup folder. The installer waits up to ten minutes for this user action.
8. EditorLM reads the request in the already-open window, opens the EditorLM sidebar and welcome page, writes an exclusive nonce-bound receipt, and lets PowerShell verify and remove it. A VSIX installation result alone is never treated as proof of activation.
9. Onboarding continues in EditorLM: e-mail registration on the inline form (with Spam/Junk and resend guidance), return to the originating window from the e-mail link, interface-language choice (English by default), assistant and optional-package choices, native folder selection, capability installation with an automatic local MCP check, and the Getting Started guide. See [Stage 21](../Implementation/21_Capability_Packages_and_Agent_Selection.md#setup-flow).

At successful completion EditorLM closes only the generated `WELCOME.md` and non-dirty Microsoft Welcome/walkthrough tabs; it never disposes an EditorLM setup panel, and a signed-in account with no initialized project still receives the setup page.

## Safety and failure behavior

- The installer does not disable Workspace Trust; EditorLM declares only its own Restricted Mode support. The Trust action is a documented user step.
- Runtime-only repair does not create the progress file or open VS Code.
- The installer replaces the vendor OCR language files with pinned, hash-verified English, Hebrew and orientation data before enabling OCR.
- Failures update the visible progress document, retain the technical log under `%LOCALAPPDATA%\EditorLM\logs`, and return a non-zero result to Inno Setup. If startup fails before a useful log is written, Inno reports that condition.
- Installer payload and UI text are English-only; the build rejects non-ASCII PowerShell text and any Windows PowerShell 5.1 parse error.

## Canonical packaging

- `installer/Install-EditorLM.ps1` is the only Windows PowerShell installer; `installer/EditorLM.iss` embeds it and emits `EditorLM-Setup-<version>.exe`.
- `scripts/build-installer.ps1` has one build path; `npm run package:installer` is the only Windows installer command, and `npm run package:release` builds the matching VSIX plus installers after the full test gate, VSIX exclusion checks (no server code, `supabase/**`, `render*.yaml` or operator scripts), isolated module/tokenizer/WASM loading and PowerShell parsing.
- Superseded release packages are removed after the replacement pair is verified; reversion uses Git history. `release/capabilities-1.4.0/` is independently versioned and preserved.
- Every release ends with a source/version/evidence commit, excluding ignored binaries and private operator data.

## Registration cleanup and uninstall

`out/src/integrations/uninstall.js` is retained in each versioned private MCP runtime. It reads `%LOCALAPPDATA%\EditorLM\state\registrations\inventory.json` (schema 2, keyed by a stable installation-family id), uses owned receipts for both hosts, preserves other installations and edited or unowned files, and records per-entry failures in `cleanup-result.json`. To retry after resolving a conflict, run the retained helper with the private Node executable and `--extension-root` followed by the exact removed extension path recorded in that result. No provider application, account credential, project source or package cache is deleted. A valid schema-1 inventory from 1.4.0 is upgraded additively on its next save.

## Resettable clean-machine test environment

Run `scripts/Start-Clean-Install-Test.cmd` on Windows with the **Windows Sandbox** feature enabled (`Containers-DisposableClientVM`; enabling it requires administrator approval and a restart). It snapshots the EXE matching `package.json` into a unique ignored directory under `.test-runtime/sandbox-runs/` and opens an interactive Windows Sandbox. It is a test harness, not an alternative installer or a repair of the host installation, and it does not rebuild the release.

- The only mapped host folder is the three-file input snapshot (EXE, checksum manifest and guest bootstrap), read-only. Repository, personal folders, profiles, provider homes and credentials are not mapped; clipboard, camera, microphone and printer sharing are disabled. Networking is enabled for downloads and sign-in, so it is not an offline boundary.
- The guest bootstrap verifies the EXE checksum, registers English (US) and Hebrew keyboard layouts with English as default, opens the installer and an instruction note, and creates an empty `Desktop\EditorLM Test Project`. Open webmail and verification links inside the sandbox browser; keep Settings Sync and browser sync off and choose `Install (Do not sync)` if prompted.
- **Reset:** record observations on the host, close Windows Sandbox and discard its contents, then run the launcher again. Guest files, profiles, browser sessions and credentials are discarded; host snapshots are kept.
- Server accounts, grants and audit records persist. The same e-mail tests an existing account on a clean machine, not first-ever registration; first-ever registration needs a separate test identity or the owner-only reset (`scripts/reset-owner-test-account.cjs`, [Beta Operating Controls](../Accounts_and_Billing/06_Beta_Operations.md#owner-test-account-reset)).
- Preparation without starting a VM: `powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/Start-Clean-Install-Test.ps1 -PrepareOnly`; `-InstallerPath` selects another versioned EXE and `-OutputRoot` the snapshot parent. Paths through junctions or symbolic links are refused; Dropbox cloud placeholders are allowed.

Microsoft references: [Sandbox configuration and reset](https://learn.microsoft.com/en-us/windows/security/application-security/application-isolation/windows-sandbox/windows-sandbox-configure-using-wsb-file), [installation prerequisites](https://learn.microsoft.com/en-us/windows/security/application-security/application-isolation/windows-sandbox/windows-sandbox-install).

## Capability package tooling and signing

### Production signing key

The capability signing key `editorlm-capabilities-20260904` (Ed25519) has its public key embedded in `resources/capability-trust.json`. The private key is stored only at `%LOCALAPPDATA%\EditorLM\release-signing\capabilities-2026-09-04\signing-key.dpapi.json`, encrypted with Windows CurrentUser DPAPI in a directory restricted to the current Windows user. `sign-capability-release.cjs` decrypts it through an in-memory pipe; no plaintext key or password is placed in arguments or temporary files. `protected-signing-key.cjs NEW_EXTERNAL_DIRECTORY KEY_ID` creates a new key only and refuses an existing directory or a repository path; never rerun it to repair an existing key. Same-user processes can decrypt the key: this is local protection, not a hardware vault.

A password-encrypted portable backup exists at `EditorLM Backups/Signing Keys/editorlm-capabilities-20260904.backup.json` under the user's Dropbox root (hash `e8e05fca098dd5eef625faee5f797d63af66b9e581055a9dcf74fa72dbe62913`), created with `scripts/backup-signing-key.cjs` (scrypt `N=131072, r=8, p=1` / AES-256-GCM, restoration verified with a signing challenge). `scripts/Create-Signing-Key-Backup.cmd` runs it with hidden console password entry. Recovery does not require the original Windows account; keep the password in a separate password manager.

### Publication tooling

Publication is offline: `build-capability-packages.cjs` and `build-ocr-language-package.cjs` produce releases; `sign-capability-release.cjs` signs; `prepare-capability-publication.cjs` verifies every envelope and asset and emits idempotent publication SQL; `prepare-capability-status.cjs revoke|supersede` prepares a guarded one-way status transaction; `verify-capability-publication.cjs` blocks packaging without an approved key ring; `verify-vsix.py` rejects any medical envelope, law payload or medical module in the core VSIX. Assets are staged into the managed service image by `stage-capability-assets.cjs`. None of these commands connects to production. Empty production trust blocks distribution.

## Verification

Automated coverage verifies PowerShell parsing, canonical packaging names, absence of hidden-window P/Invoke, consent-before-activation ordering, Workspace Trust safety, fresh request validation, exclusive receipt creation, activation wiring, the profile Copilot default and its guards, sandbox-harness preparation, and both language selectors. The full TypeScript suite and packaging checks must pass before release artifacts are retained. Clean-machine visual acceptance remains a [Release Readiness](Release_Readiness.md) gate.

Packaging reuses one extension build: `npm run package:release` builds RTF, Office and the main VSIX once and assembles Windows. `npm run package:installer` only assembles from those existing packages; it does not refresh them. To also assemble macOS with identical VSIX bytes, run `npm run package:macos` afterward without rebuilding the extensions.

# Windows Installer

Release 2.0.26 applies the Copilot-off setting to existing independent EditorLM profiles as well as new ones, with a settings backup. See [Release 2.0.26](Release_2.0.26.md) for scope and verification.

The 2.0.25 candidate now bundles the maintained RTF editor and sets it as the Markdown default. See [Release 2.0.25](Release_2.0.25.md) for package verification and VSIX-only update instructions. Clean-machine interactive acceptance remains pending.

## Live progress and clean Windows prerequisites (2.0.8)

The native wizard reads a supervised worker's status once per second: current
component, elapsed time and actual downloaded MB when available. It does not
invent a completion percentage. After two minutes without log growth, download
growth or a new stage, it reports lack of observed progress, not a proven hang.
VS Code activation waits explicitly identify the possible Trust prompt. The
installation log can be opened while setup runs. PowerShell's expensive console
download progress is disabled; the independent supervisor supplies the UI.
Status observation failures must not cancel a healthy installation, and the
worker's nonzero exit code must remain a failure in the native wizard.

Windows PDF rendering no longer requires winget/App Installer. If LibreOffice
is absent, setup downloads the official 26.8.0 x64 MSI, validates its pinned
SHA-256 and Windows signature, and requests administrator permission for MSI
installation. Existing renderers and verified cached MSI bytes are reused.
Setup does not change Microsoft Office file associations or automatically
restart Windows. MSI exit 3010 is accepted only if the renderer is found;
other failures retain the MSI log under `%LOCALAPPDATA%/EditorLM/logs/`.
The supervisor observes that log as activity without calling it downloaded data.

Pinned vendor checksum: `4aa6c6e1895f4055104effcb556bd3362d20c6ad707c149543304f395ef9db95`,
retrieved from the [official checksum metadata](https://download.documentfoundation.org/libreoffice/stable/26.8.0/win/x86_64/LibreOffice_26.8.0_Win_x86-64.msi.sha256).
The legacy 2.0.7 Sandbox test reached this prerequisite and failed because winget
was unavailable; rerunning 2.0.7 cannot resolve that missing dependency.
The new progress UI and actual MSI/UAC path still need native user acceptance.

## Resettable clean-machine test environment

Run `scripts/Start-Clean-Install-Test.cmd` on Windows with Windows Sandbox enabled.
It snapshots the EXE matching `package.json` into a unique ignored directory under
`.test-runtime/sandbox-runs/` and opens an interactive Windows Sandbox. This is a
test harness, not an alternative installer or a repair of the host installation.
It does not rebuild the release: use the intended verified release before testing.

The only mapped host folder is the three-file input snapshot (EXE, checksum
manifest and guest bootstrap), **read-only**. The repository, personal folders,
existing VS Code profiles, provider homes and credentials are not mapped. Clipboard,
camera, microphone and printer sharing are disabled. Networking is enabled for
normal installer downloads and sign-in; this also permits access to reachable
network services, so it is not an offline security boundary. No writable host
mapping, background account deletion, host cleanup or feature activation is used.

Inside the guest, the bootstrap verifies the EXE checksum, opens the normal
interactive installer and a short instruction note, and creates the empty
`Desktop/EditorLM Test Project` folder. Installer usage acknowledgements remain
interactive. Open webmail and verification links **inside the sandbox browser**;
the host browser would exercise the wrong VS Code instance. Keep both VS Code
Settings Sync and browser profile sync off; select `Install (Do not sync)` if an
extension-install prompt offers it. The harness never enables synchronization.

Following a guest keyboard-switching report, the bootstrap now explicitly
registers built-in English (US) and Hebrew input layouts, sets English as the
default, requests the desktop language selector and starts the text-input service.
It reads the saved layouts/default back before opening the installer. This changes
only the disposable guest user's keyboard settings; it does not download language
packs or change the host. The existing running snapshot is not rewritten or reset.
The four focused tests and compilation pass, including mocked International
cmdlets and refusal of unsuccessful layout registration. Real guest switching
with the updated bootstrap still requires a newly launched test and verification.
The user's current screenshot shows English as the Windows display/preferred
language; it does not show the installed keyboard layouts. This is not yet evidence
that the reported Hebrew-only typing is caused by a missing English keyboard.
Windows APIs: [user language list](https://learn.microsoft.com/en-us/powershell/module/international/set-winuserlanguagelist),
[input-method override](https://learn.microsoft.com/en-us/powershell/module/international/set-windefaultinputmethodoverride),
[language selector](https://learn.microsoft.com/en-us/powershell/module/international/set-winlanguagebaroption).

**Reset:** record observations/screenshots on the host, close Windows Sandbox and
confirm discarding its contents, then run the launcher again. Guest project files,
downloads, profiles, browser sessions and local credentials are discarded. An
in-guest restart is not the reset procedure. Guest work/logs are not automatically
backed up or exported. The host keeps installer snapshots only; the harness never
deletes them, including snapshots from failed preparation or older test releases.

Server accounts, grants, balances and audit records persist. The same email tests
an existing account on a clean machine, not first-ever registration. First-ever
registration requires a separate test identity or a separately approved account
reset; this harness does neither. Preserve `release/capabilities-1.4.0`.

For preparation without starting a VM, run
`powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/Start-Clean-Install-Test.ps1 -PrepareOnly`.
An explicit `-InstallerPath` selects another versioned EditorLM EXE; `-OutputRoot`
selects the parent of newly created snapshot directories, never a host folder to
map directly. Input/output paths containing junctions or symbolic links are refused.

On 2026-09-06, Windows reported Sandbox feature `Containers-DisposableClientVM`
disabled (`InstallState=2`) and an active hypervisor. The launcher does not enable
this system feature. One-time setup: enable **Windows Sandbox** in **Turn Windows
features on or off**, with administrator approval, then restart if Windows asks.
The three focused automated tests and TypeScript compilation passed. Snapshot
preparation, repeated-run separation, escaped paths, refusal of missing/unrelated/
junction inputs and host rejection of the guest helper were tested; native guest
boot, EXE installation and account callback remain unverified. No account reset,
deployment or new release was performed for this harness.
After the owner's explicit approval, elevated DISM enabled
`Containers-DisposableClientVM` with `/All /NoRestart` and returned **3010**
(successful operation; Windows restart required). No automatic restart or guest
launch was performed at that point. After the owner reported completing the
restart, a fresh CIM check returned `InstallState=1`. The clean-test launcher
successfully dispatched the 2.0.7 snapshot and a responsive `WindowsSandbox`
process was observed. Guest desktop/installer startup is awaiting user confirmation;
native installation and callback acceptance remain pending. No newer release was
built or substituted for this environment smoke test.
Preparation with the actual Dropbox-backed 2.0.7 EXE also passed; the copied EXE
matched SHA256 `a7972c3a3e1549f5629300a4426b38305b533d4e3aaf9254a3d8b9a3e3798d14`.
Cloud placeholders are allowed; actual link/junction redirections are not. This
does not certify the pending installer-process fixes or native 2.0.7 acceptance.

Microsoft references: [Sandbox configuration and reset](https://learn.microsoft.com/en-us/windows/security/application-security/application-isolation/windows-sandbox/windows-sandbox-configure-using-wsb-file),
[installation prerequisites](https://learn.microsoft.com/en-us/windows/security/application-security/application-isolation/windows-sandbox/windows-sandbox-install).

## Current owner-test release — 2.0.7, 2026-09-06

Use `release/EditorLM-Setup-2.0.7.exe` (matching `editorlm-2.0.7.vsix`). A saved
sign-in pointing to a missing account now instructs sidebar sign-out followed by
fresh email sign-in, not owner contact or repeated connection retries. Deleting
a VS Code profile alone does not clear the shared SecretStorage session. The
release passed 388 tests and package checks; native acceptance remains open.
It was not installed by this task. Prior release caveats below still apply.

## Historical owner-test release — 2.0.6, 2026-09-06

The verified Windows installer is `release/EditorLM-Setup-2.0.6.exe`; its matching
VSIX is the only client VSIX retained in `release/`. Independently versioned
capabilities-1.4.0 remains untouched. The new client preserves sidebar disclosure
state, exposes Languages and add-ons after setup, names providers in English
diagnostics, separates agent sign-in from MCP readiness and gives visible
sign-out progress/failure feedback. It has not been installed by the release task.

Deleting a VS Code profile does not guarantee removal of shared Codex MCP
configuration or other retained runtime state. The diagnosed missing ownership
receipt remains unresolved; do not overwrite that connection as part of a fresh
test without separate approval. The browser continuation-text enhancement is
still awaiting manual account-service deployment. Automatic deployment/sync
settings were not changed. Current gates and account reset status are in
[Release Readiness](Release_Readiness.md).

## Historical setup corrections — 2.0.5, 2026-09-06

The owner now requests the normal VS Code folder chooser, superseding the 2.0.2
inline full-path field below. After choosing languages and agents, Continue shows
a separate explanation. **Choose project folder…** opens the native chooser;
select an existing folder or create one there. The selected folder is validated,
the account-bound choices are saved, and `vscode.openFolder` uses
`forceReuseWindow: true` with the EditorLM profile. Cancel leaves choices editable.
Selection itself does not install a shell or alter existing files. Test only in
a dedicated test folder, never the development repository.

English is the initial interface default, irrespective of legacy global settings.
An explicit interface choice updates both setup and sidebar and survives the
folder reload. The welcome/setup pages no longer have logout buttons; use the
sidebar's account-switch action. Native VS Code/provider dialogs retain their own
language settings, independent of EditorLM's interface selector.

Progress no longer depends on reading a not-yet-initialized project's host state.
Back to choices returns to the form, and a failed operation exposes retry. A valid
1.4.0 ownership inventory is upgraded additively on its next save, preserving old
registrations rather than rejecting schema 1. Unfinished setup reopens after a
reload, with explicit resume rather than an automatic package operation.

The account server remains at the previously verified `b306231` deployment. No
account deletion, provider login, live inventory migration, automatic deployment
or sync change was made while preparing this update. The owner performs native
acceptance; see [Release Readiness](Release_Readiness.md).

## Historical email submission correction — 2.0.4, 2026-09-06

The owner confirmed the 2.0.3 sidebar and English labels by screenshot. Email
submission failed locally: the default VS Code URI serializer escaped the `=` in
the returned window-routing query, and the strict callback validator rejected it
before network access. Version 2.0.4 uses `toString(true)` for that callback only,
retaining the fixed extension/path and numeric-window allowlist. No server update
or account reset is needed. Build/native status is in
[Release Readiness](Release_Readiness.md).

## Onboarding correction — 2.0.3, 2026-09-06

Owner testing found that the delayed welcome path selected Explorer again after
EditorLM activation. Startup, installer activation and reopening setup now use the
EditorLM container and `editorlm.home.focus`. Registration labels and feedback in
both the sidebar and welcome page default to English, without loading a previous
setup's Hebrew preference. Language selection remains a later capability step.
The account server is Live at `b306231`; this client correction needs no server
update. Build results and native acceptance are tracked in
[Release Readiness](Release_Readiness.md).

## Historical onboarding candidate — 2.0.2, 2026-09-06

The **2.0.2** Windows EXE and VSIX are built and package-verified, but have not been
installed in this release task. Do not start the new registration test until the
matching account-server commit `934b86d` is deployed and verified. The old 2.0.0/
2.0.1 installers were removed; independently versioned capability packages remain
at 1.4.0 because they are still current. Historical candidate notes below are not
the current release status. Deployment/test evidence is in
[Accounts execution evidence](../Accounts_and_Billing/04_Execution_Evidence.md).

- The installer opens one owned EditorLM window. Email return uses the originating
  window's `env.asExternalUri` callback, and Continue reuses the welcome editor tab.
- The EditorLM sidebar is opened immediately after registration on no-folder
  startup, and before account/network/registration work during installer activation.
  It cannot appear before the extension itself is installed and activated.
- Continue opens an explained **inline** project-folder step, not Explorer.
  Only **Create and open this project folder** creates/opens a validated empty
  local folder; VS Code uses the same window. No project shell or package is
  installed before the subsequent approval.
- **Sign out or change account** is visible in welcome, setup and the sidebar.
  It clears credentials/pending setup and returns to registration without deleting
  projects. Hosted account deletion is a separate explicit action.
- Deploy the matching account-server change before releasing the new client.
  The real email-to-original-window and native installer round trip remain gates.

The release run passed 370 Node tests, with two optional skips, and the included
managed-service suite passed 103 tests. Separate account-server tests passed 77
checks; the local real Auth/SMTP/PostgreSQL simulation passed 19 scenarios without
Docker or external email. Isolated VSIX loading/tokenizer execution and Inno
compilation passed. The EXE is unsigned. Superseded EXE/VSIX files are deleted only
after the new pair is verified; each release ends with a source/version/evidence
commit, excluding ignored binaries and private operator data.

### Repeatable owner-only beta reset

`scripts/reset-owner-test-account.cjs` is an operator test tool, excluded from VSIX.
Run it with no arguments to preview only the owner email `gilad@markman.co.il` in
the pinned EditorLM Supabase project. It uses the existing authenticated CLI under
`.test-runtime/supabase-cli-2.116.0/`; it does not install tools or print credentials.

After reviewing the exact current account UUID and obtaining deletion approval:

```text
node scripts/reset-owner-test-account.cjs --rehearse --account REVIEWED_UUID --confirm-email gilad@markman.co.il
node scripts/reset-owner-test-account.cjs --apply --account REVIEWED_UUID --confirm-email gilad@markman.co.il
```

The rehearsal rolls back. Apply refuses any non-owner identity, paid/admin/used
account, holds, incidents or nontrivial history; it cancels exactly the unused 2M
signup grant through the existing ledger writer, retains closure/audit history,
deletes only that Auth identity through the supported API, and verifies cleanup
independently in SQL. An uncertain deletion stops without automatic retry: inspect
the target Auth/closure state before an explicit recovery run. It neither deletes
local files nor changes Supabase/Render management accounts or signed packages.
This is not a general customer-account deletion or production retention tool.

**Windows test candidate 1.4.3, built 2026-09-05:** Windows bootstrap now records host-neutral
schema-3 consent; chosen-host account/tool consent is requested in setup. The
recovery/UI fixes are included in the matching EXE/VSIX under `release/`. The
installer was compiled but not run. The 2026-09-05 chronological dry run corrected a
bootstrap check that still required Codex before agent selection. The actual
PowerShell verification loop now passes with only the base extensions, and still
rejects a missing base extension. Native installation remains a release gate.

## Historical test candidate — 1.4.3

`release/EditorLM-Setup-1.4.3.exe` contains the corrected core-skill setup, included
English/Hebrew OCR display, Hebrew setup translation, simplified choices and buttons,
expandable technical details and inline installation confirmation. It continues using the signed 1.4.0 capability
releases; no package re-signing is necessary for this client correction. The VSIX
passed exclusion checks and isolated loading. All 298 runnable Node tests and 48
Python service tests passed; two optional tests were skipped. Full installation
testing requires the pending `202609040002` database migration and CI-gated server
deployment. Do not claim full readiness from packaging alone.

## Unreleased modular installer update — 2026-09-04

**1.4.0 build evidence:** `release/EditorLM-Setup-1.4.0.exe` and
`release/editorlm-1.4.0.vsix` were built successfully. The VSIX passed isolated loading
and installation into a separate temporary VS Code profile, with only the generic
document-viewing dependencies. The EXE itself has not been run. Production capability
migration/publication and authenticated native-host setup remain pending; do not
distribute this build yet. Hashes and isolated paths are recorded in the implementation log.

### Production signing key

**Portable backup completed — 2026-09-04:** the user-created encrypted file is `EditorLM Backups/Signing Keys/editorlm-capabilities-20260904.backup.json` under the user's Dropbox root. The console reported successful local recovery verification, and an independent file hash matched `e8e05fca098dd5eef625faee5f797d63af66b9e581055a9dcf74fa72dbe62913`. Cloud synchronization and separate password storage still require user confirmation. Earlier no-backup statements refer to the initial key-creation action, not the current state.

If the separate password dialog is not visible, run `scripts/Create-Signing-Key-Backup.cmd` directly in an interactive Windows command window. It now uses `--console`: password entry is hidden in that same window, with no popup and no command-line password argument. The console-input test verifies that password characters are not echoed. No backup is complete until the command reports successful creation and local recovery verification.

Portable backup tooling: `node scripts/backup-signing-key.cjs PROTECTED_KEY NEW_BACKUP_PATH` requests and confirms a password in a local masked Windows dialog, never in chat or command arguments. It writes an authenticated scrypt (`N=131072, r=8, p=1`) / AES-256-GCM encrypted backup, refuses overwrites and repository/linked destinations, and verifies a disk-read restoration with an Ed25519 signing challenge. `decryptBackup` exported by that script restores a Node KeyObject from the backup and password without DPAPI; recovery therefore does not require the original Windows account. Keep the password in a separate password manager. Local verification does not establish successful Dropbox cloud synchronization or folder sharing permissions. The portable encryption test covers independent recovery, wrong passwords and altered metadata/ciphertext.

The user approved creating `editorlm-capabilities-20260904`. Its Ed25519 public key is embedded in `resources/capability-trust.json`. The private key is stored only at `%LOCALAPPDATA%/EditorLM/release-signing/capabilities-2026-09-04/signing-key.dpapi.json`, outside the repository and Dropbox workspace. Windows CurrentUser DPAPI encrypts its PKCS8 bytes; the directory disables inherited permissions and grants only the current Windows user access. Folder and file ACLs were inspected, and signing/verification after decryption passed. Same-user processes can decrypt it: this is local key protection, not a hardware vault.

`sign-capability-release.cjs` accepts that protected JSON path in its private-key argument. It decrypts through an in-memory pipe; neither plaintext key bytes nor passwords are placed in arguments or temporary files. `protected-signing-key.cjs NEW_EXTERNAL_DIRECTORY KEY_ID` creates a new key only, refusing an existing directory or a path inside the repository. Do not rerun key creation to repair an existing key. A copy of the encrypted JSON alone is not a portable backup: account/machine recovery must preserve Windows DPAPI master keys. Arrange a separately approved secure recovery/export procedure before relying on this key for long-term release continuity. No portable private-key backup, package signing, service publication or installation was performed by this key-creation action.

The capability installer selects Codex, Claude Code's VS Code extension, or both after account setup; it does not unconditionally install Codex or open its sidebar. Private Node 24.20.0 is hash-pinned independently of either agent. The following older release-flow description is historical where it mentions mandatory Codex. Current release packaging targets Windows x64; Mac is deferred by explicit user decision.

Registration cleanup is provided by `out/src/integrations/uninstall.js` and retained in each versioned private MCP runtime. It reads `%LOCALAPPDATA%/EditorLM/state/registrations/inventory.json`, uses owned receipts for both hosts, preserves other installations and edited/unowned files, and records per-entry failures in `cleanup-result.json`. To retry after resolving a conflict, run the retained helper with the private Node executable and `--extension-root` followed by the exact removed extension path recorded in that result. No provider application, account credential, project source or package cache is deleted. Native VS Code uninstall/reinstall evaluation is still required; an isolated child-process hook test is not that evaluation.

Publication tooling is offline: `build-capability-packages.cjs`, `build-ocr-language-package.cjs`, `sign-capability-release.cjs`, then `prepare-capability-publication.cjs`. The last command accepts a JSON list of `{envelopePath, assetDirectory}`, the approved trust JSON and a new SQL output path; it verifies signatures and declared asset hashes before preparing SQL. A retry uses `do nothing` and cannot rewrite an immutable identity. `prepare-capability-status.cjs revoke|supersede ENVELOPE_JSON TRUST_JSON NEW_SQL` verifies the signed local identity and prepares a guarded, one-way status transaction; it also never connects to production. Upload assets under the service's configured immutable package storage before applying publication SQL. Review and apply status SQL separately, then run publication verification and the core-client compatibility gate before revoking core. No production key is generated, no files are uploaded and no database changes are applied by these preparation commands. Empty production trust blocks distribution.

**Status:** The single-window design is the canonical Windows installer as of version 0.2.17. The legacy hidden-bootstrap implementation and the temporary side-by-side packaging path were removed after commit `72caf9e`; Git history is the recovery path.

## Product flow

1. The Inno Setup wrapper requires the user to accept both usage acknowledgements and writes that consent before extension activation.
2. PowerShell resolves or installs VS Code. On a clean install it opens the one visible `EditorLM` profile window needed to create the profile; on an update it delays that one window until the extensions are installed.
3. The installer provisions the private runtimes and force-installs the required Office, Print, and EditorLM extensions while updating the progress document. It neither installs nor requires Codex or Claude at this stage; capability setup installs and verifies the agent(s) selected after account sign-in.
4. Before installing the EditorLM VSIX, it writes a fresh UUID-bearing activation-request file in the user's temporary directory. It does not dispatch a VS Code URL or launch another window.
5. If VS Code presents Restricted Mode, the English progress document explains how to review the Trust prompt and approve only the trusted EditorLM setup folder. It states plainly that EditorLM needs this approval before opening; it does not use an unconditional all-caps warning. The installer waits up to ten minutes for this user action.
6. EditorLM reads the request in the already-open window, opens the welcome/account page, writes an exclusive nonce-bound receipt, and lets PowerShell verify and remove it. It does not open a Codex sidebar before the user chooses an assistant. Account and capability setup then show one current action at a time; exact package versions and diagnostics are expandable details, while consent stays visible. See the current Stage 21 plan for the local UI-preview command and verification boundaries.
7. First-run onboarding continues with explicit email-registration instructions: enter the address, wait for the EditorLM email, click its confirmation link, and let the browser return to VS Code. The page repeats these steps after sending and advises checking Spam/Junk. It then provides guidance to complete Codex's own **Next** and **Sign In** flow when requested, project-folder selection, and separate English/Hebrew choices for conversation and artifact language. A selected project folder is explicitly opened and associated with the `EditorLM` profile even if VS Code previously associated that folder with its default profile.

At successful completion, EditorLM closes only the generated `WELCOME.md` and
non-dirty Microsoft Welcome/walkthrough tabs. It never disposes an EditorLM setup
panel during installer cleanup, including the delayed second cleanup pass.
Account sign-in does not imply project setup completion: a signed-in account with
no initialized project still receives the setup page. This corrects the 2.0.8
behavior where that page could briefly appear and then disappear. The correction
is included in 2.0.9; native installation acceptance remains required.

Codex sign-in is instructional rather than an authentication-state gate because no supported status API is used.

The 2.0.11 manual-test candidate verifies tool connectivity through the native
MCP client's authenticated project-capabilities discovery request, bound to the
selected host and installed provider operation. It does not require a workflow
skill to run before installation can finish. After changed agent configuration,
the setup page instructs the user to reload the same VS Code window once, open
the assistant panels and approve EditorLM if prompted. Check connection results
remain visible through background polling and identify unverified assistants.
This is not a check of the provider's account-login status. Native acceptance and
the newly added regressions are deferred under the owner's manual-test request.

## Safety and failure behavior

- The installer does not disable Workspace Trust. EditorLM declares only its own Restricted Mode support.
- The observed Windows run requires an explicit Trust action before newly installed extensions activate. This is now a documented user step rather than a hidden stall.
- A VSIX installation result is not treated as proof of activation; the exact nonce receipt is required.
- Runtime-only repair does not create the progress file or open VS Code.
- The installer replaces the vendor OCR language files with pinned, hash-verified English, Hebrew, and orientation data before enabling OCR.
- Failures update the visible progress document, retain the technical log under `%LOCALAPPDATA%\EditorLM\logs`, and return a non-zero result to Inno Setup.
- Windows installer payload and UI text are English-only. The build rejects non-ASCII PowerShell text and any Windows PowerShell parse error; this prevents localized instructions from failing before transcript logging. If startup still fails before a useful log is written, Inno reports that condition without asking Notepad to create an empty file.
- Silent installation is rejected because the two acknowledgements require explicit interaction.

## Canonical packaging

As of the 2.0.12 manual-test candidate, capability setup completes after an active
local tools/MCP check, not after an assistant-session observation. The check reads
the saved registration, starts the trusted local MCP runtime, verifies initialize
and expected tools/list, and requires a strict authenticated project-bridge reply.
It cannot be satisfied by tools/list's offline core-tool fallback. Failures stay
visible and Check setup again repeats the local check; successful checks finish
automatically. Assistant sign-in and tool-approval instructions appear at completion
without blocking setup. Settings and the account menu are in the panel footer.
The owner deferred automated/native acceptance for this candidate.

- `installer/Install-EditorLM.ps1` is the only Windows PowerShell installer.
- `installer/EditorLM.iss` always embeds that script and emits `EditorLM-Setup-<version>.exe`.
- `scripts/build-installer.ps1` has one build path; `npm run package:installer` is the only Windows installer package command.
- The former `Install-EditorLM-SingleWindow.ps1`, obsolete `Install-EditorLM.cmd` ZIP launcher, `-SingleWindow` build switch, `package:installer:single-window` command, conditional Inno branch, and `EditorLM-SingleWindow-Setup-*` artifact are removed.
- Superseded release packages are deleted after the replacement packages are verified. Reversion uses Git history, not duplicate live installer code or retained binaries.

## Verification

Automated coverage must verify PowerShell parsing, canonical packaging names, absence of hidden-window P/Invoke, activation URL dispatch, and legacy build switches, consent-before-activation ordering, Workspace Trust safety, fresh request validation, exclusive receipt creation, activation wiring, Codex guidance, and both language selectors. The full TypeScript suite and packaging checks must pass before release artifacts are retained.

A clean-machine visual test remains required before claiming complete release verification. It must cover fresh install, existing-profile update/repair, runtime-only repair, controlled failure, progress refresh, EditorLM registration, Codex sign-in guidance, folder selection, English/Hebrew selection, project creation, and visible window behavior.

## Adoption record — 2026-08-27

- Version 0.2.16 introduced and statically verified the separately packaged single-window design.
- Commit `72caf9e` preserved both the prior installer and the evaluated replacement before cleanup.
- The user then directed that the replacement become canonical and that the old installer and its components be removed, with Git history as the sole rollback mechanism.
- Version 0.2.17 removes the duplicate implementation and packaging branches and produces normally named Windows, macOS, and VSIX artifacts for the current version.
- PowerShell parsing and the full suite passed with 134 tests and one optional live-database test skipped. Inno Setup 6.7.3 built the canonical Windows executable, and the macOS ZIP was inspected to confirm that it contains the matching VSIX.
- The matching 0.2.17 artifacts were retained at adoption and then removed when the cross-platform 0.2.18 packages superseded them.
- Removed artifacts: `EditorLM-Setup-0.2.15.exe`, `EditorLM-Setup-0.2.15-macOS.zip`, `editorlm-0.2.16.vsix`, and `EditorLM-SingleWindow-Setup-0.2.16.exe`.

# Windows Installer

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

At successful completion, EditorLM closes the generated `WELCOME.md` and any non-dirty Welcome/walkthrough tabs opened by VS Code or supporting extensions. If the locally stored EditorLM account session is already active, it also closes the redundant `EditorLM Setup` editor and leaves setup available in the EditorLM sidebar. If the account is not active, `EditorLM Setup` remains open for registration.

Codex sign-in is instructional rather than an authentication-state gate because no supported status API is used.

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

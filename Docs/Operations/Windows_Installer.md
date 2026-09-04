# Windows Installer

**Status:** The single-window design is the canonical Windows installer as of version 0.2.17. The legacy hidden-bootstrap implementation and the temporary side-by-side packaging path were removed after commit `72caf9e`; Git history is the recovery path.

## Product flow

1. The Inno Setup wrapper requires the user to accept both usage acknowledgements and writes that consent before extension activation.
2. PowerShell resolves or installs VS Code. On a clean install it opens the one visible `EditorLM` profile window needed to create the profile; on an update it delays that one window until the extensions are installed.
3. The installer provisions the private Python and OCR runtimes and force-installs the required Codex, Office, Print, and EditorLM extensions while updating the progress document.
4. Before installing the EditorLM VSIX, it writes a fresh UUID-bearing activation-request file in the user's temporary directory. It does not dispatch a VS Code URL or launch another window.
5. If VS Code presents Restricted Mode, the English progress document inside the visible VS Code window uses a large **ACTION REQUIRED: APPROVE RESTRICTED MODE** heading and states that setup cannot continue until the user clicks Restricted Mode, chooses Trust for the window/workspace, and confirms. The Inno screen repeats the instruction and the installer waits up to ten minutes for this user action.
6. EditorLM then reads the request in the already-open window, opens the account UI and Codex sidebar, writes an exclusive nonce-bound receipt, and lets PowerShell verify and remove it.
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

## Activation correction — 2026-08-27

- The 0.2.18 clean-profile run proved that extension installation and `onStartupFinished` activation occurred in the first window, while the subsequent URI command opened a second window and did not deliver the installer route to the intended profile.
- Adding `--open-url` was rejected after a controlled probe routed the URL to another active VS Code profile and still produced no receipt.
- Version 0.2.19 keeps the canonical visible single-window design and replaces only the activation handoff with a local, fresh, nonce-bound request file. No hidden bootstrap or second application launch was restored.
- The first 0.2.19 clean-profile run opened exactly one window and completed after the user clicked Restricted Mode. Version 0.2.20 made that Trust approval explicit and extended the bounded wait from one to ten minutes.
- The same run retained three setup-related tabs. Version 0.2.20 closes the generated progress document and Welcome/walkthrough tabs at successful activation, while preserving the account-registration editor only when registration is still needed.
- A 0.2.20 run with no other VS Code window open failed before setup because Windows PowerShell 5.1 misdecoded its BOM-less UTF-8 Hebrew line and rejected the script during parsing. Version 0.2.21 makes both platform installers English-only, adds an ASCII and Windows PowerShell parse gate, and corrects empty-log failure reporting.

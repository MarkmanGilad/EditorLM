# Windows Installer

**Status:** The single-window design is the canonical Windows installer as of version 0.2.17. The legacy hidden-bootstrap implementation and the temporary side-by-side packaging path were removed after commit `72caf9e`; Git history is the recovery path.

## Product flow

1. The Inno Setup wrapper requires the user to accept both usage acknowledgements and writes that consent before extension activation.
2. PowerShell resolves or installs VS Code and opens one visible `EditorLM` profile window with a local progress document.
3. The installer provisions the private Python and OCR runtimes and force-installs the required Codex, Office, Print, and EditorLM extensions while updating the progress document.
4. It sends a UUID-bearing `vscode://editorlm.editorlm/installer-ready` URI to the same profile.
5. EditorLM validates the UUID, opens the EditorLM account UI and Codex sidebar, writes an exclusive nonce-bound receipt, and lets PowerShell verify and remove that receipt within 30 seconds.
6. First-run onboarding continues with EditorLM account registration, guidance to complete Codex's own **Next** and **Sign In** flow when requested, project-folder selection, and separate English/Hebrew choices for conversation and artifact language.

Codex sign-in is instructional rather than an authentication-state gate because no supported status API is used.

## Safety and failure behavior

- The installer does not disable Workspace Trust. EditorLM declares only its own Restricted Mode support.
- A VSIX installation result is not treated as proof of activation; the exact nonce receipt is required.
- Runtime-only repair does not create the progress file or open VS Code.
- Failures update the visible progress document, retain the technical log under `%LOCALAPPDATA%\EditorLM\logs`, and return a non-zero result to Inno Setup.
- Silent installation is rejected because the two acknowledgements require explicit interaction.

## Canonical packaging

- `installer/Install-EditorLM.ps1` is the only Windows PowerShell installer.
- `installer/EditorLM.iss` always embeds that script and emits `EditorLM-Setup-<version>.exe`.
- `scripts/build-installer.ps1` has one build path; `npm run package:installer` is the only Windows installer package command.
- The former `Install-EditorLM-SingleWindow.ps1`, obsolete `Install-EditorLM.cmd` ZIP launcher, `-SingleWindow` build switch, `package:installer:single-window` command, conditional Inno branch, and `EditorLM-SingleWindow-Setup-*` artifact are removed.
- Superseded release packages are deleted after the replacement packages are verified. Reversion uses Git history, not duplicate live installer code or retained binaries.

## Verification

Automated coverage must verify PowerShell parsing, canonical packaging names, absence of hidden-window P/Invoke and legacy build switches, consent-before-activation ordering, Workspace Trust safety, URI/nonce validation, exclusive receipt creation, activation wiring, Codex guidance, and both language selectors. The full TypeScript suite and packaging checks must pass before release artifacts are retained.

A clean-machine visual test remains required before claiming complete release verification. It must cover fresh install, existing-profile update/repair, runtime-only repair, controlled failure, progress refresh, EditorLM registration, Codex sign-in guidance, folder selection, English/Hebrew selection, project creation, and visible window behavior.

## Adoption record — 2026-08-27

- Version 0.2.16 introduced and statically verified the separately packaged single-window design.
- Commit `72caf9e` preserved both the prior installer and the evaluated replacement before cleanup.
- The user then directed that the replacement become canonical and that the old installer and its components be removed, with Git history as the sole rollback mechanism.
- Version 0.2.17 removes the duplicate implementation and packaging branches and produces normally named Windows, macOS, and VSIX artifacts for the current version.
- PowerShell parsing and the full suite passed with 134 tests and one optional live-database test skipped. Inno Setup 6.7.3 built the canonical Windows executable, and the macOS ZIP was inspected to confirm that it contains the matching VSIX.
- Retained artifacts: `editorlm-0.2.17.vsix` (`FADFF12E5A9A746C2D320FC1054653551C13102E52CC702BE98F9F53EB6EB333`), `EditorLM-Setup-0.2.17.exe` (`921C187F616231BB6D68C5F4997EDB72636219BA8D13F505833125E5628F79B0`), and `EditorLM-Setup-0.2.17-macOS.zip` (`3B0DB83E02F9C80096F7B82F6743555032A3D1551B113CDB06C71EF53267E0C4`).
- Removed artifacts: `EditorLM-Setup-0.2.15.exe`, `EditorLM-Setup-0.2.15-macOS.zip`, `editorlm-0.2.16.vsix`, and `EditorLM-SingleWindow-Setup-0.2.16.exe`.

# macOS Installer

**Status:** The macOS beta installer uses the same single-window and verified-extension-activation design as Windows beginning with version 0.2.18. It is assembled and statically checked on Windows, but has not been executed on macOS; clean-Mac testing remains mandatory before release approval.

## Product flow

1. The native consent dialog requires both usage acknowledgements, and the installer saves them before VS Code starts.
2. The installer resolves or downloads the signed universal VS Code application.
3. It opens one visible `EditorLM` profile window with `~/Library/Application Support/EditorLM/WELCOME.md` and updates the checklist during setup.
4. It provisions the isolated Python runtime and pinned extraction libraries, then force-installs Codex, Office Open XML Viewer, Print, and the matching EditorLM VSIX.
5. It sends a UUID-bearing `vscode://editorlm.editorlm/installer-ready` URI to the same profile.
6. EditorLM opens its account UI and the Codex sidebar and writes the exclusive nonce-bound receipt under the macOS temporary directory. The installer validates the exact JSON receipt within 30 seconds, removes it, and fails otherwise.
7. The user continues with EditorLM registration, Codex's own **Next** and **Sign In** flow when requested, folder selection, and separate English/Hebrew choices for conversation and artifact language.

## Safety and failure behavior

- Microsoft and Python downloads retain their existing signature checks.
- Project files, source contents, and credentials are not sent by the installer.
- The installer does not disable Workspace Trust.
- Consent is present before the extension can activate, so onboarding does not repeat the acknowledgements.
- The receipt is validated with EditorLM's isolated Python runtime and removed on success, failure, or normal cleanup.
- Temporary installer directories are removed only after both their resolved parent and `editorlm-*` basename match the current macOS user temporary directory, including the normal `/var/folders` layout.
- A failure updates the visible progress document when available, retains `~/Library/Logs/EditorLM/install-<version>.log`, shows the native failure alert, and returns a non-zero status.

## Windows-host verification for 0.2.18

- Bash syntax is checked with Git Bash.
- Automated tests assert progress-window creation, consent ordering, runtime-before-extension ordering, URI construction, UUID generation, exact receipt validation, timeout behavior, and executable permissions in the ZIP.
- The generated ZIP is inspected for the version-substituted command file, matching VSIX, consent script, README, and pinned runtime requirements.
- No claim is made that Launch Services routing, checklist refresh, extension activation, signing acceptance, permissions, or onboarding work end to end until the package is run on a clean supported Mac.
- The full repository suite passed with 134 tests and one optional live-database test skipped. The packaged command passed Bash syntax parsing before and after version substitution.
- Retained 0.2.18 artifacts: `editorlm-0.2.18.vsix` (`74D25B97C226A35E4F27C6518E29D99C5F2F8696DACDE2E89419F9C97BAFCC52`), `EditorLM-Setup-0.2.18.exe` (`A1A6FC4FFB3034AE2287AB582D1B8844D31CA59710CED6BFE95B0B4A63535F2D`), and `EditorLM-Setup-0.2.18-macOS.zip` (`42D7222F8D3AC88E3A444C4418BE84F06039007CE6945EB040E4BC6FB89CC427`). All 0.2.17 release artifacts were removed.

## Deferred clean-Mac matrix

Test on at least one supported Apple-silicon Mac and, before broader distribution, an Intel Mac or equivalent controlled environment. Cover fresh install with and without VS Code/Python, existing-profile update, controlled activation failure, checklist refresh, exactly one intended EditorLM window, consent persistence, EditorLM registration, Codex sign-in guidance, folder selection, both English/Hebrew selectors, project creation, log/alert behavior, and ZIP executable permissions. Record macOS version, architecture, hashes, timings, and observed deviations.

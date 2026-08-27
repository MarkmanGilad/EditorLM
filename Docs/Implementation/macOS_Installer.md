# macOS Installer

**Status:** The macOS beta installer uses the same single-window and verified-extension-activation design as Windows beginning with version 0.2.18. It is assembled and statically checked on Windows, but has not been executed on macOS; clean-Mac testing remains mandatory before release approval.

## Product flow

1. The native consent dialog requires both usage acknowledgements, and the installer saves them before VS Code starts.
2. The installer resolves or downloads the signed universal VS Code application.
3. On a clean install it opens the one visible `EditorLM` profile window needed to create the profile; on an update it installs first and opens one window afterward.
4. It provisions the isolated Python runtime and pinned extraction libraries, then force-installs Codex, Office Open XML Viewer, Print, and the matching EditorLM VSIX.
5. It writes a fresh UUID-bearing activation-request file under the macOS temporary directory without dispatching a URL or launching a second window.
6. If VS Code presents Restricted Mode, the checklist explicitly directs the user—in English and Hebrew—to click it and approve Trust for the window/workspace. The installer waits up to ten minutes for this action.
7. EditorLM then reads the request in the one intended profile window, opens its account UI and Codex sidebar, and writes the exclusive nonce-bound receipt. The installer validates and removes the exact JSON receipt.
8. The user continues with EditorLM registration, Codex's own **Next** and **Sign In** flow when requested, folder selection, and separate English/Hebrew choices for conversation and artifact language.

Successful activation closes the generated checklist and non-dirty Welcome/walkthrough tabs. The `EditorLM Setup` editor is closed only for an already-active local account session; otherwise it remains available for registration.

## Safety and failure behavior

- Microsoft and Python downloads retain their existing signature checks.
- Project files, source contents, and credentials are not sent by the installer.
- The installer does not disable Workspace Trust.
- Restricted Mode approval remains a user choice; the installer explains it and waits instead of silently changing the profile setting.
- Consent is present before the extension can activate, so onboarding does not repeat the acknowledgements.
- The receipt is validated with EditorLM's isolated Python runtime and removed on success, failure, or normal cleanup.
- Temporary installer directories are removed only after both their resolved parent and `editorlm-*` basename match the current macOS user temporary directory, including the normal `/var/folders` layout.
- A failure updates the visible progress document when available, retains `~/Library/Logs/EditorLM/install-<version>.log`, shows the native failure alert, and returns a non-zero status.

## Windows-host verification for 0.2.20

- Bash syntax is checked with Git Bash.
- Automated tests assert progress-window creation, consent ordering, runtime-before-extension ordering, absence of activation URL dispatch, UUID generation, exact receipt validation, timeout behavior, and executable permissions in the ZIP.
- The generated ZIP is inspected for the version-substituted command file, matching VSIX, consent script, README, and pinned runtime requirements.
- No claim is made that checklist refresh, extension activation, signing acceptance, permissions, or onboarding work end to end until the package is run on a clean supported Mac.
- The full repository suite passed with 134 tests and one optional live-database test skipped. The packaged command passed Bash syntax parsing before and after version substitution.
- Retained 0.2.20 artifacts: `editorlm-0.2.20.vsix` (`668BE7FC0FD62A4408AE2BE4068EC5635D2CD3961B35EC1AFA51B3101BB26670`), `EditorLM-Setup-0.2.20.exe` (`A238327CB5AAB42563746B30E4F5DB658DF07C3AE9BE8487D93CA57B416A72E5`), and `EditorLM-Setup-0.2.20-macOS.zip` (`0BD033891E865A6D5E75FD55B829786D569AB798E35983381EAE11C9EA75D3EC`). The packaged macOS command passed Bash parsing after version substitution; all 0.2.19 artifacts were then removed.

## Deferred clean-Mac matrix

Test on at least one supported Apple-silicon Mac and, before broader distribution, an Intel Mac or equivalent controlled environment. Cover fresh install with and without VS Code/Python, existing-profile update, controlled activation failure, checklist refresh, exactly one intended EditorLM window, consent persistence, EditorLM registration, Codex sign-in guidance, folder selection, both English/Hebrew selectors, project creation, log/alert behavior, and ZIP executable permissions. Record macOS version, architecture, hashes, timings, and observed deviations.

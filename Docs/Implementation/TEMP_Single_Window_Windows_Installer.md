# TEMP — Single-Window Windows Installer Prototype

**Status:** Exploratory prototype for side-by-side comparison. Not approved and does not replace `installer/Install-EditorLM.ps1`. A separate versioned test executable can now be built with `npm run package:installer:single-window`; the normal `package:installer` command and normal `EditorLM-Setup-<version>.exe` continue to use the existing release installer.

## Problem, grounded in direct measurement

The current Windows installer (`installer/Install-EditorLM.ps1`, see Stage 12 "Implemented hidden profile bootstrap") creates the `EditorLM` VS Code profile by launching a throwaway bootstrap window, hiding it with a P/Invoke polling loop (`StartContinuousHide`, 50ms interval `ShowWindowAsync`), closing it once extensions are installed, and only then opening the real, final window a second time.

Empirical testing performed directly on a Windows machine with the installed VS Code CLI (not just code review) confirmed two things this design has to work around:

1. **`-WindowStyle Hidden` does not hide the real VS Code window.** Launching `code.cmd --profile <name> --new-window` with `-WindowStyle Hidden` still produces a fully visible window (`IsWindowVisible = True`) after several seconds with no other suppression in place. `-WindowStyle Hidden` only affects the launcher's own console handle, not the separate Electron process VS Code spawns.
2. **Profile creation requires a real window.** `code --profile <missing> --list-extensions` and `--install-extension` both fail immediately with `Profile '<name>' not found` — reproduced directly. There is no documented headless/CLI way to create a new profile.

Because of (1), the existing installer's only real protection is the continuous polling hide loop, which is reactive (up to ~50ms of genuine on-screen visibility per window it has to catch) rather than preventive. It works, but it is a nontrivial Win32 P/Invoke subsystem (~90 lines) whose entire purpose is undoing something VS Code just showed.

## Proposed alternative

Do not create a throwaway window at all. Let the one window VS Code must open (to create the profile) be the final window from the start, and use it to show real setup progress instead of hiding it:

1. Resolve or silently install VS Code exactly as today.
2. As soon as `code.cmd` is available, launch **one** visible window: `code --profile EditorLM --new-window "<path to a WELCOME.md staging file>"`. This single launch both creates the profile and gives the user something to read immediately.
3. Provision the private Python/OCR runtimes after the window opens, updating the staging file so the user receives visible feedback during this potentially long phase.
4. Run the extension installs via the existing headless CLI path (`code --profile EditorLM --install-extension ...`, unchanged), continuing to rewrite the staging file after each step.
5. After installing the EditorLM VSIX, send a nonce-bearing `vscode://editorlm.editorlm/installer-ready` URI to the `EditorLM` profile. The extension handles the declared `onUri` activation event, opens Codex and the EditorLM welcome/account UI, and writes a nonce-bound receipt under the system temporary directory. The installer waits up to 30 seconds for that exact receipt and fails rather than claiming success if `activate()` did not run.
6. Continue through the first-run sequence: EditorLM account registration, the instruction to complete Codex's own **Next** and **Sign In** flow when requested, project-folder selection, separate English/Hebrew choices for conversation and artifact language, and project creation. Codex sign-in remains an instruction rather than a status gate unless a supported authentication-state API is deliberately added.

This removes the entire `EditorLmWindows` P/Invoke type, `StartContinuousHide`, and `Close-EditorLmBootstrapWindow` from this code path, and removes the second `Start-Process` at the end of the current script — the window the user sees at second 1 is the same window they work in.

## What changed vs. today's script, concretely

- Python/OCR runtime provisioning now happens **after** the window opens rather than entirely before it, so the user has visible feedback for the full setup duration instead of a silent console-only phase followed by a burst of window activity. The window opens as soon as VS Code itself is available.
- `Ensure-EditorLmProfile` launches without `-WindowStyle Hidden` and passes the welcome file as the file to open.
- A `Set-WelcomeContent` helper rewrites the staging markdown file at each stage with a simple checklist (`- [x] ... / - [ ] ...`) so progress is legible, not just a spinner.
- `Request-EditorLmActivation` replaces the earlier fixed two-second delay with a verified URI/receipt handshake. The receipt uses a fresh UUID, is created exclusively, is validated by the installer, and is deleted afterward.
- `package.json` declares `capabilities.untrustedWorkspaces.supported: true` for EditorLM itself. This permits its metadata registration and setup UI to activate in the loose-file staging window without disabling VS Code Workspace Trust for the whole profile.
- The Inno wrapper saves the two accepted usage acknowledgements before it starts PowerShell, so the activated extension does not ask for the same consent again. A separate build switch embeds the prototype script and emits `EditorLM-SingleWindow-Setup-<version>.exe` without changing the normal release-installer path.

## Known limitations of this prototype, stated plainly

- The welcome file opens as **raw Markdown source**, not rendered preview. The VS Code CLI has no supported flag to force preview mode before EditorLM is installed. The text is still readable as plain Markdown; it just shows the `#`/`- [ ]` characters. After verified activation, EditorLM replaces this staging experience with its own welcome/account UI.
- The "file open in the editor auto-refreshes when changed on disk with no local edits" behavior is standard VS Code default behavior, but has not yet been visually confirmed end-to-end with this exact script on a clean machine. That confirmation is part of what this prototype is for.
- This prototype is Windows-only. The macOS installer (`installer/macos/Install-EditorLM.command`) is intentionally untouched and out of scope here.
- Deliberately duplicates rather than shares the Python/OCR runtime provisioning and extension-install helper functions from `Install-EditorLM.ps1`, so the two scripts can be run and compared without either affecting the other.

## Code-review comments and resolution

1. **Progress ordering — resolved.** The plan and script now resolve VS Code, open the visible staging window, and only then provision Python/OCR and extensions.
2. **Existing-profile behavior — resolved in code, manual update check remains.** The activation URI opens or reuses the `EditorLM` profile without an unconditional second launch. An already-open profile and an existing profile with no window remain explicit human test cases.
3. **Visible terminal failure — resolved.** The script tracks the current step, writes a failure page, rethrows for a non-zero installer result, and retains the technical log.
4. **`RuntimeOnly` stale UI — resolved.** Runtime-only repair returns through a path that never creates the staging file or opens VS Code.
5. **Activation verification — resolved in code.** The earlier `Start-Sleep -Seconds 2` could not prove that EditorLM activated. It was replaced with a fresh UUID, a dedicated `/installer-ready` URI handler, exclusive receipt creation, exact receipt validation, a bounded 30-second deadline, and cleanup. The local VS Code CLI does not advertise `--open-url`, so the tested positional `vscode://` argument is used.
6. **Workspace Trust safety — corrected after re-review.** An intermediate prototype wrote `security.workspace.trust.enabled: false` into the entire `EditorLM` profile. That was broader than necessary and weakened a VS Code safety boundary. The setting mutation and its profile-storage parsing were removed. EditorLM now declares only its own `untrustedWorkspaces.supported` capability, appropriate because automatic behavior is limited to setup and local registration metadata; source processing and external actions retain their normal approvals.
7. **Consent timing — resolved.** The test wrapper persists the two acknowledgements before starting PowerShell, so verified activation sees the accepted consent instead of rendering a duplicate first-run consent page.
8. **Prototype packaging — resolved without replacing release packaging.** `scripts/build-installer.ps1 -SingleWindow` and `npm run package:installer:single-window` embed the prototype and emit a distinctly named executable. The ordinary build still embeds `Install-EditorLM.ps1` and keeps its existing copy.
9. **Automated coverage — added.** Tests cover the manifest capability, absence of the profile-wide trust override, the bounded activation handshake, URI routing, nonce validation, exclusive receipt creation, separate build switch, consent ordering, Codex sign-in guidance, and English/Hebrew selectors. The full repository suite must pass before packaging.
10. **Full visual first-run sequence — still requires the user's clean-install pass.** Automated checks prove the wiring and receipt, but cannot confirm the visible experience. The human test must observe the progress refresh, transition to the EditorLM account screen, Codex sidebar/sign-in instruction, folder selection, both language selectors, and successful project creation.

## Implementation and packaging record — 2026-08-27

- Added `src/integrations/installerActivation.ts` for strict `/installer-ready` routing, UUID validation, exclusive receipt creation, and deterministic temporary receipt paths.
- Updated `src/extension.ts` so the installer route activates EditorLM, opens Codex and the EditorLM welcome/account UI, and writes the receipt only after those calls complete. Reusing an already-open EditorLM welcome panel now reveals and refreshes it instead of creating a duplicate.
- Replaced the prototype's fixed two-second activation delay with `Request-EditorLmActivation`, which sends the tested positional URI, checks the VS Code CLI result, waits for the exact nonce receipt with a 30-second deadline, and deletes it in `finally`.
- Removed the intermediate `Disable-EditorLmProfileWorkspaceTrust` implementation and every write to `security.workspace.trust.enabled`. Added the narrower manifest capability for EditorLM itself to remain available in Restricted Mode.
- Made the Inno definition select either the ordinary or prototype script at build time, save consent before activation, and show copy appropriate to the selected installer. Added the separate `package:installer:single-window` command.
- Incremented the test-package and VSIX version from `0.2.15` to `0.2.16`. Removed the superseded `editorlm-0.2.15.vsix` as required; the prior normal installer remains available for comparison.
- PowerShell parsing, TypeScript compilation, and the full automated suite passed: 134 tests passed and the optional live-database integration test was skipped. Inno Setup 6.7.3 compiled the prototype successfully.
- The unchanged normal Inno branch was also compiled successfully into a temporary directory and then removed, confirming that the conditional prototype packaging did not break the existing installer definition.
- Built [editorlm-0.2.16.vsix](../../release/editorlm-0.2.16.vsix), SHA-256 `27A5A2C004178B8288359F83AE0FF5BE850AE7765F259E6C4EF27A36FFC46214`.
- Built [EditorLM-SingleWindow-Setup-0.2.16.exe](../../release/EditorLM-SingleWindow-Setup-0.2.16.exe), SHA-256 `891E586E92699DFAFB3B3EF64E0F561904CBA15FD08A7EF31CD1C8691DAABC6C`.
- The ordinary `npx` packaging wrapper stalled while checking its package source; it was stopped and the already-present local `vsce` cache was used directly. No package was downloaded or installed.
- Remaining gate: run the new executable visibly through a clean profile and record each comparison criterion below. Do not rename it to the normal `EditorLM-Setup` output or approve it for release solely because packaging succeeded.

## Comparison criteria

After resolving the review blockers, run both `installer/Install-EditorLM.ps1` and `installer/Install-EditorLM-SingleWindow.ps1` across the fresh-install, update/repair, runtime-only, and controlled-failure cases listed above and compare:

- Whether any window flash/flicker is visible to the user in either version.
- Whether the welcome file's progress checklist visibly updates without a "file changed, reload?" prompt.
- Whether the post-VSIX activation handoff occurs without user guesswork and opens the EditorLM welcome/account UI plus the Codex sidebar.
- Whether the first-run path reaches EditorLM registration, the Codex sign-in instruction, project-folder selection, both English/Hebrew selectors, and successful project creation.
- Total wall-clock time and whether the perceived wait feels shorter with visible progress.
- Code complexity/maintainability of the two approaches.

No decision has been made yet on which approach ships. The prototype now uses packaged extension support and a separate Inno build mode, but the normal release command still selects `installer/Install-EditorLM.ps1`. Adoption requires the clean-install and update/repair observations above, followed by an explicit decision to make the single-window mode the normal output.

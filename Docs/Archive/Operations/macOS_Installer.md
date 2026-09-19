> **Archived 2026-09-19.** Historical record only; superseded by the Project Book (`Docs/Project_Book/`, Hebrew edition in `Docs/Project_Book_Hebrew/`). Do not implement, plan or cite current behaviour from this document.
> **הועבר לארכיב ב־19.09.2026.** מסמך היסטורי בלבד; ספר הפרויקט (`Docs/Project_Book/`, ובעברית `Docs/Project_Book_Hebrew/`) מחליף אותו. אין לממש, לתכנן או לצטט ממנו התנהגות נוכחית.

# macOS Installer

**Status:** deferred. macOS is not a supported platform of the current Windows-only beta; the
macOS work is [Stage 23 — macOS Feature Parity](../Implementation/23_macOS_Feature_Parity.md),
which waits for a test machine. The macOS beta bundle (`npm run package:macos`, producing
`EditorLM-Setup-<version>-macOS.zip`) still builds from the same single-window design that the
Windows installer adopted in 0.2.18, but it has **never been executed on a Mac**, is neither
signed nor notarized, and predates the capability-package setup (Stage 21): it still installs
Codex unconditionally and does not provision the OCR runtime. No document, installer or UI text
may claim macOS support until Stage 23's gates pass.

## Bundle design as built

1. The native consent dialog requires both usage acknowledgements, and the installer saves them before VS Code starts.
2. The installer resolves or downloads the signed universal VS Code application.
3. On a clean install it opens the one visible `EditorLM` profile window needed to create the profile; on an update it installs first and opens one window afterward.
4. It provisions the isolated Python runtime and pinned extraction libraries, then force-installs the Office Open XML viewer, Print and the matching EditorLM VSIX (and, in the current bundle, Codex — to be replaced by the Stage 21 host selection).
5. It writes a fresh UUID-bearing activation-request file under the macOS temporary directory without dispatching a URL or launching a second window.
6. If VS Code presents Restricted Mode, the English checklist inside VS Code explains that setup cannot continue until the user approves Trust for the window; the installer waits up to ten minutes.
7. EditorLM reads the request in the intended profile window, opens its account UI, and writes the exclusive nonce-bound receipt; the installer validates and removes the exact JSON receipt.
8. Onboarding then follows the same e-mail registration, language and folder steps as Windows.

Safety properties: Microsoft and Python downloads keep their signature checks; the installer never sends project files, sources or credentials; Workspace Trust is not disabled; consent exists before the extension can activate; the receipt is validated with the isolated Python runtime and removed on success, failure or cleanup; temporary directories are removed only when both their resolved parent and `editorlm-*` basename match the current user's temporary directory; a failure updates the progress document, retains `~/Library/Logs/EditorLM/install-<version>.log`, shows the native failure alert and returns a non-zero status.

## Windows-host verification

Bash syntax is checked with Git Bash; automated tests assert progress-window creation, consent ordering, runtime-before-extension ordering, absence of activation URL dispatch, UUID generation, exact receipt validation, timeout behavior and executable permissions (`0755`) in the ZIP; the ZIP is inspected for the version-substituted command file, matching VSIX, consent script, README and pinned runtime requirements. None of this shows that the bundle works on a Mac.

## Work required before a macOS release

Tracked in [Stage 23](../Implementation/23_macOS_Feature_Parity.md) and [Release Readiness](Release_Readiness.md): update the bundle to the capability-package setup (host selection, private Node runtime, OCR runtime provisioning with a redistributable Tesseract 5 build and manifest entry), the Word automation route with its permission prompt and Pandoc fallback, signing and notarization, and a clean-Mac matrix on Apple silicon and, before broader distribution, Intel: fresh install with and without VS Code/Python, existing-profile update, controlled activation failure, checklist refresh, exactly one intended window, consent persistence, EditorLM registration, folder selection, both language selectors, project creation, log/alert behavior and ZIP permissions, with macOS version, architecture, hashes, timings and deviations recorded.

`npm run package:macos` consumes the existing main, RTF and Office VSIX files in `release/`; it does not rebuild them. Build the extension set first (for example with `npm run package:release`), then assemble macOS from that same set so both installers carry identical extension bytes.

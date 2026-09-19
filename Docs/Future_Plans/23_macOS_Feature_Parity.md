# macOS Feature Parity

## Status

**Deferred.** EditorLM is distributed for Windows x64 only. No Mac test machine is available, so macOS work is postponed; the existing macOS bundle and platform code are retained but are not advertised as verified support. The requirements below are the future Mac work scope. The historical identifier "Stage 23" is kept only in the file name; the work is sequenced independently of everything else and resumes when Mac implementation and native evaluation are possible.

The Windows implementations this scope extends are described in the Project Book: OCR runtime isolation and per-page routing in [Chapter 6](../Project_Book/06_MCP_and_Local_Tools.md#ocr-and-visual-review-details), the Word finalization route in [Chapter 6](../Project_Book/06_MCP_and_Local_Tools.md#evidence-packets-and-finalization), the Windows installer in [Chapter 8](../Project_Book/08_Testing_Build_Installation_and_Operations.md#windows-installation) and the macOS package build in [Chapter 8](../Project_Book/08_Testing_Build_Installation_and_Operations.md#macos-bundle). The original stage documents are archived ([OCR](../Archive/Implementation/10_OCR_and_Agent_Reviewed_Text.md), [Word HTML finalization](../Archive/Implementation/18_Word_HTML_Finalization.md), [macOS installer](../Archive/Operations/macOS_Installer.md)).

## Scope

### 1. Native OCR runtime for macOS

OCR is delivered on Windows only. The Windows installer provisions a pinned Tesseract 5 build into an EditorLM-owned runtime directory, never the system `PATH`, and `installer/ocr-runtime-manifest.json` records the exact download URL, engine and language-data SHA-256 values, signer, immutable `tessdata` commit, library versions, and verification method.

macOS needs the equivalent, and the redistribution question is the open one:

- Select a redistributable Tesseract 5 build for macOS with `heb` and `eng` language data, covering both Apple silicon and Intel. Record its licence files and redistribution basis.
- Extend the runtime manifest with the macOS entry: URL, SHA-256 values, signer or provenance, and verification method.
- Provision it into `~/Library/Application Support/EditorLM/runtime/ocr/tesseract-<version>/`, verified by the macOS installer without modifying the user's system Python, `PATH`, or project folder.
- Confirm the private Python runtime's pinned Pillow and pypdfium2 versions resolve on both architectures.
- Provide the optional OCR language capability packages (`ocr.fra` and later ones) for the macOS runtime layout.

The per-page language and structural routing implemented for Windows is engine configuration and is not platform-specific; it needs no macOS-specific work beyond confirming it behaves identically.

### 2. Word-based DOCX finalization on macOS

The Word automation path is delivered on Windows. On macOS the same behaviour is added only after an automated test confirms the installed Microsoft Word version exposes the required AppleScript operations.

- Implement the macOS Word route in the managed finalize tool (`finalize-word.py`), using the same clean semantic HTML the Windows route uses.
- Handle the macOS automation-permission prompt explicitly. If Word is absent, automation access is denied, an interactive dialog appears, or output validation fails, fall back to Pandoc and say so — never claim a DOCX was created through Word.
- Preserve the existing `--open-in word | vscode | none` behaviour, closing only the tool-owned Word window.
- The Pandoc fallback remains the correct path on a Mac without Word; it stops being the *only* path.

### 3. Capability-package setup and private runtimes

The macOS bundle predates capability packages. It must adopt the same model as Windows: host selection (Codex, Claude Code or both) with per-host acknowledgements, the private Node runtime for the MCP server, signed capability releases (`editorlm.core`, `provider.codex`, `provider.claude-code`, `medical.il-disability`, `ocr.*`) installed transactionally, and the automatic local MCP check during setup. The current bundle installs Codex unconditionally and provisions neither the OCR runtime nor the private Node runtime.

### 4. Signing and notarization

The bundle is unsigned and not notarized. Both are required before any distribution beyond the owner; the Apple developer identity, entitlements and notarization procedure are undecided.

## Acceptance

| Check | Required result |
| --- | --- |
| Clean Apple-silicon Mac | Installer provisions and verifies the OCR runtime; a scanned Hebrew source completes OCR, review queue, and canonical publication. |
| Clean Intel Mac | Same, or an explicit decision to support Apple silicon only, recorded here. |
| Word present | A Hebrew and a mixed Hebrew/English document convert through Word, and every page of both is visually inspected against the Windows output. |
| Word absent or automation denied | The Pandoc fallback runs, states that Word import was unavailable, and publishes no partial DOCX. |
| Automation permission | The macOS permission prompt is explained to the user before it appears; a denial is a clean fallback, not a failure. |
| Installer matrix | Fresh install with and without VS Code/Python, existing-profile update, controlled activation failure, checklist refresh, exactly one intended window, consent persistence, EditorLM registration, folder selection, both language selectors, project creation, log/alert behaviour and ZIP permissions, with macOS version, architecture, hashes, timings and deviations recorded. |
| Parity claim | No document, installer, or UI text claims macOS OCR or macOS Word support until the gates above pass. |

## Bundle as built

`npm run package:macos` (`scripts/build-macos-installer.py --version <package version>`) builds `EditorLM-Setup-<version>-macOS.zip` from `installer/macos/` (`Install-EditorLM.command`, `EditorLM-Consent.js`, `README.txt`). It consumes the existing main, RTF and Office VSIX files in `release/`; it does not rebuild them. Build the extension set first (`npm run package:release`), then assemble macOS from that same set so both installers carry identical extension bytes. The bundle follows the single-window design of the Windows installer but has never been executed on a Mac.

Design as built:

1. The native consent dialog requires both usage acknowledgements, and the installer saves them before VS Code starts.
2. The installer resolves or downloads the signed universal VS Code application.
3. On a clean install it opens the one visible `EditorLM` profile window needed to create the profile; on an update it installs first and opens one window afterward.
4. It provisions the isolated Python runtime (official Python 3.12 universal installer when needed; an administrator password may be requested for the signed package) and pinned extraction libraries, then force-installs the Office Open XML viewer, Print and the matching EditorLM VSIX — and, in the current bundle, Codex unconditionally, to be replaced by host selection.
5. It writes a fresh UUID-bearing activation-request file under the macOS temporary directory without dispatching a URL or launching a second window.
6. If VS Code presents Restricted Mode, the English checklist inside VS Code explains that setup cannot continue until the user approves Trust for the window; the installer waits up to ten minutes.
7. EditorLM reads the request in the intended profile window, opens its account UI, and writes the exclusive nonce-bound receipt; the installer validates and removes the exact JSON receipt.
8. Onboarding then follows the same e-mail registration, language and folder steps as Windows.

Safety properties: Microsoft and Python downloads keep their signature checks; the installer never sends project files, sources or credentials; Workspace Trust is not disabled; consent exists before the extension can activate; the receipt is validated with the isolated Python runtime and removed on success, failure or cleanup; temporary directories are removed only when both their resolved parent and `editorlm-*` basename match the current user's temporary directory; a failure updates the progress document, retains `~/Library/Logs/EditorLM/install-<version>.log`, shows the native failure alert and returns a non-zero status.

Windows-host verification of the bundle: Bash syntax is checked with Git Bash; automated tests assert progress-window creation, consent ordering, runtime-before-extension ordering, absence of activation URL dispatch, UUID generation, exact receipt validation, timeout behaviour and executable permissions (`0755`) in the ZIP; the ZIP is inspected for the version-substituted command file, matching VSIX, consent script, README and pinned runtime requirements. None of this shows that the bundle works on a Mac.

## Work required before a macOS release

Update the bundle to the capability-package setup (host selection, private Node runtime, OCR runtime provisioning with a redistributable Tesseract 5 build and manifest entry), add the Word automation route with its permission prompt and Pandoc fallback, sign and notarize, and run the clean-Mac matrix on Apple silicon and, before broader distribution, Intel.

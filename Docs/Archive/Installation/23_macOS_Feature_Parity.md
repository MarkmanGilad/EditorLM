> Archived on 2026-10-08. Historical document; the Project Book describes current behavior. Status wording below records the state when written and does not assert later acceptance.

# macOS Feature Parity

## Status

**Active parity and acceptance work.** macOS installation, signed core/provider packages, Copilot activation repair and signed/notarized installer publication are delivered. Chapter 11 records published versions, owner-reported native installation and receipt limitations. This plan is kept in Installation because parity work is decided and incomplete, not an uncertain future idea. Cloud is the primary edition; desktop parity remains a separate scope.

Remaining: private Mac OCR/language runtime parity, native Word automation with fallback and representative clean-install/agent acceptance on the supported architectures. Signing each new release remains a release gate, not an unimplemented signing feature.

## Scope

### 1. Native OCR runtime for macOS

The Windows and cloud Linux OCR routes are delivered; a matched private macOS OCR runtime remains the parity work here. The Windows installer provisions a pinned Tesseract 5 build into an EditorLM-owned runtime directory, never the system `PATH`, and `installer/ocr-runtime-manifest.json` records the exact download URL, engine and language-data SHA-256 values, signer, immutable `tessdata` commit, library versions, and verification method.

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

The prepared installer uses shared host selection (Codex, Claude Code, GitHub Copilot or a selected combination), per-host acknowledgements, private Node provisioning and the existing automatic local MCP check. The opt-in builder prepares core/provider candidates for Apple silicon and Intel while retaining Windows support. The coherent signed 2.3.1 set was published without overwriting existing releases. Before a Mac release, verify native host installation, registration and the MCP check. Optional medical/OCR capabilities require explicit Mac targets and native validation; Linux medical publication does not establish Mac parity.

### 4. Signing and notarization

Signing and notarization tooling and signed PKG publication are implemented. Run and verify the existing procedure for each release; do not infer current native acceptance from an older signed package.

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

## Implemented preparation

The current bundle, build commands and exact Windows-host test boundary are maintained in [Chapter 8](../../Project_Book/08_Testing_Build_Installation_and_Operations.md#macos-bundle). Production now offers signed core/provider packages for both Mac architectures. Owner-reported Mac installation is recorded in Chapter 11; the full clean-platform and feature matrix is still incomplete.

## Work required for full macOS parity

Complete native acceptance of the published core/provider packages. For feature parity, provision a redistributable Tesseract 5 runtime and its language data, validate optional medical/OCR capabilities, and add the Word automation route with its permission prompt and Pandoc fallback. Sign/notarize the installer and run the clean-Mac matrix on Apple silicon and, before broader distribution, Intel.

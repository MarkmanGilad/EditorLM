# macOS Feature Parity

## Status

**Remaining work after local preparation.** The owner requested macOS implementation on 22 September 2026. Core/provider package candidates, current installer consent and platform-filtered setup are described in [Chapter 8](../Project_Book/08_Testing_Build_Installation_and_Operations.md#macos-bundle). The signed 2.3.1 capability set is published; verified installer distribution remains Windows x64 only until native Mac acceptance. No Mac test machine has yet been confirmed. The requirements below are the remaining parity and release gates; the historical identifier "Stage 23" is retained only in the file name.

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

The prepared installer uses shared host selection (Codex, Claude Code or both), per-host acknowledgements, private Node provisioning and the existing automatic local MCP check. The opt-in builder prepares core/provider candidates for Apple silicon and Intel while retaining Windows support. The coherent signed 2.3.1 set was published without overwriting existing releases. Before a Mac release, verify native host installation, registration and the MCP check. Medical and OCR packages still declare Windows only and require their own Mac validation before expanding their targets.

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

## Implemented preparation

The current bundle, build commands and exact Windows-host test boundary are maintained in [Chapter 8](../Project_Book/08_Testing_Build_Installation_and_Operations.md#macos-bundle). Production now offers signed core/provider packages for both Mac architectures. Native execution is still unverified.

## Work required before a macOS release

Complete native acceptance of the published core/provider packages. For feature parity, provision a redistributable Tesseract 5 runtime and its language data, validate optional medical/OCR capabilities, and add the Word automation route with its permission prompt and Pandoc fallback. Sign/notarize the installer and run the clean-Mac matrix on Apple silicon and, before broader distribution, Intel.

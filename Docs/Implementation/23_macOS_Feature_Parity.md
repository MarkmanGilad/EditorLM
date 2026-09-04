# Stage 23 — macOS Feature Parity

## Status

**Deferred; not blocking the current Windows release.** On 2026-09-04 the user superseded the earlier parity-before-release decision: no Mac test machine is available, so macOS work is postponed. Existing code is retained, not advertised as verified support. The requirements below remain the future Mac work scope.

Stage numbers are identifiers, not order. This stage is sequenced independently of Stages 21 and 22 and resumes when Mac implementation and native evaluation are possible.

## Scope

### 1. Native OCR runtime for macOS

Stage 10 delivered OCR on Windows only. The Windows installer provisions a pinned Tesseract 5 build into an EditorLM-owned runtime directory, never the system `PATH`, and `installer/ocr-runtime-manifest.json` records the exact download URL, engine and language-data SHA-256 values, signer, immutable `tessdata` commit, library versions, and verification method.

macOS needs the equivalent, and the redistribution question is the open one:

- Select a redistributable Tesseract 5 build for macOS with `heb` and `eng` language data, covering both Apple silicon and Intel. Record its licence files and redistribution basis.
- Extend the runtime manifest with the macOS entry: URL, SHA-256 values, signer or provenance, and verification method.
- Provision it into `~/Library/Application Support/EditorLM/runtime/ocr/tesseract-<version>/`, verified by the macOS installer without modifying the user's system Python, `PATH`, or project folder.
- Confirm the private Python runtime's pinned Pillow and pypdfium2 versions resolve on both architectures.

The per-page language and structural routing that Stage 10 implemented is engine configuration and is not platform-specific; it needs no macOS-specific work beyond confirming it behaves identically.

### 2. Word-based DOCX finalization on macOS

Stage 18 delivered the Word automation path on Windows. On macOS the same behaviour is added only after an automated test confirms the installed Microsoft Word version exposes the required AppleScript operations.

- Implement the macOS Word route in the managed finalize tool, using the same clean semantic HTML the Windows route uses.
- Handle the macOS automation-permission prompt explicitly. If Word is absent, automation access is denied, an interactive dialog appears, or output validation fails, fall back to Pandoc and say so — never claim a DOCX was created through Word.
- Preserve the existing `--open-in word | vscode | none` behaviour, closing only the tool-owned Word window.
- The Pandoc fallback remains the correct path on a Mac without Word; it stops being the *only* path.

## Acceptance

| Check | Required result |
| --- | --- |
| Clean Apple-silicon Mac | Installer provisions and verifies the OCR runtime; a scanned Hebrew source completes OCR, review queue, and canonical publication. |
| Clean Intel Mac | Same, or an explicit decision to support Apple silicon only, recorded here. |
| Word present | A Hebrew and a mixed Hebrew/English document convert through Word, and every page of both is visually inspected against the Windows output. |
| Word absent or automation denied | The Pandoc fallback runs, states that Word import was unavailable, and publishes no partial DOCX. |
| Automation permission | The macOS permission prompt is explained to the user before it appears; a denial is a clean fallback, not a failure. |
| Parity claim | No document, installer, or UI text claims macOS OCR or macOS Word support until both gates above pass. |

## Related

- [Stage 10 — OCR and Agent-Reviewed Text](10_OCR_and_Agent_Reviewed_Text.md) — the Windows implementation and the runtime-isolation rules this stage extends.
- [Stage 18 — Word HTML Finalization](18_Word_HTML_Finalization.md) — the Windows Word route and the fallback contract.
- [macOS Installer](../Operations/macOS_Installer.md) — the bundle that must provision the OCR runtime.
- [Release Readiness](../Operations/Release_Readiness.md) — where both gates are tracked.

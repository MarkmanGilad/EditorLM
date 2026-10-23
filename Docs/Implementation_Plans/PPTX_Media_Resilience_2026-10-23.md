# PPTX media resilience — legacy fix and new-Azure handoff

Owner request: fix presentation viewing in the legacy environment, retain a portable fix for the new environment, and include the visual source-processing tool. Work is isolated on `codex/pptx-media-resilience`, based on legacy `main` at `0237bbdd`. The primary new-Azure checkout and its open changes were not edited.

## Result and boundaries

- Office Viewer candidate **0.86.6** retains media playback. Missing internal media and external relationships produce a local `Media unavailable` label over the existing poster; subsequent media and slides continue. Decode/unsupported playback errors stay local. Browser permission/aborted playback can be retried. Unexpected archive, parser and resource failures keep their original fatal path and cause.
- Relationship classification uses `TargetMode`, package membership and the pinned parser's path normalization. Internal video referenced by `r:link` remains playable. No external media target is fetched. Diagnostics include slide number, available shape IDs, relationship ID, authored target, parsed media path, reference kind, failure kind and original/serializable cause.
- The error status layer no longer captures pointer input. Media failures do not activate document status errors.
- Static processing prepares a disposable passive PPTX input. Media activation and external hyperlinks are removed, while poster images and visible hyperlink text remain. Internal OLE objects are replaced only with an unambiguous existing local cached picture and preserved frame geometry; their binary payloads are removed. Missing previews, unknown external resources, macros, ActiveX and ambiguous remaining references still fail. The original file is never rewritten.
- OOXML compatibility namespaces are preserved with the already-required `lxml` dependency. The sanitized package is rechecked without exemptions before LibreOffice starts.
- Static rendering reports excluded media and cached-object coverage, including on cached tool responses. The disposable derivative identity is version 3. Extraction retains text and source locations even for missing internal video, and records unresolved media coverage. No source is automatically marked reviewed or complete.

The upstream renderer remains pinned at **0.86.1**. `vendor/office-viewer-build/pptx-media-patch.mjs` applies a small checked build-time adapter; node_modules and installed extensions are not patched. The build fails on changed patch anchors or if the adapter is not applied. This is an independently versioned cloud capability VSIX, not a desktop installer release.

## Verification on 2026-10-23

- TypeScript check and 33 viewer tests passed, covering fetch isolation, later playable media, decode/load/play failures, disposal, fatal resource/parser/archive errors and build drift.
- Six new Python media/preview tests, seven existing PPTX extraction tests, 37 real source-rendering tests, 11 Writer and five Calc preparation tests passed. The initial renderer-suite attempt used a Python without PDFium; it was rerun successfully with the existing bundled runtime. No packages were installed.
- Packaged VSIX identity, asset/license checks and DOCX navigation acceptance passed. Synthetic 48-slide browser tests covered a real playable internal video after missing/external videos and an invalid video decoder input. Zoom, wheel scrolling and reaching slide 48 passed with no external requests or unhandled errors.
- Original supplied `Intro+FourierI_slides.pptx` SHA-256: `a99626e6976d4b21fbe69e5ba7d45003d509d82b64c0067b6ddf9932b3354ff7`. The packaged viewer played its internal MP4 on slide 5, reported three local external-video failures on slides 6–7, and reached slide 48 with zoom/wheel working and zero external requests/unhandled errors.
- The original also passed extraction and actual LibreOffice 26.8.0.3 conversion to 48 PDF pages. Original bytes remained unchanged. Coverage records eight media relationships (some share one media object), one disabled hyperlink and 40 cached-object occurrences. Screenshots were inspected for the unavailable-video label, equation previews and slide 48.
- **Visual-fidelity limit:** this is static inspection, not animation or full Office equivalence. Slide 18 contains overlapping equation previews; the browser renderer also omits some OLE equations. Do not infer complete formula coverage from a successful render or page count. Existing source candidates remain pending for agent review, and uncertain/occluded content requires a focused review or an alternative representation. The media fix does not claim to repair the renderer's general OLE/animation fidelity.

Private local evidence is under ignored `output/playwright/pptx-media/` (synthetic/original browser receipts, screenshots and `original-static/receipt.json`) and `output/playwright/office-navigation/`. The uploaded source and generated source-derived outputs are not committed.

## Delivery and future transfer

**Not installed or deployed.** The legacy Azure login was revoked and requires interactive reauthentication. A local copy supplied by the owner allowed original-file acceptance without accessing or changing the live workspace. No VM was started, service restarted, project upgraded, cloud deployment triggered or `main` pushed.

1. After restoring legacy access, compare the installed viewer and the three affected Python product-tool files against this candidate, retain rollback copies, and install through the established legacy cloud-component path. Update managed project tools through the product update path, not ad-hoc source-project edits. Verify the existing Intro to CV project against the unchanged original with playback enabled and visual tool calls for slides 6, 7 and 48. Record installed hashes and runtime/platform checks separately; local Windows acceptance is not Linux acceptance.
2. Verify existing workspaces and the bootstrap payload separately. Avoid duplicate service deployment; this fix does not require account/billing changes or retirement of desktop artifacts.
3. Later cherry-pick the focused fix onto `codex/azure-integrated-rollout`, preserving the new branch's additional renderer-environment checks and deployment logic. Resolve overlapping Python changes deliberately; do not merge legacy main wholesale. Build and rerun tests in that branch, then use its separately approved signed component rollout. This record does not authorize new-Azure activation or data migration.

Useful commands: `node scripts/build-office-viewer.cjs`; `node scripts/test-pptx-media-browser.cjs <candidate.vsix> <original.pptx>`; Python unittest discovery for `pptx_media_test.py`, `pptx_source_test.py`, `rendered_source_page_test.py`, `document_renderer_test.py`, and `xlsx_renderer_test.py`. Use the existing Python runtime with python-pptx, lxml, Pillow, pypdf and PDFium.

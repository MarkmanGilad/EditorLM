# Stage 10 — OCR and Agent-Reviewed Text

**Status:** Planned; Tesseract design approved, not implemented.

## Goal

Make scanned PDFs and text-heavy images usable as source-grounded evidence without changing the originals. EditorLM performs deterministic local OCR and records page locations and confidence signals. Codex then checks every empty, low-confidence, or structurally suspicious area against the rendered original, corrects only the derived readable text, and records unresolved uncertainty before normal summarization and embedding continue.

## User flow

OCR is part of an approved Source Processing scope, not a separate workflow stage shown to the user and not a new panel button.

1. The normal extractor first attempts selectable-text extraction.
2. It detects pages or images that require OCR and processes only that material locally.
3. EditorLM creates raw OCR text, page/location data, confidence metadata, and a review queue.
4. Codex reviews every queued area against the original page image. It may correct the derived text, but never the source file.
5. Unreadable text remains explicitly marked as uncertain or missing; Codex must not guess.
6. After review, the normal Level A–C summaries, corpus map, and automatic embedding use the reviewed readable text.

The existing approval for that source-processing scope covers local OCR and the necessary Codex review. Do not add per-page approval prompts. If a future design sends images to a service other than the user's existing Codex session, it requires a separate product and privacy decision.

## Product boundary

- Files under `sources/` are immutable.
- OCR, rendered pages, corrections, and review records are derived local artifacts under `.editorlm/processed/<source-id>/`.
- The first implementation is local and does not call a cloud OCR provider.
- EditorLM owns deterministic rendering, OCR execution, confidence/location capture, and the review queue.
- Codex owns judgment: checking uncertain regions, making readable corrections, preserving uncertainty, and creating the normal summaries.
- OCR output is evidence-navigation material, not automatically verified ground truth.
- Handwriting, damaged scans, complex tables, mathematical notation, and unusual scripts may remain unresolved and must be reported honestly.
- OCR must not become a second document editor, general image-analysis engine, or replacement for the existing non-text visual-description rule.

## Stage 10A — Tesseract capability and packaging spike

Before final implementation, verify a pinned Tesseract 5 pipeline with a narrowly selected local PDF page renderer. The spike must confirm:

- English and Hebrew printed-text recognition;
- word or line confidence values;
- page coordinates or bounding boxes;
- orientation handling;
- deterministic command-line or library invocation;
- redistribution terms compatible with EditorLM;
- installable binaries and language data that can be pinned, verified, and stored in the existing EditorLM-owned private runtime.

Tesseract 5 with official `heb+eng` language data is the selected OCR engine. Existing usable PDF text remains authoritative; only scanned or defective pages are rendered and sent to OCR. Tesseract TSV output supplies word confidence and bounding-box signals for the Codex review queue. Codex checks the output against rendered originals and corrects only derived text; it is not the OCR engine.

Implementation approval still depends on verified native dependencies, package size, licensing and redistribution, Windows behavior, representative English/Hebrew quality, and practical processing time. The spike also selects and pins the smallest suitable local PDF renderer. The initial implementation remains entirely local and uses no second OCR engine.

### macOS prerequisite

The macOS OCR packaging work must not build on the current unverified installer foundation. Before bundling or validating Tesseract on macOS, complete a genuine clean-Mac end-to-end test of the existing EditorLM installer and its simpler private-Python runtime provisioning. Windows-host static inspection is not sufficient. After that prerequisite passes, verify the pinned Tesseract binary and language data on the supported Apple-silicon and Intel targets before approving macOS OCR packaging.

Selection evidence:

- [Tesseract language support](https://tesseract-ocr.github.io/tessdoc/Data-Files-in-different-versions.html) lists Hebrew as `heb`.
- [Tesseract output documentation](https://github.com/tesseract-ocr/tesseract/blob/main/doc/tesseract.1.asc) defines TSV rows with recognized text, confidence, and bounding boxes.

## Processing design

### Detection and rendering

- For PDFs, attempt the existing page-level selectable-text extraction first.
- OCR a page when it has no text or when a conservative rule identifies text that is too sparse or malformed to be usable.
- Preserve good selectable text on mixed PDFs; do not OCR every page merely because one page is scanned.
- Render only OCR-required pages at a tested resolution, initially around 300 DPI, with exact original page numbers.
- Apply lossless orientation correction as derived processing only; never rotate or rewrite the source.
- Text-heavy PNG, JPEG, TIFF, and supported image sources enter the same OCR path after Source Processing approval.

### Local artifacts

Use versioned, rebuildable artifacts such as:

```text
.editorlm/processed/<source-id>/
  ocr/
    pages/page-0001.png
    raw/page-0001.txt
    raw/page-0001.tsv
    review-queue.json
    corrections.jsonl
  parsed-text.txt
  location-map.json
  OCR_REVIEW.md
```

`raw/` preserves the engine result. `review-queue.json` identifies empty, low-confidence, or anomalous regions with page coordinates and reasons. `corrections.jsonl` records the raw text, corrected text, page/region, and whether uncertainty remains. `parsed-text.txt` is the canonical reviewed readable text used downstream. `location-map.json` maps every retained block back to the original page and, when available, its bounding box. Rendered page images are local, derived, gitignored, and rebuildable.

### Agent review

Codex must inspect:

- every page where OCR returns no usable text;
- every region below the approved confidence threshold;
- missing page numbers, unexpectedly short pages, severe character noise, broken reading order, or abrupt language/script changes;
- a small deterministic sample of apparently successful pages, so a systematically overconfident OCR failure can be detected.

Codex compares queued regions with the original rendered page, corrects only what is visibly supported, and records unresolved spans. It may improve line breaks and reading order for readability while preserving content and page provenance. It must not silently reconstruct words from context, use a summary as a substitute for unreadable text, or mark a source complete while required review items remain unresolved without disclosure.

## Skill and tool changes

- Extend the managed Source Processing skill so scanned PDFs and text-heavy images enter OCR instead of stopping.
- Update `.editorlm/tools/extract-source.py` or add one narrowly documented OCR tool in `.editorlm/tools/`; do not require Codex to assemble ad hoc shell commands.
- Keep one source-processing approval. The skill briefly reports only a blocking OCR failure or material unreadable sections.
- Update source registry records with OCR engine/version, language set, source fingerprint, OCR page count, review status, and canonical reviewed-text path.
- Permit `editorlm_source_processed` and embedding only after required OCR review is complete or unresolved limitations are explicitly recorded.
- Preserve the existing vision path for charts, diagrams, photographs, layout, and other non-text content.

## Failure and update behavior

- A failed page remains retryable without rerunning successful unchanged pages.
- Changing the source invalidates its OCR and reviewed artifacts through the existing source fingerprint/version rules.
- Changing only the Project Subject does not rerun OCR.
- Changing OCR engine, language data, rendering settings, or artifact schema invalidates only affected derived OCR artifacts.
- Cancellation or interruption leaves completed page artifacts intact and resumes from the first incomplete page.
- If the engine is unavailable, the source remains registered and reports one concise blocking message; it is not silently omitted from corpus coverage.

## Required tests

- English and Hebrew scanned PDFs with exact page mapping.
- Mixed selectable-text and scanned pages; only required pages receive OCR.
- Text-heavy PNG/JPEG and a multi-page image format if supported by the selected engine.
- Rotated pages, multi-column text, footnotes, tables, poor contrast, noise, and partial cropping.
- Empty OCR output and deliberately corrupted text create review items rather than invented content.
- Low-confidence regions route to Codex review and retain page/bounding-box provenance after correction.
- A deterministic sample of high-confidence pages is queued and can reveal an overconfident failure fixture.
- Original source hashes remain unchanged after OCR, review, retry, update, and failure.
- Interrupted processing resumes without repeating completed pages.
- Reviewed text feeds normal summaries and embeddings; unreviewed required items block completion.
- Windows and macOS installers provision and verify the pinned engine and English/Hebrew language data without modifying the user's system Python or project folder.
- A representative real corpus confirms acceptable English/Hebrew accuracy and practical processing time before release approval.

## Acceptance criteria

- A user can add a scanned PDF or text-heavy image and process it through the normal source workflow without installing tools manually.
- OCR runs locally, originals remain unchanged, and all readable text retains original page provenance.
- Codex checks every flagged failure or uncertain area against the original and never guesses unreadable content.
- Raw OCR, reviewed text, corrections, and unresolved limitations remain distinguishable.
- Mixed PDFs preserve existing selectable text and OCR only necessary pages.
- No source is summarized, embedded, or marked complete from unreviewed OCR when required review items remain.
- The workflow adds no repeated approvals or new panel controls.
- Packaging, privacy, multilingual quality, resume, and source-preservation tests pass on every supported operating system.

## Remaining decisions

1. Set confidence, anomaly, and high-confidence sampling thresholds from representative English/Hebrew evaluation rather than intuition.
2. Decide whether all rendered OCR pages are retained locally or only pages needed for review and reproducibility.
3. Define the beta accuracy and processing-time targets before implementation approval.

## Review comment: checked against code — mostly grounded, one packaging gap understated

Checked this plan's factual premises against the current implementation; the doc is well-integrated with real code, unlike some earlier stage docs.

**Confirmed accurate:**

- `src/shared/sourceFormats.ts` already registers `.png/.jpg/.jpeg/.gif/.webp/.bmp/.tif/.tiff` as supported source formats mapped to `"image"`, and `Docs/Implementation/05_Basic_Source_Processing.md` already documents the existing vision rule stopping on long/dense-text images "pending the planned Stage 10 OCR workflow" — this doc's premise that images are already registered and only need an OCR extension is real, not aspirational.
- `sourceExtractor.ts:298` already raises `"No selectable text was extracted from this PDF. It may require the later OCR or image-vision workflow."` when a PDF has no selectable text — confirming the "selectable-text extraction first" step (line 13) is the actual current behavior, and today a scanned PDF simply fails with this forward-pointing error, consistent with "Planned; not implemented."
- The claim that OCR artifacts under `.editorlm/processed/<source-id>/ocr/` are "local, derived, gitignored" needs no new work: `ensureEditorLmGitIgnore()` in `projectInitializer.ts` already writes a blanket `.editorlm/` entry, which already covers this path.
- The macOS prerequisite (line 49) is not a hypothetical gate — `Docs/Implementation/12_Evaluation_Privacy_and_Packaging.md` still states the macOS package "is not signed or notarized and cannot receive a real end-to-end macOS execution test on the Windows build host" and requires a clean-Mac test first. This doc correctly refuses to let Stage 10A's macOS packaging get ahead of that unresolved prerequisite.

**Gap worth flagging:** Stage 10A's bullet "installable binaries and language data that can be pinned, verified, and stored in the existing EditorLM-owned private runtime" undersells the work involved. The only provisioning mechanism that exists today (`installer/Install-EditorLM.ps1`, `.editorlm/tools/README.md`) downloads the official Python installer and `pip install`s pinned packages into `%LOCALAPPDATA%\EditorLM\runtime\python-3.12.10\`. Tesseract is not a Python package — it is a separate native executable plus language-data files, and no PyPI wheel bundles a working self-contained engine. Nothing in the current installer downloads, checksum/signature-verifies, or invokes a third-party native binary; there is no existing precedent for that in this codebase at all. So Stage 10A is not "reusing" the existing private-runtime mechanism for the binary itself — it needs to design a new binary-fetch-and-verify step from scratch, on both Windows and the still-unverified macOS foundation this doc already (correctly) gates on. Worth stating that explicitly as part of the spike's scope rather than folding it into the existing runtime bullet.

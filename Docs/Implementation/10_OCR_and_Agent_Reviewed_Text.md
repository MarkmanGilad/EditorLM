# Stage 10 — OCR and Agent-Reviewed Text

**Status:** Core implementation is packaged in the Windows `0.2.0` beta. The local pipeline, managed guidance, pinned Windows runtime, automated tests, and a real English/Hebrew Windows trial are implemented. Representative quality/performance evaluation remains before Stage 10 approval. Native macOS OCR packaging and clean-Mac validation are explicitly deferred to Stage 12 and do not block continuing current Windows development.

## Implemented summary

- Added managed `.editorlm/tools/ocr-source.py` for PDF, PNG, JPEG, BMP, TIFF, and WebP. It preserves usable selectable PDF text and renders only scanned or defective pages with pinned `pypdfium2` at 300 DPI.
- Added local Tesseract 5.5.3 `eng+heb` recognition, OSD orientation attempts, TSV confidence/bounding boxes, source/runtime fingerprints, resumable page manifests, deterministic review sampling, and separate raw/reviewed artifacts.
- Canonical `parsed-text.txt`, `location-map.json`, and a completed registry record appear only after every queued item is confirmed, corrected, or explicitly unresolved. Originals are never changed.
- The Windows installers verify and provision a pinned Universität Mannheim runtime below `%LOCALAPPDATA%\EditorLM\runtime\ocr\`; the private Python runtime pins Pillow 12.3.0 and pypdfium2 5.13.0.
- Automated tests cover review gating, correction, provenance, source preservation, and resume. A real Windows trial verified exact English/Hebrew recognition for an image and scanned PDF, mixed-PDF selective OCR, review completion, and unchanged source hashes.

The beta retains every rendered OCR page locally for review, reproducibility, and resume. These artifacts are rebuildable and gitignored.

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
- a redistributable binary source for every supported operating-system/architecture target;
- pinned binaries and `eng`/`heb` language data with checksums or vendor-signature verification, license notices, and reproducible provenance;
- installation under a separate EditorLM-owned native OCR runtime, not inside the private Python environment and not on the user's system `PATH`.

Tesseract 5 with official `heb+eng` language data is the selected OCR engine. Existing usable PDF text remains authoritative; only scanned or defective pages are rendered and sent to OCR. Tesseract TSV output supplies word confidence and bounding-box signals for the Codex review queue. Codex checks the output against rendered originals and corrects only derived text; it is not the OCR engine.

The Windows installer now provisions this separate runtime by pinned download and never uses system `PATH`; the vendor package includes license files. `installer/ocr-runtime-manifest.json` records the exact download URL, engine and language-data SHA-256 values, signer, immutable `tessdata_fast` commit, library versions, and verification method. macOS still needs an approved redistributable Intel/Apple-silicon artifact and genuine clean-Mac validation without Homebrew, MacPorts, or a user-selected executable; Stage 12 owns that deferred work.

Use an isolated layout such as `%LOCALAPPDATA%\EditorLM\runtime\ocr\tesseract-<version>\` on Windows and `~/Library/Application Support/EditorLM/runtime/ocr/tesseract-<version>/` on macOS. Implementation approval still depends on verified native dependencies, package size, licensing and redistribution, Windows behavior, representative English/Hebrew quality, and practical processing time. The spike also selects and pins the smallest suitable local PDF renderer and decides whether it belongs in the same native runtime. The initial implementation remains entirely local and uses no second OCR engine.

### Deferred macOS release gate

Stage 12 will complete a genuine clean-Mac end-to-end test of the existing installer and private-Python runtime before bundling or validating native OCR. Windows-host static inspection is not sufficient. Stage 12 must then verify the pinned Tesseract binary and language data on the supported Apple-silicon and Intel targets before approving macOS OCR distribution. This is not a prerequisite for completing the Windows implementation or continuing to later development stages.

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

`raw/` preserves the engine text and word-level TSV confidence/bounding boxes. `review-queue.json` contains one item per affected or sampled page, its reasons and rendered-page path, plus nested low-confidence word regions where available. `corrections.jsonl` records the page item, decision, corrected page text when needed, and unresolved uncertainty; it references rather than duplicates the preserved raw text. `parsed-text.txt` is the canonical reviewed readable text used downstream. `location-map.json` maps retained page text to the original page and references its OCR TSV; word-level bounding boxes remain in that TSV and the applicable review item. Rendered page images are local, derived, gitignored, and rebuildable.

### Agent review

Codex must inspect:

- every page where OCR returns no usable text;
- every region below the approved confidence threshold;
- missing page numbers, unexpectedly short pages, severe character noise, broken reading order, or abrupt language/script changes;
- a small deterministic sample of apparently successful pages, so a systematically overconfident OCR failure can be detected.

Codex compares each queued page and its flagged word regions with the rendered original, corrects only what is visibly supported, and records unresolved spans. It may improve line breaks and reading order for readability while preserving content and page provenance. It must not silently reconstruct words from context, use a summary as a substitute for unreadable text, or mark a source complete while required review items remain unresolved without disclosure.

## Implemented skill and tool changes

- The managed Source Processing skill routes scanned PDFs and text-heavy images into the documented `ocr-source.py` tool instead of ad hoc commands.
- One source-processing approval covers local OCR and review; only blocking failures or material unreadable sections need a concise report.
- Registry records include engine/runtime identity, language set, source fingerprint, OCR page count, review status, and canonical reviewed-text path.
- Source completion and embedding remain unavailable until required OCR review is complete or unresolved limitations are explicitly recorded.
- The existing vision path remains available for charts, diagrams, photographs, layout, and other non-text content.
- `EDITORLM_TESSERACT_COMMAND_JSON` and `EDITORLM_TESSDATA_DIR` work only when `EDITORLM_OCR_TEST_MODE=1`; they exist solely for automated fixtures. Installers and normal project guidance never set or expose this test mode.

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
- The Windows installer provisions and verifies the pinned engine and English/Hebrew language data without modifying the user's system Python or project folder. Stage 12 applies the equivalent requirement to macOS before macOS OCR distribution.
- A representative real corpus confirms acceptable English/Hebrew accuracy and practical processing time before release approval.

## Acceptance criteria

- A user can add a scanned PDF or text-heavy image and process it through the normal source workflow without installing tools manually.
- OCR runs locally, originals remain unchanged, and all readable text retains original page provenance.
- Codex checks every flagged failure or uncertain area against the original and never guesses unreadable content.
- Raw OCR, reviewed text, corrections, and unresolved limitations remain distinguishable.
- Mixed PDFs preserve existing selectable text and OCR only necessary pages.
- No source is summarized, embedded, or marked complete from unreviewed OCR when required review items remain.
- The workflow adds no repeated approvals or new panel controls.
- Packaging, privacy, multilingual quality, resume, and source-preservation tests pass for the current Windows beta. Stage 12 repeats the platform gates before macOS OCR distribution.

## Remaining decisions

1. Set confidence, anomaly, and high-confidence sampling thresholds from representative English/Hebrew evaluation rather than intuition.
2. Define the beta accuracy and processing-time targets before implementation approval.

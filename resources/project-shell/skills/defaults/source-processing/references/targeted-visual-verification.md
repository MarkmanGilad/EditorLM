# Targeted Visual Verification

This is two separate phases: first transcribe every queued page in full, then verify a targeted subset. Do not skip to verification — an untranscribed page cannot be summarized, embedded, or cited.

## Phase 1 — transcribe every queued page (mandatory, no page skipped)

For a known Hebrew or structurally mixed scan, use agent-vision preparation. For a source with unknown or mixed page types, first run ordinary OCR preparation once to create the non-selectable page images. Do not use OCR confidence alone: inspect each rendered non-selectable page at low detail to identify Hebrew, mixed-language, complex-layout, or uncertain pages, then rerun with `--agent-vision-pages` for exactly those pages; unchanged OCR pages are reused. Use `--agent-vision` only when every non-selectable page needs vision.

**Transcribe queued vision pages from their images with the current vision-capable agent** — every page in the queue, not a sample; use Sol at medium reasoning when the user has that model selected. Preserve page boundaries, reading order, language changes, visible uncertainty, and typed `sourcePath`/`pageNumber` provenance. Complete the initial queue to create provisional readable text, but do not add the processed-source marker or embed yet.

Summarize that text and record the exact pages and spans supporting every material summary statement.

## Phase 2 — targeted verification (a sample, not a full re-check)

Once Phase 1's provisional text exists, visually verify only:

- Every supporting span.
- Quotations, names, dates, amounts, measurements, numbered provisions, citations, and bibliography used downstream.
- Every uncertain or structurally suspicious item.
- A deterministic 10% sample of remaining pages, with at least two pages per substantial physical section. Select the sample by sorting remaining page numbers by SHA-256 of `sourceFingerprint:pageNumber` and taking the lowest required count.

For each item, compare the original image, transcript span, and derived statement.

Create `.editorlm/processed/<source-id>/TARGETED_VERIFICATION.md` with one concise row per item: page/span, reason, derived statement or exact field, and confirmed/corrected/unresolved decision. Put `editorlm_targeted_visual_verification: complete` in its frontmatter only when the queue is complete. For a corrected scanned page, replace that page's complete `reviewedText` entry in `ocr/corrections.jsonl` and rerun `ocr-source.py --complete-review`; never edit `parsed-text.txt` directly. Apply any required correction to the summary too.

A substantive hidden error in the sample expands review to its full physical section. The same pattern in two sections, or systematic page/column-order failure, expands review to every affected page. Punctuation, spacing, and harmless line breaks do not escalate unless an exact quotation is required. Only after material items and sampling are complete may the source receive its completion marker and embedding. Report only material unresolved limitations.


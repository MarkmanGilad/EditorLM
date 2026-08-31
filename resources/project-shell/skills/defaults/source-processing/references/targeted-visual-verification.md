# Targeted Visual Verification

Use this reference when OCR queues a page of a scanned or image source for review. It produces the canonical readable text; then return to the main skill to create summaries and records.

## Phase 1 — OCR every page

Run `ocr-source.py` on the whole source. It queues a page for review when its text is empty, unexpectedly short, noisy, or low-confidence. OCR text for an unqueued page is final.

## Phase 2 — Transcribe queued pages

Rerun the tool with `--agent-vision-pages` set to the queued pages. Transcribe each page from its image, preserving reading order, language changes, and `sourcePath`/`pageNumber` provenance.

For each queued page, add one line to `ocr/corrections.jsonl`: `corrected` with the complete transcription, or `unresolved` with a short note. Never guess. Run `ocr-source.py --complete-review` to publish canonical text; never edit `parsed-text.txt` directly.

## Phase 3 — Record unresolved pages

For each unresolved page, take one more targeted vision look. If it resolves, update its `ocr/corrections.jsonl` line to `corrected` and rerun `ocr-source.py --complete-review`. If it does not, leave it unresolved and record it in `work/UNREADABLE_PAGES.md` as the main skill requires.

Return to the main skill's step 2, "Create summaries and navigation."

# Visual Sources

Use this route for an image, a scanned PDF, or a PDF with material scanned pages. It completes the whole source-processing workflow; do not return to another route.

## 1. Create page text

Call `editorlm_start_source_ocr` in default OCR mode. It routes only empty/noisy pages or pages with more than 20% low-confidence content tokens to review. It starts a local managed OCR job and returns immediately. Poll `editorlm_get_source_processing_status` until that source is `awaiting_review`; do not start it again while it is `processing`. Then read its `editorlm_get_source_review_queue` result.

Do not use `editorlm_project_status.processedSources` to decide whether OCR artifacts exist: that field counts only sources that have already completed canonical text, summaries, and corpus mapping. A source in `awaiting_review` has valid OCR artifacts and must continue to its review queue.

When status is `awaiting_review`: get the queue, review every item, submit every result, then complete the review. Do not restart OCR.

When status is `canonically_complete`: do not call `editorlm_extract_source` or `editorlm_start_source_ocr`. Continue with summaries, corpus mapping, and automatic embedding.

## 2. Review queued pages

- Review every queued page against its rendered original with `editorlm_get_rendered_source_page`. It returns the page image directly to the conversation and does not open a PDF for the user.
- Work in batches of at most ten pages.
- Source Processing approval covers all required visual review.
- Continue through all batches without another approval.
- Use `confirmed` when OCR text is complete.
- Use `corrected` with complete page text when it changes.
- Use `unresolved` only when vision cannot resolve the page.
- Record unresolved pages and continue processing.
- Do not sample or ask the user to continue.

## 3. Publish canonical text

- Submit each result with `editorlm_submit_source_page_review`.
- Call `editorlm_complete_source_review` only after every queued item has been submitted.
- Do not edit OCR artifacts or canonical text directly.
- Do not review a completed page again.

## 4. Create the summaries

- Create `GENERAL_SUMMARY.md` and `task_summaries/PROJECT_SUBJECT.md` from canonical text.
- Check the logic of material passages while summarizing.
- If a material passage is illogical, contradictory, or requires guessing, visually review its complete page.
- Do not ask for approval before this review.
- For an unreviewed page, call `editorlm_start_source_ocr` with the page-selection Agent Vision mode, submit the complete result, and call `editorlm_complete_source_review`.
- Rebuild affected summaries after a later correction.
- State unresolved page limitations in both summaries.

## 5. Update the corpus

- Update `CORPUS_MAP.md` after text, review, and summaries are complete.
- If unresolved pages remain, omit completion markers and use Resolve Unclear Sources.
- Otherwise immediately activate `editorlm-embedding` and embed the completed exact source paths. Do not report processing as finished or offer embedding as a choice before that call completes.

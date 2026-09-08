# Visual Sources

Use this route for an image, a scanned PDF, or a PDF with material scanned pages. It completes the whole source-processing workflow; do not return to another route.

## 1. Create page text

Call `editorlm_start_source_ocr` in default OCR mode. It routes only empty/noisy pages or pages with more than 20% low-confidence content tokens to review. It starts a local managed OCR job and returns immediately. Poll `editorlm_get_source_processing_status` until that source is `awaiting_review`; do not start it again while it is `processing`. Then read its `editorlm_get_source_review_queue` result.

Do not use `editorlm_project_status.processedSources` to decide whether OCR artifacts exist: that field counts only sources that have already completed canonical text and the combined summary at their current versions; map presence is not completion. A source in `awaiting_review` has valid OCR artifacts and must continue to its review queue.

When status is `awaiting_review`: get the queue, review every item, submit every result, then complete the review. Do not restart OCR.

When status is `canonically_complete`: do not call `editorlm_extract_source` or `editorlm_start_source_ocr`. Continue with summaries, corpus mapping, and automatic embedding.

## 2. Review queued pages

- Review every queued page with `editorlm_get_rendered_source_page`, `mode: "review"`. Use the stored OCR version; check returned source/page/SHA-256 and retain `source_sha256` on follow-up crops. A missing snapshot must not be replaced by the current source.
- Inspect the full page first, then follow “Source images and close-ups” in the tool guide; handwriting follows the included Handwriting Transcription skill.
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
- Read published ranges with `editorlm_read_source_text`; retain `version` and follow `continuation`.
- The review queue contains pending reviews; `editorlm_get_source_unresolved_pages` contains gaps remaining after review.
- For user completions, submit full page text with `text_origin: "user_supplied_unverified"`; publication preserves that qualification.
- Reuse completed page reviews and resolved readings.
- Publish corrections through the existing review route using readings already established; refresh affected summary units and references against the new canonical version and retain unresolved limitations.

## 4. Create the summaries

- Follow the Combined summary rules in Source Processing. Create one `.editorlm/knowledge/documents/<source-id>/GENERAL_SUMMARY.md` from canonical text, with searchable chapter/topic headings and canonical line ranges. Read long sources in ranges, update the same summary and check coverage across range boundaries.
- Check the logic of material passages while summarizing. If a material passage is illogical, contradictory, or requires guessing, visually review its complete page unless that review is already complete. Do not ask for approval before this review.
- For an unreviewed page, call `editorlm_start_source_ocr` with `mode: "agent_vision_pages"` and the selected `pages`; review the queued page, submit its complete result with `editorlm_submit_source_page_review`, then call `editorlm_complete_source_review`.
- After a correction, reread affected canonical ranges with `editorlm_read_source_text`, retain the new `version`, and recheck affected summary units and line references. Report the summary through `editorlm_update_source_record` against that new publication version.
- State unresolved page limitations in the combined summary; do not present unresolved content as verified.
- Apply the tool-guide rule referenced above: before citing a conclusion-changing value from a scanned page, check its line in close-up even if the page was reviewed; reuse an already-resolved check. Handwriting retains its full-coverage workflow.
- Skip that additional check when the value is immaterial or corroborated by an independent source; corroboration does not make unreadable source text visually verified.

## 5. Update the corpus

- Report description, the combined summary path, context and completion through `editorlm_update_source_record`; follow [Registry updates](corpus-map.md). The corpus refreshes automatically.
- If unresolved pages remain, report `complete: false` and use Resolve Unclear Sources.
- Otherwise immediately activate `editorlm-embedding` and embed the completed exact source paths. Do not report processing as finished or offer embedding as a choice before that call completes.

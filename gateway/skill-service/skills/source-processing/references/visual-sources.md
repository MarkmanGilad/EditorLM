# Visual Sources

Use the page route below for an image, a scanned PDF, or a PDF with material scanned pages. Complete that source through this route; do not switch it to the convertible route. PPTX and notebook assets use the separate section at the end.

## 1. Create page text

- Call `editorlm_start_source_ocr` in default OCR mode. It starts a local managed OCR job and returns immediately. You may start OCR for another separate approved source before polling. Poll `editorlm_get_source_processing_status` until that source is `awaiting_review`; do not start it again while it is `processing`. Then call `editorlm_get_source_review_queue` with `status: "pending"`; follow `nextCursor` until exhausted.

- Do not use `editorlm_project_status.processedSources` to decide whether OCR artifacts exist: that field counts sources complete under the registered summary policy at current versions; map presence is not completion. A source in `awaiting_review` has valid OCR artifacts and must continue to its review queue.

- When status is `awaiting_review`: get the queue, review every item, submit every result, then complete the review. Do not restart OCR.

- When status is `canonically_complete`: do not call `editorlm_extract_source` or `editorlm_start_source_ocr`. Continue with the registered summary policy, corpus mapping, and automatic embedding.

## 2. Review queued pages

- Review every queued page with `editorlm_get_rendered_source_page`, `mode: "review"`. Use the stored OCR version; check returned source/page/SHA-256 and retain `source_sha256` on follow-up crops. A missing snapshot must not be replaced by the current source.
- Check the returned source, page and stored OCR version. For handwriting, apply the included Handwriting Transcription skill.
- Work in batches of at most ten pages.
- Source Processing approval covers all required visual review.
- Continue through all batches without another approval.
- Use `confirmed` when OCR text is complete.
- Use `corrected` with complete page text when it changes.
- Use `unresolved` only when vision cannot resolve the page.
- Record unresolved pages and continue processing.
- Do not sample or ask the user to continue.

## 3. Publish canonical text

- For PDFs, OCR completion certifies transcription review, not the interpretation of charts, diagrams or page layout. The appearance and attachments coverage domains remain separate. Inspect original physical pages and publish any material visual meaning with original page locations before submitting explicit coverage. A completed OCR queue alone must not be reported as complete PDF appearance coverage. Older `pdf:1` coverage is obsolete; renew explicit coverage using the current contract.

- Submit each result with `editorlm_submit_source_page_review`.
- Call `editorlm_complete_source_review` after every queued transcription item has been submitted. This publishes OCR text; PDF appearance decisions are a separate obligation in the same physical-page queue.
- Do not edit OCR artifacts or canonical text directly.
- Use `editorlm_get_source_review_queue` with `status: "pending"` for unreviewed pages, `"unresolved"` for reviewed gaps, or `"all"` for both; resolved pages are excluded. `confirmed` is valid only for OCR, not agent-vision transcription.
- For user completions, submit full page text with `text_origin: "user_supplied_unverified"`; publication preserves that qualification.
- Reuse completed page reviews and resolved readings.
- Publish corrections through the existing review route using readings already established; refresh affected summary units and references against the new canonical version and retain unresolved limitations.

### PDF appearance

The current coverage contract is `pdf:3`; prior `pdf:1`/`pdf:2` reports require renewal. A `pdf-uninterpreted-content` item records unsupported or unscanned content such as annotations, failed Form/resource traversal or incomplete attachment trees. Keep it independently pending until inspected and any material content is published; whole-page appearance approval does not close it. Coverage submission cannot omit this item when the current inventory contains such gaps. If the PDF lacks a current inventory, refresh it through extraction or OCR completion before submitting coverage.

After current extraction or OCR completion, request `editorlm_get_source_review_queue` with `item_type: "all"`, `status: "all"`. Each physical PDF page appears once with `transcription` and `appearance` obligations. Submit transcription under `item_type: "page"` and its `itemId`; submit appearance under `item_type: "visual"`, the page's `elementId`, returned `version` and `location_map_sha256`. For reviewed/not-material appearance include `mapping: {kind: "original_pdf", page, source_sha256, review_scope: "whole_physical_page", basis}`. Inspect the complete original page at that hash; a crop or OCR confirmation alone cannot approve appearance. Reuse an already inspected full page only when source hash, physical page and context match and the recorded basis covers the same visual meaning. Reviewed appearance publishes `reviewed_text` with `text_origin: "visual_description"` or `"visual_transcription"`; unresolved appearance carries a note and no mapping. Refresh versions after each publication; batches of up to 50 same-version decisions are supported. OCR completion preserves same-source appearance decisions and their published text. Appearance review does not close attachment or missing-text gaps; resolve those through explicit coverage. Pending work can coexist with an unresolved obligation in one row; inspect both fields. An old PDF without the inventory continues its transcription route and obtains the inventory on current extraction or OCR completion.

## 4. Create the summaries

- First apply Summary policy in Corpus Map. A waived law/regulation requires no summary; complete page review, canonical publication and description instead. The summary-writing rules below apply only to required summaries.

- Follow the Combined summary rules in Source Processing; write `.editorlm/knowledge/documents/<source-id>/GENERAL_SUMMARY.md` from canonical text.
- Check the logic of material passages while summarizing. If a material passage is illogical, contradictory, or requires guessing, visually review its complete page unless that review is already complete. Do not ask for approval before this review.
- For an unreviewed page, call `editorlm_start_source_ocr` with `mode: "agent_vision_pages"` and the selected `pages`; review the queued page, submit its complete result with `editorlm_submit_source_page_review`, then call `editorlm_complete_source_review`.
- After a correction, reread affected canonical ranges with `editorlm_read_source_text`, retain the new `version`, and recheck affected summary units and line references. Report the summary through `editorlm_update_source_record` against that new publication version.
- State unresolved page limitations in the combined summary; do not present unresolved content as verified.
- Before citing a conclusion-changing scanned value, visually inspect it under the tool guide's one-call-per-value cost rule, including its exemptions for immaterial, independently corroborated or already-resolved values. Corroboration does not visually verify unreadable text; handwriting has no per-value budget.

## 5. Update the corpus

- Report description and completion with policy-appropriate fields through `editorlm_update_source_record`; follow [Registry updates](corpus-map.md). The corpus refreshes automatically.
- If unresolved pages remain, report `complete: false` and use Resolve Unclear Sources.
- Otherwise immediately activate `editorlm-embedding` and embed the completed exact source paths. Do not report processing as finished or offer embedding as a choice before that call completes.

## Slide and cell assets

- Read `editorlm_get_source_review_queue` with `item_type: "visual"` and `status: "all"` through its cursors; `view: "history"` shows resolved decisions separately. View material candidates with the existing viewer: slide `page` or registered `asset_id`, never both; assets require the current source hash. Viewing alone records no review.
- Submit occurrences with `editorlm_submit_source_page_review`, `item_type: "visual"` (up to 50 in `items`, one queue version): `reviewed` with transcription/description and its origin, `not_material` with a contextual reason, or `unresolved`. Reuse valid readings; identical bytes do not automatically share materiality across contexts.
- The tool publishes visual readings alongside extracted text, preserving their distinct origin. Retain the returned version and reread affected canonical ranges; refresh affected summaries and embedding. Never edit canonical text, locations or review records manually.
- Resolve all material gaps before reporting completion. The aggregate source status is authoritative; embedding follows processing completion. Use visual, not page, items for slides or cells; OCR still requires its separate completion call.

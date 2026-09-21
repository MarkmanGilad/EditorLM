# Visual Sources

Use the page route below for an image, a scanned PDF, or a PDF with material scanned pages. EditorLM automatically queues its initial OCR; use this route to recover missing or failed OCR and to complete visual obligations. Do not switch that source to the convertible route. PPTX and notebook assets use the separate section at the end.

## 1. Create page text

- For a text scan with no current OCR result or a recoverable OCR failure, call `editorlm_start_source_ocr` in default OCR mode. For an identified independent photograph, illustration or diagram supplied as an image file (including PNG/JPEG), use `mode: "agent_vision"`; its visual content requires review even if incidental labels are readable. Do not classify an unknown image as text-only from a filename or successful OCR alone. It submits to the shared local processing queue and returns immediately: queued means accepted and waiting for capacity; started means the worker was dispatched. Neither response proves extraction or review finished. You may start recovery OCR for another separate registered source before polling. Poll `editorlm_get_source_processing_status` at measured intervals while that source is `queued` or `processing`, and do not resubmit to advance the queue. Stop polling when it reports a result: follow `awaiting_review` or `canonically_complete` below, or the returned next action for another state. A failed run needs its reported recovery action, not continued polling or duplicate resubmission. Identical requests coalesce; changed languages or page selections become the next request for that source. When review is pending, call `editorlm_get_source_review_queue` with `status: "pending"`; follow `nextCursor` until exhausted.

- Do not use `editorlm_project_status.processedSources` to decide whether OCR artifacts exist: that field counts sources complete under the registered summary policy at current versions; map presence is not completion. A source in `awaiting_review` has valid OCR artifacts and must continue to its review queue.

- When status is `awaiting_review`: get the queue, review every item, submit every result, then complete the review. Do not restart OCR.

- When status is `canonically_complete`: do not call `editorlm_extract_source` or `editorlm_start_source_ocr`. Continue to Source Summary; do not restart conversion.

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

## 3. Canonical publication and review completion

- For PDFs, text-only pages and classified page scans have no separate appearance obligation. The current review queue returns the mandatory OCR reasons and page classification; read `ocrReviewReasons` and do not recalculate thresholds. Completing the OCR route closes scans without independent visual findings, without claiming every page was visually inspected. Detected independent images remain mandatory; vector-only drawings are optional proposals.

- Submit each result with `editorlm_submit_source_page_review`, copying the complete current queue `version`, including its review revision. If rejected as stale, refresh the queue and recheck the affected item; never manufacture a version from file hashes.
- Extraction already publishes current OCR text and locations, including queued low-confidence text, with pending review metadata. Use valid passages or explicitly scoped embedding before review when requested; this does not verify them or close any obligation. Empty output supplies no text to embed.
- Call `editorlm_complete_source_review` after every queued transcription item has been submitted. This publishes the reviewed corrections and final review status. A classified scan has no additional appearance obligation; a detected independent image still requires review.
- Do not edit OCR artifacts or canonical text directly.
- Use `editorlm_get_source_review_queue` with `status: "pending"` for unreviewed pages, `"unresolved"` for reviewed gaps, or `"all"` for both; resolved pages are excluded. `confirmed` is valid only for OCR, not agent-vision transcription.
- For user completions, submit full page text with `text_origin: "user_supplied_unverified"`; publication preserves that qualification.
- Reuse completed page reviews and resolved readings.
- Publish corrections through the existing review route using readings already established; refresh affected summary units and references against the new canonical version and retain unresolved limitations.

Apply the current MCP queue and review contracts for PDF appearance, queue decisions, vector proposals, attachments, and OCR recovery.

## 4. Continue

When the approved text scope and visual coverage are current, continue to Source Summary. It applies Summary policy, creates a required combined summary, records source state, and continues to Embedding. If a page remains unresolved, load `source.resolve-unclear`; do not report it or the source as complete.

## Linked images in Markdown and HTML

- After current source processing, get `editorlm_get_source_review_queue` with `item_type: "all"`, `status: "all"` through its cursors. Items with `reviewMethod: "source_coverage"` use the coverage route below, not OCR or visual-page submission. Each original occurrence has its own identity and logical location, even when image bytes or references repeat.
- Inspect the original image and its occurrence context within the approved scope, using an available local viewer. Inventory only records references; it neither opens them nor authorizes downloads, external transmission or active HTML execution. Missing or inaccessible images remain `unresolved`. Alt text, captions and selectable labels alone do not verify image content.
- Submit `editorlm_submit_source_coverage` with the current version/map hash, all existing domain IDs and their current decisions, and an occurrence-specific result (`domain_id`, original `source_location`, `location_basis`, checked `text`, `verification` and `limitations`) for every newly reviewed image. Preserve other open domains. A `not_material` decision needs an inspected contextual basis. Never close an image from canonical line ranges alone.
- Retain the actual inspected image or rendered page under `.editorlm/tmp/` and supply the existing `derivative` path and SHA-256 field. The publisher keeps an immutable snapshot associated with the occurrence IDs. A missing or changed retained snapshot reopens verification for those occurrences; it does not discard independently valid canonical text. Preserve access and source-version limitations in the decision.
- Reread the returned canonical version after publication. Source Summary refreshes affected summaries; Embedding refreshes only an already selected scope. Pending images do not prevent scoped use of valid extracted text; they do prevent claiming complete visual coverage. Do not call OCR completion for these items.

## Slide and cell assets

- Read `editorlm_get_source_review_queue` with `item_type: "visual"` and `status: "all"` through its cursors; `view: "history"` shows resolved decisions separately. View material candidates with the existing viewer: slide `page` or registered `asset_id`, never both; assets require the current source hash. Viewing alone records no review.
- Submit occurrences with `editorlm_submit_source_page_review`, `item_type: "visual"` (up to 50 in `items`, one queue version): `reviewed` with transcription/description and its origin, `not_material` with a contextual reason, or `unresolved`. Reuse valid readings; identical bytes do not automatically share materiality across contexts.
- The tool publishes visual readings alongside extracted text, preserving their distinct origin. Retain the returned version and reread affected canonical ranges; Source Summary refreshes affected summaries and Embedding refreshes only an already selected scope. Never edit canonical text, locations or review records manually.
- Resolve all material gaps before reporting completion. The aggregate source status is authoritative. Use visual, not page, items for slides or cells; OCR still requires its separate completion call.

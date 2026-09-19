# Visual Sources

Use the page route below for an image, a scanned PDF, or a PDF with material scanned pages. Complete that source through this route; do not switch it to the convertible route. PPTX and notebook assets use the separate section at the end.

## 1. Create page text

- For a text scan, call `editorlm_start_source_ocr` in default OCR mode. For an identified independent photograph, illustration or diagram supplied as an image file (including PNG/JPEG), use `mode: "agent_vision"`; its visual content requires review even if incidental labels are readable. Do not classify an unknown image as text-only from a filename or successful OCR alone. It submits to the shared local processing queue and returns immediately: queued means accepted and waiting for capacity; started means the worker was dispatched. Neither response proves extraction or review finished. You may start OCR for another separate approved source before polling. Poll `editorlm_get_source_processing_status` at measured intervals while that source is `queued` or `processing`, and do not resubmit to advance the queue. Stop polling when it reports a result: follow `awaiting_review` or `canonically_complete` below, or the returned next action for another state. A failed run needs its reported recovery action, not continued polling or automatic resubmission. Identical requests coalesce; changed languages or page selections become the next request for that source. When review is pending, call `editorlm_get_source_review_queue` with `status: "pending"`; follow `nextCursor` until exhausted.

- Do not use `editorlm_project_status.processedSources` to decide whether OCR artifacts exist: that field counts sources complete under the registered summary policy at current versions; map presence is not completion. A source in `awaiting_review` has valid OCR artifacts and must continue to its review queue.

- When status is `awaiting_review`: get the queue, review every item, submit every result, then complete the review. Do not restart OCR.

- When status is `canonically_complete`: do not call `editorlm_extract_source` or `editorlm_start_source_ocr`. Continue with the registered summary policy, corpus mapping, and the workflow's Embedding scope rule.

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

- For PDFs, text-only pages and classified page scans have no separate appearance obligation. Apply the mandatory OCR reasons and exact threshold defined in the tool guide. Read the stored `ocrReviewReasons`; do not recalculate the threshold. Completing the OCR route closes scans without independent visual findings, without claiming every page was visually inspected. Detected independent images remain mandatory; vector-only drawings are optional proposals.

- Submit each result with `editorlm_submit_source_page_review`, copying the complete current queue `version`, including its review revision. If rejected as stale, refresh the queue and recheck the affected item; never manufacture a version from file hashes.
- Extraction already publishes current OCR text and locations, including queued low-confidence text, with pending review metadata. Use valid passages or explicitly scoped embedding before review when requested; this does not verify them or close any obligation. Empty output supplies no text to embed.
- Call `editorlm_complete_source_review` after every queued transcription item has been submitted. This publishes the reviewed corrections and final review status. A classified scan has no additional appearance obligation; a detected independent image still requires review.
- Do not edit OCR artifacts or canonical text directly.
- Use `editorlm_get_source_review_queue` with `status: "pending"` for unreviewed pages, `"unresolved"` for reviewed gaps, or `"all"` for both; resolved pages are excluded. `confirmed` is valid only for OCR, not agent-vision transcription.
- For user completions, submit full page text with `text_origin: "user_supplied_unverified"`; publication preserves that qualification.
- Reuse completed page reviews and resolved readings.
- Publish corrections through the existing review route using readings already established; refresh affected summary units and references against the new canonical version and retain unresolved limitations.

### PDF appearance

The current coverage contract is `pdf:4`. Appearance is required only for detected independent raster images. The inventory recognizes a page scan when one image covers at least 95% of CropBox area and each dimension after transformation and clipping, including scans with an embedded selectable layer. Additional independent images still require review. Visual content inside a scan is discoverable only through available OCR signals or later findings; an embedded text layer supplies no invented confidence score. Do not inspect every page to search for unreported images. A `pdf-uninterpreted-content` item records actual gaps such as annotations, failed resources or incomplete attachment trees. Preserve and resolve those separately; whole-page appearance approval does not close them. `attachmentsStatus=unknown` alone does not block completion and does not prove absence. Node/depth budget exhaustion without declarations or another structural failure is also nonblocking uncertainty; actual declarations and malformed/unreadable/cyclic structure remain focused gaps. The attachment inventory scans catalog-reachable structural holders, including EmbeddedFiles, associated files, page annotations and structure elements, with node/depth limits and cycle handling. Only a completed scan with no declarations supports absence within that recorded scope. Attachment payloads, external resources and unreachable objects are not opened; traversal failures remain located gaps.

After extraction or OCR completion, request `editorlm_get_source_review_queue` with `item_type: "all"`, `status: "all"`. Only pages with review work appear, once each: inspect `transcription`, `appearance.required` and any `appearance.suggestion`. `item_type: "page"` selects transcription; `"visual"` selects images and vector proposals. Submit transcription using its `itemId`; submit appearance using the page's `elementId`, returned `version` and `location_map_sha256`. For reviewed/not-material appearance include `mapping: {kind: "original_pdf", page, source_sha256, review_scope: "whole_physical_page", basis}`. Inspect the complete original page for those reviewed items; a crop or OCR confirmation alone cannot approve an independent image. Reuse an already inspected full page only at the same source hash, physical page and context. Reviewed appearance publishes `reviewed_text` with `text_origin: "visual_description"` or `"visual_transcription"`; unresolved appearance carries a note and no mapping. Refresh versions after publication; batches of up to 50 same-version decisions are supported. OCR completion preserves same-source appearance decisions and their published text. Attachment and missing-text gaps remain separate.

Vector drawing alone creates a visible proposal with its location, without a count threshold or materiality classifier. Present one combined proposal per source, for example “N pages with vector drawings, not reviewed”, using `optionalSuggestions.offeredPageCount`; list page locations only when useful or requested. Keep occurrence details in the queue and relevant search results. Vector-only rows are `suggested`, with `appearance.status: "not_required"`, never pending mandatory reviews. A pending-filter query still includes these visible suggestions. One user decision covers the offered source/version scope; record that decision for its located pages in the existing batches without requesting approval again for each page. It does not block source completion. If the user declines, submit `status: "deferred"` with a note and no mapping or reviewed text; this is allowed only for a vector proposal without a mandatory image on the page. It stays unreviewed, remains visible in history and completion/search metadata, and must not be proposed repeatedly. Deferring a vector proposal never closes mandatory OCR. A graph can lack a textual mention and never trigger an illogical summary; neither its data nor its meaning is guaranteed to be fully extracted.

OCR recovery preserves existing page decisions and publishes a new metadata generation. It reuses raw recognition only for a compatible source, mode and runtime; an intact full corrected transcription remains tied to the unchanged original even when recognition must be regenerated. A missing image alone requires rendering, not OCR. Confirmation of raw text is retained only when the regenerated text matches its recorded hash. If decision metadata or separate visual evidence is missing, preserve current canonical text and report the specific recovery gap; never invent completed review or replace known corrections with fresh unreviewed text silently.

## 4. Create the summaries

- First apply Summary policy in Corpus Map. A waived law/regulation requires no summary; complete page review, canonical publication and description instead. The summary-writing rules below apply only to required summaries.

- Follow the Combined summary rules in Source Processing; write `.editorlm/knowledge/documents/<source-id>/GENERAL_SUMMARY.md` from canonical text.
- Check the logic of material passages while summarizing. If a material passage is illogical, contradictory, or requires guessing, preserve the uncertainty, qualify or omit the affected conclusion, and offer a focused visual check unless it was already completed. This additional check does not block supported parts of the summary and does not create blanket page review. Mandatory OCR reasons and identified independent images remain mandatory; do not offer those as optional. Perform already approved review without asking again.
- When that additional review is approved, for an unreviewed page call `editorlm_start_source_ocr` with `mode: "agent_vision_pages"` and the selected `pages`; review the queued page, submit its complete result with `editorlm_submit_source_page_review`, then call `editorlm_complete_source_review`.
- After a correction, reread affected canonical ranges with `editorlm_read_source_text`, retain the new `version`, and recheck affected summary units and line references. Report the summary through `editorlm_update_source_record` against that new publication version.
- State unresolved page limitations in the combined summary; do not present unresolved content as verified.
- Before citing a conclusion-changing scanned value, visually inspect it under the tool guide's one-call-per-value cost rule, including its exemptions for immaterial, independently corroborated or already-resolved values. Corroboration does not visually verify unreadable text; handwriting has no per-value budget.

## 5. Update the corpus

- Report description and completion with policy-appropriate fields through `editorlm_update_source_record`; follow [Registry updates](corpus-map.md). The corpus refreshes automatically.
- If unresolved pages remain, report `complete: false` and use Resolve Unclear Sources.
- Report completed source processing when its obligations are resolved; follow the workflow's Embedding scope rule separately.

## Linked images in Markdown and HTML

RTF uses the same coverage-review route for detected picture occurrences. Its current `rtf:4` inventory identifies original byte ranges, including pictures inside shape/fallback containers; those are logical source locations, not rendered pages. Inspect the original occurrence with an available local tool and retain the inspected image or rendered page. A missing renderer leaves the image unresolved without blocking valid text. The inventory does not establish fidelity of an alternative/fallback representation. An image-only RTF has review work but no text to embed. Unknown objects and unlisted occurrences beyond the bounded inventory remain separate gaps.

- After current source processing, get `editorlm_get_source_review_queue` with `item_type: "all"`, `status: "all"` through its cursors. Items with `reviewMethod: "source_coverage"` use the coverage route below, not OCR or visual-page submission. Each original occurrence has its own identity and logical location, even when image bytes or references repeat.
- Inspect the original image and its occurrence context within the approved scope, using an available local viewer. Inventory only records references; it neither opens them nor authorizes downloads, external transmission or active HTML execution. Missing or inaccessible images remain `unresolved`. Alt text, captions and selectable labels alone do not verify image content.
- Submit `editorlm_submit_source_coverage` with the current version/map hash, all existing domain IDs and their current decisions, and an occurrence-specific result (`domain_id`, original `source_location`, `location_basis`, checked `text`, `verification` and `limitations`) for every newly reviewed image. Preserve other open domains. A `not_material` decision needs an inspected contextual basis. Never close an image from canonical line ranges alone.
- Retain the actual inspected image or rendered page under `.editorlm/tmp/` and supply the existing `derivative` path and SHA-256 field. The publisher keeps an immutable snapshot associated with the occurrence IDs. A missing or changed retained snapshot reopens verification for those occurrences; it does not discard independently valid canonical text. Preserve access and source-version limitations in the decision.
- Reread the returned canonical version after publication, then refresh affected summaries and embedding under the applicable approval. Pending images do not prevent scoped use of valid extracted text; they do prevent claiming complete visual coverage. Do not call OCR completion for these items.

## Slide and cell assets

- Read `editorlm_get_source_review_queue` with `item_type: "visual"` and `status: "all"` through its cursors; `view: "history"` shows resolved decisions separately. View material candidates with the existing viewer: slide `page` or registered `asset_id`, never both; assets require the current source hash. Viewing alone records no review.
- Submit occurrences with `editorlm_submit_source_page_review`, `item_type: "visual"` (up to 50 in `items`, one queue version): `reviewed` with transcription/description and its origin, `not_material` with a contextual reason, or `unresolved`. Reuse valid readings; identical bytes do not automatically share materiality across contexts.
- The tool publishes visual readings alongside extracted text, preserving their distinct origin. Retain the returned version and reread affected canonical ranges; refresh affected summaries and embedding. Never edit canonical text, locations or review records manually.
- Resolve all material gaps before reporting completion. The aggregate source status is authoritative; follow the workflow's Embedding scope rule separately. Use visual, not page, items for slides or cells; OCR still requires its separate completion call.

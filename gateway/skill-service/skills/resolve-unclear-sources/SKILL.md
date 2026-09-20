---
name: resolve-unclear-sources
description: Cloud-managed workflow for presenting unresolved source pages or visual elements and recording the user decisions needed to resolve source gaps. Use when processing found unreadable, unclear, or incomplete source content.
---

# Resolve Unclear Sources

## 1. Find unresolved source content

1. Use when source processing or later work identifies unresolved content. Review is independent of access to already published valid text.
2. Call `editorlm_get_source_review_queue` with `item_type: "all"`, `status: "unresolved"`; follow `nextCursor` until exhausted for reviewed pages and visual elements that still have gaps.
3. Return pending review items to visual Source Processing.
4. An empty unresolved queue does not establish completion. Check aggregate source readiness with `editorlm_project_status`; pending reviews and other coverage gaps still require Source Processing for source completion. They do not by themselves block explicitly scoped embedding of valid current canonical text. Retain the qualifications and never claim verification from embedding.

- Apply the tool guide's visual version and cost contracts. For handwriting, apply the included skill's inspection, faithful-transcription and uncertainty contracts.

A technical display failure is not evidence that the source is unreadable. The completion-document procedure below applies equally to printed, handwritten, and mixed sources.

PDF rows distinguish the mandatory OCR reasons defined in the tool guide, mandatory independent images and optional vector proposals. Text-only pages and classified scans have no blanket appearance requirement; completing their OCR route needs no second visual approval. Inspect both fields on queued rows: an independent image uses `item_type: "visual"`, the page's `elementId` and the Source Processing whole-original-page mapping contract. It must not be submitted as an OCR correction. A pending obligation remains open even if another is unresolved. Offer vector-only proposals once per source with `optionalSuggestions.offeredPageCount`, retaining locations for detail rather than asking per page. Their `suggested` status is not a mandatory pending review. One user decision covers the offered source/version scope and can be recorded through existing page batches without further approval; a user-declined optional proposal uses `deferred` with a note, no mapping and no review claim. Retain the unreviewed limitation without repeated proposals; it does not block completion. OCR completion does not resolve independent images or actual attachment gaps; unknown attachment coverage alone is not a blocker.

For Markdown/HTML/RTF items with `reviewMethod: "source_coverage"`, follow Source Processing’s linked-image route: retain each occurrence and its original location, inspect accessible original content and submit a located coverage result with the retained image/page derivative. Keep inaccessible images unresolved; references do not authorize fetching. These items do not use page-review submission or OCR completion.

For visual items in DOCX, XLSX, PPTX or notebooks, load `editorlm-source-processing` and follow its format-specific reference (including `docx-sources.md` for DOCX). Keep each occurrence's original logical location and identity; a Writer derivative page is not an original PDF page. User explanations may clarify context but do not verify unseen visual content. Obtain a clearer original or inspect the original occurrence before publishing a verified decision; otherwise retain `unresolved` and keep the source incomplete.

## 2. Ask for resolution

- View an OCR gap with `editorlm_get_rendered_source_page`, `mode: "review"`, using the gap's source version for `source_sha256` when known. Check the returned version before requesting close-ups or relying on the image; a changed current original is not the same evidence. Viewing does not verify user-supplied text.
- For any unresolved source text, printed or handwritten, create and open editable `work/UNREADABLE_PAGES.md` as a user completion document, not merely a list of problems. Group it by original source and page, or by original logical location for a visual item without an original page; preserve any user additions when updating it.
- Include each page's reliably recovered transcription, preserving completed corrections. Mark each remaining gap in place as `[TO COMPLETE: short reason]`, in the user's language; never guess.
- Link PDF sections to their original page using the identity-bound `locations[].link` returned by `editorlm_get_source_line_metadata`, or the registered `sourceId`, `versionId` and physical page in `vscode://editorlm.editorlm/open-pdf?sourceId=<registered sourceId>&versionId=<registered-version-id>&page=<1-based page>` (or link the original image). For DOCX, PPTX and notebooks, link the original file and name the logical location; never fabricate a PDF page link.
- Tell the user to open the linked original beside this document and replace only the marked gaps; do not request retyping text already recovered. If nothing is readable, mark the whole page. Offer a clearer original as an alternative, without modifying originals.

## 3. Publish

The page-transcription procedure below applies to page items. For visual items other than the Markdown/HTML/RTF coverage-route items above, use `editorlm_submit_source_page_review` with `item_type: "visual"` under the loaded Source Processing contract, retaining required occurrence mapping and evidence. Do not send a visual item as an OCR correction or call `editorlm_complete_source_review` to close its visual gap. User-supplied descriptions alone cannot establish a verified visual decision.

1. Read the user's completion document; merge additions into the full page transcription.
2. Submit `corrected` with `text_origin: "user_supplied_unverified"`, then call `editorlm_complete_source_review`. Use `original_verified` only after checking the additions against the original.
3. An existing `unresolved` entry may be superseded by this correction; retain its history and do not restart OCR or overwrite a completed correction.
4. Load `editorlm-corpus` before refreshing records.
5. Apply the workflow's Embedding scope rule to current valid canonical text with valid original locations. Unresolved gaps remain open; they do not by themselves block embedding within an explicitly selected scope.
6. Reread published lines with `editorlm_read_source_text`; use `editorlm_get_source_line_metadata` with the returned version before citing or updating affected summaries.
7. If skipped: keep the unresolved obligations and source incompletion visible. Valid canonical text can still be embedded in an explicitly selected scope; follow Valid portions of sources for later writing and its per-request mandatory-review notice, qualifying claims affected by the gap. Deferral is not a completed review.

## 4. Hand off

- Ask the user to complete the marked gaps in `work/UNREADABLE_PAGES.md` or supply the corresponding clearer page.
- After receiving it, resume approved processing, summaries and corpus updates before replying. Resume embedding only within an already selected embedding scope.
- Do not ask again for an embedding selection already granted. If no scope has been selected, follow Embedding to propose a scope and obtain the user's selection before embedding.
- When the relevant scope is ready, recommend Evidence Review.
- If the user skips a page, keep processing coverage partial; that status alone does not label later writing partial. Do not repeat the request or claim completion.

---
name: resolve-unclear-sources
description: Cloud-managed workflow for presenting unresolved source pages or visual elements and recording the user decisions needed before embedding. Use when processing found unreadable, unclear, or incomplete source content.
---

# Resolve Unclear Sources

## 1. Find unresolved source content

1. Use after Source Processing and before embedding.
2. Call `editorlm_get_source_review_queue` with `item_type: "all"`, `status: "unresolved"`; follow `nextCursor` until exhausted for reviewed pages and visual elements that still have gaps.
3. Return pending review items to visual Source Processing.
4. An empty unresolved queue does not establish completion. Check aggregate source readiness with `editorlm_project_status`; pending reviews and other coverage gaps still require Source Processing before embedding.

- Apply the tool guide's visual version and cost contracts. For handwriting, apply the included skill's inspection, faithful-transcription and uncertainty contracts.

A technical display failure is not evidence that the source is unreadable. The completion-document procedure below applies equally to printed, handwritten, and mixed sources.

PDF rows can contain separate `transcription` and `appearance` obligations for the same physical page. Inspect both: an appearance gap uses `item_type: "visual"` with the page's `elementId` and the Source Processing whole-original-page mapping contract; it must not be submitted as an OCR correction. A pending obligation keeps the row in pending work even if the other obligation is unresolved. OCR completion does not itself resolve appearance or attachments.

For visual items in DOCX, PPTX or notebooks, load `editorlm-source-processing` and follow its format-specific reference (including `docx-sources.md` for DOCX). Keep each occurrence's original logical location and identity; a Writer derivative page is not an original PDF page. User explanations may clarify context but do not verify unseen visual content. Obtain a clearer original or inspect the original occurrence before publishing a verified decision; otherwise retain `unresolved` and keep the source incomplete.

## 2. Ask for resolution

- View an OCR gap with `editorlm_get_rendered_source_page`, `mode: "review"`, using the gap's source version for `source_sha256` when known. Check the returned version before requesting close-ups or relying on the image; a changed current original is not the same evidence. Viewing does not verify user-supplied text.
- For any unresolved source text, printed or handwritten, create and open editable `work/UNREADABLE_PAGES.md` as a user completion document, not merely a list of problems. Group it by original source and page, or by original logical location for a visual item without an original page; preserve any user additions when updating it.
- Include each page's reliably recovered transcription, preserving completed corrections. Mark each remaining gap in place as `[TO COMPLETE: short reason]`, in the user's language; never guess.
- Link PDF sections to their original page using `vscode://editorlm.editorlm/open-pdf?path=<URL-encoded project-relative PDF path>&page=<1-based page>` (or link the original image). For DOCX, PPTX and notebooks, link the original file and name the logical location; never fabricate a PDF page link.
- Tell the user to open the linked original beside this document and replace only the marked gaps; do not request retyping text already recovered. If nothing is readable, mark the whole page. Offer a clearer original as an alternative, without modifying originals.

## 3. Publish

The page-transcription procedure below applies to page items. For visual items, use `editorlm_submit_source_page_review` with `item_type: "visual"` under the loaded Source Processing contract, retaining required occurrence mapping and evidence. Do not send a visual item as an OCR correction or call `editorlm_complete_source_review` to close its visual gap. User-supplied descriptions alone cannot establish a verified visual decision.

1. Read the user's completion document; merge additions into the full page transcription.
2. Submit `corrected` with `text_origin: "user_supplied_unverified"`, then call `editorlm_complete_source_review`. Use `original_verified` only after checking the additions against the original.
3. An existing `unresolved` entry may be superseded by this correction; retain its history and do not restart OCR or overwrite a completed correction.
4. Load `editorlm-corpus` before refreshing records.
5. Do not embed until required text resolves.
6. Reread published lines with `editorlm_read_source_text`; update affected summaries using the new `version`.
7. If skipped: keep the source incomplete and unembedded; apply Valid portions of sources to later writing, qualifying only claims materially affected by the gap.

## 4. Hand off

- Ask the user to complete the marked gaps in `work/UNREADABLE_PAGES.md` or supply the corresponding clearer page.
- After receiving it, resume approved processing, summaries, corpus updates and embedding before replying.
- Do not ask separately whether to embed.
- When the relevant scope is ready, recommend Evidence Review.
- If the user skips a page, keep processing coverage partial; that status alone does not label later writing partial. Do not repeat the request or claim completion.

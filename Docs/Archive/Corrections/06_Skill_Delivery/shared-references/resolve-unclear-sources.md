# Resolve unclear material

Load this reference only when a current source item cannot be completed from available original evidence. It is part of Source Processing, not a separate workflow skill.

## Find and distinguish gaps

1. Read `editorlm_get_source_review_queue` with `item_type: "all"`, `status: "unresolved"`, following every cursor. Pending items remain in Source Processing; an empty unresolved queue is not completion—check aggregate readiness.
2. Review access and text usability are separate. Valid current located text can support a selected embedding scope while review or coverage remains open; neither embedding nor a technical display error verifies it.
3. Keep transcription and appearance obligations independent. On a PDF, independent images are `item_type: "visual"` and are never OCR corrections; OCR completion never closes them. Text-only/classified scans have no blanket appearance review. A vector proposal is optional: offer it once per source/version scope using `optionalSuggestions.offeredPageCount`; a decline is `deferred` with a note and no mapping. Retain its limitation and do not treat it as a mandatory gap.
4. For a coverage item, retain its occurrence, original location, and inspected evidence. Do not fetch inaccessible content. For Office and notebooks, preserve the original logical location and inspect retained or original evidence before a verified decision; a derivative page or user explanation alone is not verification.

## Prepare, publish, and continue

1. View an OCR gap with `editorlm_get_rendered_source_page` in `review` mode and its returned source version. A changed original is different evidence; viewing is not verification.
2. Create or update `work/UNREADABLE_PAGES.md`, grouped by original source/page or original logical location. Preserve prior user additions and recovered text; mark only remaining gaps inline as `[TO COMPLETE: reason]` in the user's language. Never guess or ask the user to retype recovered text.
3. Link a PDF item with the returned identity-bound location link, or with `vscode://editorlm.editorlm/open-pdf?sourceId=<registered-source-id>&versionId=<registered-versionId>&page=<1-based-page>` when no `locations[].link` is available. For non-PDF material, link the original file and name the logical location; never invent a PDF-page link. Ask the user to replace the marks beside the original or supply a clearer original. If nothing is readable, mark the whole page.
4. Merge user additions into the complete page transcription. Submit a page as `corrected` with `text_origin: "user_supplied_unverified"`; use `original_verified` only after visual checking. Then call `editorlm_complete_source_review` for the page route.
5. Publish other visual decisions through `editorlm_submit_source_page_review` with `item_type: "visual"`, required mapping, and retained evidence. Never submit them as OCR corrections or close them through page-review completion. Preserve an earlier unresolved history when superseded; do not restart OCR or overwrite a completed correction.
6. Reread published lines before citations or Source Summary; obtain original locations only when a citation needs a link. Apply embedding only to an already selected exact scope; a skipped gap remains open and keeps source completion and affected claims qualified.
7. Resume the approved Source Processing scope. When its text and coverage are current, continue to Source Summary. Ask only for the marked completion or clearer original; do not report a deferred or unresolved item as complete.

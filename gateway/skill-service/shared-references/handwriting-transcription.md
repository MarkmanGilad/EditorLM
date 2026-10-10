# Handwriting Transcription

Apply to handwriting in any language, including additions within printed or selectable-text documents.

## 1. Inspect the original

- Use `editorlm_get_rendered_source_page` in `review` mode for queued OCR review: it returns either the saved snapshot or an image drawn on demand from the version-bound original. Use the queue `viewRequest` when present. Use `current` for handwriting on an original without OCR review evidence. A missing expected snapshot or unavailable deferred original is a technical gap, not permission to switch modes. Check the returned source, version and physical page against the item being checked; retain `source_sha256` on follow-up requests. A changed version is different evidence: inspect it anew before relying on it.
- Inspect at readable detail before leaving text unresolved: use `crop` (or up to six regions with `crops`), `long_edge_px` (up to 3200), and `rotation` (0/90/180/270) as needed. The tool renders locally; do not write image-processing code. For `reduced`, request a tighter crop if detail is insufficient; `detailLimited` means the source image limits detail, which further cropping cannot restore. Handwriting has no one-close-up-per-value limit. Reuse completed readings for the same evidence.
- Rendering alone, thumbnails, navigation sheets and generative reconstruction do not verify text.

## 2. Transcribe and mark uncertainty

- Preserve language, reading order and meaningful structure without translation or paraphrase. OCR and context suggest readings; visible evidence must support them. Never guess.
- In medical records, check negation, severity, frequency, treatment response, medication names, doses, units, dates, duration, side and numbers.
- For page completion, transcribe the whole page, including margins, additions and continuation. For focused verification, inspect the requested passage and necessary context without claiming whole-page coverage.

Mark only the smallest unclear unit inline (examples below; write marker text in the user's language):

- `[word?]`
- `[UNREAD: one word / approximately three words]`
- `[MISSING FROM SCAN: end of line]`
- `[ILLEGIBLE DELETED TEXT]`

Distinguish verified, tentative and visually unverified user-supplied readings; do not invent confidence percentages.

## 3. Record the result

Record the transcription with inline gaps, source/page identity and inspection scope. When publication is needed, use the loaded core's page-review or correction step; Document Review routes source corrections to Source Processing.

Set `text_origin` according to that route's contract: `original_verified` for visually checked page/text corrections, `visual_transcription` for transcribed visual items, or `user_supplied_unverified` for unverified user text where supported. Tentative readings keep their inline markers. A page with remaining gaps is submitted `unresolved`; after user completion it is submitted `corrected` with the remaining marks inline. Origin is not a confidence score.

Separate technical viewing limitations from illegible source content; do not claim complete transcription while gaps remain.

---
name: handwriting-transcription
description: Read and transcribe handwritten source pages in Hebrew, English, or mixed documents. Use during source processing or verification, and before leaving handwriting unresolved.
---

# Handwriting Transcription

Inspect handwriting in full-page context and overlapping close-ups covering the page. There is no per-value call budget for handwriting. Mark remaining uncertainty honestly; context never justifies guessing.

## 1. Inspect the original

- Use `editorlm_get_rendered_source_page`: `mode: "review"` for the OCR snapshot, `mode: "current"` for the current PDF or scan. Check returned source, SHA-256 and physical page, separately from printed numbering; a version mismatch must not be treated as current evidence.
- Inspect the full page for layout, orientation, margins, additions, deletions, arrows, and continuation. Intrinsic PDF/EXIF orientation is already applied; optional `rotation` is absolute clockwise 0/90/180/270, not cumulative.
- Use the managed tool instead of writing rendering scripts. It preserves originals and keeps derived images under `.editorlm/tmp/render/`.

## 2. Examine close-ups

- Inspect overlapping crops covering the page, including margins, additions and continuation; request up to six crops per call and continue until coverage is complete. There is no per-value budget.
- Use 0–1 left/top/right/bottom fractions of the full rotated page. `long_edge_px` sizes each crop, defaults to 1,600 and accepts 256–3,200; see the tool guide.
- If reduction hides details, request a narrower crop retaining adjacent words. `detailLimited` means no additional native pixels are available. Compare readable letterforms by the same writer and reuse resolved readings.
- Creating a crop is not reviewing it; a contact sheet is navigation only. Never use generative reconstruction as transcription evidence.

## 3. Transcribe faithfully

- Read visually before consulting OCR or earlier transcriptions. Work line by line, preserving language, reading order, and meaningful structure; do not translate or paraphrase.
- Treat OCR and context as suggestions. Confirm readings against visible letterforms, not plausibility or similar documents.
- Reuse completed visual reviews. Before finishing, check the full page for omitted lines, margins, and continuation.
- In medical records, check negation, severity, frequency, treatment response, medication names, doses, units, dates, duration, side, and numbers. Never infer a drug, date, or dosing instruction.
- Retain normal findings and improvement, even if unfavorable to the argument. Interpretation is separate from transcription.

## 4. Mark uncertainty precisely

Use inline markers in the user's language for the smallest unclear unit:

- `[word?]`
- `[UNREAD: one word / approximately three words]`
- `[MISSING FROM SCAN: end of line]`
- `[ILLEGIBLE DELETED TEXT]`

Do not obscure readable passages, silently fill gaps, or invent confidence percentages. Distinguish verified readings, tentative readings, and user-supplied text not visually verified.

## 5. Finish the inspection

- Before leaving a passage unresolved, check orientation, overlapping regional crops, focused line crops and relevant continuation; report what was actually inspected. Reuse resolved checks.
- Stop when further attempts reveal no new detail. Report technical limitations separately from genuinely unreadable source content.
- Return the recovered transcription, precise inline uncertainty markers, source/page identification, and the inspection actually performed to the calling workflow.
- Preserve completed reviews. Thumbnail inspection is not content verification; do not claim completeness while gaps remain.
- Use approved local tools. This skill does not authorize software installation, external uploads, or modification of originals.

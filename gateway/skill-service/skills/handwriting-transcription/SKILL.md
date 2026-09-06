---
name: handwriting-transcription
description: Read and transcribe handwritten source pages in Hebrew, English, or mixed documents. Use during source processing or verification, and before leaving handwriting unresolved.
---

# Handwriting Transcription

Never declare handwriting unreadable from a full-page preview or OCR alone. Inspect close-ups from the original first. Recover readable text; persistence never justifies guessing.

## 1. Inspect the original

- Use the original PDF or scan, not a reduced screenshot. Identify the source and physical page, separately from printed numbering.
- Inspect the full page for layout, orientation, margins, additions, deletions, arrows, and continuation. Check whether PDF rotation was already applied.
- Preserve originals; keep working images under `.editorlm/tmp/`, associated with their source and page.

## 2. Examine close-ups

- If text is unclear, render at sufficient resolution; around 300 DPI is a useful starting point. Use original-resolution image pixels.
- Inspect overlapping crops covering all relevant regions. Creating a crop is not reviewing it.
- If the viewer reduces a crop, crop more narrowly. For doubtful words, retain adjacent words and inspect margins or continuation.
- When helpful, compare contrast-adjusted or deskewed copies with the unprocessed image; compare readable letterforms by the same writer.
- Enhancement may erase faint details and cannot restore missing information. Never use generative reconstruction as transcription evidence.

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

- Before leaving a passage unresolved, check orientation, resolution, regional and focused crops, relevant continuation, and a suitable display adjustment when helpful.
- Stop when further attempts reveal no new detail. Report technical limitations separately from genuinely unreadable source content.
- Return the recovered transcription, precise inline uncertainty markers, source/page identification, and the inspection actually performed to the calling workflow.
- Preserve completed reviews. Thumbnail inspection is not content verification; do not claim completeness while gaps remain.
- Use approved local tools. This skill does not authorize software installation, external uploads, or modification of originals.

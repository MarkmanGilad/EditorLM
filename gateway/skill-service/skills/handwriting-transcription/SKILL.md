---
name: handwriting-transcription
description: Read and transcribe handwritten source pages in Hebrew, English, or mixed documents. Use during source processing or verification, and before leaving handwriting unresolved.
---

# Handwriting Transcription

Transcribe from the original or the stored review image at a useful level of detail. Mark remaining uncertainty honestly; context never justifies guessing.

## 1. Inspect the original

- Use `editorlm_get_rendered_source_page`: `mode: "review"` for the OCR snapshot and `mode: "current"` for the current PDF or scan. Check the returned source, version and physical page; a version mismatch must not be treated as current evidence.
- Creating an image is not reviewing it, and a navigation sheet is navigation only. Never use generative reconstruction as transcription evidence.

## 2. Transcribe faithfully

- Preserve language, reading order and meaningful structure; do not translate or paraphrase.
- Treat OCR and context as suggestions. Confirm readings against visible evidence, not plausibility or similar documents.
- Reuse completed visual reviews.
- In medical records, check negation, severity, frequency, treatment response, medication names, doses, units, dates, duration, side, and numbers. Never infer a drug, date, or dosing instruction.
- Retain normal findings and improvement, even if unfavorable to the argument. Interpretation is separate from transcription.

## 3. Mark uncertainty precisely

Use inline markers in the user's language for the smallest unclear unit:

- `[word?]`
- `[UNREAD: one word / approximately three words]`
- `[MISSING FROM SCAN: end of line]`
- `[ILLEGIBLE DELETED TEXT]`

Do not obscure readable passages, silently fill gaps, or invent confidence percentages. Distinguish verified readings, tentative readings, and user-supplied text not visually verified.

## 4. Finish the inspection

- Before leaving a passage `unresolved`, actually inspect the source at a useful level of detail and report what was inspected. Reuse resolved checks.
- Report technical limitations separately from genuinely unreadable source content.
- The returned transcription must cover all page content, including margins, additions and continuation; keep unreadable parts marked inline.
- Return the recovered transcription, precise inline uncertainty markers, source/page identification, and the inspection actually performed to the calling workflow.
- Preserve completed reviews. Thumbnail inspection is not content verification; do not claim completeness while gaps remain.
- Use approved local tools. This skill does not authorize software installation, external uploads, or modification of originals.

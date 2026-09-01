# Visual Sources

Use this route for an image, a scanned PDF, or a PDF with material scanned pages. It completes the whole source-processing workflow; do not return to another route.

## 1. Create page text

Run `ocr-source.py` for the approved source. Preserve selectable PDF text and page provenance; OCR only pages that need it. Read the review queue before using vision.

## 2. Assess the review queue

With ten or fewer queued pages, transcribe them with `--agent-vision-pages`. With more than ten, inspect at most five representative pages first, then continue automatically in batches of no more than ten. Do not ask the user to continue. Do not mark a page unresolved because it is queued or has low OCR confidence.

## 3. Publish canonical text

Immediately after a successful visual review, write `corrected` with the complete transcription to `ocr/corrections.jsonl`. Write `unresolved` only after visual processing cannot produce a complete transcription. Never report visual review complete or edit `parsed-text.txt` directly before every reviewed page has one of these records. After every queued page has a record, run `ocr-source.py --complete-review` to publish canonical text, including clearly marked unresolved limitations. Do not stop for an unresolved page; continue the approved source through its summaries.

## 4. Create the summaries

From canonical text, create `.editorlm/knowledge/documents/<source-id>/GENERAL_SUMMARY.md` and `.editorlm/knowledge/documents/<source-id>/task_summaries/PROJECT_SUBJECT.md`, each with original page links. State any unresolved page limitations in both summaries. For an exceptionally long source, create physical section files, `DOCUMENT_MAP.md`, section summaries, then the two document summaries.

## 5. Update the corpus

Update `CORPUS_MAP.md` after text, review, and both summaries are complete. If unresolved pages remain, record the limitation without adding a per-source or corpus completion marker. Then use Resolve Unclear Sources to present one consolidated list. Embedding follows resolution or an explicit user skip.

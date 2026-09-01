---
name: resolve-unclear-sources
description: Present unresolved source pages for user completion before embedding.
---

# Resolve Unclear Sources

Use this after all possible Source Processing work and before embedding. Read only `unresolved` records in `ocr/corrections.jsonl`. A queued page, low OCR confidence, or missing `corrected` record returns to visual Source Processing; it is not a user item. If no unresolved records exist, continue to Embedding.

Create or refresh and open `work/UNREADABLE_PAGES.md`. Keep it concise: one bullet per item with an exact original page or file link, the reason text is unavailable, and the needed response.

Offer the user a clearer original under `sources/` or a complete transcription under the item's **User-supplied text** heading. Never change the original. Do not guess, repair, or silently omit text.

When the user supplies text, record its complete transcription as `corrected` in the source's `ocr/corrections.jsonl`, publish canonical text with `ocr-source.py --complete-review`, and refresh the affected summaries and corpus records. Do not embed until all required text is resolved. If the user explicitly skips Resolve Unclear Sources, keep the source unembedded and label later work partial.

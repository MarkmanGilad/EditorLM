---
name: resolve-unclear-sources
description: Cloud-managed workflow for presenting unresolved source pages and recording the user decisions needed before embedding. Use when processing found unreadable, unclear, or incomplete pages.
---

# Resolve Unclear Sources

Use this after Source Processing and before embedding. Read only completed unresolved results through `editorlm_get_source_unresolved_pages`. A pending review item returns to visual Source Processing. Low OCR confidence alone is not a user item. If no unresolved records exist, continue to Embedding.

Create or refresh and open `work/UNREADABLE_PAGES.md`. Keep it concise: one bullet per item with an exact original page or file link, the reason text is unavailable, and the needed response.

Offer the user a clearer original under `sources/` or a complete transcription under the item's **User-supplied text** heading. Never change the original. Do not guess, repair, or silently omit text.

When the user supplies text, submit its complete transcription as `corrected` with `editorlm_submit_source_page_review`, then publish canonical text with `editorlm_complete_source_review` and refresh the affected summaries and corpus records. Do not embed until all required text is resolved. If the user explicitly skips Resolve Unclear Sources, keep the source unembedded and label later work partial.

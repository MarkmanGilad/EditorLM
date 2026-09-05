---
name: resolve-unclear-sources
description: Cloud-managed workflow for presenting unresolved source pages and recording the user decisions needed before embedding. Use when processing found unreadable, unclear, or incomplete pages.
---

# Resolve Unclear Sources

## 1. Find unresolved pages

1. Use after Source Processing and before embedding.
2. Call `editorlm_get_source_unresolved_pages` only for completed unresolved results.
3. Return pending review items to visual Source Processing.
4. Continue to Embedding if no unresolved records exist.

## 2. Ask for resolution

1. Create and open `work/UNREADABLE_PAGES.md`.
2. Use one bullet per item: original link, reason, and needed response.
3. Offer a clearer original or a complete transcription.
4. Never change originals or guess missing text.

## 3. Publish

1. Submit supplied text as `corrected`, then call `editorlm_complete_source_review`.
2. Load `editorlm-corpus` before refreshing records.
3. Do not embed until required text resolves.
4. If skipped: keep unembedded and label later work partial.

## 4. Hand off

- Ask for the exact clearer page or transcription listed in `work/UNREADABLE_PAGES.md`.
- After receiving it, resume approved processing, summaries, corpus updates and embedding before replying.
- Do not ask separately whether to embed.
- When the relevant scope is ready, recommend Evidence Review.
- If the user skips a page, keep the scope partial. Do not repeat the request or claim completion.

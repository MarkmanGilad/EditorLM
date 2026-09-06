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

For handwriting not yet inspected in close-up, follow the included Handwriting Transcription skill through visual Source Processing before requesting user completion. A technical display failure is not evidence that the source is unreadable. The completion-document procedure below applies equally to printed, handwritten, and mixed sources.

## 2. Ask for resolution

- For any unresolved source text, printed or handwritten, create and open editable `work/UNREADABLE_PAGES.md` as a user completion document, not merely a list of problems. Group it by original source and page; preserve any user additions when updating it.
- Include each page's reliably recovered transcription, preserving completed corrections. Mark each remaining gap in place as `[TO COMPLETE: short reason]`, in the user's language; never guess.
- Link each section to its original page using `vscode://editorlm.editorlm/open-pdf?path=<URL-encoded project-relative PDF path>&page=<1-based page>` (or the original image), so the user can open both side by side.
- Tell the user to open the linked original beside this document and replace only the marked gaps; do not request retyping text already recovered. If nothing is readable, mark the whole page. Offer a clearer original as an alternative, without modifying originals.

## 3. Publish

1. Merge the user's additions with the retained transcription; submit the complete page text as `corrected`, then call `editorlm_complete_source_review`.
2. Load `editorlm-corpus` before refreshing records.
3. Do not embed until required text resolves.
4. If skipped: keep unembedded and label later work partial.

## 4. Hand off

- Ask the user to complete the marked gaps in `work/UNREADABLE_PAGES.md` or supply the corresponding clearer page.
- After receiving it, resume approved processing, summaries, corpus updates and embedding before replying.
- Do not ask separately whether to embed.
- When the relevant scope is ready, recommend Evidence Review.
- If the user skips a page, keep the scope partial. Do not repeat the request or claim completion.

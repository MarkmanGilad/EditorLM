---
name: source-processing
description: Process an approved source scope into local summaries, navigation, and embedding-ready records.
---

# Source Processing

Turn an approved source into readable text, a neutral source summary, and a Project-Subject summary.

For an unscoped request, use the Project Subject, source registry, and corpus map to propose the smallest useful scope and wait for approval. A direct request to process one registered source approves only that source.

Complete the approved scope without stopping for interim approval. For an exceptionally large scope, ask once before starting whether to complete it in one continuous run.

## 1. Make the source readable

Read a text source directly. For another supported format, use the matching tool in `.editorlm/tools/README.md`. Save parsed text and its location map under `.editorlm/processed/<source-id>/`; preserve original page, sheet, slide, paragraph, or row structure so later summaries and drafts can point back to the source.

For a scanned or text-heavy image, run OCR first. If it queues a page for review, follow [targeted-visual-verification.md](references/targeted-visual-verification.md), then return here.

Record any unreadable page or visual limitation; never guess it, and create or refresh `work/UNREADABLE_PAGES.md`, listing the source, an exact link to its original page or image, the reason text could not be produced, and a place for user-supplied text. Tell the user they can add the missing text there or add a clearer copy under `sources/`; remove an entry once its text is resolved.

## 2. Create summaries and navigation

From the same readable text, create or refresh both files for every approved source:

- `.editorlm/knowledge/documents/<source-id>/GENERAL_SUMMARY.md` describes the source neutrally, including important facts, structure, qualifications, and original locations.
- `.editorlm/knowledge/documents/<source-id>/task_summaries/PROJECT_SUBJECT.md` explains what supports, qualifies, contradicts, or leaves gaps in the current Project Subject, with original locations for every material point. Refresh it in place when the Project Subject changes; it always names the current Project Subject, not a history of past ones.

For an exceptionally long source, first split its canonical text at coherent headings or physical boundaries into 5,000–10,000-token section files under `.editorlm/processed/<source-id>/sections/`. Preserve complete ordered coverage and create `DOCUMENT_MAP.md`. For each section, create both summaries under `.editorlm/knowledge/documents/<source-id>/sections/<section-id>/`; then synthesize the two document summaries with links to sections and original locations.

## 3. Finish the scope

Complete the approved scope before moving to an evidence map, draft, or other downstream artifact. Update `CORPUS_MAP.md`, then embed each completed source. Add `editorlm_source_processed: sources/path/to/file.ext` only after that source's conversion, visual checks, and summaries are complete. When the approved scope is complete and recorded, add `editorlm_source_processing: complete` to `CORPUS_MAP.md`.

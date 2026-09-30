---
name: editorlm-evidence-assessment
description: Identify material evidence gaps. Use when the user requests a separate assessment of missing, unresolved, outdated, or insufficient evidence.
---

# Evidence Assessment

## Purpose

Identify material evidence gaps relevant to the current task:

1. Source content left unresolved during processing.
2. Referenced originals missing from the corpus.

If relevant gap findings or proposed examinations are recorded in an existing document, use them for navigation and verify them against the sources. This skill provides a separate detailed assessment when requested.

## Expected document

- Create the configured `Evidence gaps` path only when material gaps are found.
- If a gap document already exists, update it instead of creating another file. Open created or updated documents with `editorlm_open_project_file` unless declined.
- Remove verified resolved gaps. Record closure in chat or `WORK_LOG.md`, never in this document.
- Keep only open gaps; if none remain, report this in chat without creating a document or adding a no-gaps entry.

For each gap, include:

- What is missing and why it matters.
- A link to the existing source indicating the gap, using the citation contract in `shared.source-references`.
- For unresolved content, identify its location in the original for the user to inspect; use a page link where supported.
- How to complete it.

## Related guidance

- Medical documents: follow `evidence.medical-gaps`.
- Corpus navigation: follow `editorlm-corpus`.
- Source citations: follow `shared.source-references`.

## Gap identification rules

- Find unresolved processing content through `editorlm_get_source_review_queue` (`item_type: all`, `status: all`) for each relevant source, chosen through `editorlm-corpus`; follow `nextCursor` until null.
- Flag missing cited originals only when material to the current task. Apply this equally to articles, legal sources and other evidence. Do not collect incidental citations or follow every citation chain.
- Check registration and processing status before declaring an original absent. A registered but unprocessed source is unexamined, not missing.
- Pending or deferred review is not automatically an evidence gap; assess materiality without reopening declined work.
- Unresolved content does not establish that evidence is absent or irrelevant. Preserve that uncertainty.

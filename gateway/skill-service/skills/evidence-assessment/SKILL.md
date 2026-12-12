---
name: editorlm-evidence-assessment
description: Identify material evidence gaps. Use when the user requests a separate assessment of missing, unresolved, outdated, or insufficient evidence.
---

# Evidence Assessment

## Separate assessment

Create a detailed assessment only on request. Use existing findings and proposed examinations for navigation. Check unresolved content and missing, outdated or insufficient evidence against the sources.

- Use the configured `Evidence gaps` path for open material gaps. Update the same file if it exists. Remove only confirmed resolutions, preserving unrelated user text. Record closures in chat or `WORK_LOG.md`.
- If no gaps remain, say so in chat. Do not create a file, delete an existing file or add a no-gaps entry.
- Open new or updated files with `editorlm_open_project_file` unless declined and report the name and folder.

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

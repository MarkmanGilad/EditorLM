---
name: draft
description: Cloud-managed workflow for writing, revising, expanding, or restructuring a source-grounded document. Use when the user asks to draft, rewrite, improve, or organize project writing.
---

# Draft

- Follow [Working references and delivery](../draft/references/source-references.md).

## 1. Prepare

1. At each new writing or revision request, check `editorlm_project_status` or `editorlm_get_source_processing_status` for every source the request relies on, including the plan's per-section sources. Apply Valid portions of sources in the workflow, including its single notice for pending mandatory reviews. Continue from valid canonical text, including unreviewed OCR, without extra approval for partial material; qualify conclusions affected by uncertainty.
2. Read the requested document and its plan or gap review when they exist.
3. Apply Approval and continuation in the workflow; draft the requested document without creating an unrequested plan, gap review or verification report.
4. Read one chosen example from `sources/examples/` only after user selection.
5. An outline is sufficient when the requested section’s purpose, scope and expected depth are clear from the document and user instructions; do not require a separate section plan.
6. If a material writing decision is unclear, ask one focused question; recommend further planning only when needed to resolve it.

## 2. Draft

1. Read the document, approved starters or examples, and the current canonical passages and their valid original locations through the source tools.
2. Create or update a named Markdown file under `work/`; never use `DRAFT.md`.
3. Draft one section or propose one or two broad revisions unless the user requests all-at-once work.
4. Preserve requested structure and style; examples and starters are not evidence.
5. Use Finalize for an explicitly requested DOCX or PPTX.
6. For Hebrew Markdown, read [Hebrew HTML and print direction](../finalize/references/hebrew-html.md).

## 3. Verify and respond

1. Ground every material claim in an original with a direct precise link.
2. Mark uncertainty; never invent citations, quotations, pages, links, or references.
3. Report and open the file.
4. For a partial draft, ask review of the current section before the next section.
5. For a complete draft, recommend Review and Verify.
6. Honor approved all-at-once work; do not add section-by-section pauses.
7. Report missing evidence needed for the section; do not issue a blanket warning for unrelated incomplete portions.

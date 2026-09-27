---
name: editorlm-draft
description: Write, revise, expand, or restructure a source-grounded document. Use when the user asks to draft, rewrite, improve, or organize project writing.
---

# Draft

## Working document

Write the document as Markdown at `work/<document-id>.md` with a descriptive name; never `DRAFT.md`. When revising, keep the existing name. An optional plan (the configured `Plan` path pattern), any requested verification report and every export share the same `<document-id>`. Write what the user requested. The current request prevails over any existing plan; do not create or update a plan merely to draft or revise the document. If a material writing decision is unclear, ask one focused question instead of deciding for the user.

## Offer planning before writing

Always briefly recommend planning before drafting, unless it has already been offered or decided for this document. Create a plan only after an explicit planning request or acceptance of that offer. A writing request, silence or lack of approval never authorizes a plan.

- If planning is requested or accepted, load `editorlm-plan`, create the plan, and ask for review. Permission to create a plan is separate from approval of its contents; do not call it approved until the user approves it. If the user explicitly waives review of an authorized plan, continue requested writing without claiming approval.
- If planning is not approved, declined, or the user asks to write now or without a plan, continue the requested document directly. Do not load Plan or create a plan file, substitute outline, or hidden working plan. Do not ask again after a decision to skip planning.
- If a relevant plan already exists, read it as context. Follow the current request; an unapproved plan does not block direct writing or authorize plan changes. Revise a plan only when requested or approved. Ask a focused question only for a material unresolved writing decision.

## Find supporting material

- At each new writing or revision request, check `editorlm_project_status` or `editorlm_get_source_processing_status` for every source the request relies on, including the plan's per-section sources. Give one notice of pending mandatory reviews or missing canonical text, then continue from current summaries or valid canonical text, including unreviewed OCR where usable, and qualify conclusions affected by uncertainty.
- Read a starter or example from `sources/` only when the user chose it; preserve the requested structure and style, and never copy its content or cite it as evidence.
- Load `editorlm-corpus`. Use the registered sources and descriptions in `.editorlm/knowledge/corpus/CORPUS_MAP.md` to locate relevant canonical passages through the managed source tools. If a current, relevant summary exists, use its headings, content and links under Workflow's evidence-use rule.
- Read what the requested part needs, not every source or summary.
- Existing `work/` documents (project subject, plan, the evidence-gap document, medical documents such as the medical classification document and the integrated medical summary, research answers, any other) organize evidence already found and point to its sources; cite the original passage, not the work document.
- Read canonical text in bounded ranges suited to the evidence needed for the requested part.
- `semantic_search_sources` may be used on the indexed scope; finding nothing does not prove that evidence is absent.
- If a current, relevant summary exists, its supported facts and figures may be reused under Workflow's evidence-use rule. Exact quotations require checked wording and source locations; search results alone do not support claims.
- Distinguish interpretation from fact. Qualify claims affected by a gap or uncertainty; a gap unrelated to the requested part needs no warning.

## Clickable citations

Place a clickable original-source reference beside each source-based passage; one passage citation may cover its supported claims. Load `shared.source-references` before creating or changing citations.

## Language and format

For Hebrew or mixed-direction Markdown, load `shared.hebrew` before writing.

Markdown is the working format. When another format is requested, finish the Markdown first and hand over to `editorlm-finalize` in the same task with the same document ID. Exception: an existing DOCX, PPTX, PDF or HTML document is edited through Finalize's route for its format, not converted to Markdown and back.

## Corrections to an existing document

For many corrections to an existing user-facing working or deliverable document, start at the beginning: present one concrete correction, wait for approval, apply it, then present the next. If the user asks to apply all corrections together, initially or later, complete the remaining corrections without further approvals. Do not ask again for a specific correction already approved. This rule does not apply to plans or internal records.

## Handoff

Open the document with `editorlm_open_project_file`, report the file name and the `work/` folder, and state only checks you actually performed. Ask the user to review the result. When creating a new document, do not stop midway for section review unless requested; revisions follow the correction rule above. For a complete draft, recommend Document Review.

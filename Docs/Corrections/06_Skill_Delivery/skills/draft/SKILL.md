---
name: draft
description: Write, revise, expand, or restructure a source-grounded document. Use when the user asks to draft, rewrite, improve, or organize project writing.
---

# Draft

## Working document

Write the document as Markdown at `work/<document-id>.md` with a descriptive name; never `DRAFT.md`. When revising, keep the existing name. The plan (`work/<document-id>.PLAN.md`), any requested verification report and every export share the same `<document-id>`. Write what the user requested within the plan. The current request prevails over the plan; when they differ, update the plan to match the request, note the change in it, and continue. If a material writing decision is unclear, ask one focused question instead of deciding for the user.

## Plan before writing

A document plan is required before writing; its review by the user may be waived.

1. If `work/<document-id>.PLAN.md` exists, read it and follow its structure, requirements and evidence needs for the requested part. A plan whose review is neither recorded as done nor waived is pending: ask the user to review it or waive review, then continue as in the routes below.
2. If not, tell the user and ask one question: plan and review first, or write now without plan review. Wait for the answer.
   - Plan with review: load `editorlm-plan`, create the plan, ask the user to review it, and write only after the review.
   - Write now, or the user already asked to write without a plan: say that you will create a working plan and continue immediately. Load `editorlm-plan`, create the plan, record in it that review was waived, and continue to writing without asking again. Never present that plan as user-approved.

## Find supporting material

- At each new writing or revision request, check `editorlm_project_status` or `editorlm_get_source_processing_status` for every source the request relies on, including the plan's per-section sources. Give one notice of pending mandatory reviews or missing canonical text, then continue from valid canonical text, including unreviewed OCR, and qualify conclusions affected by uncertainty.
- Read a starter or example from `sources/` only when the user chose it; preserve the requested structure and style, and never copy its content or cite it as evidence.
- Load `editorlm-corpus`. Usual route: source descriptions in `.editorlm/knowledge/corpus/CORPUS_MAP.md` → the relevant sources → the headings of each source's `GENERAL_SUMMARY.md` → the relevant general or context-summary sections → the passages they point to, read with `editorlm_read_source_text` with enough context to interpret them. The returned text is numbered lines only; original locations and page links come from `editorlm_get_source_line_metadata` for those line numbers.
- Read what the requested part needs, not every source or summary.
- Existing `work/` documents (project subject, plan, `EVIDENCE_GAPS.md`, medical documents such as `MEDICAL_EVIDENCE.md` and `MEDICAL_SUMMARY.md`, research answers, any other) organize evidence already found and point to its sources; cite the original passage, not the work document.
- A source without a summary (missing or waived): search its canonical text directly within a bounded range.
- `semantic_search_sources` may be used on the indexed scope; finding nothing does not prove that evidence is absent.
- Facts, figures and quotations come only from passages actually read; summaries and search results only lead to them.
- Distinguish interpretation from fact. Qualify claims affected by a gap or uncertainty; a gap unrelated to the requested part needs no warning.

## Clickable citations

Every material claim based on a source gets an adjacent clickable reference to the original. Load `shared.source-references` before creating or changing citations.

## Language and format

For Hebrew or mixed-direction Markdown, load `shared.hebrew` before writing.

Markdown is the working format. When another format is requested, finish the Markdown first and hand over to `editorlm-finalize` in the same task with the same document ID. Exception: an existing DOCX, PPTX, PDF or HTML document is edited through Finalize's route for its format, not converted to Markdown and back.

## Corrections to an existing document

For many corrections to an existing user-facing working or deliverable document, start at the beginning: present one concrete correction, wait for approval, apply it, then present the next. If the user asks to apply all corrections together, initially or later, complete the remaining corrections without further approvals. Do not ask again for a specific correction already approved. This rule does not apply to plans or internal records.

## Handoff

Open the document with `editorlm_open_project_file`, report the file name and the `work/` folder, and state only checks you actually performed. Ask the user to review the result. When creating a new document, do not stop midway for section review unless requested; revisions follow the correction rule above. For a complete draft, recommend Document Review.

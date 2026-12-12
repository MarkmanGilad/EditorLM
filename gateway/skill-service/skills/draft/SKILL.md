---
name: editorlm-draft
description: Write, revise, expand, or restructure a source-grounded document. Use when the user asks to draft, rewrite, improve, or organize project writing.
---

# Draft

## Working document

Use a descriptive `work/<document-id>.md`, never `DRAFT.md`. Keep an existing name. Use the same ID for the configured `Plan`, verification report and exports. Read any relevant plan as context. The current request takes precedence, even when a plan is unapproved. Ask one focused question only for a material unresolved decision.

## Offer planning before writing

- For a new document or medical argument with no planning decision, offer a written plan once and wait. Include any readiness warning in that message.
- On a request or acceptance, load `editorlm-plan`. Continue requested writing after plan review or explicit waiver.
- If the user declines, says "write now" or asks to skip planning, proceed directly. Do not ask again or create a substitute outline or hidden plan. Drafting and revision alone never authorize a plan change.

## Find supporting material

- Before writing or revising, check `editorlm_project_status` or `editorlm_get_source_processing_status` for relevant sources, including a plan’s per-section sources. Apply Workflow step 4 and its Complete approved source processing rule.
- Use a starter or example only when selected. Copy a starter into `work/` before editing. Reuse only authorized content. Preserve examples as style or structure references.
- Load `editorlm-corpus`. Use descriptions in `.editorlm/knowledge/corpus/CORPUS_MAP.md` and relevant work documents (plans, gap findings, medical classification or summaries) to locate original passages. Cite the source, never the work document.
- Read bounded ranges of relevant canonical text with managed tools. Use `semantic_search_sources` for navigation within indexed coverage. An empty search cannot establish absence.
- Check quotations and locations against the source. Distinguish facts from interpretation. Qualify only claims affected by uncertainty or missing evidence.

## Clickable citations

Place a clickable original-source reference beside each source-based passage; one passage citation may cover its supported claims. Load `shared.source-references` before creating or changing citations.

## Language and format

For Hebrew or mixed-direction Markdown, load `shared.hebrew` before writing and apply Workflow's Hebrew Markdown checks.

For a new non-Markdown deliverable, finish the Markdown, then use `editorlm-finalize` in the same task with the same ID. Edit existing Word, Excel or PowerPoint files through the project's Office tools. For existing PDF or HTML, follow Finalize. Never round-trip an existing deliverable through Markdown.

## Revisions and handoff

Follow Workflow's Revisions rule. Finish a new draft without pausing for section review unless requested. Open the result with `editorlm_open_project_file` unless declined. Report the file name and folder, the checks performed and any limitations. Ask the user to review it. Recommend Document Review for a complete draft.

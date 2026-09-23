---
name: medical-committee-argument
description: Write a concise medical-committee or insurance argument from the user's request and source evidence, using current medical summaries or classification when available. Use for committee arguments, medical claims or assessment submissions.
---

# Medical Committee Argument

Use the user's request and relevant current source evidence to develop the argument. Load `editorlm-corpus` to locate sources; use bounded canonical reads and semantic retrieval within the selected scope. If a current medical summary or classification exists, use its relevant structure, findings, provision matches and links under Workflow's evidence-use rule. Preserve uncertainty, chronology and any currency warning; undated findings do not establish persistence. Flag known changes affecting the conclusions. Load `shared.source-references` before creating or changing citations, checking original passages or looking up an original link.

Before writing the argument, load `editorlm-plan` and create `work/<document-id>.PLAN.md` from the user's request and located evidence, using relevant current medical artifacts when available. Make the proposed structure, committee, requested outcome and relevant period clear. Present the plan and ask for explicit user approval; wait for that approval before drafting. Apply requested plan changes and present the updated plan for approval. Reuse an already approved plan if it still matches the request. Draft's option to waive plan review does not apply here.

After approval, write `work/<document-id>.md` under Draft's file and revision rules. Keep it short; the user's instructions override these writing defaults.

## Regulation matching

When the Project Subject or request includes statutory assessment, load the declared `medical.regulation-matching` reference before matching provisions or checking their relationships. Apply it to the requested argument, using current verified matches in available medical documents.

## Argument emphasis

- Emphasize evidence supporting the highest defensible disability, explicitly noting recovery or resolution. Present any proposed percentage as the claim, not a committee determination.
- Add a lower section listing documents indicating lower disability, with original links and implications.
- Focus material gaps on documents and examinations needed for full recognition. If current medical documents or `work/EVIDENCE_GAPS.md` contain relevant findings, reuse them under Workflow's evidence-use rule without repeating an assessment or creating another gap document.

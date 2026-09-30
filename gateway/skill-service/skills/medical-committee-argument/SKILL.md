---
name: editorlm-medical-committee-argument
description: Write a concise medical-committee or insurance argument from the user's request and source evidence, using current medical summaries or classification when available. Use for committee arguments, medical claims or assessment submissions.
---

# Medical Committee Argument

Use the user's request and relevant current source evidence to develop the argument. Load `editorlm-draft`; apply Find supporting material for evidence without starting another writing route. If a current medical summary or classification exists, use its relevant structure, findings, provision matches and links under Draft’s Find supporting material section. Preserve uncertainty, chronology and any currency warning; undated findings do not establish persistence. Flag known changes affecting the conclusions. Load `shared.source-references` before creating or changing citations, checking original passages or looking up an original link.

Apply Draft's planning rule. For an authorized plan, use the request and located evidence, including relevant current medical artifacts when available; make the structure, committee, requested outcome and relevant period clear.

Write `work/<document-id>.md` under Draft's file and revision rules. Keep it short; the user's instructions override these writing defaults.

## Regulation matching

When the request or plan includes statutory assessment, load the declared `medical.regulation-matching` reference before matching provisions or checking their relationships. Apply it to the requested argument, using current verified matches in available medical documents.

## Argument emphasis

- When using the medical classification or summary, check each relevant impairment for material evidence omitted from the argument and justify any deliberate omission.

- Emphasize evidence supporting the highest defensible disability, explicitly noting recovery or resolution. Present any proposed percentage as the claim, not a committee determination.
- Add a lower section listing documents indicating lower disability, with original links and implications.
- Focus material gaps on documents and examinations needed for full recognition. If current medical documents or the configured `Evidence gaps` path contain relevant findings, reuse them under Draft’s Find supporting material section without repeating an assessment or creating another gap document.

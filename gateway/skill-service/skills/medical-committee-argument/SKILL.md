---
name: editorlm-medical-committee-argument
description: Write a concise medical-committee or insurance argument from the user's request and source evidence, using current medical summaries or classification when available. Use for committee arguments, medical claims or assessment submissions.
---

# Medical Committee Argument

Load `editorlm-draft`. Apply its planning, file, revision and language rules to this argument. Use Find supporting material without starting a separate draft. Reuse relevant current medical summaries or classification, including provision matches and links. Preserve uncertainty, chronology and currency warnings. Undated findings do not establish persistence. Flag changes affecting conclusions. Load `shared.source-references` before checking originals or creating or changing citations or links.

For an authorized plan, identify the structure, committee, requested outcome and relevant period using the request and located evidence.

Write a concise `work/<document-id>.md`. The user's instructions override writing defaults.

## Regulation matching

When the request or plan includes statutory assessment, load the declared `medical.regulation-matching` reference before matching provisions or checking their relationships. Apply it to the requested argument, using current verified matches in available medical documents.

## Argument emphasis

- When using the medical classification or summary, check each relevant impairment for material evidence omitted from the argument and justify any deliberate omission.

- Emphasize evidence supporting the highest defensible disability, explicitly noting recovery or resolution. Present any proposed percentage as the claim, not a committee determination.
- Add a lower section listing documents indicating lower disability, with original links and implications.
- Focus material gaps on documents and examinations needed for full recognition. If current medical documents or the configured `Evidence gaps` path contain relevant findings, reuse them under Draft’s Find supporting material section without repeating an assessment or creating another gap document.

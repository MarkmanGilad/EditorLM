---
name: medical-committee-argument
description: Write a concise medical-committee or insurance argument from the existing medical summary. Use for committee arguments, medical claims or assessment submissions.
---

# Medical Committee Argument

Use `work/MEDICAL_SUMMARY.md` as correct, retaining its structure, findings, provision matches, links and currency warning. Preserve uncertainty and chronology; undated findings do not establish persistence. If absent, offer to prepare it through `editorlm-medical-evidence-classification`. Flag known changes affecting its conclusions. Check originals only for implausible content or at the user's request; load `shared.source-references` then, or to look up a missing original link without rechecking the source.

Before writing the argument, load `editorlm-plan` and create `work/<document-id>.PLAN.md` from the existing medical summary and the user's request. Make the proposed structure, committee, requested outcome and relevant period clear. Present the plan and ask for explicit user approval; wait for that approval before drafting. Apply requested plan changes and present the updated plan for approval. Reuse an already approved plan if it still matches the request. Draft's option to waive plan review does not apply here.

After approval, write `work/<document-id>.md` under Draft's file and revision rules. Keep it short; the user's instructions override these writing defaults.

Differences from the summary:

- Emphasize evidence supporting the highest defensible disability, explicitly noting recovery or resolution. Present any proposed percentage as the claim, not a committee determination.
- Add a lower section listing documents indicating lower disability, with existing links and implications.
- Focus existing gaps on documents and examinations needed for full recognition, reusing the summary and any `work/EVIDENCE_GAPS.md` without repeating the assessment or creating another gap document.

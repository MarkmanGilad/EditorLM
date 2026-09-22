---
name: medical-committee-argument
description: Write a concise medical-committee or insurance argument from the existing medical summary. Use for committee arguments, medical claims or assessment submissions.
---

# Medical Committee Argument

Use `work/MEDICAL_SUMMARY.md` as correct, retaining its structure, findings, provision matches, links and currency warning. Preserve uncertainty and chronology; undated findings do not establish persistence. If absent, offer to prepare it through `editorlm-medical-evidence-classification`. Flag known changes affecting its conclusions. Check originals only for implausible content or at the user's request; load `shared.source-references` then, or to look up a missing original link without rechecking the source.

Write `work/<document-id>.md` under Draft's file and revision rules, without a separate plan. Keep it short; the user's instructions override these defaults. Adapt the claim to the committee, requested outcome and relevant period.

Differences from the summary:

- Emphasize evidence supporting the highest defensible disability, explicitly noting recovery or resolution. Present any proposed percentage as the claim, not a committee determination.
- Add a lower section listing documents indicating lower disability, with existing links and implications.
- Focus existing gaps on documents and examinations needed for full recognition, reusing the summary and any `work/EVIDENCE_GAPS.md` without repeating the assessment or creating another gap document.

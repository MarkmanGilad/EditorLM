---
name: medical-evidence-classification
description: Cloud-managed workflow for organizing approved medical evidence by impairment before a summary, assessment, or committee argument. Use when the user asks to classify medical findings, impairments, or relevant disability criteria.
---

# Medical Evidence Classification

## 1. Scope

1. Load `editorlm-corpus` and check the approved scope in `CORPUS_MAP.md`.
2. Process missing sources first unless the user explicitly requests a labeled partial result.

## 2. Classify

1. Read [Impairment Schedule](references/impairment-schedule.md).
2. Search `search_impairment_schedule` with minimum clinical terms and `view: structured`.
3. Never send identifiers, narratives, or document text.
4. Retrieve each plausible `provision_id` before comparison.
5. Request source wording only when needed.

## 3. Record

1. Update `MEDICAL_REFERENCES_BY_IMPAIRMENT.md` with provision IDs, original links, and exact locations.
2. Keep supporting, contrary, and uncertain facts separate and date-ordered.
3. Update `IMPAIRMENT_SUMMARY.md` with documented, contrary, and missing material.
4. Do not diagnose, select a percentage, or infer unmet criteria.

## 4. Reuse

1. Reuse these records for later medical work.
2. Obtain approval for an agent-chosen annex list.

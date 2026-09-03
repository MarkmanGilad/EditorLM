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

1. For every impairment, identify **all** processed documents that materially support, contradict, qualify, or clarify it; do not select a representative document only.
2. Update `MEDICAL_REFERENCES_BY_IMPAIRMENT.md` with a complete `Relevant documents` list for that impairment. Include every document once, with its original link and all material exact locations; one document may appear under multiple impairments.
3. Add a concise factual digest from each listed document. Keep supporting, contrary, and uncertain facts separate and date-ordered.
4. Update `IMPAIRMENT_SUMMARY.md` only after the references layer is complete. Under each impairment, repeat the complete `Relevant documents` list and synthesize the documented, contrary, and missing material from all of those digests.
5. Do not diagnose, select a percentage, or infer unmet criteria.

## 4. Reuse

1. Reuse these records for later medical work.
2. Obtain approval for an agent-chosen annex list.

---
name: medical-committee-argument
description: Cloud-managed workflow for preparing or revising source-grounded advocacy for Israeli medical committees or insurance assessments. Use when the user asks for a committee argument, medical claim, or assessment submission.
---

# Medical Committee Argument

## 1. Prepare

1. Apply Approval and continuation in the workflow; load `editorlm-medical-evidence-classification` for its scope, coverage, resumption and unavailable-lookup rules.
2. Load `editorlm-corpus`.
3. Read the corpus map and `work/MEDICAL_REFERENCES_BY_IMPAIRMENT.md`; use an existing current impairment summary only as optional navigation, without creating or updating it unless explicitly requested.
4. Check current processing, source summaries under Corpus Map's Summary policy, embedding, coverage versions and absence of progress markers for the approved paths. A valid law/regulation waiver removes only source-summary requirements.
5. Check each impairment’s distinct candidate schedule path and complete `Relevant documents` list; return missing or stale entries to classification. Draft from checked original passages and current relevant index entries under Valid portions of sources; do not claim classification coverage that remains unfinished.
6. Do not duplicate the map or timeline. Apply the workflow passage policy without an additional partial-argument approval; qualify only conclusions materially affected by gaps.

## 2. Define the case

1. Identify decision-maker, procedure, question, decisive date, and requested outcome.
2. For determining medical disability, the impairment schedule in the National Insurance (Determination of Degree of Disability for Work Injuries) Regulations also applies in income-tax medical committees and National Insurance general-disability medical committees.

## 3. Compare law and evidence

1. Use Medical Evidence Classification's distinct verified candidate path for each impairment, including its semantic fallback contract when structured results are empty or ambiguous.
2. Never send patient identifiers or narrative.
3. Compare every structured condition with linked evidence.
4. Request source wording only when needed; quote only `source_text`.
5. For Ministry of Defense work, label this schedule an analogy unless a dedicated schedule exists.
6. Mark missing material **to complete**; assume nothing.

## 4. Ground and qualify

1. Follow [Working references and delivery](../draft/references/source-references.md) for source-line citations and versions. Link impairment navigation to a current summary's stable `editorlm-<id>` anchors when available, otherwise to the evidence index's matching anchors; keep direct evidence citations for factual assertions, dates, quotations and criterion mappings.
2. Cite conditions by provision ID and retain the currency warning.
3. Never present a candidate percentage as the committee's result.
4. Separate source text, user transcription, and uncertain interpretation.
5. Preserve contrary or unclear evidence and gaps.
6. Ask before external legal or policy research.

## 5. Update and deliver

1. Update affected index entries within scope, preserving unchanged sections and normal edit rules. If summary navigation is stale, use the index and originals and report the needed update.
2. Keep user documents under `work/` and internal records under `.editorlm/`.
3. Ask approval for an agent-chosen annex/page list. Do not ask again for approval of a complete exact page list already supplied by the user; follow Evidence Packet for source and page checks.
4. For delivery, load `editorlm-finalize` and its applicable references (`references/hebrew-docx.md` for Hebrew DOCX). Prepare a separate delivery copy only for the managed Markdown creation route; otherwise follow Finalize for direct validation and available visual review. In standalone delivery formats, convert cross-file evidence-index links to plain document/impairment labels unless their targets are included in the deliverable, while retaining converted direct citations. Create plans or verification reports only when requested.

## 6. Hand off

- For a partial section, ask the user to review it before continuing, unless all-at-once work was requested.
- For a complete argument, recommend Review and Verify before Finalize.
- If blocked, ask for the exact missing evidence, case detail, or annex approval.
- Describe limitations of explicitly requested partial work and material gaps affecting submission; do not apply a blanket label solely because another source portion is incomplete.
- After final delivery, ask review of the named output before submission.

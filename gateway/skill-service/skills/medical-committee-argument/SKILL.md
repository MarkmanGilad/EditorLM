---
name: medical-committee-argument
description: Cloud-managed workflow for preparing or revising source-grounded advocacy for Israeli medical committees or insurance assessments. Use when the user asks for a committee argument, medical claim, or assessment submission.
---

# Medical Committee Argument

## 1. Prepare

1. Load `editorlm-medical-evidence-classification` and apply its scope, coverage and resumption rules before summarizing impairments. If the medical lookup is unavailable, direct the user to enable the medical capability in EditorLM for this project and pause medical work.
2. Load `editorlm-corpus`.
3. Read the corpus map, `.editorlm/knowledge/medical/MEDICAL_REFERENCES_BY_IMPAIRMENT.md`, and `work/IMPAIRMENT_SUMMARY.md`. Compare the index's explicit approved paths with current coverage versions and progress markers; complete only missing or stale sources before treating organization as final.
4. Before drafting, verify that each impairment has a distinct candidate schedule path, a complete `Relevant documents` list in the references record, and a summary reflecting all listed documents in the summary record. For any omitted document, new impairment, or provision, return to classification and update references before the summary.
5. Do not duplicate the map or timeline.
6. Create a partial argument only on explicit request.

## 2. Define the case

1. Identify decision-maker, procedure, question, decisive date, and requested outcome.
2. For determining medical disability, the impairment schedule in the National Insurance (Determination of Degree of Disability for Work Injuries) Regulations also applies in income-tax medical committees and National Insurance general-disability medical committees.

## 3. Compare law and evidence

1. Search each impairment with `view: structured` and minimum clinical terms only.
   Use Medical Evidence Classification's regulation RAG fallback when the result is empty or ambiguous; verify every candidate with the structured tool.
2. Never send patient identifiers or narrative.
3. Compare every structured condition with linked evidence.
4. Request source wording only when needed; quote only `source_text`.
5. For Ministry of Defense work, label this schedule an analogy unless a dedicated schedule exists.
6. Mark missing material **to complete**; assume nothing.

## 4. Ground and qualify

1. Follow [Working references and delivery](../draft/references/source-references.md) for source-line citations and versions. Link impairment navigation to the summary's stable `editorlm-<id>` anchors; keep direct evidence citations for factual assertions, dates, quotations and criterion mappings.
2. Cite conditions by provision ID and retain the currency warning.
3. Never present a candidate percentage as the committee's result.
4. Separate source text, user transcription, and uncertain interpretation.
5. Preserve contrary or unclear evidence and gaps.
6. Ask before external legal or policy research.

## 5. Update and deliver

1. Before the argument or annex, update affected evidence entries, then independently recheck the affected summary citations and versions. Do not rewrite unchanged sections or duplicate references lists. The internal index is exempt from incremental edit approvals; user documents retain their normal edit rules.
2. Keep user documents under `work/` and internal records under `.editorlm/`.
3. Ask approval for an agent-chosen annex/page list; do not ask for a complete user list.
4. For delivery, load `editorlm-finalize` and its applicable references (`references/hebrew-docx.md` for Hebrew DOCX). Prepare the separate delivery copy; remove links to the internal index while retaining converted direct citations. Create plans or verification reports only when requested.

## 6. Hand off

- For a partial section, ask the user to review it before continuing, unless all-at-once work was requested.
- For a complete argument, recommend Review and Verify before Finalize.
- If blocked, ask for the exact missing evidence, case detail, or annex approval.
- Label explicitly requested partial work. Do not claim it is ready for submission.
- After final delivery, ask review of the named output before submission.

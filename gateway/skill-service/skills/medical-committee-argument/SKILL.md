---
name: medical-committee-argument
description: Cloud-managed workflow for preparing or revising source-grounded advocacy for Israeli medical committees or insurance assessments. Use when the user asks for a committee argument, medical claim, or assessment submission.
---

# Medical Committee Argument

## 1. Prepare

Use Medical Evidence Classification first, including its bundled Impairment Schedule instructions. Read `CORPUS_MAP.md`, `MEDICAL_REFERENCES_BY_IMPAIRMENT.md`, and `IMPAIRMENT_SUMMARY.md`. Return to Medical Evidence Classification for a new impairment or provision; never duplicate the map or timeline. A partial argument requires an explicit request.

## 2. Define the case

From the documents, identify the decision-maker, procedure, question, decisive date, and requested outcome. Never transfer rules between procedures.

## 3. Compare law and evidence

For each impairment, retrieve its candidate `provision_id` with `search_impairment_schedule` and `view: structured`, using only the minimum diagnosis, function, symptom, or finding and never patient identifiers or narrative. Compare all structured conditions with linked evidence. Request `view: source` or `view: both` only when the user asks for the exact or complete wording or when the original wording is materially needed; quote legal wording only from `source_text`. For Ministry of Defense work, label the schedule as an analogy unless a dedicated schedule exists. Mark missing material **to complete**; assume nothing.

## 4. Ground and qualify

Ground every factual assertion, date, quotation, and criterion mapping in an original source with exact page/location. Cite conditions by provision ID, retain the currency warning, and never present a candidate percentage as the committee's result. Separate source text, user transcription, and uncertain interpretation. Preserve contrary or unclear evidence and gaps. Ask before external legal or policy research.

## 5. Update and deliver

Update the impairment references and summary before the argument or annex. Keep user documents under `work/` and internal records under `.editorlm/`. Approval is required for an agent-chosen annex/page list, not a complete user list. For Hebrew DOCX, use Finalize and its Hebrew reference.

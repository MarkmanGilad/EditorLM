---
name: medical-evidence-classification
description: Cloud-managed workflow for organizing approved medical evidence by impairment before a summary, assessment, or committee argument. Use when the user asks to classify medical findings, impairments, or relevant disability criteria.
---

# Medical Evidence Classification

Use this to organize approved medical evidence by impairment for any purpose. A medical committee is one later use. Check the approved medical source scope in `CORPUS_MAP.md`; process it first unless the user explicitly requests a labeled partial result.

Before classifying, read [Impairment Schedule](references/impairment-schedule.md). For each documented or candidate impairment, search `search_impairment_schedule` using only the minimum diagnosis, affected function, symptom, or relevant finding and `view: structured`; never include a person's name, identifier, medical narrative, or document text. Retrieve every plausible result again by its `provision_id` before comparing its structured conditions with the evidence. Request `view: source` or `view: both` only when the user asks for the exact or complete legal wording or when you materially need the original wording; it is not an automatic verification step.

Create or update `.editorlm/knowledge/medical/MEDICAL_REFERENCES_BY_IMPAIRMENT.md`. Give each impairment its candidate schedule provision IDs and paths, then record concise factual entries with a direct original-source link and exact page/location. Keep supporting, contrary, and uncertain facts separate, and order entries by event or document date. A document may support more than one impairment.

Then create or update `.editorlm/knowledge/medical/IMPAIRMENT_SUMMARY.md`. For every candidate condition, state what is documented, contrary, or missing, with links back to the map and original sources. Do not diagnose, choose a disability percentage, or infer an unmet criterion. The local schedule is navigation support, not a current-law or entitlement determination; ask before web or other-provider research.

For a committee argument, insurance assessment, or another medical document, reuse this map and summary rather than making a second evidence map. For an agent-chosen annex list, obtain approval before building it.

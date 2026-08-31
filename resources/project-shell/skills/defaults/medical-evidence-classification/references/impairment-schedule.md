# Impairment Schedule

Use `search_impairment_schedule` before reading the local files directly. Search first by diagnosis, body system, function, symptom, or measured finding. If useful, narrow by the returned chapter. Retrieve each plausible result again with its `provision_id`; that result contains the complete provision, conditions, percentages, and provenance.

For each impairment, compare every candidate condition with the complete evidence map:

- Record the provision ID and path.
- Link each supporting or contrary fact to its original medical source and exact location.
- State the missing fact or document when a condition is not established.

The managed directory `.editorlm/law/impairment-schedule/` contains: `editorlm_manifest.json` for scope and currency warning; `chapter_description.json` for chapter routing; `statute_no_disability.json` for navigation; `para_ids.json` for stable provision IDs; and `statute_dict.json` for full conditions and percentages. `DisabilityStatue.pdf`, `.docx`, and `.html` are the retained local source copies. Do not describe the schedule as current without a separate legal-currency review, and do not turn a candidate condition or percentage into a conclusion about entitlement.

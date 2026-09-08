# Impairment Schedule

- If `search_impairment_schedule` is unavailable, direct the user to enable the medical capability in EditorLM for this project and pause classification. Semantic fallback below is for empty or ambiguous results from an available tool, not a substitute for activation.
- Keep the candidate provision path separate from the impairment's stable ID in `.editorlm/knowledge/medical/MEDICAL_REFERENCES_BY_IMPAIRMENT.md`; changing a candidate must not change working anchors.

## Semantic fallback

- If structured lookup is empty or ambiguous, check whether the regulations are already embedded in this project. If not, recommend processing and embedding them through `editorlm-source-processing`; wait for approval before adding them.
- Search embedded regulations with `semantic_search_sources`, scoped to their exact registered path under `sources/`.
- Send minimal diagnosis, anatomy, function, symptom, or deficit terms; never patient identifiers or narratives.
- Use the existing project index and billing. Reuse unchanged embeddings. If the user declines, continue structured lookup without regulations RAG.
- Results are navigation candidates, not structured provision records. Verify candidate section IDs with `search_impairment_schedule`; check conditions and source wording before claiming applicability. Explain adapted matches.

Use `search_impairment_schedule` with `view: structured` before reading the retained law source. Search first by diagnosis, body system, function, symptom, or measured finding, never by a person's name, identifier, medical narrative, or document text. If useful, narrow by the returned chapter. Retrieve each plausible result again by its `provision_id`; that result contains the complete structured provision, conditions, percentages, and provenance.

Start classification from the short no-percentage schedule navigation, not from a medical-document topic. Each documented impairment must have a distinct candidate schedule path. If its exact wording has no result, retry with equivalent diagnosis, anatomical, functional, symptom, and deficit terms; select the closest applicable existing path. Do not merge separate impairments or leave one unlinked to a candidate provision.

The structured wording is navigation and classification data, not a quotation from the law. Do not automatically load original-law text for every candidate. When the user asks for the complete or exact wording, or when the original wording is materially needed, retrieve one selected `provision_id` with `view: source` for the local source text alone or `view: both` for separately labelled structured and source results. Quote legal wording only from `source_text`.

For each impairment, compare every candidate condition with the complete evidence map:

- Record the provision ID and path.
- Cite each supporting or contrary fact using the shared source-line and version contract; convert to checked original locations only in the delivery copy.
- State the missing fact or document when a condition is not established.

All structured schedule JSON and deterministic lookup data are protected server assets. The managed local directory `.editorlm/law/impairment-schedule/` contains only the retained `DisabilityStatue.html` source plus a non-JSON source-version marker; it contains no structured schedule JSON, PDF, or Word copy. Do not read the large HTML directly when the bounded `source` view can return the selected provision. Do not describe the retained source or schedule as current without a separate legal-currency review, and do not turn a candidate condition or percentage into a conclusion about entitlement.

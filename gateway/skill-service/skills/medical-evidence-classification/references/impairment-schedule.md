# Impairment Schedule

- If `search_impairment_schedule` is unavailable, direct the user to enable the medical capability in EditorLM for this project and pause classification. Semantic fallback below is for empty or ambiguous results from an available tool, not a substitute for activation.
- Keep the candidate provision path separate from the impairment's stable ID in `work/MEDICAL_REFERENCES_BY_IMPAIRMENT.md`; changing a candidate must not change working anchors.

## Semantic fallback

- Preparation of a registered regulations copy follows Corpus Map's Summary policy. A valid managed waiver requires no summary or extra waiver decision; conversion, embedding, structured lookup and original-wording checks still apply.

- If structured lookup is empty or ambiguous, check whether the regulations are already embedded in this project. If not, recommend processing and embedding them through `editorlm-source-processing`; wait for approval before adding them.
- Search embedded regulations with `semantic_search_sources`, scoped to their exact registered path under `sources/`.
- Send minimal diagnosis, anatomy, function, symptom, or deficit terms; never patient identifiers or narratives.
- Use the existing project index and billing. Reuse unchanged embeddings. If the user declines, continue structured lookup without regulations RAG.
- Results are navigation candidates, not structured provision records. Verify candidate section IDs with `search_impairment_schedule`; check conditions and source wording before claiming applicability. Explain adapted matches.

Use `search_impairment_schedule` with `view: structured` before reading the retained law source. Search first by diagnosis, body system, function, symptom, or measured finding, never by a person's name, identifier, medical narrative, or document text. If useful, narrow by the returned chapter. Retrieve each plausible result again by its `provision_id`; that result contains the complete structured provision, conditions, percentages, and provenance.

Start classification from the short no-percentage schedule navigation, not from a medical-document topic. Each documented impairment must have a distinct candidate schedule path. If its exact wording has no result, retry with equivalent diagnosis, anatomical, functional, symptom, and deficit terms; select the closest applicable existing path. Do not merge separate impairments or leave one unlinked to a candidate provision.

The structured wording is navigation and classification data, not a quotation from the law. Load the selected provision with `view: both` when building its user-facing HTML link; do not load original-law text for discarded candidates. When the user asks for the complete or exact wording, or when the original wording is materially needed, retrieve one selected `provision_id` with `view: source` for the local source text alone or `view: both` for separately labelled structured and source results. Quote legal wording only from `source_text`.

For each impairment, compare every candidate condition with the complete evidence map:

- Show one readable provision path as the clickable `סעיף ליקוי` field; retain the exact `provision_id` only in a hidden Markdown comment, not a duplicate visible label.
- Cite each supporting or contrary fact using the shared source-line and version contract; convert to checked original locations only in the delivery copy.
- State the missing fact or document when a condition is not established.

All structured schedule JSON and deterministic lookup data are protected server assets. The managed local directory `.editorlm/law/impairment-schedule/` contains only the retained `DisabilityStatue.html` source plus a non-JSON source-version marker; it contains no structured schedule JSON, PDF, or Word copy. Do not read the large HTML directly when the bounded `source` view can return the selected provision. Do not describe the retained source or schedule as current without a separate legal-currency review, and do not turn a candidate condition or percentage into a conclusion about entitlement.

## User-facing regulation links

- For the selected provision, use the returned `source_locator.startAnchor` from a successful `view: source` or `view: both` lookup. That read checks the local HTML version and fragment. Do not derive an HTML anchor from the provision ID or invent one.
- From a Markdown file directly under `work/`, link to `../.editorlm/law/impairment-schedule/DisabilityStatue.html#<returned startAnchor>` and label it with the readable provision path after `סעיף ליקוי:`. Resolve the relative path again for documents in other folders. The link opens the retained complete HTML at the corresponding source section; when it is a broader parent section, state that briefly rather than claiming an exact subclause jump.
- Store selected-provision metadata in a hidden `editorlm-provision` JSON comment: exact `provision_id`, readable `label`, project-relative `html_path`, returned `anchor`, and returned `sourceVersion`. Keep these values distinct and refresh them only after the corresponding source lookup.
- Keep the full wording in the linked HTML instead of duplicating the path and technical ID in the document. If lookup or the retained HTML is unavailable, report that the link could not be prepared; never claim a working link or substitute a guessed target.
- The reference checker validates unique HTML id/name anchors; this is a structural check, not actual browser navigation. A successful source extraction separately verifies the source version and fragment. Test opening in the target viewer when available and report any untested navigation honestly.

---
name: medical-evidence-classification
description: Cloud-managed workflow for organizing approved medical evidence by impairment before a summary, assessment, or committee argument. Use when the user asks to classify medical findings, impairments, or relevant disability criteria.
---

# Medical Evidence Classification

## 1. Scope

- Load `editorlm-corpus`. If `search_impairment_schedule` is unavailable, direct the user to enable the medical capability in EditorLM for this project; pause classification without guessed provisions or web fallback.
- Create `work/MEDICAL_REFERENCES_BY_IMPAIRMENT.md` with ordinary file tools on first approved use. This is a user-facing working document, as is `work/IMPAIRMENT_SUMMARY.md`; normal user-document edit rules apply. Index updates within approved source processing or classification continue under that approval; summary writing follows §3C.
- At the index top, keep `Approved scope`: one decoded NFC evidence path per bullet, in a code span. No folders or globs; newly registered files do not extend it.
- Processing approval under a known medical task also approves classification of those exact sources. Add them without another approval; freeze folder scopes to the registered paths included at approval time.
- For later medical work, obtain an explicit scope; a direct request naming the sources already supplies it. Earlier nonmedical processing approval does not.
- Follow [Working references and delivery](../draft/references/source-references.md). Both records use source-line citations and source-version metadata; the reference checker checks technical references, not scope coverage.

## 2. Classify

1. Read [Impairment Schedule](references/impairment-schedule.md) and begin from its short, no-percentage impairment navigation.
2. Create separate impairment headings from that navigation, never from a medical-topic or body-system grouping.
3. For each documented issue, search `search_impairment_schedule` with diagnosis, anatomy, function, symptom, or deficit terms and `view: structured`. Never send identifiers, narratives, or document text.
4. Each documented issue must have its own candidate provision path. Do not merge separate impairments; if no candidate has been found, mark that issue explicitly **to complete**.
5. If structured search is empty or ambiguous, the reference's semantic fallback may navigate the approved embedded regulations. Verify every selected candidate by `provision_id` with `search_impairment_schedule`, explain adapted matches, and request source wording when needed.

## 3. Record

Keep these roles separate:

- `GENERAL_SUMMARY.md`: combined source summary, owned by Source Processing.
- `work/MEDICAL_REFERENCES_BY_IMPAIRMENT.md`: evidence index by impairment; follow §3A.
- `work/IMPAIRMENT_SUMMARY.md`: integrated summary by impairment; follow §3C only.

### A. Organize the evidence

- Review the entire approved processed scope.
- During approved medical source processing, update the index alongside the source summary after each canonical range; only then advance progress. A scaffold is not an update.
- A range with no relevant evidence needs no invented entry.
- Medical organization does not gate source completion or embedding.
- Give each impairment a stable hidden anchor such as `<a id="editorlm-hearing-001"></a>`. Headings contain only the human-readable impairment name, optionally followed by the English term, e.g. `## הפרעות קצב — arrhythmia`; never display the technical numeric suffix or full ID. Preserve existing anchors when cleaning up headings so incoming links keep working. Keep the candidate provision separate; changing a title or provision never changes or reuses the anchor.
- Present the provision once as `סעיף ליקוי: [<readable provision path>](<verified local HTML anchor link>)` under the Impairment Schedule reference. Do not show duplicate path/ID fields or labels such as "verified path" or "verified identifier". Preserve the exact provision ID in a hidden Markdown comment for subsequent lookups. A link identifies the provision; it does not establish applicability or entitlement.
- Preserve unaffected index sections.
- Keep every distinct relevant finding, including supporting, contrary, qualifying and uncertain evidence, material normal results, measurements, dated changes and treatment response.
- Under each impairment, keep `Relevant documents` chronological.
- Give every material visit, test or other event one separate entry.
- Never combine distinct events, even from the same period or with similar findings.
- If an event is relevant to several impairments, repeat it as a separate entry under each.
- Each entry states the date or that it is unknown, document identity, a factual digest of that event only, exact source-line citations and clickable original PDF page links.
- Consolidate copies of the same event; do not count them as independent evidence.
- A list of pages for a period does not replace this chronology.
- Find map entries whose `Duplicate of:` code span equals the current source's exact NFC path. Also read the current source's own `Duplicate of:` line if present, and find entries naming that representative. The representative itself has no such line.
- Do not match cleaned link labels or encoded URLs. Mark and link each approved copy; preserve differing canonical corrections and each version's unique facts.
- A discovered copy outside the scope is not approved for reading.

### B. Coverage and resumption

- The index's `editorlm-source-versions` comment also records full classification coverage. Add a source only after its processing and classification are complete at that version, even when it has no relevant findings. Missing processed entries need classification; unprocessed approved sources return to Source Processing. Apply the workflow's Embedding scope rule separately.
- Immediately after `Approved scope`, keep one marker per source in progress: `<!-- editorlm-medical-progress: {"source":"sources/example.pdf","version":{"sourceId":"<registered-source-id>","versionId":"v1","canonicalRevision":0,"sourceSha256":"<64hex>","canonicalTextSha256":"<64hex>"},"throughLine":245} -->`. Replace the entire `version` object with the exact version returned when read; `canonicalRevision` must be an integer, not a string, and each hash is 64 lowercase hexadecimal characters. The displayed IDs, revision and hashes are illustrative; never invent or retain them instead of the returned values.
- `throughLine` is the end of the continuously classified canonical range, initially 0, not the highest citation. Check the version and do not advance across unread or unclassified gaps.
- Before marking a source's classification complete, reconcile its summary's relevant evidence with its index entries.
- Restore omitted findings, measurements, qualifications and dated changes from their original locations.
- Topic headings, line coverage and valid links alone do not establish evidence coverage.
- Reuse this coverage check at final integration to check cross-source duplicates and chronology.
- Do not repeat a full review after every incremental save.
- Remove the marker and record the coverage version only after classification and this coverage check are complete.
- Never refresh hashes merely to validate intermediate references.
- Before a requested final impairment summary or argument, check current processing and source-summary completion under Corpus Map's Summary policy through source status and embedding for the approved scope, current coverage of every listed path, and absence of progress markers. A valid law/regulation waiver removes only source-summary requirements. Do not require a Markdown corpus completion marker.
- Before handoff, audit every PDF reference in the index and any summary created or updated in this approved task, including existing entries, for a matching clickable original-page link under the shared contract. Bare line citations do not satisfy this requirement.
- This is the skill's check; `editorlm_check_references` does not report missing coverage.
- For requested writing, apply Valid portions of sources in the workflow: use current checked passages and qualify materially affected conclusions without extra partial-artifact approval. Keep unfinished classification coverage recorded; never promote a partially classified source to complete.

### C. Summarize each impairment when requested

- Enter this section only when creating or updating `work/IMPAIRMENT_SUMMARY.md` was explicitly requested or approved, under the workflow’s Approval and continuation.
- For a direct summary request, briefly recommend omitted gap review and proceed without an unrequested review. For an inquiry, follow Returning from an inquiry in the workflow.
- After the coverage check, integrate the available verified evidence for every impairment in the approved summary scope; evaluate material gaps under the workflow passage policy. Revisit original locations for missing details, contradictions or unclear meaning.
- Use the same ID and anchor as the index, unique within each file. Link to `MEDICAL_REFERENCES_BY_IMPAIRMENT.md#editorlm-hearing-001`. "All evidence" links must retain the matching impairment anchor, not only the index filename; restore a missing fragment from the same stable impairment ID when revising existing documents.
- Write an integrated account of condition, course, tests, treatment and response, function, contrary evidence, uncertainty and gaps. Keep direct supporting citations; do not copy the complete document list or chronology. The summary's version comment records cited versions, not coverage.
- Do not diagnose, select a percentage or infer unmet criteria. Reuse current verified passages and state material limitations and gaps. Offer focused clarification for a new question, not another automatic full gap review.

## 4. Reuse

- When a source changes, recheck its affected index entries and citations before updating its index version; preserve unchanged sources and IDs.
- Updating the index does not validate the impairment summary. Recheck and refresh its claims, citations and version only under §3C approval; otherwise report that it may need updating and offer that action.
- Obtain approval for an agent-chosen annex list. Create no unrequested plan or verification document.
- For delivery, follow Finalize. Use `work/IMPAIRMENT_SUMMARY.delivery.md` only for the managed Markdown creation route; an existing artifact or one produced directly with another available generator goes directly to format-specific validation and available visual review. Preserve working Markdown links to the visible evidence index. In standalone delivery formats, convert cross-file index links to plain document/impairment labels unless the target is also included in the deliverable; never turn them into unresolved internal references. Keep direct source citations, converted under the shared delivery contract.

## 5. Hand off

- If blocked, request the exact missing source, wording, or processing approval.
- When classification is complete, report the evidence index and its `work/` folder; include the impairment summary only if created or updated under §3C approval.
- Follow the workflow’s Approval and continuation for the next action; after a requested summary, ask the user to review that file.
- If classification is a substep of an approved argument, continue that work before replying.

---
name: medical-evidence-classification
description: Cloud-managed workflow for organizing approved medical evidence by impairment before a summary, assessment, or committee argument. Use when the user asks to classify medical findings, impairments, or relevant disability criteria.
---

# Medical Evidence Classification

## 1. Scope

- Load `editorlm-corpus`. If `search_impairment_schedule` is unavailable, direct the user to enable the medical capability in EditorLM for this project; pause classification without guessed provisions or web fallback.
- Create `.editorlm/knowledge/medical/MEDICAL_REFERENCES_BY_IMPAIRMENT.md` with ordinary file tools on first approved use. This internal index is exempt from incremental user-document edit approvals; keep `work/IMPAIRMENT_SUMMARY.md` under normal user-document rules.
- At the index top, keep `Approved scope`: one decoded NFC evidence path per bullet, in a code span. No folders or globs; newly registered files do not extend it.
- Processing approval under a known medical task also approves classification of those exact sources. Add them without another approval; freeze folder scopes to the registered paths included at approval time.
- For later medical work, obtain an explicit scope; a direct request naming the sources already supplies it. Earlier nonmedical processing approval does not.
- Follow [Working references and delivery](../draft/references/source-references.md). Both records use source-line citations and source-version metadata; the reference checker checks technical references, not scope coverage.

## 2. Classify

1. Read [Impairment Schedule](references/impairment-schedule.md) and begin from its short, no-percentage impairment navigation.
2. Create separate impairment headings from that navigation, never from a medical-topic or body-system grouping.
3. For each documented issue, search `search_impairment_schedule` with diagnosis, anatomy, function, symptom, or deficit terms and `view: structured`. Never send identifiers, narratives, or document text.
4. If direct wording has no result, retry with equivalent clinical, functional, and anatomical terms and select the closest applicable existing schedule path. Do not merge separate impairments or leave one without a candidate provision path.
5. If structured search remains empty or ambiguous, follow the reference's semantic fallback: search the approved embedded regulations using their exact source path, then verify candidate provision IDs with `search_impairment_schedule`. Explain adapted matches; request source wording when needed.

## 3. Record

### A. Organize the evidence

- Review the entire approved processed scope. During approved medical source processing, update this index alongside the same source's combined summary; medical organization does not gate source completion or embedding.
- Give each impairment a stable ID such as `hearing-001`, included in its heading, and explicit `<a id="editorlm-hearing-001"></a>` anchor. Keep its candidate schedule path separate; changing the title or provision never changes or reuses the ID.
- Search and edit the relevant impairment section, without rewriting the entire index. Keep all materially supporting, contrary, qualifying and clarifying documents, once per impairment; a source may belong to several impairments.
- Keep a chronological `Relevant documents` list: date (or explicitly unknown), document identity, exact source-line citations and factual digest. Preserve uncertain and contrary findings.
- Find map entries whose `Duplicate of:` code span equals the current source's exact NFC path. Also read the current source's own `Duplicate of:` line if present, and find entries naming that representative. The representative itself has no such line.
- Do not match cleaned link labels or encoded URLs. Mark and link each approved copy; do not count copies as independent evidence. Preserve differing canonical corrections and each version's unique facts.
- A discovered copy outside the scope is not approved for reading.

### B. Coverage and resumption

- The index's `editorlm-source-versions` comment also records full classification coverage. Add a source only after its processing and classification are complete at that version, even when it has no relevant findings. Missing processed entries need classification; unprocessed approved sources return to Source Processing and automatic Embedding under existing approval rules.
- Immediately after `Approved scope`, keep one marker per source in progress: `<!-- editorlm-medical-progress: {"source":"sources/example.pdf","version":{"sourceSha256":"<64hex>","canonicalTextSha256":"<64hex>"},"throughLine":245} -->`. Replace placeholders with the read version; each hash is 64 lowercase hexadecimal characters.
- `throughLine` is the end of the continuously classified canonical range, initially 0, not the highest citation. Resume at the next line with necessary overlap after checking the version; recheck progress if the version changed or the marker is unclear. Do not advance across unread or unclassified gaps.
- Remove the marker and record the coverage version only after all that source's entries are classified. Never refresh hashes merely to validate intermediate references.
- Before a final summary, check current processing and summary completion through source status and embedding for the approved scope, current coverage of every listed path, and absence of progress markers. Do not require a Markdown corpus completion marker.
- This is the skill's check; `editorlm_check_references` does not report missing coverage.
- Only an explicitly requested partial artifact may bypass completion; label its exact scope and unfinished processing/classification/embedding.

### C. Summarize each impairment

- After the coverage check, read all evidence entries for one impairment and summarize it in `work/IMPAIRMENT_SUMMARY.md`, then continue to the next. Revisit original locations for missing details, contradictions or unclear meaning.
- Use the same ID and anchor as the index, unique within each file. Link to `../.editorlm/knowledge/medical/MEDICAL_REFERENCES_BY_IMPAIRMENT.md#editorlm-hearing-001`; arguments link to the corresponding summary anchor.
- Write an integrated account of condition, course, tests, treatment and response, function, contrary evidence, uncertainty and gaps. Keep direct supporting citations; do not copy the complete document list or chronology. The summary's version comment records cited versions, not coverage.
- Do not diagnose, select a percentage or infer unmet criteria. Organization and summary writing remain distinct; they may run consecutively without interim approval. Reuse complete current records.

## 4. Reuse

- For later requests, navigate existing summaries and revisit sources selectively; do not reread the entire corpus by default.
- When a source changes, recheck all its entries across impairments and every dependent claim/citation before updating its index version. Independently recheck and refresh its summary version; updating the index does not validate the summary. Preserve unchanged sources and IDs.
- Obtain approval for an agent-chosen annex list. Create no unrequested plan or verification document.
- For delivery, use `work/IMPAIRMENT_SUMMARY.delivery.md` and Finalize. Remove links to the internal index or replace them with plain labels; they cannot become DOCX internal references. Keep direct source citations, converted under the shared delivery contract.

## 5. Hand off

- If blocked, request the exact missing source, wording, or processing approval.
- When classification is complete, ask review of the named impairment summary.
- After review, recommend the next requested medical document or argument.
- If classification is a substep of an approved argument, continue that work before replying.

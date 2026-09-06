---
name: medical-evidence-classification
description: Cloud-managed workflow for organizing approved medical evidence by impairment before a summary, assessment, or committee argument. Use when the user asks to classify medical findings, impairments, or relevant disability criteria.
---

# Medical Evidence Classification

## 1. Scope

1. Load `editorlm-corpus` and check the approved scope in `CORPUS_MAP.md`.
2. Process missing sources first unless the user explicitly requests a labeled partial result.

## 2. Classify

1. Read [Impairment Schedule](references/impairment-schedule.md) and begin from its short, no-percentage impairment navigation.
2. Create separate impairment headings from that navigation, never from a medical-topic or body-system grouping.
3. For each documented issue, search `search_impairment_schedule` with diagnosis, anatomy, function, symptom, or deficit terms and `view: structured`. Never send identifiers, narratives, or document text.
4. If direct wording has no result, retry with equivalent clinical, functional, and anatomical terms and select the closest applicable existing schedule path. Do not merge separate impairments or leave one without a candidate provision path.
5. If structured search remains empty or ambiguous, follow the reference's semantic fallback: search the approved embedded regulations using their exact source path, then verify candidate provision IDs with `search_impairment_schedule`. Explain adapted matches; request source wording when needed.

## 3. Record

### A. Organize the evidence

1. Review the entire approved processed scope. In `MEDICAL_REFERENCES_BY_IMPAIRMENT.md`, record each impairment's candidate schedule path and **all** documents materially supporting, contradicting, qualifying, or clarifying it, not representative documents only.
2. Keep a complete, chronological `Relevant documents` list: date, document identity, original link, all material exact locations, and a concise factual digest. Distinguish supporting, contrary, and uncertain facts. List each document once per impairment; it may belong to multiple impairments.
3. When the same document occurs more than once, explicitly mark the duplication and link every copy. Summarize it once per impairment; copies are not independent evidence. Similar documents are not necessarily duplicates: explain material differences and preserve each version's unique information.

### B. Summarize each impairment

4. Only after checking that organization covers the entire approved scope, read all evidence entries and digests assigned to each impairment and summarize **one impairment at a time** in `IMPAIRMENT_SUMMARY.md`. Revisit original locations for missing material details, contradictions, or unclear meaning.
5. Write a detailed, integrated account of the documented condition, course over time, tests, treatments and response, documented function, contrary or qualifying evidence, uncertainty, and gaps. Include exact supporting references, but do not copy the complete document list or chronology; link the corresponding references section instead.
6. Do not diagnose, select a percentage, or infer unmet criteria. Do not skip organization or merge it with summary writing. Both steps may run consecutively without interim approval. Reuse complete, current organization rather than recreating it; the existing explicit-request exception for a labeled partial result remains.

## 4. Reuse

1. Reuse these records for later medical work.
2. Obtain approval for an agent-chosen annex list.

## 5. Hand off

- If blocked, request the exact missing source, wording, or processing approval.
- When classification is complete, ask review of the named impairment summary.
- After review, recommend the next requested medical document or argument.
- If classification is a substep of an approved argument, continue that work before replying.

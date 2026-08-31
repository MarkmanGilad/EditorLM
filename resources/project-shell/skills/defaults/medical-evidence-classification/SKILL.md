---
name: medical-evidence-classification
description: Organize approved medical evidence by impairment before preparing a summary, assessment, or committee argument.
---

# Medical Evidence Classification

Read and follow the shared language, brevity, approval, evidence, writing, and next-action rules in project `AGENTS.md`.

## When to use this

Use for approved medical-source processing, an impairment evidence map, disability-criterion preparation, or medical-committee preparation.

## Before you start

Before creating any classification artifact, inspect `CORPUS_MAP.md`. If the relevant approved medical-source scope lacks its completion marker or embedding, finish Source Processing first. A user may explicitly request one clearly labeled partial classification; never create one merely because visual review found medical facts.

## Step 1: references map

Create or update `.editorlm/knowledge/medical/MEDICAL_REFERENCES_BY_IMPAIRMENT.md` first. This is an internal evidence map, not a user-facing document.

- Use one heading for each documented or candidate impairment, including its candidate schedule path when known.
- Under it, add concise factual digests with the original file URL, relative source path, and exact page or location.
- A source may appear under every impairment it materially supports; preserve supporting, contrary, and uncertain facts as separate entries.
- Keep entries under each impairment in chronological order by the source event or document date; use an undated section only when no date can be identified.

Do not diagnose, select a disability percentage, or infer an unmet criterion. Use the managed local impairment schedule only to identify candidate criteria and record missing evidence. Local schedule lookup is not an external legal search; searching the web or another provider still requires explicit permission.

## Step 2: impairment summary

Only after the references map exists, create or update `.editorlm/knowledge/medical/IMPAIRMENT_SUMMARY.md`. This is an internal working summary, not a user-facing document. Summarize each impairment from all of its mapped evidence, reopening original sources when a material fact is uncertain. Record established facts, candidate criteria, contradictory evidence, and missing evidence. For a requested assessment, consider every supported candidate criterion from the complete impairment summary and state uncertainty rather than a final entitlement conclusion.

## Feeding a committee packet or argument

For a committee packet or argument, this map is the evidence-selection source: choose the relevant impairment, deduplicate its linked documents and locations, present an exact annex/page list when approval is required, and then hand the map and summary to Medical Committee Argument.


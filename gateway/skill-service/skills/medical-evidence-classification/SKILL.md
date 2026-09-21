---
name: medical-evidence-classification
description: Organize medical evidence by user-chosen topics into a linked classification document, then summarize each topic in a separate summary document. Use under an approved medical task or when asked to organize or summarize medical evidence.
---

# Medical Evidence Classification

## 1. Purpose and outputs

A disordered medical file is handled in two stages that produce two separate documents:

1. `work/MEDICAL_EVIDENCE.md` — the **classification document**: every document sorted under the user's chosen topics, with a clickable contents and a separate chronological summary of each document. Created during the approved medical task.
2. `work/MEDICAL_SUMMARY.md` — the **summary document**: an integrated account of each topic, built from the classification document. Created after classification unless the user asks otherwise (§7).

- Ask the user how to divide the material unless already specified; source summarization can continue meanwhile.
- The classification document is the medical-context output of source summarization: do not create an additional medical-context summary or section. Retain each source's `GENERAL_SUMMARY.md`.
- If a medical-context summary already exists, preserve it and add the classification document alongside it.

## 2. Classification document structure

The document contains these parts, in this order:

1. **Title** — identifies the medical evidence and how it is grouped.
2. **Approved scope** — a level-2 section with this exact heading. It lists the approved source paths, one per line with nothing else on the line, and the per-source progress markers, in the form the `editorlm_check_references` tool description specifies. Read that contract before creating the document.
3. **Contents** — a clickable list of the topics and of the documents under each topic (§3).
4. **Topics** — a section for each topic, containing its document summaries from earliest to latest (§4).
5. **Source summaries (hidden)** — one hidden comment per approved source that has an existing summary (a source not yet summarized or waived from summary gets none), `<!-- editorlm-source-summary: sources/<path> → ../.editorlm/knowledge/documents/<source-directory>/GENERAL_SUMMARY.md -->`, so the agent can reach each source summary for checking; the user sees no summary links, only the original links in the document summaries. Each source summary links back to this document.

Every topic and every document summary has a hidden stable anchor such as `<a id="editorlm-hearing-001"></a>`. Headings show only the readable name; changing a heading or a provision never changes the anchor, and existing anchors are preserved.

## 3. Table of contents structure

Use a table or a consistently formatted list that makes dates and document subjects easy to scan by eye.

| Contents level | Display | Link target |
| --- | --- | --- |
| Topic | Number and readable topic name. | The topic heading. |
| Document within the topic | Date first, then a short descriptive document title, then the doctor or issuing service when known. | The document's summary within this topic. |

A document that belongs to several topics is listed under each of them, each entry linking to the summary within that topic.

## 4. Individual document summary structure

- Treat a medical file as a collection of documents. Each visit, examination or report gets its own summary, even when several share a source file or page.
- Exclude duplicate copies only. Updated reports and corrections stay separate; clarify uncertain duplication before omitting a copy.
- Under each relevant topic, summarize only the document’s findings and context relevant to that topic.

| Content | Required information when available and relevant |
| --- | --- |
| Date | Actual visit, examination or report date and its meaning, at its stated precision; never a print date. Mark unknown dates explicitly and place undated documents separately when chronology is unknown. |
| Document | Descriptive title and document type. |
| Author | Doctor's name, specialty and institution or issuing service. |
| Reason and history | Reason for the visit or test, complaints and relevant history. |
| Main findings | Examination and test results, measurements with units, normal or contrary findings, and documented diagnoses or suspicions with their stated certainty. |
| Treatment and course | Treatment, recommendations, response and changes recorded in this document. |
| Function | Documented limitations. |
| Uncertainty | Material unclear text, contradictions and missing results affecting this summary. |
| Original | Source, location and clickable original link with exact citations, per `shared.source-references`. |

- Show the date and document title as a prominent heading, in that order, with the details below in the same layout for every summary.
- Distinguish the patient's report from clinical findings, and past events from the current condition.
- Omit empty fields; never import findings from another document.

## 5. Process

1. During approved medical source summarization, update the classification document alongside each summarized range, recording scope and progress under the `editorlm_check_references` contract.
2. For grouping by statutory impairments, navigate with `search_impairment_schedule`; mark an impairment without a match **to complete**. The summary stage owns the detailed comparison.
3. Before recording full coverage, reconcile entries, chronology and duplicates against the originals and the source summaries, and check contents-to-summary and summary-to-original links — once per completed scope, not after every save.
4. Open the document for review and report its filename and folder, or continue an already approved summary or argument.

## 6. Rules

- Medical processing approval covers the classification document, including its document summaries, for the approved sources, and the summary document that follows it. An argument requires its own request.
- Classification does not gate source completion or embedding.
- Load `shared.source-references` before writing cited entries.
- Record full coverage only after processing and classification are complete, including sources with no relevant findings. When a source's text changes, check its affected entries before updating its coverage.
- If `search_impairment_schedule` is unavailable, only provision matching pauses.
- A summary or argument may be written from evidence already checked here: state the material gaps, qualify the conclusions they affect, and never present partial coverage as full.

## 7. Summary document

- After classification of the approved scope is complete, create `work/MEDICAL_SUMMARY.md` unless the user asked otherwise. On an explicit request it may be written earlier, from the evidence already checked.
- Before creating or updating it, load `medical.topic-summary`; it holds the summary document's structure and rules.

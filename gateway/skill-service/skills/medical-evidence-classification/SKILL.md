---
name: editorlm-medical-evidence-classification
description: Organize a selected medical source scope by user-chosen topics into a linked classification document. Use when the user chooses medical-file organization; create an integrated topic summary when the user selects that output.
---

# Medical Evidence Classification

## 1. Purpose and outputs

Offer medical-file organization only when `medical.il-disability` is listed under Installed project capabilities in `.editorlm/PROJECT_MAP.md`, as the last option in Workflow's ordered choices.

1. the configured `Medical evidence` path — the **classification document**: every document in the selected scope sorted under the user's chosen topics, with clickable contents and a separate chronological summary of each document.
2. the configured `Medical summary` path — the **integrated summary document**, created when the user selects it through §7.

- Ask the user how to divide the material unless already specified: medical topics, impairments, a specified set of regulations or another grouping.
- Build classification entries from the approved source scope. If current source summaries exist, use their relevant content and links under Workflow's evidence-use rule.
- When source summarization is also selected, keep the detailed medical context in the classification document and link the source maps to it. Preserve existing source and context summaries.

## 2. Classification document structure

The document contains these parts, in this order:

1. **Title** — identifies the medical evidence and how it is grouped.
2. **Approved scope** — a level-2 section with this exact heading. It lists the approved source paths, one per line with nothing else on the line, and the per-source progress markers, in the form the `editorlm_check_references` tool description specifies. Read that contract before creating the document.
3. **Contents** — a clickable list of the topics and of the documents under each topic (§3).
4. **Topics** — a section for each topic, containing its document summaries from earliest to latest (§4).
5. **Source summaries (hidden)** — for each available source summary, keep one hidden comment, `<!-- editorlm-source-summary: sources/<path> → ../.editorlm/knowledge/documents/<source-directory>/GENERAL_SUMMARY.md -->`, for agent navigation. The user sees original links in the document entries. Add the reciprocal link when updating a source summary within its approved scope.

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

1. Work through the approved source scope and update classification entries as each range is examined, recording scope and progress under the `editorlm_check_references` contract. If source summarization is also selected, coordinate the two outputs within their recorded scopes.
2. For grouping by statutory impairments, navigate with `search_impairment_schedule`; mark an impairment without a match **to complete**. The summary stage owns the detailed comparison.
3. Before recording full coverage, reconcile entries, chronology and duplicates against the originals, using current source summaries when available, and check contents-to-entry and entry-to-original links — once per completed scope, not after every save.
4. Open the document for review and report its filename and folder, or continue an already approved summary or argument.

## 6. Rules

- Approval to classify covers the classification document and its individual document summaries for the selected sources. An integrated medical summary and an argument follow their own selected scope; reuse approval when the user's request already includes those outputs.
- Classification does not gate source completion or embedding.
- Load `shared.source-references` before writing cited entries.
- Record full coverage only after processing and classification are complete, including sources with no relevant findings. When a source's text changes, check its affected entries before updating its coverage.
- If `search_impairment_schedule` is unavailable, only provision matching pauses.
- A summary or argument may be written from evidence already checked here: state the material gaps, qualify the conclusions they affect, and never present partial coverage as full.

## 7. Summary document

- When the user selects an integrated medical summary, create or update the configured `Medical summary` path within that scope. Reuse a matching existing approval. An explicit request may use evidence already checked while other classification work remains incomplete.
- Before creating or updating it, load `medical.topic-summary`; it holds the summary document's structure and rules. When the Project Subject or request includes statutory assessment, also load the declared `medical.regulation-matching` reference before provision matching or dependency checks.
- After completing the selected output, continue already requested work or offer the next useful action through Workflow's ordered choices.

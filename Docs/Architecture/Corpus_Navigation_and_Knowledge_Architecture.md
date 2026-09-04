# Corpus Navigation and Knowledge Architecture

**Status:** Implemented cross-stage architecture. This document defines how the agent finds, narrows, reads, and verifies source material; Stages 5, 6, 8, and 10 implement its artifact structure and navigation behavior. Release evaluation remains in [Release Readiness](../Operations/Release_Readiness.md).

## Contents

- [Purpose](#purpose)
- [The agent's reading order](#the-agents-reading-order)
- [Complete artifact tree](#complete-artifact-tree)
- [Artifact responsibilities](#artifact-responsibilities)
- [Knowledge levels](#knowledge-levels)
- [Progressive overview hierarchy](#progressive-overview-hierarchy)
- [Exceptionally long individual sources](#exceptionally-long-individual-sources)
- [Initial processing and new contexts](#initial-processing-and-new-contexts)
- [When artifacts are created](#when-artifacts-are-created)
- [Codex navigation playbook](#codex-navigation-playbook)
- [What EditorLM uses internally](#what-editorlm-uses-internally)
- [Open decisions](#open-decisions)

## Purpose

EditorLM must help Codex work efficiently with a large source corpus without asking it to read every document. The system therefore keeps a small set of Markdown navigation and knowledge artifacts, each with one clear purpose.

Codex remains free to use normal workspace search, Python, file reading, and later semantic retrieval. EditorLM does not replace those abilities. It gives Codex a reliable route from the user's work objective to increasingly detailed, source-grounded material.

## The agent's reading order

For source-grounded planning, research, or writing, Codex starts in this order:

```text
AGENTS.md
  → docs/PROJECT_MAP.md
  → PROJECT_SUBJECT.md
  → knowledge/corpus/CORPUS_OVERVIEW.md
  → selected GENERAL_SUMMARY.md files
  → selected context summaries and/or semantic-search results
  → parsed text, source locations, and original source passages
```

The agent may skip levels when the user explicitly directs it to a document, folder, or source passage. It may also use semantic retrieval after it understands the current task. It must open original material before relying on a summary for an important claim, quotation, citation, or legal/academic conclusion.

## Complete artifact tree

```text
project/
│
├─ AGENTS.md
│
├─ docs/
│  └─ PROJECT_MAP.md
│
├─ PROJECT_SUBJECT.md
│
├─ work/
│  └─ plan.md
│
├─ sources/                                      Original evidence
│  ├─ cases/Smith v Jones.pdf
│  ├─ papers/article.docx
│  ├─ notes.md
│  └─ interviews/notes.txt
│
├─ excluded/                                     Intentionally outside the corpus
│
├─ knowledge/                                    Codex-facing generated knowledge
│  ├─ corpus/
│  │  ├─ CORPUS_OVERVIEW.md                      Level A: short flat or routing view
│  │  ├─ CORPUS_MAP.md                           Source-to-artifact navigation
│  │  └─ overviews/                              Created only for a large corpus
│  │     └─ <group-id>.md                        Detailed group overview
│  │
│  └─ documents/
│     └─ <source-artifact-id>/
│        ├─ GENERAL_SUMMARY.md                   Level B: full neutral source summary
│        └─ task_summaries/
│           └─ <context-id>.md                   Level C: high-recall context summary
│
├─ work/
│  └─ <working-document>.md
│
├─ skills/                                       Editable Codex workflow skills
│
└─ .editorlm/                                    EditorLM internal state
   ├─ source-registry.json                       Current change/processing state
   ├─ processing-log.jsonl                       Processing history
   ├─ processed/
   │  └─ <source-artifact-id>/
   │     ├─ parsed-text.txt                      Level D: derived readable text
   │     └─ location-map.json                    Links text ranges to the original
   └─ index.sqlite                               Later local semantic retrieval index
```

## Artifact responsibilities

### `AGENTS.md`

Root instructions for Codex. It records language and evidence rules, explains `excluded/`, and tells Codex to read `docs/PROJECT_MAP.md` before source-grounded work. It does not contain source summaries, corpus state, or chat history.

### `docs/PROJECT_MAP.md`

The short project navigation page. It links the active Project Subject, source folders, corpus overview, corpus map, generated knowledge, working artifacts, and skills. It tells Codex what exists; it does not repeat what those files say.

### `work/PROJECT_SUBJECT.md`

Compact directional context for context-sensitive processing. Its body is one paragraph of 3–5 sentences and no more than 120 words. It states only the intended output, central question or thesis, relevant perspective or audience, and how sources should support the work. Detailed requirements belong in original sources and `work/PLAN.md`.

### `knowledge/corpus/CORPUS_OVERVIEW.md` — Level A

The short bird's-eye view of the whole corpus. It must be small enough for Codex to read in full at the start of a task. For a small corpus, each source has one or two neutral sentences and concise topic labels. For a large corpus, it becomes the short routing overview that links to detailed group-overview files under `knowledge/corpus/overviews/`.

Its purpose is document selection: it helps Codex decide which sources deserve a full general summary, a context summary, semantic search, or direct reading. It does not contain detailed analysis or quotes.

### `knowledge/corpus/CORPUS_MAP.md`

The explicit source-to-artifact connection. Each source entry links to the original source and, when available, its extracted text, location map, general summary, and context summaries. It is a grouped Markdown list, not a table and not a duplicate Explorer tree.

It becomes important when a PDF, DOCX, PPTX, HTML file, or image has generated text that differs from the original source file.

### `knowledge/documents/<source-artifact-id>/GENERAL_SUMMARY.md` — Level B

The full, neutral summary of one source. Codex reads it only after Level A, a user instruction, or semantic retrieval suggests that the source is relevant.

It should cover the source's subject, structure, main points or claims, key evidence, important terms, limitations, likely relevance, and precise source pointers where available. It does not replace the original source.

### `knowledge/documents/<source-artifact-id>/task_summaries/<context-id>.md` — Level C

The high-recall, context-directed summary of one source for one saved Project Subject or other named perspective. It focuses on material that may matter to that context: supporting and opposing evidence, qualifications, counterarguments, gaps, risks, and source pointers.

It is not automatically short. If it becomes long, Codex decides whether to read the whole file or use headings and workspace search to open only relevant parts. It is created after the general summary and remains available when the user creates another context.

### `.editorlm/processed/<source-artifact-id>/parsed-text.txt` and `location-map.json` — Level D

These are the derived readable text and exact-source bridge for formats that need extraction. `parsed-text.txt` is used when Codex cannot directly work from the original format efficiently. `location-map.json` connects parsed-text ranges to original PDF pages, DOCX paragraphs, slides, image regions, or other available locations.

Codex uses them only after it has selected a source, or when retrieval points to a precise passage. For important work it then verifies against the original source.

## Exceptionally long individual sources

When readable-text metrics indicate that a source is exceptionally long, Codex inspects its structure incrementally before attempting a complete read. Codex chooses the boundaries; EditorLM does not contain a format-specific smart splitter. Physical exact-text sections are created under `.editorlm/processed/<source-artifact-id>/sections/`, and `DOCUMENT_MAP.md` links each section to its original location range.

The section files are derived navigation artifacts belonging to the original registered source. They do not become independent corpus entries. Codex creates neutral and active-context summaries one section at a time, then synthesizes the existing document-level summaries from those smaller artifacts. This individual-source hierarchy complements the corpus-wide progressive overview hierarchy below: one narrows within a source, while the other narrows across many sources.

### `sources/` — Level D original evidence

The original files remain the final evidence layer. Codex opens them to verify a passage, quotation, image interpretation, claim, or citation.

### `work/`

This contains the user's writing artifacts, not corpus knowledge. `work/PLAN.md` contains the writing plan when one exists; all other editable and generated formats stay beside it under `work/`.

## Knowledge levels

```text
Level A  CORPUS_OVERVIEW.md
         Read in full first. Very short entry for every source.

Level B  GENERAL_SUMMARY.md
         Read only for sources that appear relevant.

Level C  Context summary
         Read for sources relevant to the active Project Subject or current task.

Level D  Parsed text / original source
         Open for precise evidence, verification, quotations, and details.
```

Semantic retrieval is a parallel narrowing route. It may lead Codex directly from the active question to a Level D passage or to a Level B/C artifact, but it does not replace the navigation structure.

## Progressive overview hierarchy

EditorLM begins with one flat `CORPUS_OVERVIEW.md`. It does not create categories or a folder hierarchy merely because a corpus might become large. This keeps small projects simple and gives Codex one consistent first artifact to read.

After initial source processing, EditorLM measures the overview against agreed limits for entry count and Markdown size. If it remains within those limits, the flat overview remains the complete Level A view. The exact limits are an open product decision.

If the overview exceeds a limit, Codex uses its initial source understanding to propose meaningful groups, such as document type, topic, parties, date ranges, collection, or another corpus-specific division. Once the grouping is accepted, processing creates the hierarchy:

```text
knowledge/corpus/CORPUS_OVERVIEW.md        Short routing overview; always read first
knowledge/corpus/overviews/<group-id>.md   Detailed Level A entries for one group
```

The routing overview contains only the groups, a short description of each, its document count, and a link to its detailed overview. It must remain small enough for Codex to read in full. Codex then opens only the group overview relevant to the current Project Subject, user direction, or semantic-search result.

The hierarchy is not recreated casually. It changes only when a processing run crosses a limit, the corpus materially changes, or the user requests a different organization. Existing source-to-artifact links in `CORPUS_MAP.md` remain stable regardless of overview grouping.

## Initial processing and new contexts

The Project Subject exists before the first Source Processing run. For each source included in that initial run, Codex performs one source-analysis task and creates three distinct artifacts:

```text
One source analysis for the first Project Subject
  → one short entry in CORPUS_OVERVIEW.md              (Level A)
  → GENERAL_SUMMARY.md for that source                 (Level B)
  → task_summaries/context.01.md for that source       (Level C)
```

The three outputs remain separate because they serve different reading decisions. The Corpus Overview is short enough to read in full. The general summary is the reusable neutral account of one source. The first context summary is high-recall material for the initial Project Subject.

When the user creates a materially new context, such as a new thesis, side of a dispute, audience, or question, Codex creates only a new context-summary artifact for the user-selected scope:

```text
New Project Subject or named context
  → task_summaries/context.02.md
```

It does **not** rebuild the Corpus Overview, General Summaries, extracted text, location maps, chunks, embeddings, or vector index for unchanged sources. A user may request the new context for the whole corpus, a folder, or selected sources. If a source itself changes, its global and context-derived artifacts become stale and are refreshed through the normal processing flow.

## When artifacts are created

| Stage | Artifacts created or updated | Purpose |
| --- | --- | --- |
| Stage 4 — Source Registration and Status | `.editorlm/source-registry.json`, `.editorlm/processing-log.jsonl` | Automatic, local change/status registration for every supported source; Markdown/plain text are additionally validated; no AI or provider request. |
| Stage 5 — Processing Readable Text Sources | `CORPUS_OVERVIEW.md`, `CORPUS_MAP.md`, general summaries, and initial context summaries | User-approved, Codex-led knowledge artifacts for relevant sources, using original readable text or Stage 6 parsed text. |
| Stage 6 — Format Processing | parsed text, location maps, `CORPUS_MAP.md` source-to-artifact links | Make extracted formats navigable and traceable during user-approved AI Source Processing where Codex is needed. |
| AI Source Processing | `CORPUS_OVERVIEW.md`, `GENERAL_SUMMARY.md`, initial context summaries; enrich `CORPUS_MAP.md` | Give Codex the Level A–C knowledge structure. |
| Stage 8 — Embeddings | `.editorlm/index.sqlite` | Add semantic retrieval without changing the source/summary navigation artifacts. |
| Later context processing | additional `task_summaries/<context-id>.md`; update overview/map status as needed | Support a new perspective without rebuilding unchanged extraction or embeddings. |

## Codex navigation playbook

1. Read `AGENTS.md` and `docs/PROJECT_MAP.md`.
2. Read the active compact `work/PROJECT_SUBJECT.md` before selecting sources.
3. Read all of `CORPUS_OVERVIEW.md` to form a quick mental model of the corpus.
4. If it is a routing overview, open only the relevant detailed group overview.
5. Select relevant sources based on the applicable overview, user directions, or semantic-search results.
6. Use `CORPUS_MAP.md` to find the original, parsed text, locations, and any summaries for each selected source.
7. Read the selected general summaries.
8. Read the relevant context summaries for the active Project Subject or current task.
9. Open Level D text and original passages to verify material used in the answer, plan, or draft.
10. Write or revise artifacts under `work/` through Codex's normal approval flow.

## What EditorLM uses internally

EditorLM—not Codex—uses `.editorlm/source-registry.json` for current status, VS Code watcher changes, modification time, size, and incremental processing decisions. `processing-log.jsonl` is a whole-project history. `index.sqlite` is the local semantic retrieval index.

Codex does not need a metadata-search tool. It uses Markdown navigation, normal workspace search, file reading, and later semantic search results.

## Open decisions

1. Confirm whether Level A is neutral and reusable, or also includes a separate short context briefing for the active Project Subject.
2. Define the target size and required fields for each Level A entry.
3. Define the required headings and target size for `GENERAL_SUMMARY.md`.
4. Decide whether Level C needs one context-summary file per source, or an additional corpus-wide context briefing.
5. Define the exact `source-artifact-id` convention for generated special-format artifacts.
6. Define the entry-count and Markdown-size limits that cause a flat Corpus Overview to become a routing hierarchy.

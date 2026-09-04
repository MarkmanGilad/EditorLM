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
  → .editorlm/PROJECT_MAP.md
  → work/PROJECT_SUBJECT.md
  → .editorlm/knowledge/corpus/CORPUS_MAP.md
  → selected GENERAL_SUMMARY.md files
  → selected context summaries and/or semantic-search results
  → parsed text, source locations, and original source passages
```

The agent may skip levels when the user explicitly directs it to a document, folder, or source passage. It may also use semantic retrieval after it understands the current task. It must open original material before relying on a summary for an important claim, quotation, citation, or legal/academic conclusion.

## Complete artifact tree

```text
project/
│
├─ AGENTS.md                                     Router the agent reads first
│
├─ sources/                                      Original evidence, never modified
│  ├─ cases/Smith v Jones.pdf
│  ├─ papers/article.docx
│  ├─ notes.md
│  ├─ starter/                                   Reserved: not evidence
│  ├─ examples/                                  Reserved: not evidence
│  └─ templates/                                 Reserved: not evidence
│
├─ work/                                         Every editable and generated artifact
│  ├─ PROJECT_SUBJECT.md
│  ├─ PLAN.md
│  └─ <working-document>.md
│
├─ .agents/skills/editorlm-<name>/SKILL.md       Managed activation envelopes
│
└─ .editorlm/                                    EditorLM internal state
   ├─ PROJECT_MAP.md                             Project routing document
   ├─ PROJECT_SETTINGS.md                        Language and layout settings
   ├─ WORK_LOG.md                                Concise handoff record
   ├─ excluded/                                  Intentionally outside the corpus
   ├─ knowledge/
   │  ├─ corpus/
   │  │  └─ CORPUS_MAP.md                        Source-to-artifact navigation
   │  └─ documents/
   │     └─ <source-artifact-id>/
   │        ├─ GENERAL_SUMMARY.md                Level B: full neutral source summary
   │        └─ task_summaries/
   │           └─ PROJECT_SUBJECT.md             Level C: high-recall context summary
   ├─ processed/
   │  └─ <source-artifact-id>/
   │     ├─ parsed-text.txt                      Level D: derived readable text
   │     └─ location-map.json                    Links text ranges to the original
   ├─ skills/user/                               Editable user workflow skills
   ├─ state/
   │  ├─ source-registry.json                    Current change/processing state
   │  └─ processing-log.jsonl                    Processing history
   └─ index.sqlite                               Local semantic retrieval index
```

## Artifact responsibilities

### `AGENTS.md`

Root instructions for Codex. It records language and evidence rules, explains `excluded/`, and tells Codex to read `docs/PROJECT_MAP.md` before source-grounded work. It does not contain source summaries, corpus state, or chat history.

### `docs/PROJECT_MAP.md`

The short project navigation page. It links the active Project Subject, source folders, corpus overview, corpus map, generated knowledge, working artifacts, and skills. It tells Codex what exists; it does not repeat what those files say.

### `work/PROJECT_SUBJECT.md`

Compact directional context for context-sensitive processing. Its body is one paragraph of 3–5 sentences and no more than 120 words. It states only the intended output, central question or thesis, relevant perspective or audience, and how sources should support the work. Detailed requirements belong in original sources and `work/PLAN.md`.

### `knowledge/corpus/CORPUS_MAP.md`

The explicit source-to-artifact connection. Each source entry links to the original source and, when available, its extracted text, location map, general summary, and context summaries. It is a grouped Markdown list, not a table and not a duplicate Explorer tree.

It becomes important when a PDF, DOCX, PPTX, HTML file, or image has generated text that differs from the original source file.

### `knowledge/documents/<source-artifact-id>/GENERAL_SUMMARY.md` — Level B

The full, neutral summary of one source. Codex reads it only after the corpus map, a user instruction, or semantic retrieval suggests that the source is relevant.

Its required coverage and length rule are defined in the managed `source-processing` skill, which is the single source of truth for what a general summary must contain. It does not replace the original source.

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
Level B  GENERAL_SUMMARY.md
         Read only for sources that appear relevant.

Level C  Context summary
         Read for sources relevant to the active Project Subject or current task.

Level D  Parsed text / original source
         Open for precise evidence, verification, quotations, and details.
```

Level A was a corpus-wide `CORPUS_OVERVIEW.md`. It was never implemented and was removed from this design on 2026-09-04; `CORPUS_MAP.md` carries navigation and semantic retrieval carries topic-finding. The letters B, C and D are left unchanged so existing references in other documents stay valid.

Semantic retrieval is a parallel narrowing route. It may lead Codex directly from the active question to a Level D passage or to a Level B/C artifact, but it does not replace the navigation structure.

## Initial processing and new contexts

The Project Subject exists before the first Source Processing run. For each source included in that initial run, Codex performs one source-analysis task and creates three distinct artifacts:

```text
One source analysis for the first Project Subject
  → GENERAL_SUMMARY.md for that source                 (Level B)
  → task_summaries/PROJECT_SUBJECT.md for that source  (Level C)
  → one linked entry in CORPUS_MAP.md                  (navigation)
```

The outputs remain separate because they serve different reading decisions. The general summary is the reusable neutral account of one source. The first context summary is high-recall material for the initial Project Subject.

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
| Stage 5 — Processing Readable Text Sources | `CORPUS_MAP.md`, general summaries, and initial context summaries | User-approved, Codex-led knowledge artifacts for relevant sources, using original readable text or Stage 6 parsed text. |
| Stage 6 — Format Processing | parsed text, location maps, `CORPUS_MAP.md` source-to-artifact links | Make extracted formats navigable and traceable during user-approved AI Source Processing where Codex is needed. |
| AI Source Processing | `GENERAL_SUMMARY.md`, initial context summaries; enrich `CORPUS_MAP.md` | Give the agent the Level B–D knowledge structure. |
| Stage 8 — Embeddings | `.editorlm/index.sqlite` | Add semantic retrieval without changing the source/summary navigation artifacts. |
| Later context processing | additional `task_summaries/<context-id>.md`; update map status as needed | Support a new perspective without rebuilding unchanged extraction or embeddings. |

## Codex navigation playbook

1. Read `AGENTS.md` and `.editorlm/PROJECT_MAP.md`.
2. Read the active compact `work/PROJECT_SUBJECT.md` before selecting sources.
3. Read `CORPUS_MAP.md` to see every registered source, its processing status, and which artifacts exist for it.
4. Select relevant sources from the map, user direction, or semantic-search results.
5. Use `CORPUS_MAP.md` to open the original, parsed text, locations, and summaries for each selected source.
6. Read the selected general summaries.
7. Read the relevant context summaries for the active Project Subject or current task.
8. Open Level D text and original passages to verify material used in the answer, plan, or draft.
9. Write or revise artifacts under `work/` through the agent's normal approval flow.

## What EditorLM uses internally

EditorLM—not Codex—uses `.editorlm/source-registry.json` for current status, VS Code watcher changes, modification time, size, and incremental processing decisions. `processing-log.jsonl` is a whole-project history. `index.sqlite` is the local semantic retrieval index.

Codex does not need a metadata-search tool. It uses Markdown navigation, normal workspace search, file reading, and later semantic search results.

## Open decisions

None.

### Closed on 2026-09-04

- **`GENERAL_SUMMARY.md` shape.** Its required coverage and a proportional length rule now live in the managed `source-processing` skill, which is the single source of truth. This document describes the artifact's role and defers to the skill for its contents.

- **Level A.** Removed from the design. `CORPUS_OVERVIEW.md` was specified but never implemented, and `CORPUS_MAP.md` plus semantic retrieval cover the source-selection job it was invented for. This also closes the questions about Level A entry size and fields, and about the entry-count limit that would turn a flat overview into an `overviews/<group-id>.md` routing hierarchy.
- **Context summaries.** One per source, at the fixed path `task_summaries/PROJECT_SUBJECT.md`. There is no corpus-wide context briefing.
- **`source-artifact-id` convention.** Generated by `extract-source.py` as `<slug>--<digest>`: the filename stem lowercased with non-alphanumeric runs collapsed to `-`, then a short content digest. Never invent one; reuse the existing ID.

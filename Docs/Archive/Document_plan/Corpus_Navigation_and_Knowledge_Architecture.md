> **Archived 2026-09-19.** Historical record only; superseded by the Project Book (`Docs/Project_Book/`, Hebrew edition in `Docs/Project_Book_Hebrew/`). Do not implement, plan or cite current behaviour from this document.
> **הועבר לארכיב ב־19.09.2026.** מסמך היסטורי בלבד; ספר הפרויקט (`Docs/Project_Book/`, ובעברית `Docs/Project_Book_Hebrew/`) מחליף אותו. אין לממש, לתכנן או לצטט ממנו התנהגות נוכחית.

# Corpus Navigation and Knowledge Architecture

**Status:** Cross-stage architecture with locally implemented, unreleased combined-summary updates from document implementation stages 1–3. This document defines how the agent finds, narrows, reads, and verifies source material; Stages 5, 6, 8, and 10 implement its artifact structure and navigation behavior. Release evaluation remains in [Release Readiness](../Operations/Release_Readiness.md).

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
├─ .agents/skills/editorlm-<name>/SKILL.md       Managed activation envelopes (Codex)
├─ .claude/skills/editorlm-<name>/SKILL.md       Managed activation envelopes (Claude Code)
├─ user Skills/                                Editable user workflow skills
│
└─ .editorlm/                                    EditorLM internal state
   ├─ PROJECT_MAP.md                             Project routing document
   ├─ PROJECT_SETTINGS.md                        Language and layout settings
   ├─ WORK_LOG.md                                Concise handoff record
   ├─ knowledge/
   │  ├─ corpus/
   │  │  └─ CORPUS_MAP.md                        Source-to-artifact navigation
   │  └─ documents/
   │     └─ <source-artifact-id>/
   │        ├─ GENERAL_SUMMARY.md                Level B: combined source/context summary
   │        └─ contexts/
   │           └─ <context-id>.md                 Optional later approved context
   ├─ processed/
   │  └─ <source-artifact-id>/
   │     ├─ parsed-text.txt                      Level D: derived readable text
   │     └─ location-map.json                    Links text ranges to the original
   ├─ state/
   │  ├─ source-registry.json                    Current change/processing state
   │  └─ processing-log.jsonl                    Processing history
   └─ index.sqlite                               Local semantic retrieval index
```

## Artifact responsibilities

### `AGENTS.md`

Root instructions for the agent (`CLAUDE.md` is the equivalent router for Claude Code). It records language and evidence rules, explains `sources/excluded/`, and tells the agent to read `.editorlm/PROJECT_MAP.md` before source-grounded work. It does not contain source summaries, corpus state, or chat history.

### `.editorlm/PROJECT_MAP.md`

The short project navigation page. It links the active Project Subject, source folders, corpus overview, corpus map, generated knowledge, working artifacts, and skills. It tells Codex what exists; it does not repeat what those files say.

### `work/PROJECT_SUBJECT.md`

Compact directional context for context-sensitive processing. Its body is one paragraph of 3–5 sentences and no more than 120 words. It states only the intended output, central question or thesis, relevant perspective or audience, and how sources should support the work. Detailed requirements belong in original sources and `work/PLAN.md`.

### `.editorlm/knowledge/corpus/CORPUS_MAP.md`

The explicit source-to-artifact connection. Each source entry links to the original source and, when available, its extracted text, location map, general summary, and context summaries. It is a grouped Markdown list, not a table and not a duplicate Explorer tree.

It becomes important when a PDF, DOCX, PPTX, HTML file, or image has generated text that differs from the original source file.

### `.editorlm/knowledge/documents/<source-artifact-id>/GENERAL_SUMMARY.md` — Level B

One combined summary of a source and all contexts known during initial processing. Searchable Markdown headings identify chapters, witnesses or topics and carry canonical line ranges. Search headings and read the relevant sections instead of requiring a full summary read. Codex reads it only after the corpus map, a user instruction, or semantic retrieval suggests that the source is relevant.

Its required coverage and length rule are defined in the managed `source-processing` skill, which is the single source of truth for what a general summary must contain. It does not replace the original source.

### `.editorlm/knowledge/documents/<source-artifact-id>/contexts/<context-id>.md` — Level C

The high-recall, context-directed summary of one source for one saved Project Subject or other named perspective. It focuses on material that may matter to that context: supporting and opposing evidence, qualifications, counterarguments, gaps, risks, and source pointers.

It is not automatically short. If it becomes long, Codex decides whether to read the whole file or use headings and workspace search to open only relevant parts. It is created only for a newly introduced context after initial processing has completed and the user has approved it. Contexts known initially stay together in the combined summary. Earlier summaries remain available.

### `.editorlm/processed/<source-artifact-id>/parsed-text.txt` and `location-map.json` — Level D

These are the derived readable text and exact-source bridge for formats that need extraction. `parsed-text.txt` is used when Codex cannot directly work from the original format efficiently. `location-map.json` connects parsed-text ranges to original PDF pages, DOCX paragraphs, slides, image regions, or other available locations.

Codex uses them only after it has selected a source, or when retrieval points to a precise passage. For important work it then verifies against the original source.

## Exceptionally long individual sources

Read the single canonical text in numbered ranges and incrementally update the same combined summary. Use searchable chapter/topic headings with canonical line ranges. Check complete coverage and testimony crossing range boundaries; after interruption, resume from recorded progress after checking the source version. No physical sections, section summaries or separate document map are created. Earlier splitting proposals are superseded.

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

Initial processing creates one `GENERAL_SUMMARY.md` per source, combining source coverage with every initially known context. The generated corpus map links that summary; completion requires an explicit version-bound report and a nonempty, unchanged summary, not just a path.

Only a new context introduced after initial processing is complete may receive a separate summary, with user approval. Use `.editorlm/knowledge/documents/<source-artifact-id>/contexts/<id>.md`; IDs contain lowercase letters, digits and hyphens (up to 64 characters). Check for a file before creating it. Registered IDs retain their topic and path; use another ID for a different topic.

`editorlm_update_source_record` stores each additional summary's topic, path, source version, hash and completion independently. New-context work preserves the combined summary and other contexts and does not change canonical text or vectors. Incomplete or edited optional summaries do not block primary embedding readiness. Source changes make their versions stale. No migration from older summary structures is implemented.

## When artifacts are created

| Stage | Artifacts created or updated | Purpose |
| --- | --- | --- |
| Stage 4 — Source Registration and Status | `.editorlm/source-registry.json`, `.editorlm/processing-log.jsonl` | Automatic, local change/status registration for every supported source; Markdown/plain text are additionally validated; no AI or provider request. |
| Stage 5 — Processing Readable Text Sources | `CORPUS_MAP.md`, combined summaries | User-approved, Codex-led knowledge artifacts for relevant sources, using original readable text or Stage 6 parsed text. |
| Stage 6 — Format Processing | parsed text, location maps, `CORPUS_MAP.md` source-to-artifact links | Make extracted formats navigable and traceable during user-approved AI Source Processing where Codex is needed. |
| AI Source Processing | `GENERAL_SUMMARY.md`; enrich `CORPUS_MAP.md` | Give the agent the Level B–D knowledge structure. |
| Stage 8 — Embeddings | `.editorlm/index.sqlite` | Add semantic retrieval without changing the source/summary navigation artifacts. |
| Later context processing | additional `contexts/<context-id>.md`; update map status as needed | Support a new perspective without rebuilding unchanged extraction or embeddings. |

## Codex navigation playbook

1. Read `AGENTS.md` and `.editorlm/PROJECT_MAP.md`.
2. Read the active compact `work/PROJECT_SUBJECT.md` before selecting sources.
3. Read `CORPUS_MAP.md` to see every registered source, its processing status, and which artifacts exist for it.
4. Select relevant sources from the map, user direction, or semantic-search results.
5. Use `CORPUS_MAP.md` to open the original, parsed text, locations, and summaries for each selected source.
6. Search headings in selected combined summaries and read the relevant sections.
7. Read a relevant later-context summary only if one was separately approved and created.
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
- **Context summaries (updated 2026-09-08).** All initial contexts share the combined summary; only later approved contexts use separate files.
- **`source-artifact-id` convention.** Generated by `extract-source.py` as `<slug>--<digest>`: the filename stem lowercased with non-alphanumeric runs collapsed to `-`, then the first 12 hexadecimal characters of the source-relative path SHA-256. Never invent one; reuse the existing ID.

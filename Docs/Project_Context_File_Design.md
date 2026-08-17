# Project Map File Design

## Contents

- [Purpose](#purpose)
- [Project layout](#project-layout)
- [PROJECT_CONTEXTmd](#project_contextmd)
- [AGENTSmd direction](#agentsmd-direction)
- [Update rules](#update-rules)
- [Non-goals](#non-goals)

## Purpose

`docs/PROJECT_MAP.md` is the Markdown navigation entry point for Codex in every initialized EditorLM project. It gives Codex a small, predictable map of the project instead of creating a parallel chat memory, source viewer, or project database. It is intentionally distinct from the user-created Project Subject.

It is distinct from:

- the selected **Project Subject**, normally `planning/project_subject.md`, which explains the user's current objective and perspective; and
- this EditorLM repository's `Docs/Repository_Context.md`, which indexes the product-planning documents.

## Project layout

```text
AGENTS.md                          # Root instructions that point Codex to docs/PROJECT_MAP.md
docs/
  PROJECT_MAP.md                   # Codex navigation entry point
sources/                           # Original user source files and subfolders
excluded/                          # Documents deliberately outside the active corpus
knowledge/
  corpus/CORPUS_MAP.md             # Processed-corpus overview
  documents/<source_id>/
    GENERAL_SUMMARY.md
    task_summaries/<context_id>.md
planning/
  project_subject.md               # Typical selected Project Subject
  plan.md                          # Plan with the document outline and section structure
draft/                              # Markdown working documents
skills/                             # Editable per-project Codex workflow skills
.editorlm/                          # Internal generated processing data
  source-registry.json              # Current processing state for every source
  processed/<source_id>/            # Generated parsed text and location maps only; originals stay in sources/
  processing-log.jsonl              # Content-free, append-only processing history
  index.sqlite                      # Later local retrieval data
```

Only root `AGENTS.md`, `docs/PROJECT_MAP.md`, `knowledge/`, `planning/`, `draft/`, and `skills/` are normal Codex-facing Markdown/project locations. `excluded/` remains accessible in the workspace but is outside the active corpus; Codex uses it only when the user explicitly requests it. `.editorlm/` is EditorLM internal state; Codex does not need it for ordinary work.

## `docs/PROJECT_MAP.md`

The file should stay brief and link rather than duplicate content. Its required sections are:

1. **Project status** — whether source processing has run and which corpus areas are new, stale, or failed.
2. **Active Project Subject** — a Markdown link to the selected Project Subject.
3. **Source corpus** — link to `sources/` and to `knowledge/corpus/CORPUS_MAP.md` when available. State that `excluded/` is intentionally outside the corpus and must not be used as evidence unless the user explicitly requests it.
4. **Generated source knowledge** — link to `knowledge/documents/`, explaining that general and context-directed summaries live there.
5. **Working artifacts** — links to `planning/` and `draft/`, including `planning/plan.md`.
6. **Workflow skills** — link to `skills/` and the available skill names. `project-context` is first and creates/refines the active Project Subject; `source-processing` follows and helps choose the scope for EditorLM's existing processing control. Each skill is an ordinary, complete folder that can be copied to another project for reuse.
7. **Evidence rule** — tell Codex to use source pointers, open original passages before relying on them, and label vision-derived material.
8. **Language policy** — link to the generated language section in `AGENTS.md`: conversation language and artifact language are separate and default to English.

An illustrative initial file is:

```md
# Project Map

## Active Project Subject

- [Project Subject](planning/project_subject.md)

## Sources and processed knowledge

- Original sources: [sources/](sources/)
- [Excluded documents](excluded/) — not part of the active corpus
- [Corpus map](knowledge/corpus/CORPUS_MAP.md) — available after Stage 6 source extraction; enriched by AI Source Processing
- Per-source summaries: [knowledge/documents/](knowledge/documents/)

## Working artifacts and skills

- [Planning](planning/)
- [Plan](planning/plan.md)
- [Drafts](draft/)
- [Skills](skills/)

## Evidence

Use source pointers to locate material, then read original passages before relying on them. Label material derived from image understanding.
```

## `AGENTS.md` direction

The root project `AGENTS.md` tells Codex to read `docs/PROJECT_MAP.md` at the start of source-grounded work. It must also state that Codex may use ordinary workspace search, Python, and file reading, and may call EditorLM semantic retrieval when meaning-based search helps.

It contains a generated, user-editable language section such as:

```md
## Language

- Converse with the user in: English
- Create or substantially rewrite project artifacts in: English
- Default skill instructions are written in: English
- Preserve quotations and source-language text faithfully; translate only when the user asks.
```

The user may set the two languages independently during initialization or revise the section later. Default skills are generated in the conversation language; artifacts are generated in the artifact language.

`AGENTS.md` does not repeat the entire corpus map, summaries, or user objective. It points Codex to the current files that do.

## Update rules

EditorLM creates `docs/PROJECT_MAP.md` during project initialization and updates its generated navigation/status links when:

- Source Processing creates, refreshes, or marks knowledge artifacts stale;
- the selected Project Subject changes; or
- initialization adds the default project folders or skills.

The user and Codex can edit explanatory text, working-artifact links, and skills. A user can reuse a skill by copying its complete folder to another project's `skills/` folder with VS Code Explorer. EditorLM must preserve user-authored content and update only a clearly marked generated navigation/status section.

## Non-goals

- Not a copy of Codex thread history or chat memory.
- Not a replacement for the user's Project Subject, plan, or draft.
- Not a source database or vector index.
- Not a custom chat, source viewer, or skills runtime.

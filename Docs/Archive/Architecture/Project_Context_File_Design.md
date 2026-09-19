> **Archived 2026-09-19.** Historical record only; superseded by the Project Book (`Docs/Project_Book/`, Hebrew edition in `Docs/Project_Book_Hebrew/`). Do not implement, plan or cite current behaviour from this document.
> **הועבר לארכיב ב־19.09.2026.** מסמך היסטורי בלבד; ספר הפרויקט (`Docs/Project_Book/`, ובעברית `Docs/Project_Book_Hebrew/`) מחליף אותו. אין לממש, לתכנן או לצטט ממנו התנהגות נוכחית.

# Project Map File Design

## Contents

- [Purpose](#purpose)
- [Project layout](#project-layout)
- [PROJECT_CONTEXTmd](#project_contextmd)
- [AGENTSmd direction](#agentsmd-direction)
- [Update rules](#update-rules)
- [Non-goals](#non-goals)

## Purpose

`.editorlm/PROJECT_MAP.md` is the Markdown navigation entry point for Codex in every newly initialized EditorLM project. It gives Codex a small, predictable map of the project instead of creating a parallel chat memory, source viewer, or project database. It is intentionally distinct from the user-created Project Subject.

It is distinct from:

- the selected **Project Subject**, normally `work/PROJECT_SUBJECT.md`, which explains the user's current objective and perspective; and
- this EditorLM repository's `Docs/Repository_Context.md`, which indexes the product-planning documents.

## Project layout

```text
AGENTS.md                          # Hidden in Explorer; points Codex to .editorlm/PROJECT_MAP.md
CLAUDE.md                          # Same router for Claude Code, when selected
sources/                           # Original user source files and subfolders
  excluded/                        # Optional; documents intentionally outside the corpus
  starter/ examples/ templates/    # Optional reserved subtrees; not evidence
work/                              # Every editable or generated artifact
  PROJECT_SUBJECT.md               # User-approved project subject
  PLAN.md                          # Plan (when created)
  other-user-document.md           # Drafts and final deliverables
user Skills/                       # Visible user-created skills
.agents/skills/editorlm-*/         # Native managed activation envelopes (Codex)
.claude/skills/editorlm-*/         # Native managed activation envelopes (Claude Code)
.editorlm/                         # Hidden EditorLM-managed working area
  PROJECT_MAP.md                   # Agent navigation entry point
  PROJECT_SETTINGS.md              # Languages, layout, OCR languages
  WORK_LOG.md                      # Agent handoff record
  knowledge/corpus/                # Corpus map and summaries
  processed/<source_id>/           # Parsed text and location maps
  state/                           # Registry, log, capability state
  tools/                           # Managed local converters
  index.sqlite                     # Semantic index
```

The visible root is for user sources and working documents. `.editorlm/` is hidden in Explorer but is intentionally Codex-facing: root `AGENTS.md` directs Codex to its map, skills, corpus navigation, and approved local tools.

## `.editorlm/PROJECT_MAP.md`

The file should stay brief and link rather than duplicate content. Its required sections are:

1. **Project status** — whether source processing has run and which corpus areas are new, stale, or failed.
2. **Active Project Subject** — a Markdown link to the selected Project Subject.
3. **Source corpus** — link to `sources/` and to `.editorlm/knowledge/corpus/CORPUS_MAP.md` when available. State that `sources/excluded/` is intentionally outside the corpus and must not be used as evidence unless the user explicitly requests it.
4. **Generated source knowledge** — link to `.editorlm/knowledge/`, explaining that each required initial source summary is one combined `GENERAL_SUMMARY.md`, with optional approved later-context summaries under `contexts/`.
5. **Working artifacts** — links to `work/` and to optional `sources/starter/`, `sources/examples/`, and `sources/templates/` material. State that those direct reserved source subtrees guide the artifact but are not evidence.
6. **Workflow skills** — link to the native `.agents/skills/editorlm-*/` and/or `.claude/skills/editorlm-*/` activation envelopes of the selected hosts and to `user Skills/`. Managed envelopes load one complete authenticated server body through `get_skill`; each user skill remains an ordinary, complete local folder that can be copied to another project for reuse.
7. **Evidence rule** — tell Codex to use source pointers, open original passages before relying on them, and label vision-derived material.
8. **Language policy** — link to the generated language section in `AGENTS.md`: conversation language and artifact language are separate and default to English.

An illustrative initial file is:

```md
# Project Map

## Active Project Subject

- [Project Subject](../work/PROJECT_SUBJECT.md)

## Sources and processed knowledge

- Original sources: [sources/](../sources/)
- [Excluded documents](../sources/excluded/) — not part of the active corpus
- [Corpus map](knowledge/corpus/CORPUS_MAP.md) — enriched by Source Processing
- Per-source summaries: [knowledge/](knowledge/)

## Working artifacts and skills

- [Plan](../work/PLAN.md)
- [Starter documents](../sources/starter/) — optional starting artifacts; not evidence
- [Result examples](../sources/examples/) — optional structure/style/layout guidance; not evidence
- [Drafts](../work/)
- [Deliverables](../work/)
- [Native EditorLM skill envelopes](../.agents/skills/)
- [User skills](../user%20Skills/)

## Evidence

Use source pointers to locate material, then read original passages before relying on them. Label material derived from image understanding.
```

## `AGENTS.md` direction

The root project `AGENTS.md` (and `CLAUDE.md` for Claude Code, generated from the same host-neutral source) tells the agent to read `.editorlm/PROJECT_MAP.md` at the start of source-grounded work. It must also state that Codex may use ordinary workspace search, Python, and file reading, and may call EditorLM semantic retrieval when meaning-based search helps.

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

EditorLM creates `.editorlm/PROJECT_MAP.md` during project initialization and updates its generated navigation/status links when:

- Source Processing creates, refreshes, or marks knowledge artifacts stale;
- the selected Project Subject changes; or
- initialization adds the default project folders or skills.

The user and Codex can edit explanatory text, visible working artifacts, and user skills. A user can reuse a skill by copying its complete folder to another project's `user Skills/` folder with VS Code Explorer. EditorLM must preserve user-authored content and update only a clearly marked generated navigation/status section.

## Non-goals

- Not a copy of Codex thread history or chat memory.
- Not a replacement for the user's Project Subject, plan, or draft.
- Not a source database or vector index.
- Not a custom chat, source viewer, or skills runtime.

# Stage 5 — Processing Readable Text Sources

**Status:** Guidance implemented; end-to-end user validation pending. This is the Codex-led AI Source Processing workflow for every registered source that is relevant to the active Project Subject and is either directly readable or has Stage 6 text extraction available.

## Contents

- [Goal](#goal)
- [Implementation boundary](#implementation-boundary)
- [Entry condition and approval](#entry-condition-and-approval)
- [Codex workflow](#codex-workflow)
- [Generated artifacts](#generated-artifacts)
- [What Stage 5 does not do](#what-stage-5-does-not-do)
- [Acceptance criteria](#acceptance-criteria)

## Goal

Turn approved, relevant sources into Codex-facing knowledge without building a separate chat, planner, or source-processing service. Codex reads directly readable originals or Stage 6 parsed text, then writes the summaries and navigation artifacts that make later planning and writing efficient.

This stage is the first implementation of the product's core advantage: the corpus is organized before the user asks Codex to rely on it for research, planning, or drafting.

## Implementation boundary

Stage 5 does **not** add a new EditorLM processing engine, command, button, parser, database, tool server, or status UI. Codex already knows how to read directly readable documents, source code, and text configuration files and write Markdown artifacts.

The main EditorLM implementation is the project guidance: the generated root `AGENTS.md` and managed `.editorlm/skills/defaults/source-processing/SKILL.md` tell Codex when to propose processing, how to obtain approval, which artifacts to create, and what next action to give the user. User customizations belong under `.editorlm/skills/user/`.

Therefore, Stage 5 is implemented by changing and validating those instructions, not by writing custom source-processing code. The acceptance test is a real Codex session that follows the instructions and creates the expected Markdown artifacts after user approval.

## Entry condition and approval

Stage 4 must already have registered the source. The user then types **Assess Source Processing** in Codex. Codex reads the Project Subject, source registry/status, existing knowledge artifacts, and managed `.editorlm/skills/defaults/source-processing/SKILL.md`; it recommends the smallest useful scope and explains why.

For the first corpus run, Codex assesses the **complete registered corpus** using the Project Subject, user instructions, source paths, and filenames. It does not select or exclude a source merely because of its format. It lists sources that appear relevant and any it recommends postponing because their names/paths make them clearly unrelated. If a filename/path does not reveal relevance, Codex proposes reading that file; once read, it creates the normal summaries. The user may approve all proposed files, exclude selected sources/folders, or approve a narrower scope. Later runs normally cover only new or changed sources.

For an exceptionally long approved source, Codex applies the managed skill's long-document path before full reading or summarization. Source byte size is only a preliminary signal. After readable text exists, Codex uses recorded or locally measured character, line, and estimated-token counts, incrementally inspects structure, and decides coherent boundaries. No smart EditorLM splitter is added.

Codex creates exact physical section files under `.editorlm/processed/<source-id>/sections/` and a `DOCUMENT_MAP.md`, verifies ordered complete coverage without duplicated overlap, then creates section-level neutral and active-context summaries. The document-level summaries are synthesized from those section summaries. All sections remain derived children of the original registered source.

For any approved file that requires conversion—HTML/HTM, RTF, CSV, Excel, selectable-text PDF, DOCX, or PPTX—Codex first runs the documented Stage 6 local extractor, then reads the parsed text and creates the same summaries. Images use the approved vision rule; an image with long/dense text stops for later OCR. Codex must not silently omit files, install software, or summarize an unextracted special format.

Codex must wait for the user's explicit approval before reading a selected source for processing or creating a knowledge artifact. Assessment alone does not authorize extraction, package installation, provider calls, or generated files. A user may edit the project skill to change this approval rule.

## Codex workflow

For each approved directly readable source—including Markdown, plain text, source code, and supported text configuration—Codex:

1. Opens the original file in `sources/`.
2. Creates or refreshes the source's **Level A overview entry**: one to three neutral sentences and concise topic labels for `CORPUS_OVERVIEW.md`.
3. Creates or refreshes the neutral **Level B general summary**.
4. Creates or refreshes the high-recall **Level C context summary** for the agreed Project Subject.
5. Updates the corpus map with links to the original and generated artifacts.
6. Adds `editorlm_source_processed: sources/path/to/file.ext` beside the completed map entry, enabling a later explicit incremental embedding scope without claiming corpus-wide completion.
7. Tells the user what was processed, what remains unprocessed, and one clear next action.

Codex uses normal workspace reading and its normal file-edit approval flow. There is no `process-sources` command, custom chat, or custom source reader for directly readable text. The source-processing skill gives Codex the workflow; the generated Markdown files are the connection back to EditorLM.

## Generated artifacts

Stage 5 follows the artifact paths in [Corpus Navigation and Knowledge Architecture](../Corpus_Navigation_and_Knowledge_Architecture.md):

```text
knowledge/
├─ corpus/
│  ├─ CORPUS_OVERVIEW.md
│  └─ CORPUS_MAP.md
└─ documents/
   └─ <source-artifact-id>/
      ├─ GENERAL_SUMMARY.md
      └─ task_summaries/
         └─ <context-id>.md
```

The processing creates three distinct knowledge levels from each approved source:

1. **Level A — Overview:** a one-to-three-sentence neutral entry and topic labels in `CORPUS_OVERVIEW.md`. Codex reads the complete overview first to choose what deserves deeper reading.
2. **Level B — General summary:** a fuller neutral `GENERAL_SUMMARY.md` for the source. Codex opens it only when Level A, the user, or retrieval suggests the source is relevant.
3. **Level C — Context summary:** a high-recall summary for the active Project Subject. It preserves support, opposing material, qualifications, gaps, and pointers to the original.

`CORPUS_MAP.md` connects all of those artifacts to the original file.

For directly readable document, code, and configuration text, there is no duplicate parsed-text file: the original is already the readable Level-D source.

## What Stage 5 does not do

- It does not implement the local conversion itself: HTML/HTM, RTF, CSV, Excel, selectable-text PDF, DOCX, and PPTX first enter through the documented Stage 6 tool, then use this same summary flow. Images follow the approval-gated vision rule without OCR.
- It does not embed sources, create SQLite data, or perform semantic search.
- It does not use the web, download material, or fill evidence gaps without asking the user.
- It does not install dependencies as part of assessment or processing unless the user separately approves that environment change.

## Acceptance criteria

- For an approved directly readable document, code, or configuration source, Codex creates the Level A–C artifacts in the documented locations and links them in `CORPUS_MAP.md`.
- Codex never processes a source merely because it was added or because the user typed **Assess Source Processing**.
- The user can approve a narrow scope and see exactly which sources were processed.
- For an initial corpus run, Codex recommends all registered readable-text sources but lets the user exclude any source or folder before processing begins.
- Each approved source produces the three documented knowledge levels: a one-to-three-sentence overview entry, a general summary, and an active-context summary.
- Each fully processed source receives its exact per-source completion record; a partial or merely assessed source does not.
- Codex preserves the original source and opens it again when verifying an important claim, quotation, or conclusion.
- A new Project Subject creates a new context summary without recreating the unchanged general summary.
- An exceptionally long source is not summarized as a whole first: Codex creates exact derived sections after approval, summarizes them one at a time, and synthesizes the document summaries while preserving the original source and canonical extracted text.
- The final Codex response identifies the next useful user action.

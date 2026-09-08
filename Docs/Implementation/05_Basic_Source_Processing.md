# Stage 5 — Processing Readable Text Sources

**Status:** **Finished.** This is the implemented Codex-led Source Processing workflow for every registered source relevant to the active Project Subject and either directly readable or supported by local extraction. Release evaluation is tracked in [Release Readiness](../Operations/Release_Readiness.md).

## Contents

Local registry/corpus update (2026-09-08): [Registry and Corpus](../Document_plan/implementation/01_Registry_and_Corpus.md) supersedes this document's historical manual-map and completion-marker instructions. Processors now retain content fingerprints; the agent reports permitted navigation fields through MCP, and the corpus is generated after registry saves. Both existing summaries remain required. This update has not been released.

- [Goal](#goal)
- [Implementation boundary](#implementation-boundary)
- [Entry condition and approval](#entry-condition-and-approval)
- [Codex workflow](#codex-workflow)
- [Generated artifacts](#generated-artifacts)
- [Evidence-gap review](#evidence-gap-review)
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

Stage 4 must already have registered the source. For normal corpus assessment, the user types **Assess Source Processing** in Codex. Codex reads the Project Subject, source registry/status, existing knowledge artifacts, and managed `.editorlm/skills/defaults/source-processing/SKILL.md`; it recommends the smallest useful scope and explains why.

The user may instead request processing of one existing named source. If this skips Project Definition or another recommended step, Codex briefly offers the normal route unless the user already chose to skip it. Once the user chooses direct processing, that instruction approves only the named source: Codex inspects only its registry record and required tool guidance, without assessing the corpus or unrelated sources.

For the first corpus run, Codex assesses the **complete registered corpus** using the Project Subject, user instructions, source paths, and filenames. It does not select or exclude a source merely because of its format. It lists sources that appear relevant and any it recommends postponing because their names/paths make them clearly unrelated. If a filename/path does not reveal relevance, Codex proposes reading that file; once read, it creates the normal summaries. The user may approve all proposed files, exclude selected sources/folders, or approve a narrower scope. Later runs normally cover only new or changed sources.

For an exceptionally long approved source, Codex applies the managed skill's long-document path before full reading or summarization. Source byte size is only a preliminary signal. After readable text exists, Codex uses recorded or locally measured character, line, and estimated-token counts, incrementally inspects structure, and decides coherent boundaries. No smart EditorLM splitter is added.

Codex creates exact physical section files under `.editorlm/processed/<source-id>/sections/` and a `DOCUMENT_MAP.md`, verifies ordered complete coverage without duplicated overlap, then creates section-level neutral and active-context summaries. The document-level summaries are synthesized from those section summaries. All sections remain derived children of the original registered source.

For any approved file that requires conversion—HTML/HTM, RTF, CSV, Excel, PDF, DOCX, PPTX, or a supported text-heavy image—Codex first runs the documented extractor or OCR tool, then reads reviewed parsed text and creates the same summaries. Non-text images use the approved vision rule. Codex must not silently omit files, install software, or summarize unreviewed OCR text.

Codex must wait for explicit approval before processing a proposed scope. A direct instruction to process one named source is that approval. Assessment alone does not authorize extraction, package installation, web use, downloads, non-EditorLM provider calls, or environment changes; those external actions retain their separate approval boundaries.

## Codex workflow

For each approved directly readable source—including Markdown, plain text, source code, and supported text configuration—Codex:

1. Opens the original file in `sources/`.
2. Creates or refreshes the neutral **Level B general summary**.
3. Creates or refreshes the high-recall **Level C context summary** for the saved Project Subject.
4. Updates the corpus map with links to the original and generated artifacts.
5. Adds `editorlm_source_processed: sources/path/to/file.ext` beside the completed map entry, enabling a later explicit incremental embedding scope without claiming corpus-wide completion.
6. Tells the user what was processed, what remains unprocessed, and one clear next action.
8. When any source page remains unreadable, creates or refreshes `work/UNREADABLE_PAGES.md` with a link to the original page or image, the recorded limitation, and a place for the user to supply text or provide a clearer replacement source.

Codex uses normal workspace reading and its normal file-edit approval flow. There is no `process-sources` command, custom chat, or custom source reader for directly readable text. The source-processing skill gives Codex the workflow; the generated Markdown files are the connection back to EditorLM.

## Generated artifacts

Stage 5 follows the artifact paths in [Corpus Navigation and Knowledge Architecture](../Document_plan/Corpus_Navigation_and_Knowledge_Architecture.md):

```text
.editorlm/knowledge/
├─ corpus/
│  └─ CORPUS_MAP.md
└─ documents/
   └─ <source-artifact-id>/
      ├─ GENERAL_SUMMARY.md
      └─ task_summaries/
         └─ PROJECT_SUBJECT.md
```

The processing creates two distinct knowledge levels from each approved source:

1. **Level B — General summary:** a fuller neutral `GENERAL_SUMMARY.md` for the source. Codex opens it only when the corpus map, the user, or retrieval suggests the source is relevant.
2. **Level C — Context summary:** a high-recall summary for the active Project Subject. It preserves support, opposing material, qualifications, gaps, and pointers to the original.

`CORPUS_MAP.md` connects all of those artifacts to the original file.

For directly readable document, code, and configuration text, there is no duplicate parsed-text file: the original is already the readable Level-D source.

## Evidence-gap review

After Source Processing, Codex normally reviews whether the available evidence appears sufficient before planning or drafting. This is a focused agent review, not a separate application feature, knowledge layer, citation system, or verification engine. If the user requests later work directly, Codex recommends the review once and follows the user's choice without creating missing artifacts automatically.

Codex reads the Project Subject, Corpus Map, relevant summaries, and source registry. Before describing evidence as missing, it compares registered sources with the exact per-source processing records and knowledge links in the Corpus Map. A corpus-wide completion marker may include documented exclusions or postponements, so Codex also considers whether a registered but unprocessed source may contain the required evidence.

During this review, Codex uses only an unprocessed source's path, filename, type, and registration or processing status. It does not read or process the source automatically. If the source may be relevant, Codex explains that briefly and offers to process it through the normal Source Processing approval flow.

If no registered source appears likely to contain the evidence, Codex asks the user to add the missing source, explicitly authorize a focused web search, or proceed without it. It does not search, download, process a source, or rely on external material without the required approval. Any accepted limitation remains explicit. The same rule applies if a new material gap appears during planning, drafting, review, or verification.

## What Stage 5 does not do

- It does not implement local conversion itself: supported binaries first enter through the documented conversion/OCR tools, then use this same summary flow. Non-text visual content follows the approval-gated vision rule.
- It does not embed sources, create SQLite data, or perform semantic search.
- It does not use the web, download material, or fill evidence gaps without asking the user.
- It does not install dependencies as part of assessment or processing unless the user separately approves that environment change.

## Acceptance criteria

- For an approved directly readable document, code, or configuration source, Codex creates the Level B and C artifacts in the documented locations and links them in `CORPUS_MAP.md`.
- Codex never processes a source merely because it was added or because the user typed **Assess Source Processing**.
- The user can approve a narrow scope and see exactly which sources were processed.
- A direct named-source request processes only that registered source and does not trigger a corpus-wide assessment.
- For an initial corpus run, Codex recommends all registered readable-text sources but lets the user exclude any source or folder before processing begins.
- Each approved source produces the three documented knowledge levels: a one-to-three-sentence overview entry, a general summary, and an active-context summary.
- Each fully processed source receives its exact per-source completion record; a partial or merely assessed source does not.
- Codex preserves the original source and opens it again when verifying an important claim, quotation, or conclusion.
- A new Project Subject creates a new context summary without recreating the unchanged general summary.
- An exceptionally long source is not summarized as a whole first: Codex creates exact derived sections after approval, summarizes them one at a time, and synthesizes the document summaries while preserving the original source and canonical extracted text.
- Before reporting missing evidence, Codex considers potentially relevant registered-but-unprocessed sources without reading them automatically and offers approved processing when appropriate.
- If the evidence is not present locally, Codex asks the user to add it, approve a focused web search, or continue with the limitation.
- The final Codex response identifies the next useful user action.

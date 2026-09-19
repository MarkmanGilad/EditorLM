> **Archived 2026-09-19.** Historical record only; superseded by the Project Book (`Docs/Project_Book/`, Hebrew edition in `Docs/Project_Book_Hebrew/`). Do not implement, plan or cite current behaviour from this document.
> **הועבר לארכיב ב־19.09.2026.** מסמך היסטורי בלבד; ספר הפרויקט (`Docs/Project_Book/`, ובעברית `Docs/Project_Book_Hebrew/`) מחליף אותו. אין לממש, לתכנן או לצטט ממנו התנהגות נוכחית.

# EditorLM Source Processing Design

## Optional disability regulations

- After the Project Subject is agreed, Source Processing assesses whether the disability regulations are useful and includes them in its proposed processing scope. It may also offer them when a need emerges later.
- Explain the benefit and normal EditorLM embedding charges. Add the regulations only after explicit scope approval; installation consent alone does not approve adding this source. Declining does not block other sources or structured schedule lookup.
- Copy the retained `.editorlm/law/impairment-schedule/DisabilityStatue.html` unchanged into `sources/regulations/DisabilityStatue.html`, without overwriting existing material. Use normal registration, HTML extraction, the registered summary policy, corpus mapping and automatic embedding of the approved source. The verified managed regulations source is summary-waived but still requires canonical text, locations and a description. Identify it as legal reference, not patient evidence.
- Reuse an unchanged indexed copy. A different source version requires review and approval before replacement. Retained version does not establish legal currency.
- Search by the actual source path through existing semantic search; verify candidate provisions using the structured schedule tool and retained original wording.
- This supersedes the unshipped shared-vector artifact design: no separate SQLite download, server artifact endpoints, special MCP search scope, installer option, or separate billing mechanism.

## Contents

- [Purpose](#purpose)
- [What starts a processing run](#what-starts-a-processing-run)
- [Processing scopes](#processing-scopes)
- [Project Subject](#project-subject)
- [Long sources and combined summaries](#long-sources-and-combined-summaries)
- [Processing pipeline](#processing-pipeline)
- [Format behavior](#format-behavior)
- [Chunks and source pointers](#chunks-and-source-pointers)
- [Generated artifacts](#generated-artifacts)
- [Incremental processing and new contexts](#incremental-processing-and-new-contexts)
- [Evidence-gap check before planning](#evidence-gap-check-before-planning)
- [Failures and user control](#failures-and-user-control)
- [Responsibilities](#responsibilities)
- [Acceptance criteria](#acceptance-criteria)
- [Open decisions](#open-decisions)

## Purpose

Source Processing is EditorLM's main differentiated workflow. It turns an approved scope of local source files into reusable, source-grounded knowledge that Codex can navigate while helping the user create a document. It has two deliberately separate parts: automatic, local **Basic Source Processing** and user-approved, Codex-led **AI Source Processing**.

When supported source files appear or change under `sources/`, EditorLM automatically performs only fast local registration: format/status recording, hashing, directly readable-text validation where applicable, and local registry/log updates. It does not extract document formats, run OCR, create locations or summaries, embed content, invoke Codex, or make a provider/network request.

Codex controls the recommendation, not the decision: after inspecting the ready corpus and the user's task, it advises whether AI Source Processing would help and proposes the smallest useful scope. The user approves, changes, or declines that scope; a user may edit a project skill to waive future approval. The EditorLM panel has no processing button or stage-specific prompt; it reports concise registration counts plus **Ask the agent how to continue**.

When Codex finishes all required knowledge artifacts for one source, it reports the exact source version, description, summary-policy fields and completion through `editorlm_update_source_record`. The registry refreshes `CORPUS_MAP.md`; Markdown completion markers are not authoritative. The completed exact source is then embedded automatically under the installation consent while the rest of the corpus may remain unprocessed; any resulting semantic index is partial.

## What starts a processing run

The user adds source files through Windows or VS Code into `sources/`. EditorLM automatically performs local source registration for supported files after the watcher settles. The user later asks Codex to assess source processing. Codex uses one relevance rule for the complete registered corpus: Project Subject, user instructions, paths, and filenames—not file format—determine the proposed scope. After approval it reads directly readable sources or runs the documented local extractor first for selected special formats, then creates the same knowledge artifacts. A name/path that does not reveal relevance is a reason to read the file, not to omit it. Documents in `sources/excluded/` are deliberately outside the corpus: they are not candidates for either step, do not create index or status records, and are not used as evidence unless the user explicitly moves or requests them.

Before the first run for a corpus, the user and Codex create an editable **Project Subject** in their normal workflow. Codex reads the saved Markdown artifact to direct later work. The user can revise it with Codex or establish another compact context for a different task. The EditorLM panel remains limited to setup and file-registration status; it does not inspect or select workflow artifacts.

AI Source Processing does not begin merely from a file watcher. EditorLM uses VS Code's existing workspace file watcher to identify added, changed, renamed, or deleted files, automatically runs the bounded local Basic Source Processing for eligible files, and displays their status. It never sends content to Codex or the embedding gateway without the user's command.

The watcher is a fast change signal, not the final source-version decision. When Codex runs approved Source Processing or automatic embedding, EditorLM calculates a standard content hash for each candidate file and compares it to the hash stored beside that file's chunks and vectors in `.editorlm/index.sqlite`. Only a changed hash makes those retrieval records and dependent artifacts stale and requires reprocessing.

Git is optional. When enabled, its status may be shown as a helpful signal, but Git is not the source of truth because users may not enable it, stage changes, or commit source files.

## Processing scopes

| Scope | Use |
| --- | --- |
| New or changed sources | Normal update after the user adds or edits files. |
| Full corpus | Intentional rebuild of all generated source knowledge. |
| Folder | Process one part of a corpus, such as `sources/cases/`. |
| Selected files | Process or retry particular documents. |
| New context introduced after initial processing | Reuse unchanged retrieval data; create a later-context summary only for selected completed sources and only with user approval. |

Before a full rebuild or an action that replaces generated artifacts, EditorLM identifies what will change. Existing combined and later-context summaries remain available unless the user explicitly replaces or deletes them.

## Project Subject

The user and Codex build `work/PROJECT_SUBJECT.md` together using normal Codex chat, skills, and file-writing behavior. It is compact directional context rather than a specification: its body is exactly one prose paragraph of 3–5 complete sentences and no more than 120 words. It contains only the intended output, central question or thesis, relevant perspective or audience, and how sources should support the work. It has no headings, lists, sections, source summaries, background narrative, or detailed requirements.

If a page cannot be converted into reliable text, Source Processing creates or refreshes `work/UNREADABLE_PAGES.md`. Each entry links to the original page or image, states the limitation, and gives the user a place to provide text or replace the source. Resolved entries are removed.

Codex reads this compact artifact while creating the combined summaries and never expands it during Source Processing. Detailed requirements remain in their original source and move into `work/<document-id>.PLAN.md` or another working artifact only when later work needs them.

## Long sources and combined summaries

- Keep one canonical text and one `GENERAL_SUMMARY.md`; do not create section files, section summaries or a separate document map.
- Read numbered ranges with `editorlm_read_source_text`; retain its version and resume from the last covered line after interruptions.
- Use searchable Markdown headings for chapters, witnesses and topics, with canonical line ranges. Search headings and read only the relevant sections when revisiting a long summary.
- Include all contexts known during initial processing together under the relevant headings; avoid repeating the same facts.
- Check full coverage and continuity of testimony/topics crossing ranges before reporting completion.
- After initial processing is complete, a newly introduced context may receive a separate `contexts/<id>.md` only with user approval. Earlier summaries remain unchanged.
- Earlier physical-splitting proposals are superseded by this locally implemented policy; no migration is provided.

## Processing pipeline

```text
Source added or changed under sources/
  -> EditorLM automatically detects the change after watcher debounce
  -> Basic Source Processing records metadata and validates direct text where applicable
  -> save local registration state

Codex assesses ready sources + active Project Subject
  -> user approves AI-processing scope
  -> convert, OCR and review the approved sources as required
  -> Codex creates one combined summary covering all initially known contexts
  -> report exact source version, description, policy and completion
  -> automatically create deterministic chunks and embed each completed source under installation consent
  -> store records and vector BLOBs in .editorlm/index.sqlite
  -> update CORPUS_MAP.md and processing status
```

The source version is the boundary for reusable work. If it has not changed, EditorLM does not repeat extraction, chunks, embeddings or the combined summary solely because the user introduces a different work context.

## Format behavior

| Source type | MVP handling | Source pointer where available |
| --- | --- | --- |
| Markdown and plain text | Codex reads and normalizes the text. | File path, heading, paragraph/text range. |
| CSV | Preserve headers, row numbers, column names, and cell values in deterministic derived text. | File path, sheet-free row and column. |
| Excel (`.xlsx`, `.xls`) | Preserve workbook, sheet, row, column, and cell information in deterministic derived text. | File path, sheet, row, column, and cell reference. |
| RTF | Locally convert readable paragraphs and standard Unicode escapes without changing the original. | File path and paragraph. |
| PDF | Preserve usable selectable text with `pypdf`; render and OCR only scanned or defective pages through Stage 10. | File path and page. |
| DOCX | User-approved local `extract-source.py` extraction with `python-docx`. | File path, paragraph, table, and row where available. |
| PPTX | User-approved local `extract-source.py` extraction with `python-pptx`. | File path, slide, text shape, table row, and speaker notes where available. |
| Image or scanned page | Codex vision creates labeled descriptions for non-text content; supported text-heavy images use local OCR and mandatory queued review. | File path and image/page; OCR confidence/bounding boxes or an AI-derived visual label. |

Dedicated OCR is implemented for supported text-heavy images and scanned PDF pages on Windows. Unreviewed queued OCR cannot become canonical source text; unreadable content is recorded explicitly, never invented. Native macOS runtime packaging and validation are deferred to [Stage 23](../Implementation/23_macOS_Feature_Parity.md).

## Chunks and source pointers

Chunking is a local, deterministic preparation step, not a second agent. Its purpose is to give semantic retrieval useful, limited-size passages without losing the ability to return Codex to the original source.

The proposed baseline is document-aware chunks of about **800 tokens** with modest overlap, keeping page, heading, paragraph, or slide boundaries whenever possible. For a legal document, a chunk should preserve the relevant page and paragraph range; for a paper, its heading and nearby paragraph range; for a slide deck, its slide boundary. Very short sections may remain a single chunk.

Every chunk record contains:

- stable chunk ID;
- source path and observed source version (modification time and size);
- normalized text or a local text-range pointer;
- the most precise original location available;
- an AI-derived visual-content label when applicable;
- chunking version and embedding model/dimension metadata.

When `semantic_search_sources(query, scope?, limit?)` returns matches, it returns the requested number of short excerpts plus these pointers. Codex decides whether to call it, chooses the query, scope, and result count, and may issue additional refined searches. Codex opens the referenced source, summary, or normalized text itself and decides whether it supports the requested work.

## Generated artifacts

Source Processing produces local, inspectable artifacts:

```text
.editorlm/
  PROJECT_MAP.md
  knowledge/
    corpus/CORPUS_MAP.md
    documents/<document_id>/GENERAL_SUMMARY.md
    documents/<document_id>/contexts/<context_id>.md  # Only a later approved context
  state/source-registry.json
  state/processing-log.jsonl
  processed/<source_id>/parsed-text.*      # Only when a source needs extraction
  processed/<source_id>/location-map.*
  index.sqlite
```

Original evidence remains only in `sources/`; generated parsed text and location maps never sit beside it. Markdown, plain text, supported source code, and supported text configuration inputs are already readable text, so Corpus Map entries link directly to the originals instead of duplicating them. Stage 4 keys the single `source-registry.json` directly by source-relative path and uses VS Code watcher status plus persisted file modification time and size for incremental registration. The append-only `processing-log.jsonl` holds compact per-attempt history. Codex does not need these technical records. Stage 5 creates `CORPUS_MAP.md` for directly readable sources, and Stage 6 extends it for extracted formats; `.editorlm/PROJECT_MAP.md` links it alongside the generated source-knowledge root, working-document folders, and skills. The Corpus Map is a generated, path-sorted Markdown index grouped by processing status; it provides the explicit source-to-parsed-text and source-to-location-map links that Codex needs for extracted formats. Later stages may introduce internal artifact IDs only where they are genuinely needed for extracted text, chunks, or vectors. `GENERAL_SUMMARY.md` combines source coverage and all initially known contexts under searchable chapter/topic headings. Later approved context summaries are intentionally high recall: they preserve potentially relevant evidence, qualifications, counterarguments, gaps, and source pointers for the selected Project Subject.

## Incremental processing and new contexts

| Change | Work repeated |
| --- | --- |
| New source file | Process that source fully and update corpus-level artifacts. |
| Changed source file | Reprocess that source and mark its dependent summaries and retrieval artifacts stale. |
| New work context, unchanged source | With user approval, Codex creates only a later-context summary. Reuse normalized text, chunks, vectors, the combined summary and the unchanged semantic index. |
| Full rebuild | Reprocess the selected corpus after user confirmation. |

Earlier later-context summaries remain available for comparison. The user may delete them explicitly, but EditorLM never deletes them merely because a new perspective is created.

For the initial Project Subject, one source-processing task creates the source description and one `GENERAL_SUMMARY.md` containing source-wide coverage and all initially known contexts. For a later Project Subject or named context, Codex creates only the approved `contexts/<context-id>.md` for the selected completed source; it does not repeat unchanged description, combined summary, extraction, chunks or embeddings.

RAG is source-version data, not context data. A new context never rebuilds, adjusts, or duplicates the RAG index. Codex combines the user’s current context/question with the existing summaries and semantic retrieval results when deciding what original material to read.

## Failures and user control

## Evidence-gap check before planning

Starter documents under `sources/starter/` and result examples under `sources/examples/` are writing-workflow inputs, not evidence sources. They do not enter Source Processing, corpus summaries, chunks, embeddings, or evidence-gap sufficiency unless the user separately places a file under `sources/` for evidentiary use.

After AI Source Processing completes and before Codex proposes `work/PLAN.md`, Codex must assess whether the available project evidence appears sufficient for the active Project Subject. It flags material gaps that may be central to the work—for example, a governing law, contract, amendment, cited precedent, referenced paper, dataset, or missing primary source.

Before calling evidence missing, Codex compares registered sources with the Corpus Map's per-source processing records and considers whether a registered but unprocessed source may contain it. It uses only the source's path, filename, type, and status at this point. If the source may be relevant, Codex offers to process it through the normal approval flow; it does not read it automatically.

If no registered source appears likely to contain the evidence, Codex asks the user to add the document, explicitly authorize a focused web search, or proceed without it. It must not search the web, download a document, process a source, or use external material without the required permission. The same rule applies whenever a material gap becomes apparent during research, planning, drafting, review, or verification.

The panel shows the current state of each selected file: new, queued, processing, processed, stale, failed, or not extractable. It shows a concise reason for failure and provides retry for only the affected files.

The panel also shows actual token usage where Codex or the embedding gateway makes it available. The MVP records usage but does not estimate cost or calculate a bill.

The user can pause a run, cancel before the next file/batch begins, or return to normal Codex use while processing is not running. A canceled run keeps completed, valid artifacts and clearly marks unfinished work; it does not claim that the corpus is fully processed.

## Responsibilities

| Responsibility | Owner |
| --- | --- |
| Choosing context, scope, and whether to process | User |
| File discovery and status | EditorLM, using VS Code's workspace watcher |
| Extracting/understanding sources, vision, summaries, reasoning | Codex |
| Normalized-text persistence, location maps, deterministic chunks, SQLite records, and semantic ranking | EditorLM |
| Embedding new/changed chunks | EditorLM gateway with OpenAI `text-embedding-3-large` |
| Reading original passages and deciding whether they support work | Codex |
| Editing project Markdown documents | Codex through its normal proposal/approval flow |

## Acceptance criteria

- A supported source added or changed under `sources/` automatically receives only local Basic Source Processing; no provider or Codex request occurs in that step.
- A source receives its per-source completion report only after its canonical text, applicable locations, description and registered summary-policy requirements are complete; assessment or partial work does not qualify it.
- No source is read for AI Source Processing until Codex proposes the scope and the user approves it. Once processing completes, its normalized chunks may be sent for embedding under the standing installation consent without another prompt.
- A processed source produces either the original readable text or generated parsed text, a location map where available, chunks, vectors, one combined summary with searchable headings and canonical line ranges.
- A legal plaintiff/defendant context or a different academic thesis introduced after initial processing can produce a distinguishable later-context summary with user approval and without re-embedding unchanged text.
- A semantic result contains a source pointer precise enough for Codex to open the original source itself.
- A changed source reprocesses without rebuilding unrelated unchanged sources.
- A failed or not-extractable file is visible and retryable; no unsupported extraction is presented as source text.
- A user can work with Codex freely before, during, and after Source Processing.

## Open decisions

The normalized-text and location-map formats are implemented (`parsed-text.txt` plus a versioned `location-map.json` with typed `sourcePath`/`pageNumber` fields). The remaining evaluation-driven decisions — chunking baseline, source-version hashing for moved files, cancellation/resume rules and the representative corpus — are listed in [Open Technical Decisions](../Future_Plans/Open_Technical_Decisions.md).

# Stage 4 — Source Discovery and Status

**Status:** Implemented for the current VS Code MVP. File discovery, workspace watching, source-status display, placement alerts, and scope preview are implemented; all content processing remains out of scope.

## Intended goal

After the user has completed Stage 3 by adding the first source corpus, use VS Code file discovery and workspace watching to keep the EditorLM panel's source status and scope-selection dialog accurate. This stage performs no extraction, summarization, hashing, embedding, database write, provider call, or source processing.

## Source discovery

EditorLM discovers processing candidates under `sources/` and its subfolders, using normal VS Code workspace APIs. The initial source list is refreshed when an EditorLM project is opened; a VS Code file-system watcher then updates the visible list when files are created, changed, deleted, or moved.

This includes normal Windows File Explorer operations. When a user copies or moves a file into the open project folder, VS Code normally reports it as a creation; a move within the workspace normally appears as deletion of the old path and creation of the new path. A short operating-system watcher delay is acceptable. EditorLM relies on VS Code's documented file-system watcher events rather than requiring the user to add files through its panel. User-configured VS Code watcher exclusions can prevent events for excluded folders, so `sources/` must not be excluded by EditorLM's recommended workspace settings. See the [VS Code FileSystemWatcher API](https://code.visualstudio.com/api/references/vscode-api#FileSystemWatcher).

The view recognizes the MVP source formats: Markdown, plain text, CSV, Excel (`.xls`, `.xlsx`), PDF, DOCX, PPTX, and common image files. Unsupported files remain in the normal Explorer but are labeled **unsupported** if shown in EditorLM; they are never silently treated as sources.

VS Code watchers usually report a rename as a deletion and a creation. Stage 4 reports those events accurately rather than attempting to infer or record a separate rename history. File content is never read merely to update this status view.

## Source-placement alerts

EditorLM also watches the rest of the workspace for **possible source files outside `sources/`**. A supported source-format file in an unclassified user folder or at the workspace root is shown as **needs placement review**, with its relative path. This is an alert, not a claim that the file is definitely misplaced: Markdown and text can be either sources or working artifacts.

Files in the initialized project locations—`sources/`, `excluded/`, `planning/`, `draft/`, `skills/`, and `.editorlm/`—and root `AGENTS.md` are excluded from these alerts. `docs/` and `knowledge/` are reserved for EditorLM-generated Markdown artifacts, so their `.md` and `.markdown` files are excluded; supported source-format files such as PDF, DOCX, PPTX, text, or images placed there are shown as **needs placement review**. This prevents normal working documents and generated artifacts from being treated as incorrectly stored sources while still catching original sources placed in the wrong folder.

EditorLM never moves, copies, or reclassifies a flagged file. The user may leave it where it is or ask Codex to move it; Codex uses its normal file-edit proposal and approval flow. Only files under `sources/` appear in the **Process Sources** scope dialog.

Documents in `excluded/` never trigger a placement alert, appear in processing scope, or receive a processing record. The folder is only an intentional local exclusion, not persistent EditorLM state: when the user moves a file from `excluded/` into `sources/`, normal VS Code watcher events make it an unprocessed processing candidate.

## Placement-alert presentation

The alert is persistent in the EditorLM panel, not a fleeting message. It uses the current VS Code theme's warning/error color (normally red or amber) and includes a short explanation, for example:

> **Possible source outside `sources/`**  
> `Downloads/smith-paper.pdf` will not be included in Source Processing. Move it to `sources/` yourself, or ask Codex to propose the move.

The panel lists each flagged relative path beneath the explanation. It does not show a move button or automatically open a separate editor; the user can work normally in VS Code or ask Codex in the existing chat. The alert clears automatically when the file is moved into `sources/`, removed, or no longer matches a possible-source format.

## Status model

Before Source Processing exists, every supported discovered source is **unprocessed**. The panel shows compact counts and, when expanded, the relative paths:

| State | Meaning in Stage 4 |
| --- | --- |
| Unprocessed | A supported file exists under `sources/` but has no processing record. |
| Unsupported | A file is outside the MVP source-format set. |
| Needs placement review | A possible source file is outside `sources/` in an unclassified workspace location. It is not eligible for processing until the user moves it into `sources/`. |
| Excluded | A document is under user-managed `excluded/`. It is intentionally outside the corpus and has no EditorLM processing state. |
| Removed | A previously visible path was deleted during the open workspace session. |
| Changed | A watcher observed a file update during the open workspace session; it remains unprocessed until a later processing stage establishes a durable source version. |

**Processed**, **stale**, and **failed** are deliberately not claimed in Stage 4. They require the content-hash and processing records introduced in later Source Processing stages. This avoids creating a second file-status database just to duplicate VS Code's watcher.

## Process Sources scope dialog

Stage 1 created the button and dialog shell. Stage 4 makes their selection meaningful without starting work:

1. **New or changed sources** is the default. Until processing records exist, it resolves to all supported unprocessed sources.
2. **All sources** resolves to every supported source under `sources/`.
3. **A folder** opens a native VS Code picker limited to folders below `sources/`, then resolves to the supported files inside it.
4. **Selected files** opens a native multi-select picker of discovered supported sources.

After a choice, the panel shows the selected count and relative paths. Selecting a scope still performs no processing in Stage 4. If no supported sources match, it explains why and returns the user to the normal Explorer; it does not add another panel button.

## Later-source workflow

Adding a source during research, planning, drafting, review, or verification must not interrupt the user or rebuild the corpus. EditorLM marks the file as **unprocessed** in the panel. When the user is ready, the existing **Process Sources** button opens its scope-selection dialog with **New or changed sources** as the default.

When later processing stages are implemented, this same scope selection supports incremental work: it creates retrieval data, a general summary, and an active-Project-Subject context-directed summary only for new or changed source files. It leaves unchanged sources, their vectors and summaries, and all plans, drafts, reviews, and other user artifacts untouched.

The user does not need a separate corpus-ready checkpoint for later additions; the **Process Sources** click remains the explicit **AI Source Processing** confirmation. Stage 5 automatically handles only the fast local Basic Source Processing. If the user changes the Project Subject rather than the source corpus, EditorLM reuses the unchanged retrieval index and creates new context-directed summaries; it does not rebuild RAG data.

## Boundary

VS Code provides file discovery and change notifications. EditorLM displays a compact source-processing status; it does not build a duplicate file explorer or process files automatically. It stores no independent file inventory or source-version record in this stage.

## Out of scope

- Reading source content, generating hashes, or determining a durable source version.
- Source extraction, summaries, embeddings, SQLite, semantic retrieval, or generated knowledge artifacts.
- Calling Codex, an embedding gateway, or another hosted service.
- Automatically processing after a watcher event.
- A custom file explorer, upload system, or rename-history system.

## Acceptance criteria

- The EditorLM panel lists supported files under `sources/`, identifies unsupported files, and flags possible source files outside `sources/` for placement review without changing the normal VS Code Explorer.
- A placement alert never moves or reclassifies a file. The user may ask Codex to move it through Codex's normal proposal and approval flow.
- A placement alert remains visibly explained in the EditorLM panel, using the active VS Code warning/error color, until the affected file is moved, removed, or no longer a possible source.
- Creating, modifying, deleting, or moving a file under `sources/` updates the displayed status during the open workspace session without reading file content or starting processing.
- **Process Sources** remains the panel's only action button.
- The scope dialog accurately offers new/changed sources, all sources, a folder, and selected files; in this stage it only displays the resulting candidate set.
- If no eligible source is present, the dialog explains that outcome without a provider call, file write, or extra action button.
- Stage 4 creates no source-content hash, SQLite record, provider request, or generated knowledge artifact.

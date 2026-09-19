> **Archived 2026-09-19.** Historical record only; superseded by the Project Book (`Docs/Project_Book/`, Hebrew edition in `Docs/Project_Book_Hebrew/`). Do not implement, plan or cite current behaviour from this document.
> **הועבר לארכיב ב־19.09.2026.** מסמך היסטורי בלבד; ספר הפרויקט (`Docs/Project_Book/`, ובעברית `Docs/Project_Book_Hebrew/`) מחליף אותו. אין לממש, לתכנן או לצטט ממנו התנהגות נוכחית.

# Stage 3 — Add Sources

**Status:** **Finished.** EditorLM provides and watches the native `sources/` folder; it does not upload, move, or direct later workflow work.

## Goal

The user adds files through Windows File Explorer or standard VS Code Explorer. EditorLM provides the `sources/` destination, automatically registers supported files locally, and counts likely misplaced sources. It never uploads, moves, copies, reads, or summarizes source contents during this step. Documents deliberately outside the corpus belong in `.editorlm/excluded/`, not in `sources/`. Codex explains when adding sources is the appropriate next action.

This step is complete when at least one supported source is present under `sources/` and automatically registered. Codex—not the application—then assesses the project and guides the user toward Project Definition or another requested task.

## Registration and agent-led flow

1. EditorLM creates `sources/` during initialization and registers supported files already present there.
2. The user may later add files or subfolders through Windows or VS Code Explorer.
3. EditorLM automatically updates local registration records and concise counts for supported, unsupported, failed, and likely misplaced files. This registration does not read special-format source content.
4. The panel continues to say **Ask the agent how to continue**. Codex inspects project state and explains whether sources should be added, Project Definition should begin, or another task is appropriate.

## Boundary

This stage does not build an upload system, duplicate the VS Code Explorer, automatically move user files, scan source contents, or start processing. It relies on normal Windows and VS Code file operations.

## Note on later additions

There is no separate corpus-ready control or processing button. If the user adds sources later, EditorLM does not rebuild the corpus automatically. Stage 4 detects and registers them; Codex later assesses whether deeper processing is useful and waits for the user's approval.

## Out of scope

- Watching, hashing, classifying, or reporting changed source files.
- Text extraction, summaries, embeddings, vectors, SQLite, or semantic retrieval.
- Calling an embedding gateway or any hosted EditorLM service.
- Processing a source or sending it to a provider without the user's later explicit approval in Codex.

## Acceptance criteria

- The initialized panel shows concise file-registration counts without directing a workflow stage or explaining file-addition methods.
- The user can add sources and subfolders using Windows or VS Code without an EditorLM upload feature.
- The EditorLM panel does not add a source-processing button. Codex recommends a scope and the user's explicit approval is required before any processing or provider use begins.
- No source is moved, processed, or sent to a provider by EditorLM during this stage.

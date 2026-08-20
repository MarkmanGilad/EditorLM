# Stage 3 — Add Sources

**Status:** Implemented for the current VS Code MVP. EditorLM guides the user to the native `sources/` folder; it does not upload, move, or process source files.

## Goal

Immediately after project initialization, guide the user to add the source corpus before defining the Project Subject. The user adds files through Windows File Explorer or standard VS Code Explorer; EditorLM provides the `sources/` destination, automatically registers supported files locally, and warns about likely misplaced sources. It never uploads, moves, copies, reads, or summarizes source contents during this step. Documents deliberately outside the corpus belong in `.editorlm/excluded/`, not in `sources/`.

This step is complete when at least one supported source is present under `sources/` and automatically registered. EditorLM then guides the user to define the Project Subject. Only after the subject is approved does Codex assess the registered corpus for deeper subject-directed processing.

## Guided workflow

1. Immediately after setup, EditorLM shows **Add sources** and reveals the existing `sources/` folder in native Explorer.
2. It explains that the user can drag files into that folder, copy them through Windows, or add them using VS Code Explorer, including subfolders.
3. The user adds the desired source files.
4. EditorLM automatically registers supported sources locally and reports unsupported or likely misplaced files. This registration does not read source contents.
5. When a supported source is registered, EditorLM advances to **Start Project Definition**. After the subject is approved, Codex can assess deeper processing.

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

- The EditorLM panel directs the user to the existing `sources/` folder and explains the supported normal file-addition methods.
- The user can add sources and subfolders using Windows or VS Code without an EditorLM upload feature.
- The EditorLM panel does not add a source-processing button. Codex recommends a scope and the user's explicit approval is required before any processing or provider use begins.
- No source is moved, processed, or sent to a provider by EditorLM during this stage.

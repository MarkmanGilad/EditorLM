# Stage 3 — Add Sources

**Status:** Implemented for the current VS Code MVP. EditorLM guides the user to the native `sources/` folder; it does not upload, move, or process source files.

## Goal

After the Project Subject is agreed, guide the user to add the source corpus to the project. The user adds files through Windows File Explorer or the standard VS Code Explorer; EditorLM provides the `sources/` destination and clear readiness guidance, but never uploads, moves, or copies source files without explicit user action. Documents deliberately outside the corpus belong in `excluded/`, not in `sources/`.

Stage 3 is complete when the user has added the sources they want for the first AI processing run. Stage 4 discovers and automatically registers those files; Codex then assesses the complete registered corpus by relevance and, after approval, uses Stage 5 summaries with Stage 6 conversion where needed.

## Guided workflow

1. EditorLM shows **Add sources** and reveals the existing `sources/` folder in the native Explorer once when this stage becomes active.
2. It explains that the user can drag files into that folder, copy them through Windows, or add them using VS Code Explorer, including subfolders.
3. The user adds the desired source files.
4. EditorLM automatically registers the added sources in Stage 4. The user can keep adding files, then ask Codex to assess whether deeper processing is useful.
5. Clicking the button opens the scope-selection dialog created in Stage 1. Until the relevant Source Processing stage is implemented, selecting a scope performs no processing; once processing exists, the click is the explicit user consent required before any processing or provider use begins.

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

# EditorLM Implementation Log

## Contents

- [2026-08-16 — Stages 1–3 foundation](#2026-08-16--stages-13-foundation)

## 2026-08-16 — Stage 1 foundation

Implemented the initial VS Code extension foundation for Stage 1 only.

### Completed

- Standard TypeScript VS Code extension manifest, build configuration, and native Explorer Tree View.
- EditorLM Activity Bar container and document-style icon.
- Codex IDE extension dependency (`openai.chatgpt`) with automatic install/activation and opening of Codex's existing sidebar.
- Lower Explorer **EditorLM Workflow** view with one actionable item: **Process Sources**.
- Native no-op source-scope Quick Pick with the approved four choices: new/changed sources, all sources, a folder, and selected files.
- Safe project initialization that creates `sources/`, `excluded/`, `knowledge/`, `planning/`, `draft/`, `skills/`, and `.editorlm/`, plus user-editable `AGENTS.md`, `PROJECT_CONTEXT.md`, and default skill folders.
- Independent conversation and artifact language capture, recorded in generated `AGENTS.md`.
- Initial workflow guidance that directs an initialized project to the future Project Subject step.

### Deliberately not implemented yet

- Stage 2 Project Subject flow, including automatic launching of the Codex `project-context` skill: this requires the supported App Server integration planned for Stage 7.
- Stage 3 source-addition flow and source-count guidance.
- Live source-file watching and placement alerts: Stage 4.
- Any source extraction, summarization, hashing, SQLite work, embeddings, provider request, or source processing: Stage 5 and later.
- General translation of default skill instructions into arbitrary selected conversation languages. The current templates record and direct the selected conversation language; supported automated translation is deferred with Codex integration.

### Verification

Ran `npm test` successfully:

- project-folder layout includes `excluded/`;
- Process Sources exposes exactly the four approved scopes;
- initialized projects guide the user to the future Project Subject step;
- initialization writes the language policy, excluded-documents rule, navigation file, and default skill files.
- an installed or missing Codex IDE extension is respectively opened or installed, activated, and opened.

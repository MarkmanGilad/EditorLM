# EditorLM Implementation Log

## Contents

- [2026-08-16 — Stages 1–3 foundation](#2026-08-16--stages-13-foundation)
- [2026-08-16 — Stage 2 Project Subject](#2026-08-16--stage-2-project-subject)
- [2026-08-16 — Stage 3 Add Sources](#2026-08-16--stage-3-add-sources)
- [2026-08-16 — Stage 4 Source Discovery and Status](#2026-08-16--stage-4-source-discovery-and-status)

## 2026-08-16 — Stage 1 foundation

Implemented the initial VS Code extension foundation for Stage 1 only.

### Completed

- Standard TypeScript VS Code extension manifest, build configuration, and native Explorer-sidebar integration.
- EditorLM workflow section below the native Explorer tree, with one action: **Process Sources**; Explorer remains the only file tree.
- The EditorLM panel is the primary place to initialize an opened folder; the welcome page offers initialization only as an optional shortcut.
- The EditorLM panel uses a Webview View so initialization, Project Subject, and later processing controls render as real buttons rather than Tree View text rows.
- EditorLM welcome tab for uninitialized folders, with setup guidance explaining Explorer and the EditorLM workflow section below its file tree.
- Persistent local VS Code installation verified from `editorlm-0.0.1.vsix`; `npm run install:local` now tests, packages, and force-reinstalls later local updates.
- Codex IDE extension dependency (`openai.chatgpt`) with automatic install/activation and opening of Codex's existing sidebar.
- Native no-op source-scope Quick Pick with the approved four choices: new/changed sources, all sources, a folder, and selected files.
- Safe project initialization that creates `sources/`, `excluded/`, `knowledge/`, `planning/`, `draft/`, `skills/`, and `.editorlm/`, plus user-editable `AGENTS.md`, `PROJECT_MAP.md`, and default skill folders.
- Independent conversation and artifact language capture, recorded in generated `AGENTS.md`.
- Initial workflow guidance that directs an initialized project to the future Project Subject step.

### Deliberately not implemented yet

- A later evaluation of Codex App Server integration. The VS Code MVP deliberately does not create a second Codex client or programmatically send prompts to Codex's existing sidebar.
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
- EditorLM contributes its workflow panel below the native Explorer tree without a duplicate file tree.

## 2026-08-16 — Stage 2 Project Subject

### Completed

- `project-context` skill guidance now directs Codex and the user to create or revise `planning/project_subject.md` and add the agreement marker only after explicit approval.
- EditorLM recognizes `editorlm_project_subject: agreed` in the Project Subject Markdown frontmatter as the active-subject state.
- The EditorLM panel removes the misleading Project Subject button and instead shows the exact prompt **Start Project Subject** for the user to type in Codex.
- Generated project `AGENTS.md` maps **Start Project Subject** to `skills/project-context/SKILL.md`, so Codex reads the skill and begins by asking: **What are you writing, and what will be your sources?**
- Project Subject definition is deliberately limited: Codex asks at most one focused follow-up at a time only when the subject remains unclear, and it does not begin planning or give the user a long questionnaire.
- Startup already verifies the Codex extension, installs it if absent, and opens its sidebar. The EditorLM welcome page now explains that any sign-in is completed securely in Codex's own panel; EditorLM does not inspect or manage the user's ChatGPT account.
- Before initialization, the Welcome page shows a prominent Codex-setup card and the uninitialized EditorLM panel repeats the short instruction: complete Codex onboarding with **Next** and **Sign In** before creating the project.
- The Project Subject guidance now requires Codex to ask for context before creating a draft; an agreement marker counts only in top Markdown frontmatter.
- Existing initialized projects receive the clarified Project Subject-start rule as an appended, one-time `AGENTS.md` update that preserves their existing text.
- `PROJECT_CONTEXT.md` was renamed to `PROJECT_MAP.md` to distinguish the stable navigation map from the user-created Project Subject; existing maps migrate only when no `PROJECT_MAP.md` is present.
- The panel view is explicitly declared as a VS Code Webview View, so VS Code renders its workflow actions as buttons instead of requesting a Tree View data provider.
- The panel shows **Add sources** after agreement and withholds **Process Sources** until agreement exists; the command also rejects premature processing attempts.
- The generated `PROJECT_MAP.md` explains the active-subject agreement marker.

### Verification

Ran `npm test` successfully with 16 passing tests, including the exact opening question, generated and upgraded project instruction mapping, safe Project Map migration, strict frontmatter agreement detection, agreed-subject workflow advancement, Source Processing gating, and agreement-marker generation.

## 2026-08-16 — Stage 3 Add Sources

### Completed

- Once a Project Subject is agreed, EditorLM tells the user to add documents under `sources/` using Windows File Explorer or VS Code Explorer, including subfolders.
- EditorLM reveals the existing `sources/` folder in the native Explorer once when the Add Sources stage becomes active.
- **Process Sources** remains the only EditorLM action and is the later explicit processing confirmation. Stage 3 adds no upload, file-move, file-reading, or source-processing behavior.

### Verification

Ran `npm test` successfully with 17 passing tests, including Add Sources guidance and native `sources/`-folder reveal behavior.

## 2026-08-16 — Stage 4 Source Discovery and Status

### Completed

- EditorLM uses VS Code workspace file discovery and watcher events to refresh the local source inventory whenever files are created, changed, deleted, or moved in the open workspace.
- The panel shows the count of supported, unprocessed files under `sources/` and of unsupported files found there. It never opens or reads their contents in this stage.
- Supported possible-source files in unclassified folders or at the project root remain visible as a persistent warning. The warning explains that they are outside the processing corpus and can be moved by the user or through Codex's normal proposal flow.
- Files in `excluded/`, `knowledge/`, `planning/`, `draft/`, `skills/`, and `.editorlm/` are deliberately not placement alerts. In particular, `knowledge/` is not a source-input folder.
- **Process Sources** now resolves the chosen scope to an on-screen list of supported candidate paths. Folder selection is validated under `sources/`; selected files use a native multi-select Quick Pick. A zero-candidate scope explains the outcome. No files are read, changed, or processed.

### Verification

Ran `npm test` successfully with 19 passing tests, including supported/unsupported classification, excluded-folder handling, placement-review classification, panel warning rendering, source-folder reveal, and the existing no-processing boundaries.

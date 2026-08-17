# EditorLM Implementation Log

## Contents

- [2026-08-16 — Stages 1–3 foundation](#2026-08-16--stages-13-foundation)
- [2026-08-16 — Stage 2 Project Subject](#2026-08-16--stage-2-project-subject)
- [2026-08-16 — Stage 3 Add Sources](#2026-08-16--stage-3-add-sources)
- [2026-08-16 — Stage 4 Source Discovery and Status](#2026-08-16--stage-4-source-discovery-and-status)
- [2026-08-17 — Stage 5 Basic Source Processing](#2026-08-17--stage-5-basic-source-processing)
- [2026-08-17 — Evidence-gap workflow rule](#2026-08-17--evidence-gap-workflow-rule)
- [2026-08-17 — Stage 6 format plan and PDF viewer setup](#2026-08-17--stage-6-format-plan-and-pdf-viewer-setup)
- [2026-08-17 — Stage 10 Windows installer foundation](#2026-08-17--stage-10-windows-installer-foundation)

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
- Safe project initialization that creates `sources/`, `excluded/`, `knowledge/`, `planning/`, `draft/`, `skills/`, `.editorlm/`, and `docs/`, plus root `AGENTS.md`, user-editable `docs/PROJECT_MAP.md`, and default skill folders.
- Independent conversation and artifact language capture, recorded in generated `AGENTS.md`.
- Initial workflow guidance that directs an initialized project to the future Project Subject step.

### Deliberately not implemented yet

- A later evaluation of Codex App Server integration. The VS Code MVP deliberately does not create a second Codex client or programmatically send prompts to Codex's existing sidebar.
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
- The navigation map moved from the project root to `docs/PROJECT_MAP.md`, leaving root `AGENTS.md` as the only required root Markdown instruction file. Existing root `PROJECT_MAP.md` and legacy `PROJECT_CONTEXT.md` files migrate only when the new destination does not already exist.
- The panel view is explicitly declared as a VS Code Webview View, so VS Code renders its workflow actions as buttons instead of requesting a Tree View data provider.
- The panel shows **Add sources** after agreement and withholds **Process Sources** until agreement exists; the command also rejects premature processing attempts.
- The generated `docs/PROJECT_MAP.md` explains the active-subject agreement marker.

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
- Root `AGENTS.md` and generated Markdown artifacts in `docs/` or `knowledge/` are deliberately not placement alerts. Source-style files such as PDFs placed in either generated-artifact folder are flagged for placement review.
- **Process Sources** now resolves the chosen scope to an on-screen list of supported candidate paths. Folder selection is validated under `sources/`; selected files use a native multi-select Quick Pick. A zero-candidate scope explains the outcome. No files are read, changed, or processed.

### Verification

Ran `npm test` successfully with 19 passing tests, including supported/unsupported classification, excluded-folder handling, placement-review classification, panel warning rendering, source-folder reveal, and the existing no-processing boundaries.

## 2026-08-17 — Stage 5 Basic Source Processing

### Completed

- Added automatic, debounced local processing for Markdown, Markdown variants, and plain-text files created or changed under `sources/` in an initialized project, plus a local scan of those files already present under `sources/` when a project is initialized or opened.
- Each successful local attempt records modification time, size, character count, line count, and format in `.editorlm/source-registry.json`, and appends a content-free history entry to `.editorlm/processing-log.jsonl`.
- The original source is never changed. The processing path makes no Codex, embedding, provider, SQLite, or other network request.
- **Process Sources** remains a user-controlled AI-processing scope preview until the later AI integration stage; it does not trigger this automatic local work.

### Verification

Ran `npm test` successfully with 21 passing tests, including local registry/log creation and original-source preservation for a Markdown input.

### Deliberately not implemented yet

- Automatic special-format extraction for HTML, PDF, DOCX, PPTX, and images.
- Rich per-file local-processing results in the EditorLM panel.
- Codex summaries, embeddings, vectors, and semantic retrieval.

## 2026-08-17 — Evidence-gap workflow rule

- Added the `source-processing` skill rule requiring Codex to assess material gaps after AI Source Processing and before planning.
- Codex must explain a likely missing source, then ask the user to add it, explicitly authorize a web search, or proceed without it.
- The same rule applies when a material gap appears during research, planning, drafting, review, or verification. Codex never searches, downloads, or relies on external material without explicit permission.
- Existing project `source-processing/SKILL.md` files receive the marked rule without replacing user-authored instructions.

## 2026-08-17 — Stage 6 format plan and PDF viewer setup

- Split Stage 6 into independently approved and tested sub-stages for HTML, CSV, Excel, PDF, DOCX, PPTX, and images.
- Added CSV, `.xls`, and `.xlsx` to supported source discovery; format extraction remains planned Stage 6 work.
- Added the read-only `KunalPathak.safe-pdf-viewer` VS Code extension as an EditorLM dependency for local viewing of original PDFs. It is not part of source processing and does not send documents to Codex or another provider.

## 2026-08-17 — Stage 10 Windows installer foundation

### Completed

- Added a release-folder launcher, `Install-EditorLM.cmd`, for a user to double-click after extracting a Windows release archive.
- Added a PowerShell installer that finds VS Code or downloads the official Windows x64 User Installer, validates its Windows signature, installs the adjacent EditorLM VSIX, and opens VS Code.
- Added `npm run package:installer`, which creates a versioned release folder and ZIP containing the launcher and its matching VSIX.
- The installer keeps credentials out of scope. Codex account sign-in remains in Codex's own panel.

### Verification

Ran `npm test` successfully with 20 passing tests, including the installer launch, VS Code discovery/bootstrap URL, adjacent VSIX, force-install, and launch behavior checks.

### Deliberately not implemented yet

- Code signing, macOS/Linux installers, offline installation, enterprise-managed installation, automatic updates, and a standalone Code - OSS app.

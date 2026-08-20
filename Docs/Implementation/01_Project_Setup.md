# Stage 1 — Project Setup

**Status:** Implemented and locally installed. The extension foundation, compact user-facing project layout, Explorer hiding defaults, agent-led project initialization, managed-workflow restore control, native workflow view, local VSIX packaging, and local update script are implemented. Stage 7 will add the required EditorLM-account gate before this setup flow.

## Goal

Create the visible, three-column EditorLM workspace before any document processing, embeddings, hosted services, or custom AI logic. This is the first implementation stage: it establishes the project shell, language policy, folders, editable skills, and guided-workflow entry point. Project Subject work is deliberately Stage 2.

## Layout

```text
LEFT                                 CENTER                     RIGHT
Explorer: file tree + EditorLM         Normal Markdown editor     Existing Codex chat
```

VS Code Explorer remains the native folder tree. EditorLM appears as a separate collapsible **EditorLM** section below that tree by default. The panel contains project status and the exact prompt that begins the next Codex session. It has no workflow buttons, is not a fourth column, does not duplicate the tree, and does not alter Codex's UI.

EditorLM runs alongside the existing Codex IDE extension, whose right-side sidebar remains Codex-owned. EditorLM declares `openai.chatgpt` as an extension dependency. On activation it ensures that extension is installed, activates it, and opens its existing Codex sidebar. Before project initialization, both the welcome tab and the EditorLM panel explain that a user who sees Codex first-time setup should click **Next**, then **Sign In**, and complete sign-in there with their ChatGPT account. EditorLM never creates a replacement chat and never reads, stores, or manages Codex authentication.

Explorer keeps files and EditorLM workflow visible together in the left sidebar. EditorLM does not build a duplicate file tree.

## Extension responsibilities

- After Stage 7 confirms an active EditorLM account, initialize an empty or existing VS Code folder as an EditorLM project from the EditorLM panel; the welcome-page initialization button is optional convenience only.
- Contribute an EditorLM workflow section below the native Explorer tree, without a duplicate folder browser.
- Declare Codex (`openai.chatgpt`) as an extension dependency; when EditorLM activates, install it if needed and open its existing Codex sidebar.
- Declare the read-only PDF Viewer (`mathematic.vscode-pdf`) as an extension dependency so users can view original PDFs in a VS Code editor tab. It is a viewer only; it does not extract, process, upload, or send PDF content to AI services.
- Declare Office Viewer (`imfing.office-viewer-vscode`) as an extension dependency for local, high-fidelity viewing of DOCX, XLSX, and PPTX files. It is used to inspect exported deliverables and source files; Markdown remains the working source of truth and Office Viewer does not replace EditorLM's extraction workflow.
- Explain in the welcome page that any Codex sign-in must be completed in Codex's own sidebar with the user's ChatGPT account; do not inspect, store, or attempt to infer account credentials or sign-in state.
- Preview all proposed organization moves for existing files; apply none without user approval.
- Create visible `sources/` and root `AGENTS.md`; user-facing Markdown artifacts such as `PROJECT_SUBJECT.md`, `PLAN.md`, drafts, and final documents are created at the root when needed.
- Create hidden `.editorlm/` areas for `excluded/`, `knowledge/`, `processed/`, `skills/defaults/`, `skills/user/`, `state/`, `tools/`, and `PROJECT_MAP.md`. Install managed default project skill folders under `.editorlm/skills/defaults/`; user-created skills belong only under `.editorlm/skills/user/`.
- Write `.vscode/settings.json` to hide `.editorlm/`, `AGENTS.md`, and `.vscode/` in Explorer. This is presentation only: Codex can still read the files it needs.
- Ask separately for conversation language and artifact language; English is the default for each.
- Ask for those languages before creating the default skill folders. Translate the default project skills into the selected conversation language when it is not English. If the user selects one non-English language for both settings, skills and artifacts use that language by default.
- Write the selected language policy into generated, user-editable project `AGENTS.md`.
- Display the current guided-workflow state and the next suggested action in the EditorLM panel.
- Open an EditorLM welcome tab after every VS Code window start or reload. It explains Explorer, the EditorLM section below it, setup, and the next steps. Close only the known built-in VS Code Getting Started tab through the supported tab API when it is restored; do not use unsupported commands.
- Open or focus relevant folders and Markdown artifacts when a workflow action is selected.
- Create the EditorLM panel's single setup action, **Set Up EditorLM Project**, which opens the local language choices and creates the project shell.
- After setup, show **EditorLM Settings** with **Restore EditorLM Workflow Defaults**. After a modal confirmation, it restores `AGENTS.md`, default skills, managed tools, and hiding settings while preserving sources and user-facing project documents.
- List both **Default EditorLM skills** and **User skills** explicitly in `.editorlm/PROJECT_MAP.md`.

## Runtime dependencies and packaging

EditorLM uses ordinary Node.js runtime dependencies only when the extension itself needs a deterministic local capability that neither VS Code nor Codex provides. Dependencies are declared in `package.json`, installed with `npm install` during extension development, included in the packaged `.vsix`, and run locally in the user's extension host. They are not MCP services and do not require a separate user account, API key, or hosted connection.

Stage-specific documents must name and justify each new runtime dependency. Stage 6 uses a small Python extraction environment, recorded in [`python-requirements-dev.txt`](../../python-requirements-dev.txt), for development and format-specific tests. The Windows installer provisions the production subset from `installer/python-requirements-runtime.txt` into the isolated virtual environment at `%LOCALAPPDATA%\EditorLM\runtime\python-3.12.10`. It never installs Python packages inside a writing project or into the bootstrap interpreter.

The extension has no Node.js runtime dependency, so its VSIX build excludes development modules. The Windows installer finds or installs the signed official Python 3.12.10 interpreter, uses it only to create EditorLM's per-user virtual environment, installs the pinned extraction packages into that environment, and verifies all required imports before installing the VSIX. This avoids the official Python installer's existing-version behavior, which can override a requested custom target directory. The installer also creates or reuses an isolated `EditorLM` VS Code Profile and installs and opens the extension in that profile.

## Skill setup

Skills contain substantive guidance and AI work. Stage 1 installs the first skill, `project-context/SKILL.md`, which Stage 2 uses to help the user and Codex create or revise the Project Subject.

Default skills are EditorLM-managed project files generated in the selected conversation language. The user should keep custom or modified skills under `.editorlm/skills/user/`; the settings action can restore the default skills, `AGENTS.md`, and managed tools without touching user skills or project content. The artifact-language rule in `AGENTS.md` separately controls the language used for Project Subjects, plans, drafts, reviews, and other Markdown artifacts.

Stage 1 does not create a second agent, a separate chat, or an EditorLM question form.

## Setup flow

1. Stage 7 asks the user to create or sign in to an active EditorLM account. In the free beta this validates invitation access; later it may offer payment.
2. Only then does the user initialize a project.
3. EditorLM asks for conversation language and artifact language, with English as the default for each.
4. EditorLM creates the project shell and default skill folders in the selected conversation language, then writes the language policy to project `AGENTS.md`.
5. EditorLM shows **Define Project Subject** as the next guided step.
6. The user may freely use Codex or start Stage 2 when ready.

After setup, EditorLM surfaces the exact first guided prompt: **Start Project Definition**. The generated project `AGENTS.md` tells Codex that this phrase means to read and follow `skills/project-context/SKILL.md`, then ask: **What are you writing, and what will be your sources?** Codex asks at most one focused follow-up only when needed to make the subject clear enough for Source Processing; it does not turn this first step into planning or a questionnaire. The user types the phrase in Codex's normal chat; EditorLM does not programmatically send it, create a second chat, or open a skill file as though that starts the skill.

## Setup UI

Before a folder is initialized, Stage 7 shows the EditorLM account state first. An inactive account sees sign-in/invitation guidance and cannot create the project shell. After the account is active, **Set Up EditorLM Project** is the panel's only setup button. It asks for conversation and artifact languages and creates the local project shell. After setup the panel has no processing controls; it reports status, gives the user the short phrase that starts the next Codex session, and provides the separate settings action to restore managed workflow defaults.

## Local VS Code installation and update

For ordinary-folder testing, EditorLM is packaged as a VS Code `.vsix` extension and installed in the user's normal VS Code profile. This is distinct from the temporary Extension Development Host launched by `F5`.

After a code change, run the following from the extension repository in PowerShell:

```powershell
npm run install:local
```

The script runs the tests, creates `release/editorlm-<version>.vsix`, and force-installs that package over the previous local EditorLM version. Then run **Developer: Reload Window** in each normal VS Code window that should use the updated extension. It does not modify user projects or source files.

The first package version is `0.0.1`. Before every later local VSIX update, increment the patch version in `package.json` (`0.0.2`, `0.0.3`, and so on). Completion of Stage 10 changes the package version to `0.1.0`.

Existing projects are not moved automatically. Their files remain intact until a later migration feature can preview every proposed move and obtain explicit user approval.

## Out of scope

- Source discovery, hashing, processing, embeddings, vectors, SQLite, or semantic retrieval.
- Calling an embedding gateway or any hosted EditorLM service.
- Programmatically modifying Codex's chat view.
- A separate EditorLM chat, agent, or skill runtime.
- Moving files without an approval preview.

## Acceptance criteria

- The three-column layout works: Explorer with its EditorLM workflow section on the left, Markdown editor in the center, and Codex chat on the right.
- EditorLM appears below the native Explorer tree by default, not as a fourth column or a duplicate file browser.
- The native Explorer is used for folders and files, without a duplicate folder tree.
- The existing Codex IDE extension is installed when necessary and its Codex sidebar opens automatically. If Codex requires sign-in, the welcome page directs the user to complete it in that panel; EditorLM does not create a second chat or manage Codex authentication.
- Before initialization, the EditorLM panel contains only **Set Up EditorLM Project**; after initialization it reports status and the next Codex prompt without adding workflow buttons, plus the clearly separate settings action to restore managed workflow defaults.
- An empty or existing folder can be initialized safely.
- Default folders, project files, default skills, `skills/user/`, and language policy are created correctly.
- Restoring workflow defaults preserves sources, excluded documents, knowledge artifacts, planning, drafts, and `skills/user/` while restoring the managed `AGENTS.md`, default skills, and local tools.
- Language choices are made before the default skills are created, and every default skill uses the selected conversation language.
- When conversation language is not English, every default skill is created in that language while artifact language remains independently configurable.
- The setup message directs the user to **Define Project Subject** next, without opening a second chat or editor.
- Stage 1 is complete when the project shell, language policy, default skill folders, and guided-workflow entry point have been created safely. It does not require a Project Subject artifact.
- Codex remains the normal chat and file-edit approval system.

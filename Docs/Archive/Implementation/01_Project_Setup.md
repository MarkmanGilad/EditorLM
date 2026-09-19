> **Archived 2026-09-19.** Historical record only; superseded by the Project Book (`Docs/Project_Book/`, Hebrew edition in `Docs/Project_Book_Hebrew/`). Do not implement, plan or cite current behaviour from this document.
> **הועבר לארכיב ב־19.09.2026.** מסמך היסטורי בלבד; ספר הפרויקט (`Docs/Project_Book/`, ובעברית `Docs/Project_Book_Hebrew/`) מחליף אותו. אין לממש, לתכנן או לצטט ממנו התנהגות נוכחית.

# Stage 1 — Project Setup

**Status:** **Delivered** (0.2.9; onboarding surfaces later reworked by [Stage 21](21_Capability_Packages_and_Agent_Selection.md)). The extension foundation, compact project layout, Explorer hiding defaults, account gate, privacy-preserving `.gitignore` merge, initialization-only panel, VSIX packaging, and local update path are implemented. The former project-file visibility selector was removed by Stage 21; managed paths are always hidden in Explorer.

## Goal

Create the visible, three-column EditorLM workspace before any document processing, embeddings, hosted services, or custom AI logic. This establishes the project shell, language policy, folders, managed default skills, user-skill location, and the agent instructions that guide later work. Project Subject work is deliberately outside the setup UI.

## Layout

```text
LEFT                                 CENTER                     RIGHT
Explorer: file tree + EditorLM         Normal Markdown editor     Existing Codex chat
```

VS Code Explorer remains the native folder tree. EditorLM appears as a separate collapsible **EditorLM** section below that tree by default. Before initialization, the panel handles account status, folder setup, and language choices. After initialization, it shows concise account/file-registration counts and one prominent **Ask the agent how to continue** direction. It does not inspect workflow artifacts, select a project stage, explain the workflow, duplicate the tree, or alter Codex's UI.

EditorLM runs alongside the existing Codex IDE extension, whose right-side sidebar remains Codex-owned. EditorLM declares `openai.chatgpt` as an extension dependency. On activation it ensures that extension is installed, activates it, and opens its existing Codex sidebar. EditorLM never creates a replacement chat and never reads, stores, or manages Codex authentication.

Explorer keeps files and the compact EditorLM setup/status panel visible together in the left sidebar. EditorLM does not build a duplicate file tree.

## Extension responsibilities

- After Stage 7 confirms an active EditorLM account, initialize an empty or existing VS Code folder as an EditorLM project from the EditorLM panel; the welcome-page initialization button is optional convenience only.
- Contribute an EditorLM setup/status section below the native Explorer tree, without a duplicate folder browser.
- Declare Codex (`openai.chatgpt`) as an extension dependency; when EditorLM activates, install it if needed and open its existing Codex sidebar.
- Package EditorLM's read-only PDF viewer directly in the VSIX. It embeds the Apache-2.0 `mathematic.vscode-pdf` 0.1.11/PDF.js assets. EditorLM exact-page links pass the page through its custom-editor provider rather than a VS Code document fragment, then wait for PDF.js page creation before applying it. Open panels receive a direct `goToPage` message; new panels consume one pending initial page. The viewer reports the applied page to a local diagnostic channel and does not extract, process, upload, or send PDF content to AI services. The former Marketplace dependency is no longer required.
- Declare Office Open XML Viewer (`silurus.office-open-xml-viewer`) as a required extension dependency for local DOCX, XLSX, and PPTX viewing. It replaces the earlier Office Viewer because real-project testing showed correct Hebrew display. EditorLM selects its three custom editors, disables its optional MCP server by default, and leaves Google-font network loading disabled. It remains a viewer only and does not replace EditorLM extraction or visual rendering checks. The full installer force-reinstalls it to repair a stale profile registration or missing extension directory.
- Declare Print (`pdconsec.vscode-print`) as a required extension dependency so every EditorLM profile can print rendered Markdown and editor text through the local browser. The full installer force-reinstalls and verifies it with the other required companion extensions.
- Preview all proposed organization moves for existing files; apply none without user approval.
- Create visible `sources/` and `work/` plus technical root `AGENTS.md`. Every editable or generated artifact belongs under `work/`; optional non-evidence starters, examples, and user templates are created only when needed under the three reserved direct subfolders of `sources/`.
- Create hidden `.editorlm/` areas for `excluded/`, `knowledge/`, `processed/`, `skills/defaults/`, `skills/user/`, `state/`, `tools/`, and `PROJECT_MAP.md`. Install managed default project skill folders under `.editorlm/skills/defaults/`; user-created skills belong only under `.editorlm/skills/user/`.
- Preserve an existing root `.gitignore` and ensure it contains `.editorlm/`, preventing internal normalized text, local state, and vectors from being added by ordinary broad Git staging. EditorLM does not initialize Git or untrack files that a user had already committed.
- Safely merge workspace settings to hide `.editorlm/`, `AGENTS.md`, `.gitignore`, and `.vscode/` in Explorer by default. This is presentation only: Codex can still read the files it needs.
- Ask separately for conversation language and artifact language; English is the default for each.
- Ask for those languages before creating the default skill folders. Keep packaged default skills in their product language and record the selected conversation and artifact languages in `.editorlm/PROJECT_SETTINGS.md`.
- Install root `AGENTS.md` as a managed static router. Project updates replace it as a whole; user workflow customization belongs under `.editorlm/skills/user/`.
- Display account registration and concise source-file registration counts in the EditorLM panel.
- Open the minimal EditorLM setup tab automatically only while the current folder is not initialized. It handles account, folder, and language setup without documenting the later writing workflow. Close only the known built-in VS Code Getting Started tab through the supported tab API when it is restored; do not use unsupported commands.
- Create the EditorLM panel's single setup action, **Set Up EditorLM Project**, which opens the local language choices and creates the project shell.
- After setup, show no workflow controls. Show **Ask the agent how to continue** in a large colored block and the narrow **Clean view / Show EditorLM files** project-shell selector; Codex derives the next action from the managed skills and canonical project artifacts.
- List both **Default EditorLM skills** and **User skills** explicitly in `.editorlm/PROJECT_MAP.md`.

## Runtime dependencies and packaging

EditorLM uses ordinary Node.js runtime dependencies only when the extension itself needs a deterministic local capability that neither VS Code nor Codex provides. Dependencies are declared in `package.json`, installed with `npm install` during extension development, included in the packaged `.vsix`, and run locally in the user's extension host. They are not MCP services and do not require a separate user account, API key, or hosted connection.

Stage-specific documents must name and justify each new runtime dependency. Stage 6 uses a small Python extraction environment, recorded in [`python-requirements-dev.txt`](../../python-requirements-dev.txt), for development and format-specific tests. The installers provision the production subset from `installer/python-requirements-runtime.txt` into an isolated per-user virtual environment: `%LOCALAPPDATA%\EditorLM\runtime\python-3.12.10` on Windows or `~/Library/Application Support/EditorLM/runtime/python-3.12.10` on macOS. They never install Python packages inside a writing project or into the bootstrap interpreter.

The extension has no Node.js runtime dependency, so its VSIX build excludes development modules. The Windows installer finds or installs the signed official Python 3.12.10 interpreter, uses it only to create EditorLM's per-user virtual environment, installs the pinned extraction packages into that environment, and verifies all required imports before installing the VSIX. This avoids the official Python installer's existing-version behavior, which can override a requested custom target directory. The installer also creates or reuses an isolated `EditorLM` VS Code Profile and installs and opens the extension in that profile.

## Skill setup

Skills contain substantive guidance and AI work. Stage 1 installs the first skill, `project-subject/SKILL.md`, which Stage 2 uses to help the user and Codex create or revise the Project Subject.

Default skills are EditorLM-managed Markdown assets packaged under `resources/project-shell/` and copied to `.editorlm/skills/defaults/`. Updates replace them as a complete tree. User-created or customized skills belong under `.editorlm/skills/user/`, are preserved, and take precedence when relevant. `.editorlm/PROJECT_SETTINGS.md` controls conversation language, artifact language, and layout compatibility values.

Stage 1 does not create a second agent, a separate chat, or an EditorLM question form.

## Setup flow

1. Stage 7 asks the user to create or sign in to an active EditorLM account. In the free beta this validates invitation access; later it may offer payment.
2. Only then does the user initialize a project.
3. EditorLM asks for conversation language and artifact language, with English as the default for each.
4. EditorLM creates the project shell, copies the packaged router and default skills, and writes the selected language policy to `.editorlm/PROJECT_SETTINGS.md`.
5. EditorLM registers supported files already present under `sources/`.
6. The initialized panel says **Ask the agent how to continue**. Codex inspects the project and explains the appropriate next step.

After setup, EditorLM continues to register supported additions, changes, moves, and deletions under `sources/` and reports only concise counts. The managed project `AGENTS.md` router, project settings, and managed skills tell Codex how to inspect project status and guide the user; the panel does not surface a stage-specific activation phrase.

## Setup UI

Before a folder is initialized, the panel shows the EditorLM account state first. An inactive account sees sign-in/invitation status and cannot create the project shell. After the account is active, **Set Up EditorLM Project** automatically opens and focuses the EditorLM panel, where conversation and artifact language choices are immediately visible above **Create EditorLM Project**; the central setup page also explains how to reopen the panel from the Activity Bar if it is hidden. After setup the panel has no processing or workflow controls; it reports account and file-registration counts, and displays **Ask the agent how to continue** with the Settings, Account and Help controls in its footer.

Startup migrations and editor-association upgrades run only when the open folder already contains the canonical `AGENTS.md` initialization marker. A new ordinary folder is not mutated or reported as a source-registry failure. For initialized projects, workspace-settings updates create a missing `.vscode/` directory before writing `settings.json`.

On Windows, the installer resolves `Code.exe` and VS Code's versioned CLI script from the discovered `code.cmd` location. All CLI work runs directly through hidden `Code.exe` child processes with `ELECTRON_RUN_AS_NODE=1`; visible EditorLM-window launches also call `Code.exe` directly. The installer must not open or leave a Command Prompt or Windows Terminal window.

## Local VS Code installation and update

For ordinary-folder testing, EditorLM is packaged as a VS Code `.vsix` extension and installed in the user's normal VS Code profile. This is distinct from the temporary Extension Development Host launched by `F5`.

After a code change, run the following from the extension repository in PowerShell:

```powershell
npm run install:local
```

The script runs the tests, creates `release/editorlm-<version>.vsix`, and force-installs that package over the previous local EditorLM version. Then run **Developer: Reload Window** in each normal VS Code window that should use the updated extension. It does not modify user projects or source files.

The installation/first-run consent screen states that continuing registers and approves EditorLM's five local Codex tools. The extension performs that scoped Codex registration automatically after consent, so no later registration or per-tool confirmation is required. **EditorLM: Enable Tools in Codex** remains only a recovery path and removal remains explicit.

The first package version was `0.0.1`. Version `0.1.0` marks the first working closed beta. Before every later local VSIX or installer update, increment the package version in `package.json`; completed, tested, and approved Stage 10 OCR promotes the release to `0.2.0`.

Existing projects are not moved automatically. **EditorLM: Simplify Project Structure** preflights and previews every legacy move, aborts on any exact destination collision, and migrates only after one explicit confirmation.

## Out of scope

- Source discovery, hashing, processing, embeddings, vectors, SQLite, or semantic retrieval.
- Calling an embedding gateway or any hosted EditorLM service.
- Programmatically modifying Codex's chat view.
- A separate EditorLM chat, agent, or skill runtime.
- Moving files without an approval preview.

## Acceptance criteria

- The three-column layout works: Explorer with its EditorLM setup/status section on the left, Markdown editor in the center, and Codex chat on the right.
- EditorLM appears below the native Explorer tree by default, not as a fourth column or a duplicate file browser.
- The native Explorer is used for folders and files, without a duplicate folder tree.
- The existing Codex IDE extension is installed when necessary and its Codex sidebar opens automatically; EditorLM does not create a second chat or manage Codex authentication.
- Before initialization, the EditorLM surfaces handle account registration, folder selection, languages, and **Set Up EditorLM Project**. After initialization, they show concise account/file status and **Ask the agent how to continue**, without stage detection, named workflow prompts, explanations, or workflow buttons.
- The visibility selector changes only EditorLM-owned workspace `files.exclude` entries and preserves every unrelated setting and project file.
- An empty or existing folder can be initialized safely.
- Both the panel and Command Palette initialization paths require an active EditorLM account.
- Initialization and managed project upgrades preserve existing `.gitignore` rules and add exactly one `.editorlm/` exclusion.
- Default folders, project files, default skills, `skills/user/`, and language policy are created correctly.
- Language choices are made before the default skills are created, and every default skill uses the selected conversation language.
- When conversation language is not English, every default skill is created in that language while artifact language remains independently configurable.
- Stage 1 is complete when the project shell, language policy, default skill folders, account check, and automatic file registration have been created safely. It does not require a Project Subject artifact.
- Codex remains the normal chat and file-edit approval system.

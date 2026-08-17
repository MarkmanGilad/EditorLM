# Stage 1 — Project Setup

**Status:** Implemented and locally installed. The extension foundation, project initialization, native views, no-op scope dialog, local VSIX packaging, and local update script are implemented.

## Goal

Create the visible, three-column EditorLM workspace before any document processing, embeddings, hosted services, or custom AI logic. This is the first implementation stage: it establishes the project shell, language policy, folders, editable skills, and guided-workflow entry point. Project Subject work is deliberately Stage 2.

## Layout

```text
LEFT                                 CENTER                     RIGHT
Explorer: file tree + EditorLM         Normal Markdown editor     Existing Codex chat
```

VS Code Explorer remains the native folder tree. EditorLM appears as a separate collapsible **EditorLM** section below that tree by default. The panel contains project status, the next suggested step, and **Process Sources**. It is not a fourth column, does not duplicate the tree, and does not alter Codex's UI.

EditorLM runs alongside the existing Codex IDE extension, whose right-side sidebar remains Codex-owned. EditorLM declares `openai.chatgpt` as an extension dependency. On activation it ensures that extension is installed, activates it, and opens its existing Codex sidebar. Before project initialization, both the welcome tab and the EditorLM panel explain that a user who sees Codex first-time setup should click **Next**, then **Sign In**, and complete sign-in there with their ChatGPT account. EditorLM never creates a replacement chat and never reads, stores, or manages Codex authentication.

Explorer keeps files and EditorLM workflow visible together in the left sidebar. EditorLM does not build a duplicate file tree.

## Extension responsibilities

- Initialize an empty or existing VS Code folder as an EditorLM project from the EditorLM panel; the welcome-page initialization button is optional convenience only.
- Contribute an EditorLM workflow section below the native Explorer tree, without a duplicate folder browser.
- Declare Codex (`openai.chatgpt`) as an extension dependency; when EditorLM activates, install it if needed and open its existing Codex sidebar.
- Declare the read-only PDF Viewer (`KunalPathak.safe-pdf-viewer`) as an extension dependency so users can view original PDFs in a VS Code editor tab. It is a viewer only; it does not extract, process, upload, or send PDF content to AI services.
- Explain in the welcome page that any Codex sign-in must be completed in Codex's own sidebar with the user's ChatGPT account; do not inspect, store, or attempt to infer account credentials or sign-in state.
- Preview all proposed organization moves for existing files; apply none without user approval.
- Create `sources/`, `excluded/`, `knowledge/`, `planning/`, `draft/`, `skills/`, `.editorlm/`, `docs/PROJECT_MAP.md`, and root `AGENTS.md`.
- Install editable default project skill folders: `project-context`, `source-processing`, research, plan, draft, review, and verify.
- Ask separately for conversation language and artifact language; English is the default for each.
- Ask for those languages before creating the default skill folders. Translate the default project skills into the selected conversation language when it is not English. If the user selects one non-English language for both settings, skills and artifacts use that language by default.
- Write the selected language policy into generated, user-editable project `AGENTS.md`.
- Display the current guided-workflow state and the next suggested action in the EditorLM panel.
- Open an EditorLM welcome tab, until a project is initialized, that explains Explorer, the EditorLM section below it, setup, and the next steps. Do not attempt to close or replace VS Code's built-in Welcome page through an unsupported command.
- Open or focus relevant folders and Markdown artifacts when a workflow action is selected.
- Create the EditorLM panel's single action, **Process Sources**, and its native VS Code scope-selection dialog.

## Runtime dependencies and packaging

EditorLM uses ordinary Node.js runtime dependencies only when the extension itself needs a deterministic local capability that neither VS Code nor Codex provides. Dependencies are declared in `package.json`, installed with `npm install` during extension development, included in the packaged `.vsix`, and run locally in the user's extension host. They are not MCP services and do not require a separate user account, API key, or hosted connection.

Stage-specific documents must name and justify each new runtime dependency. Stage 6 will select a local HTML parser when its HTML extraction work is approved. Development-only tools remain in `devDependencies` and are not part of the installed extension runtime.

The current Stage 1–5 extension has no runtime dependency, so its VSIX build explicitly excludes `node_modules`. Before a later stage adds an approved runtime dependency, it must update the packaging command and test that the exact required production dependencies—not stale development modules—are included in the VSIX.

## Skill setup

Skills contain substantive guidance and AI work. Stage 1 installs the first skill, `project-context/SKILL.md`, which Stage 2 uses to help the user and Codex create or revise the Project Subject.

Default skills are readable project files. Their instructions are generated in the selected conversation language so the user can inspect and edit them. The artifact-language rule in `AGENTS.md` separately controls the language used for Project Subjects, plans, drafts, reviews, and other Markdown artifacts.

Stage 1 does not create a second agent, a separate chat, or an EditorLM question form.

## Setup flow

1. The user initializes a project.
2. EditorLM asks for conversation language and artifact language, with English as the default for each.
3. EditorLM creates the project shell and default skill folders in the selected conversation language, then writes the language policy to project `AGENTS.md`.
4. EditorLM shows **Define Project Subject** as the next guided step.
5. The user may freely use Codex or start Stage 2 when ready.

After setup, EditorLM surfaces the exact first guided prompt: **Start Project Subject**. The generated project `AGENTS.md` tells Codex that this phrase means to read and follow `skills/project-context/SKILL.md`, then ask: **What are you writing, and what will be your sources?** Codex asks at most one focused follow-up only when needed to make the subject clear enough for Source Processing; it does not turn this first step into planning or a questionnaire. The user types the phrase in Codex's normal chat; EditorLM does not programmatically send it, create a second chat, or open a skill file as though that starts the skill.

## Process Sources UI shell

Stage 1 creates the panel control now, without implementing Source Processing. **Process Sources** is the only action in the EditorLM panel. When the required Project Subject and source files are present in later stages, clicking it opens a native VS Code scope-selection dialog with:

1. **New or changed sources** — the recommended default.
2. **All sources** — for a first full processing run or intentional rebuild.
3. **A folder** — for one part of the corpus.
4. **Selected files** — for particular documents or retries.

During Stage 1, choosing an option performs no processing, sends nothing to a provider, and makes no file changes. It only proves the panel, button, and selection-dialog interaction. The later Source Processing stage connects the selected scope to the actual processing flow.

## Local VS Code installation and update

For ordinary-folder testing, EditorLM is packaged as a VS Code `.vsix` extension and installed in the user's normal VS Code profile. This is distinct from the temporary Extension Development Host launched by `F5`.

After a code change, run the following from the extension repository in PowerShell:

```powershell
npm run install:local
```

The script runs the tests, creates `release/editorlm-<version>.vsix`, and force-installs that package over the previous local EditorLM version. Then run **Developer: Reload Window** in each normal VS Code window that should use the updated extension. It does not modify user projects or source files.

The first package version is `0.0.1`. Before every later local VSIX update, increment the patch version in `package.json` (`0.0.2`, `0.0.3`, and so on). Completion of Stage 10 changes the package version to `0.1.0`.

When upgrading an initialized project from an earlier EditorLM version, the extension moves either root `PROJECT_MAP.md` or legacy `PROJECT_CONTEXT.md` to `docs/PROJECT_MAP.md` only if that destination does not already exist. The file contents are preserved.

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
- The EditorLM panel contains only one action, **Process Sources**, and its native scope-selection dialog offers new/changed sources, all sources, a folder, and selected files.
- In Stage 1, selecting a scope performs no processing, provider call, or file change.
- An empty or existing folder can be initialized safely.
- Default folders, project files, skills, and language policy are created correctly.
- Language choices are made before the default skills are created, and every default skill uses the selected conversation language.
- When conversation language is not English, every default skill is created in that language while artifact language remains independently configurable.
- The setup message directs the user to **Define Project Subject** next, without opening a second chat or editor.
- Stage 1 is complete when the project shell, language policy, default skill folders, and guided-workflow entry point have been created safely. It does not require a Project Subject artifact.
- Codex remains the normal chat and file-edit approval system.

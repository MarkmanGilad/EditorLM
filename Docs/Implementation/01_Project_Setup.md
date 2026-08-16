# Stage 1 — Project Setup

**Status:** Implementation in progress. The extension foundation, project initialization, native views, and no-op scope dialog are implemented; remaining approved behavior is tracked in the implementation log.

## Goal

Create the visible, three-column EditorLM workspace before any document processing, embeddings, hosted services, or custom AI logic. This is the first implementation stage: it establishes the project shell, language policy, folders, editable skills, and guided-workflow entry point. Project Subject work is deliberately Stage 2.

## Layout

```text
LEFT                                 CENTER                     RIGHT
VS Code Explorer                     Normal Markdown editor     Existing Codex chat
  └─ EditorLM Workflow view
```

The **EditorLM Workflow** view is a lower view in the existing left Explorer sidebar. It is not a fourth panel and does not alter Codex's UI. Stage 1 also adds a branded EditorLM icon to the left Activity Bar for product identity and direct access to EditorLM views.

EditorLM runs alongside the existing Codex IDE extension, whose right-side sidebar remains Codex-owned. EditorLM declares `openai.chatgpt` as an extension dependency. On activation it ensures that extension is installed, activates it, and opens its existing Codex sidebar. EditorLM never creates a replacement chat or handles Codex sign-in; the user signs in through Codex when required.

An Activity Bar icon normally opens an extension-owned view container, while the Workflow view is planned below Explorer. Stage 1 must validate the cleanest VS Code layout for both without duplicating controls: either keep the Workflow view below Explorer and use the icon for a compact EditorLM home view, or make the EditorLM view container the user-selectable alternative to Explorer. This layout decision must preserve the three-column workspace and user-customizable VS Code layout.

## Extension responsibilities

- Initialize an empty or existing VS Code folder as an EditorLM project.
- Contribute an EditorLM-branded icon to the left VS Code Activity Bar.
- Declare Codex (`openai.chatgpt`) as an extension dependency; when EditorLM activates, install it if needed and open its existing Codex sidebar.
- Preview all proposed organization moves for existing files; apply none without user approval.
- Create `sources/`, `excluded/`, `knowledge/`, `planning/`, `draft/`, `skills/`, `.editorlm/`, `PROJECT_CONTEXT.md`, and `AGENTS.md`.
- Install editable default project skill folders: `project-context`, `source-processing`, research, plan, draft, review, and verify.
- Ask separately for conversation language and artifact language; English is the default for each.
- Ask for those languages before creating the default skill folders. Translate the default project skills into the selected conversation language when it is not English. If the user selects one non-English language for both settings, skills and artifacts use that language by default.
- Write the selected language policy into generated, user-editable project `AGENTS.md`.
- Display the current guided-workflow state and the next suggested action.
- Open or focus relevant folders and Markdown artifacts when a workflow action is selected.
- Create the Workflow view's single action button, **Process Sources**, and its native VS Code scope-selection dialog.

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

After setup, EditorLM automatically starts the `project-context` skill as the first guided action. The user remains in control of every resulting Codex file edit and may dismiss the guided workflow and use Codex freely. The supported technical mechanism for automatic skill start is validated in the later App Server integration stage; it is not a reason to revert to a manual skill-invocation requirement.

## Process Sources UI shell

Stage 1 creates the panel control now, without implementing Source Processing. **Process Sources** is the only action button in the Workflow view. When the required Project Subject and source files are present in later stages, clicking it opens a native VS Code scope-selection dialog with:

1. **New or changed sources** — the recommended default.
2. **All sources** — for a first full processing run or intentional rebuild.
3. **A folder** — for one part of the corpus.
4. **Selected files** — for particular documents or retries.

During Stage 1, choosing an option performs no processing, sends nothing to a provider, and makes no file changes. It only proves the panel, button, and selection-dialog interaction. The later Source Processing stage connects the selected scope to the actual processing flow.

## Out of scope

- Source discovery, hashing, processing, embeddings, vectors, SQLite, or semantic retrieval.
- Calling an embedding gateway or any hosted EditorLM service.
- Programmatically modifying Codex's chat view.
- A separate EditorLM chat, agent, or skill runtime.
- Moving files without an approval preview.

## Acceptance criteria

- The three-column layout works: Explorer plus Workflow view on the left, Markdown editor in the center, and Codex chat on the right.
- The Workflow view is part of Explorer, not a fourth panel.
- A visible EditorLM Activity Bar icon provides direct access to the EditorLM extension without modifying Codex's view.
- The existing Codex IDE extension is installed when necessary and its Codex sidebar opens automatically; EditorLM does not create a second chat or manage Codex authentication.
- The Workflow view contains only one action button, **Process Sources**, and its native scope-selection dialog offers new/changed sources, all sources, a folder, and selected files.
- In Stage 1, selecting a scope performs no processing, provider call, or file change.
- An empty or existing folder can be initialized safely.
- Default folders, project files, skills, and language policy are created correctly.
- Language choices are made before the default skills are created, and every default skill uses the selected conversation language.
- When conversation language is not English, every default skill is created in that language while artifact language remains independently configurable.
- The Workflow view shows **Define Project Subject** as the next guided step without opening a second chat or editor.
- Stage 1 is complete when the project shell, language policy, default skill folders, and guided-workflow entry point have been created safely. It does not require a Project Subject artifact.
- Codex remains the normal chat and file-edit approval system.

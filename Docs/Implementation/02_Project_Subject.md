# Stage 2 — Project Subject

**Status:** Approved for later implementation. No implementation begins from this document alone.

## Goal

Help the user and Codex agree and save the project’s main subject before Source Processing. The editable Markdown artifact is normally `planning/project_subject.md`; it defines what the user is working on and from which perspective, so later Source Processing can create useful context-directed summaries.

Stage 2 is complete only when the user has agreed and saved the Project Subject and EditorLM has selected it as active. Adding source files, source discovery, and processing are separate later stages.

## Boundary

The Project Subject is created by the user and Codex through normal chat, skill, and file-writing behavior. EditorLM must not build a second agent, custom questionnaire, planning chat, or artifact editor. It may open the file, surface the next guided step, and record the selected artifact.

The root-level `PROJECT_CONTEXT.md` created in Stage 1 is a navigation file; it is not the Project Subject.

## Guided workflow

1. After setup, EditorLM proactively shows **Define Project Subject**.
2. EditorLM automatically starts the installed `project-context` skill in Codex.
3. Codex and the user create or revise `planning/project_subject.md` through Codex's normal approval flow.
4. The user agrees the subject. It may include the topic, purpose, central question or thesis, role or perspective, audience, constraints, and issues to explore.
5. EditorLM records it as the active Project Subject, then shows **Add sources** as the next guided step.

Automatic skill start is a guided-workflow action, not a separate EditorLM agent or chat. The user may dismiss it and use Codex freely. The supported technical mechanism for this integration is validated in the later App Server integration stage.

## Out of scope

- Source discovery, hashing, processing, embeddings, vectors, SQLite, or semantic retrieval.
- Adding or organizing source files.
- Calling an embedding gateway or any hosted EditorLM service.
- Programmatically modifying Codex's chat view.
- A separate EditorLM chat, agent, or skill runtime.

## Acceptance criteria

- EditorLM automatically starts `project-context` so the user and Codex can create or revise `planning/project_subject.md`.
- EditorLM makes that artifact the active Project Subject only after the user agrees it.
- No document-processing action is offered before the Project Subject is agreed.
- The Workflow view shows **Add sources** as the next guided step without adding or moving any source files.
- Codex remains the normal chat and file-edit approval system.

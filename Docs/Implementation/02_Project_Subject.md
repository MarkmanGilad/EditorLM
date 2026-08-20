# Stage 2 — Project Subject

**Status:** Implemented for the current VS Code MVP. Project Subject agreement recognition, the clear Codex activation prompt, and gated Source Processing are implemented.

**Current workflow order:** users add sources first. EditorLM automatically registers supported files locally and warns about likely misplaced sources without reading their contents. Project Subject work begins after at least one supported source is registered, and the approved subject then directs AI Source Processing.

## Goal

Help the user and Codex agree and save the project’s main subject before Source Processing. The editable Markdown artifact is normally `planning/project_subject.md`; it defines what the user is working on and from which perspective, so later Source Processing can create useful context-directed summaries.

Stage 2 is complete only when the user has agreed and saved the Project Subject and EditorLM has selected it as active. Adding source files, source discovery, and processing are separate later stages.

## Boundary

The Project Subject is created by the user and Codex through normal chat, skill, and file-writing behavior. EditorLM must not build a second agent, custom questionnaire, planning chat, or artifact editor. It may open the file, surface the next guided step, and record the selected artifact.

The `docs/PROJECT_MAP.md` file created in Stage 1 is a navigation file; it is not the Project Subject.

## Guided workflow

1. After at least one supported source is registered, EditorLM shows the exact instruction: in Codex, type **Start Project Definition**.
2. The generated project `AGENTS.md` maps that phrase to the project-context skill. Codex confirms registered sources exist without reading their contents and begins with: **What are you writing, and how should these sources support it?** It asks at most one focused follow-up question at a time, only if needed to make the subject clear enough for Source Processing.
3. Once the subject is clear enough, Codex briefly summarizes its understanding and asks whether the user wants a draft. Only after the user asks for one do Codex and the user create or revise `planning/project_subject.md` through Codex's normal approval flow.
4. The user agrees the subject. It may include the topic, purpose, central question or thesis, role or perspective, audience, constraints, and issues to explore.
5. After explicit user agreement, Codex adds `editorlm_project_subject: agreed` to the top Markdown frontmatter. EditorLM recognizes `PROJECT_SUBJECT.md` as active only through that marker, then offers **Assess Source Processing**.

EditorLM does not programmatically type into, send prompts to, or replace Codex's chat. The user may dismiss the guided instruction and use Codex freely.

For an already initialized project, EditorLM appends this Project Subject-start clarification to the generated `AGENTS.md` once, without replacing existing user instructions.

## Out of scope

- Source discovery, hashing, processing, embeddings, vectors, SQLite, or semantic retrieval.
- Adding or organizing source files.
- Calling an embedding gateway or any hosted EditorLM service.
- Programmatically modifying Codex's chat view.
- A separate EditorLM chat, agent, or skill runtime.

## Acceptance criteria

- EditorLM clearly displays **Start Project Definition** as the exact prompt to type in Codex, and generated project instructions map it to `skills/project-context/SKILL.md`.
- Codex begins with the approved single question, uses at most one focused follow-up at a time only when necessary, and never turns subject definition into planning or a long questionnaire.
- Codex creates `planning/project_subject.md` only after the subject is clear enough and the user explicitly requests a draft.
- EditorLM makes that artifact the active Project Subject only after the user agrees it and the agreement marker is in its top frontmatter.
- No document-processing action is offered before the Project Subject is agreed.
- The EditorLM panel shows **Add sources** as the next guided step without adding or moving any source files.
- Codex remains the normal chat and file-edit approval system.

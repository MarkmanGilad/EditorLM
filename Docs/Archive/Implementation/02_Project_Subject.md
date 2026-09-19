> **Archived 2026-09-19.** Historical record only; superseded by the Project Book (`Docs/Project_Book/`, Hebrew edition in `Docs/Project_Book_Hebrew/`). Do not implement, plan or cite current behaviour from this document.
> **הועבר לארכיב ב־19.09.2026.** מסמך היסטורי בלבד; ספר הפרויקט (`Docs/Project_Book/`, ובעברית `Docs/Project_Book_Hebrew/`) מחליף אותו. אין לממש, לתכנן או לצטט ממנו התנהגות נוכחית.

# Stage 2 — Project Subject

**Status:** **Finished.** Project Subject definition and gated subject-directed Source Processing are implemented. The application does not detect or display this workflow stage.

**Current workflow order:** users add sources first. EditorLM automatically registers supported files locally and warns about likely misplaced sources without reading their contents. Project Subject work begins after at least one supported source is registered. The user explains the intended work conversationally, then the saved subject directs normal AI Source Processing.

## Goal

Help the user and Codex save a compact directional context before normal subject-directed Source Processing. `work/PROJECT_SUBJECT.md` is not a project specification: its body is one prose paragraph of 3–5 complete sentences and no more than 120 words. It gives later Source Processing enough direction without imposing repeated context cost.

Stage 2 is complete when the compact Project Subject is saved and the user has reviewed it. Adding source files, source discovery, and corpus-wide or context-directed processing remain separate stages.

## Boundary

The Project Subject is created by the user and Codex through normal chat, skill, and file-writing behavior. EditorLM must not build a second agent, custom questionnaire, planning chat, artifact editor, or stage detector. Codex reads the canonical artifacts and managed skills when the user asks how to continue.

The `.editorlm/PROJECT_MAP.md` file created in Stage 1 is a navigation file; it is not the Project Subject.

## Agent-led workflow

1. After initialization, the application says only **Ask the agent how to continue**. When the user asks naturally, Codex inspects the registered paths and canonical project artifacts, then selects the project-subject skill when Project Definition is the appropriate next step.
2. The generated project `AGENTS.md` routes Project Definition to the project-subject skill; **Start Project Definition** remains a supported phrase but is not displayed or required by the panel. Codex asks what the user wants to write and how the registered sources should support it, then helps formulate a short description.
3. Once the subject is clear enough, the user's answer authorizes Codex to create `work/PROJECT_SUBJECT.md` immediately. Codex does not first repeat the proposed text in chat, ask whether the user wants a draft, or add another confirmation step.
4. Its body contains one paragraph of 3–5 sentences, maximum 120 words. It includes only the intended output, central question or thesis, relevant perspective or audience, and how sources should support the work. It contains no headings, lists, tables, sections, source summaries, background narrative, or detailed requirements. Codex reports the file and folder and asks the user to read it and request changes; requested changes are written immediately and returned for review.
5. When the user says the file is ready, Codex continues to the appropriate next workflow action without another Project Definition confirmation. This does not approve a Source Processing scope; the application does not inspect the subject or offer a processing prompt.

EditorLM does not programmatically type into, send prompts to, or replace Codex's chat. The user can ask Codex naturally what to do next or request any specific work.

For an already initialized project, EditorLM refreshes the packaged router and default skills. User workflow instructions belong under `.editorlm/skills/user/` and are preserved; a legacy pre-migration `AGENTS.md` is archived once before replacement.

## Out of scope

- Source Processing, source reading or conversion, embeddings, vectors, SQLite, or semantic retrieval.
- Adding or organizing source files.
- Calling an embedding gateway or any hosted EditorLM service.
- Programmatically modifying Codex's chat view.
- A separate EditorLM chat, agent, or skill runtime.

## Acceptance criteria

- The application does not display **Start Project Definition** or detect Project Subject state; generated project instructions let Codex route natural requests and the supported phrase to `.editorlm/skills/defaults/project-subject/SKILL.md`.
- Codex asks what the user wants to write and how the sources should support it, uses at most one focused follow-up at a time only when necessary, and never turns subject definition into planning or a long questionnaire.
- Codex creates `work/PROJECT_SUBJECT.md` immediately once the subject is clear enough, without asking separately whether to write it.
- The Project Subject prose body is exactly one paragraph of 3–5 complete sentences and no more than 120 words, without headings, lists, sections, source summaries, background narrative, or detailed requirements.
- Detailed requirements remain in their original source and move into `work/PLAN.md` only when planning needs them; later skills never expand `work/PROJECT_SUBJECT.md`.
- Codex asks the user to review the written file, applies requested changes immediately, and continues when the user says it is ready.
- The EditorLM panel remains limited to account/file-registration status and **Ask the agent how to continue**.
- Codex remains the normal chat and file-edit approval system.

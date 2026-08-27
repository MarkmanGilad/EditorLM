# Stage 2 — Project Subject

**Status:** **Finished.** Project Subject agreement, document-led Project Definition, and gated subject-directed Source Processing are implemented. The application does not detect or display this workflow stage.

**Current workflow order:** users add sources first. EditorLM automatically registers supported files locally and warns about likely misplaced sources without reading their contents. Project Subject work begins after at least one supported source is registered. Normally the user explains the intended work conversationally; when the user explicitly asks to derive the subject from a document, Codex may perform the smallest approved local reading or conversion needed for that definition. The approved subject then directs normal AI Source Processing.

## Goal

Help the user and Codex agree and save a compact directional context before normal subject-directed Source Processing. `work/PROJECT_SUBJECT.md` is not a project specification: after optional agreement frontmatter, its body is one prose paragraph of 3–5 complete sentences and no more than 120 words. It gives later Source Processing enough direction without imposing repeated context cost.

Stage 2 is complete only when the user has agreed and saved the compact Project Subject with its canonical agreement marker. Adding source files, source discovery, and corpus-wide or context-directed processing remain separate stages. Limited document reading during Project Definition does not complete them.

## Boundary

The Project Subject is created by the user and Codex through normal chat, skill, and file-writing behavior. EditorLM must not build a second agent, custom questionnaire, planning chat, artifact editor, or stage detector. Codex reads the canonical artifacts and managed skills when the user asks how to continue.

The `.editorlm/PROJECT_MAP.md` file created in Stage 1 is a navigation file; it is not the Project Subject.

## Agent-led workflow

1. After initialization, the application says only **Ask the agent how to continue**. When the user asks naturally, Codex inspects the registered paths and canonical project artifacts, then selects the project-context skill when Project Definition is the appropriate next step.
2. The generated project `AGENTS.md` routes Project Definition to the project-context skill; **Start Project Definition** remains a supported phrase but is not displayed or required by the panel. By default, Codex confirms registered sources exist without reading their contents and begins with: **What are you writing, and how should these sources support it?** If the user explicitly asks to derive or refine the subject from a named or clearly identified registered document, Codex does not ask the user to paste it: that request authorizes only that narrow local reading. If several documents could match, Codex proposes the smallest relevant scope and waits for approval. Binary documents use the documented local extractor; Codex distills only the minimum directional context and does not reproduce document structure, background, or detailed requirements.
3. Once the subject is clear enough, the user's answer or approved document-led review authorizes Codex to create `work/PROJECT_SUBJECT.md` immediately. Codex does not first repeat the proposed text in chat, ask whether the user wants a draft, or add another confirmation step.
4. The first version carries `editorlm_project_subject: draft`. Its body contains one paragraph of 3–5 sentences, maximum 120 words. It includes only the intended output, central question or thesis, relevant perspective or audience, and how sources should support the work. It contains no headings, lists, tables, sections, source summaries, background narrative, or detailed requirements. Codex reports the file and folder and asks the user to read it and either approve it or request changes; requested changes are written immediately and returned for review.
5. After explicit user agreement, Codex replaces the draft marker with `editorlm_project_subject: agreed` and continues to the appropriate next workflow action without another Project Definition confirmation. The agreement does not approve a Source Processing scope. Codex uses the canonical marker when deciding what to recommend next; the application does not inspect it or offer a processing prompt.

EditorLM does not programmatically type into, send prompts to, or replace Codex's chat. The user can ask Codex naturally what to do next or request any specific work.

For an already initialized project, EditorLM appends this Project Subject-start clarification to the generated `AGENTS.md` once, without replacing existing user instructions.

## Out of scope

- Corpus-wide or context-directed Source Processing, embeddings, vectors, SQLite, or semantic retrieval. The narrow approved reading or conversion of a document needed to define the subject is in scope.
- Adding or organizing source files.
- Calling an embedding gateway or any hosted EditorLM service.
- Programmatically modifying Codex's chat view.
- A separate EditorLM chat, agent, or skill runtime.

## Acceptance criteria

- The application does not display **Start Project Definition** or detect Project Subject state; generated project instructions let Codex route natural requests and the supported phrase to `.editorlm/skills/defaults/project-context/SKILL.md`.
- Codex begins with the approved single question unless the user invokes document-led Project Definition, uses at most one focused follow-up at a time only when necessary, and never turns subject definition into planning or a long questionnaire.
- A user can ask Codex to derive the Project Subject from a clearly identified registered document without pasting its contents; ambiguous scope still requires explicit approval.
- Codex creates `work/PROJECT_SUBJECT.md` immediately once the subject is clear enough, without asking separately whether to draft it, and marks the first version `editorlm_project_subject: draft`.
- The Project Subject prose body is exactly one paragraph of 3–5 complete sentences and no more than 120 words, without headings, lists, sections, source summaries, background narrative, or detailed requirements.
- Detailed requirements remain in their original source and move into `work/PLAN.md` only when planning needs them; later skills never expand `work/PROJECT_SUBJECT.md`.
- Codex asks the user to review the written file, applies requested changes immediately, and treats the artifact as active only after the user agrees it and the marker changes to `editorlm_project_subject: agreed`.
- Before the Project Subject is agreed, document processing is limited to the smallest user-requested or explicitly approved local scope needed for Project Definition and cannot mark normal Source Processing complete.
- The EditorLM panel remains limited to account/file-registration status and **Ask the agent how to continue**.
- Codex remains the normal chat and file-edit approval system.

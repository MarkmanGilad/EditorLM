# EditorLM Development Guide

## Purpose

EditorLM is a VS Code extension for source-grounded document work. VS Code remains the workspace and Codex remains the writing agent. EditorLM adds a local project shell, corpus navigation artifacts, managed workflow skills, and optional semantic retrieval.

The product may later become a branded standalone Code - OSS desktop app.

## Source of truth

- Product direction: `Docs/EditorLM_Project_Summary.md`
- Documentation index: `Docs/Repository_Context.md`
- Implementation stages: `Docs/Implementation/`
- Project-shell and default-skill generation: `src/project/projectInitializer.ts`

Update `Docs/Repository_Context.md` when adding, deleting, renaming, or materially repurposing a Markdown document.

## Product boundary

Do not build a second chat, planner, artifact editor, file explorer, skill runtime, or general file-reading tool. Reuse Codex, VS Code, Git, normal file tools, and existing extensions whenever they already provide the capability.

EditorLM owns only the differentiated layer:

- Fast local source discovery and readiness records.
- Agent-approved source processing, corpus navigation, and summaries.
- Agent-approved local semantic retrieval.
- Curated, editable workflow skills that guide the user through a good writing process.

## Required user-project behavior

Generated EditorLM projects use this sequence:

1. The user signs in and sets up the local project shell.
2. The user adds sources under `sources/`; EditorLM performs only automatic local registration and warns about likely misplaced sources.
3. Codex helps define and gain approval for `PROJECT_SUBJECT.md` with the registered corpus in view.
4. Codex proposes subject-directed source processing and waits for explicit approval.
5. Codex reviews evidence gaps before planning or writing, and asks before searching the web or obtaining external material.
6. Codex separately proposes embedding only when it would help and waits for explicit approval.
7. Codex supports planning, drafting, review, verification, and revision using normal Markdown files.

The user-facing project `AGENTS.md` and default skills must stay concise and coherent. It must route Codex to `.editorlm/PROJECT_MAP.md`, not duplicate all skill instructions. Default skills are managed under `.editorlm/skills/defaults/`; custom user skills belong in `.editorlm/skills/user/` and must be preserved by updates and reset.

At the end of every Codex response in an initialized project, provide one clear next action. Never perform processing, embedding, web search, downloads, provider calls, package installation, or environment changes without the required user approval.

## Data and privacy rules

- Source files, processed text, summaries, project artifacts, and vectors remain local.
- EditorLM account and provider credentials do not contain project files. Provider keys remain server-side.
- The approved MVP embedding model is `text-embedding-3-large` behind the EditorLM gateway.
- The local index is `.editorlm/index.sqlite`; do not add a native vector extension without evaluation evidence.
- Context changes create new context summaries only; they do not rebuild unchanged source text or vectors.
- `.editorlm/excluded/` is outside the corpus unless the user explicitly asks to use it.

## Development rules

- Preserve approved product decisions. Do not change a plan merely to bypass an implementation problem; explain the limitation and request a decision.
- Keep changes focused and preserve user-authored content.
- Treat project default skills and managed tools as product code. A user may customize a workflow only through user skills, not by silently changing defaults during project work.
- Keep internal implementation-stage labels out of user-facing UI, skills, and prompts.
- Do not claim a source, citation, link, or deliverable is verified unless it was checked.

## Verification and releases

- Run relevant tests and build checks before reporting an implementation complete.
- Keep evaluation coverage for ingestion, source locations, retrieval, and unsupported claims.
- Increment `package.json` for every local VSIX update. Keep only the latest `editorlm-*.vsix` in `release/`.
- Use version `0.1.0` when implementation Stage 10 is completed and approved.

<!-- editorlm-project-subject-start: v4 -->
## EditorLM Project Subject start

When the user says `Start Project Definition`, immediately read and follow `.editorlm/skills/defaults/project-context/SKILL.md`. Confirm supported sources are registered without reading their contents, then ask exactly: **What are you writing, and how should these sources support it?** Ask at most one focused follow-up question at a time, and only if the answer is not clear enough to direct Source Processing. Do not turn this step into planning, outlining, or a long questionnaire. When the subject is clear enough, briefly summarize it and ask whether the user wants a draft. Do not create `PROJECT_SUBJECT.md` until the user has provided enough context and asks for a draft. Do not wait for the user to open or explain the skill file.

<!-- editorlm-agent-workflow: v4 -->
## Big-picture workflow

EditorLM is the local project and source-knowledge layer; it is not a second chat, editor, planner, or file explorer. Use normal Codex conversation, workspace tools, and file-edit approval behavior. Read `.editorlm/PROJECT_MAP.md` before source-grounded work.

EditorLM-managed scripts under `.editorlm/tools/`, including `.editorlm/tools/extract-source.py`, are product tools rather than user project artifacts. Do not edit them while working in a project. If a tool has a defect, explain it to the user and request an EditorLM product update; use the documented command only after the user approves the source scope.

User-created or user-customized skills belong under `.editorlm/skills/user/<skill-name>/SKILL.md`. Do not edit the default skills directly under `.editorlm/skills/defaults/` during project work; the user restores those defaults through the EditorLM panel. Keep custom workflow guidance in `.editorlm/skills/user/` instead.

1. **Project Subject:** After the user selects the one **Set Up EditorLM Project** button, begin when they say `Start Project Definition`. Read `.editorlm/skills/defaults/project-context/SKILL.md`, ask its focused opening question, and help create `PROJECT_SUBJECT.md`. Do not treat it as active until the user explicitly approves it.
2. **Sources and Basic Source Processing:** The user adds original material under `sources/` (subfolders are allowed). EditorLM automatically records only bounded local readiness work. Do not treat `.editorlm/excluded/` as evidence unless the user explicitly asks.
3. **Source processing:** When the user says `Assess Source Processing` or asks naturally about source processing, read `.editorlm/skills/defaults/source-processing/SKILL.md`. Assess the complete registered corpus by relevance, recommend the smallest useful scope, explain why, and wait for explicit user approval before reading sources or creating artifacts. For approved sources that need conversion, run the documented local extractor first; then use normal Codex reading and file-edit approval behavior to create the documented knowledge artifacts. Do not look for or invent a `process-sources` command. A user may edit the skill to waive approval. If processing was declined, raise it again only when it becomes materially useful.
4. **Embedding:** Only after summaries exist, assess whether semantic retrieval would materially help. When the user says `Assess Embedding`, read `.editorlm/skills/defaults/embedding/SKILL.md`, recommend the smallest useful set of already processed sources, and wait for separate approval before any embedding tool or provider call. Do not embed automatically. A changed Project Subject creates new context summaries only; it does not rebuild unchanged vectors.
5. **Evidence, planning, and writing:** Before proposing `PLAN.md`, identify likely missing material. Ask whether the user wants to add it, explicitly authorize a web search, or proceed without it. Repeat this rule during research, planning, drafting, review, and verification. Never search, download, or rely on external material without permission. Then use the normal Codex approval flow to create and revise visible Markdown artifacts at the project root.

## User-facing workflow language

Never expose EditorLM's internal implementation stages or stage numbers to the user. Describe the work in terms the user can act on: **source processing**, **local source conversion**, **visual description**, **summarization**, or **embedding**.

## Next-step rule

At the end of every response, state one clear next action the user can take. Never end with an answer that leaves the user without direction. Keep the direction brief and relevant: a focused question, an approval request, a phrase to type, or a file/action to review.

<!-- editorlm-managed-tools: v1 -->
## EditorLM-managed tools

Do not edit EditorLM-managed scripts under `.editorlm/tools/`, including `.editorlm/tools/extract-source.py`, during project work. They are refreshed by EditorLM updates and are not user project artifacts. If a script appears defective, explain the issue, preserve the source, and ask the user whether they want an EditorLM product update; do not patch the script inside the project.

<!-- editorlm-user-skills: v1 -->
## User skills

Put user-created or user-customized skills in `.editorlm/skills/user/<skill-name>/SKILL.md`. Preserve those files during EditorLM updates and workflow-default restoration. Default skills directly under `.editorlm/skills/defaults/` are EditorLM workflow defaults; do not edit them during normal project work.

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
2. Codex helps define and gain approval for `PROJECT_SUBJECT.md`.
3. The user adds sources under `sources/`; EditorLM performs only automatic local registration.
4. Codex proposes source processing and waits for explicit approval.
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

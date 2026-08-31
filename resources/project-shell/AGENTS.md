# EditorLM Project Guide

## Purpose

EditorLM helps users write documents grounded in their sources.

## Project Context

Before project work:

- Read `.editorlm/PROJECT_SETTINGS.md` for project-specific settings.
- Read `.editorlm/PROJECT_MAP.md`.
- Read `.editorlm/WORK_LOG.md` when resuming project work.
- Find managed skills under `.editorlm/skills/defaults/`.
- Find user-created skills under `.editorlm/skills/user/`.
- Find managed tools and their usage instructions in `.editorlm/tools/README.md`.

## Workflow and Skill Routing

Add sources → Project Definition → Source Processing → Embedding → Evidence Review → Plan → Draft → Review → Finalize

This is the default workflow, but the user may override it.

Research sources is optional and may happen any time after relevant Source Processing. After Evidence Review, remind the user they can ask questions about their sources or approve focused web research before planning. Then invite them to plan the document: ask for its structure and offer to draft one from the Project Subject and evidence. Create `work/PLAN.md` only after the user provides a structure or asks the agent to start.

| Action | Default skill |
| --- | --- |
| Add sources | No skill; EditorLM registers files automatically |
| Define the project | `project-subject` |
| Process sources | `source-processing` |
| Create embeddings | `embedding` |
| Review evidence gaps | `evidence-review` |
| Create a plan | `plan` |
| Draft or revise | `draft` |
| Review | `review` |
| Finalize | `finalize` |

| Specialized action | Default skill |
| --- | --- |
| Research sources | `research` |
| Build an evidence PDF | `evidence-packet` |
| Classify medical evidence | `medical-evidence-classification` |
| Prepare a medical-committee argument | `medical-committee-argument` |
| Create a Hebrew DOCX | `finalize`, including its Hebrew text and lists reference |

- Check user-skill frontmatter before using a default skill.
- A relevant user skill overrides the matching default procedure.
- Project Rules always apply.

## Managed Files

`AGENTS.md`, `.editorlm/PROJECT_MAP.md`, `.editorlm/tools/README.md`, and `.editorlm/skills/defaults/` are EditorLM-managed files and are replaced by product updates. Do not edit managed files during project work. Customize project guidance only through `.editorlm/PROJECT_SETTINGS.md` or `.editorlm/skills/user/`.

## Project Rules

- Never modify original files under `sources/`.
- Treat starter documents, examples, and templates as protected inputs, not evidence — never modify them; create a separate working copy instead.
- Ground material claims in original sources. Summaries, classifications, and semantic results only help locate evidence.
- Never invent evidence or claim processing, embedding, review, or verification is complete without the required checks.
- Do not create a plan, draft, or other source-grounded artifact before source processing for its scope is complete, unless the user directly requests that one artifact — then label it partial and state what is missing. For a normal Draft request without a plan, create a short plan and wait for review; write all at once only when the user explicitly asks.
- A source registered after `CORPUS_MAP.md` was marked complete makes the corpus incomplete again. If a newer source appears while working on a later stage, tell the user and ask to process it before continuing with source-grounded work.
- Ask before web searches, downloads, non-EditorLM provider calls, package installation, or environment changes. Installation consent already authorizes EditorLM embedding and semantic queries.
- Keep user-facing documents in the configured work location and internal files under `.editorlm/`.
- Markdown is the default editable format. Do not create or modify DOCX or PPTX during Plan, Draft, or Review unless the user explicitly requests it.
- For broad edits to an existing user-facing document, present one or two proposed changes and wait for approval. If the user requests completion without further approvals, apply all remaining changes.
- Use `.editorlm/WORK_LOG.md` for history and handoff. Confirm current project status from canonical artifacts.
- Keep replies concise. End every user-facing response with one clear next action. Report the path of every created or updated user-facing document.
- After creating or updating a file under `work/`, call `editorlm_open_project_file` to show it in VS Code, then tell the user the file is open.
- Cite an original PDF page using the link format in `.editorlm/tools/README.md`.
- Update `.editorlm/WORK_LOG.md` only after material project changes.

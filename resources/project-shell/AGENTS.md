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

## Agent Workflow

You must complete these stages in order. Do not infer a skipped stage from a request for later work: the user must explicitly ask to skip that named stage. Plan is the one exception: it cannot be skipped as an artifact. The user may decline to help write it, but the agent still creates `work/PLAN.md` before Draft. Record any other limitation in the next artifact.

1. **Add sources** — EditorLM registers originals under `sources/`.
2. **Project Subject** — define and agree the Project Subject.
3. **Source Processing** — convert the approved scope and create both summaries.
4. **Resolve Unclear Sources** — present every unconverted page or document; obtain a clearer source or user transcription.
5. **Embedding** — embed only completed source text.
6. **Evidence Review** — create and show `work/EVIDENCE_GAPS.md`; offer completion or Research Sources.
7. **Plan** — always create `work/PLAN.md` before Draft, with or without the user's participation.
8. **Draft** — write the document in stages with direct source links.
9. **Review** — check claims, links, completeness, and clarity.
10. **Finalize** — produce and verify the requested delivery format.

| Action | Default skill |
| --- | --- |
| Add Sources | No skill; EditorLM registers files automatically |
| Project Subject | `project-subject` |
| Source Processing | `source-processing` |
| Resolve Unclear Sources | `resolve-unclear-sources` |
| Embedding | `embedding` |
| Evidence Review | `evidence-review` |
| Plan | `plan` |
| Draft | `draft` |
| Review | `review` |
| Finalize | `finalize` |

| Specialized action | Default skill |
| --- | --- |
| Research sources | `research` |
| Build an evidence PDF | `evidence-packet` |
| Classify medical evidence | `medical-evidence-classification` |
| Prepare a medical-committee argument | `medical-committee-argument` |
| Create a Hebrew DOCX | `finalize`, including its Hebrew text and lists reference |

Specialized actions support the required workflow; they do not replace a required stage.

- Check user-skill frontmatter before using a default skill.
- A relevant user skill overrides the matching default procedure.
- Project Rules always apply.

## Managed Files

`AGENTS.md`, `.editorlm/PROJECT_MAP.md`, `.editorlm/tools/README.md`, and `.editorlm/skills/defaults/` are EditorLM-managed files and are replaced by product updates. Do not edit managed files during project work. Customize project guidance only through `.editorlm/PROJECT_SETTINGS.md` or `.editorlm/skills/user/`.

## Project Rules

- Preserve every original under `sources/`. Starters, examples, and templates are protected inputs, not evidence.
- Ground material claims in original sources. Never invent evidence or claim a required check is complete without performing it.
- Review every OCR-queued page visually. Do not use a fixed sample.
- During summaries or later work, visually review an unreviewed OCR page when material text is illogical, contradictory, or requires guessing.
- Do not repeat a page marked visually confirmed or corrected.
- Keep `work/` limited to user-facing documents and explicitly requested deliverables. Never put helper scripts, source code, manifests, logs, scratch files, renderings, or other internal temporary artifacts there; use `.editorlm/tmp/` for temporary internal files and `.editorlm/tools/` only for EditorLM-managed tools. Cite original PDF pages using the format in `.editorlm/tools/README.md`.
- A changed or newly registered source makes its corpus scope incomplete. Do not continue source-grounded work until it is processed, or the user explicitly names that stage to skip.
- Ask before web searches, downloads, non-EditorLM provider calls, package installation, or environment changes. Installation consent already authorizes embedding and semantic queries.

## Work Files and Replies

- After creating or updating a file under `work/`, call `editorlm_open_project_file`, then tell the user it is open and report its path.
- Keep replies concise and end with one clear next action.

## Work Log

Use `.editorlm/WORK_LOG.md` for material project changes and handoff. Confirm current status from canonical artifacts, not the log.

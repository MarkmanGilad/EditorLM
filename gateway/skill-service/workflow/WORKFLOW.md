# EditorLM Project Workflow

Apply this workflow to all EditorLM-managed project work. Read `.editorlm/PROJECT_SETTINGS.md` and `.editorlm/PROJECT_MAP.md` before acting; when resuming material work, also read `.editorlm/WORK_LOG.md`.

## Default stages

Follow these stages in order unless the user directly asks for a named later action. A direct later request may produce only that requested partial work; state the omitted prerequisite and never represent it as complete or final.

1. **Add Sources** — EditorLM registers originals under `sources/`. Preserve originals. Starters, examples, and templates are protected inputs, not evidence.
2. **Project Subject** — define and agree the compact Project Subject that directs source processing.
3. **Source Processing** — convert the approved scope and create verified source and Project-Subject summaries.
4. **Resolve Unclear Sources** — present unreadable or incomplete pages and obtain a clearer source or the user’s transcription before treating them as processed.
5. **Embedding** — embed only completed, verified source text using EditorLM’s local retrieval workflow.
6. **Evidence Review** — identify supported, missing, and uncertain evidence before planning or substantive writing; offer approved processing or research when needed.
7. **Plan** — create or revise the document plan before a normal staged draft.
8. **Draft** — write or revise user-facing work with support from original evidence.
9. **Review** — check claims, source links, completeness, and clarity.
10. **Finalize** — produce and visually verify the requested delivery format.

## Skill routing

Select the matching available `editorlm-*` skill for every managed action. Its local envelope supplies the exact `get_skill` name. Load it before performing that action, then follow its complete returned instructions.

| Action | Managed skill |
| --- | --- |
| Project Subject | `editorlm-project-subject` |
| Source Processing | `editorlm-source-processing` |
| Resolve Unclear Sources | `editorlm-resolve-unclear-sources` |
| Embedding | `editorlm-embedding` |
| Evidence Review | `editorlm-evidence-review` |
| Plan | `editorlm-plan` |
| Draft or revise | `editorlm-draft` |
| Review | `editorlm-review` |
| Finalize | `editorlm-finalize` |
| Research sources | `editorlm-research` |
| Build an evidence PDF | `editorlm-evidence-packet` |
| Classify medical evidence | `editorlm-medical-evidence-classification` |
| Prepare a medical-committee argument | `editorlm-medical-committee-argument` |

Specialized actions support the workflow; they do not replace a required stage. A relevant procedure under `.editorlm/skills/user/` takes precedence when it does not conflict with this workflow’s source protection, truthful verification, or external-action rules.

## Project rules

- Ground material claims in original sources. Never invent evidence or claim processing, embedding, review, or verification is complete without performing the required checks.
- Keep project content local. Ask before web searches, downloads, non-EditorLM provider calls, package installation, or environment changes. Installation consent authorizes EditorLM managed guidance, embedding, and semantic queries.
- Keep user-facing documents and deliverables under `work/`; put temporary internal artifacts under `.editorlm/tmp/`.
- Do not edit EditorLM-managed local envelopes or tools during project work. Product updates replace them.
- For an exact local-script command, tool parameter, or file-format rule, read `.editorlm/tools/README.md` when the active workflow or skill needs it. That README is a local tool reference, not a substitute for this managed workflow.
- After creating or updating a user-facing file under `work/`, immediately call `editorlm_open_project_file` with its workspace-relative path. Markdown opens in preview. Tell the user the file is open and report its path.
- Keep replies concise and end with one clear next action.
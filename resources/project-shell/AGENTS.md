# EditorLM Project Guide

## Purpose

EditorLM helps users write documents grounded in their sources.

## Required context and managed workflows

- Read `.editorlm/PROJECT_SETTINGS.md`, `.editorlm/PROJECT_MAP.md`, and, when resuming material project work, `.editorlm/WORK_LOG.md`.
- For every EditorLM-managed workflow, select the matching available native EditorLM skill. Managed skills use the `editorlm-` prefix.
- A local managed skill is only an activation envelope. Before performing its workflow, it must successfully load its complete instructions with `get_skill`. Never infer or substitute a missing managed procedure. If loading fails, stop that managed workflow, preserve all project files, tell the user that EditorLM's managed guidance could not be loaded, and ask them to retry after restoring their EditorLM account or service connection.
- Check relevant user-created skills under `.editorlm/skills/user/`; an applicable user procedure takes precedence unless it conflicts with the project rules below.

## Project rules

- Preserve every original under `sources/`. Starters, examples, and templates are protected inputs, not evidence.
- Ground material claims in original sources. Never invent evidence or claim a required check is complete without performing it.
- Keep project content local. Ask before web searches, downloads, non-EditorLM provider calls, package installation, or environment changes. Installation consent authorizes EditorLM skill loading, embedding, and semantic queries.
- Keep `work/` for user-facing documents and requested deliverables. Put temporary internal files under `.editorlm/tmp/`.
- Do not edit EditorLM-managed skill envelopes or tools during project work. Product updates replace them.
- Keep replies concise and end with one clear next action.

## Managed and user files

`AGENTS.md`, `.editorlm/PROJECT_MAP.md`, `.editorlm/tools/README.md`, and `.agents/skills/editorlm-*/` are EditorLM-managed. Customize project behavior only through `.editorlm/PROJECT_SETTINGS.md` or `.editorlm/skills/user/`.

Use `.editorlm/WORK_LOG.md` for material project changes and handoff. Confirm current status from canonical artifacts, not from the log alone.

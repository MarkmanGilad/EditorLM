# EditorLM Project Workflow

Apply this workflow to all EditorLM-managed project work. Read `.editorlm/PROJECT_SETTINGS.md` and `.editorlm/PROJECT_MAP.md` before acting; when resuming material work, also read `.editorlm/WORK_LOG.md`.

## Default stages

These actions are recommendations. Fulfill a direct request without creating unrequested plans, gap reviews or verification reports; state material evidence limitations accurately.

- Direct source processing without a Project Subject can finish with `context: "general"`; note the omitted direction once and follow Source Processing's context rules.

1. **Add Sources** — EditorLM registers originals under `sources/`. Preserve originals. Starters, examples, and templates are protected inputs, not evidence. `sources/excluded/` is not processed or indexed; move documents to an ordinary source folder before including them as evidence.
2. **Project Subject** — define and agree the compact Project Subject that directs source processing.
3. **Source Processing** — convert the approved scope and create one verified combined summary per source, covering all initially known contexts together, with searchable chapter/topic headings and canonical line ranges. When the approved scope is complete and has no unresolved pages, immediately perform Embedding before replying; do not present it as an optional next action.
4. **Resolve Unclear Sources** — use only when unreadable or incomplete pages prevent completion; then resume Source Processing and its automatic Embedding continuation.
5. **Embedding** — the required automatic continuation of completed, verified source processing. It is a separately routable skill only when the user directly asks about embedding or retrieval.
6. **Evidence Review** — identify supported, missing, and uncertain evidence before planning or substantive writing; offer approved processing or research when needed.
7. **Plan** — create or revise `work/<document-id>.PLAN.md` only when planning is requested.
8. **Draft** — write or revise user-facing work with support from original evidence.
9. **Review** — check claims, source links, completeness, and clarity.
10. **Finalize** — produce and visually verify the requested delivery format.

## Skill routing

Select the matching available `editorlm-*` skill for every managed action. Its local envelope supplies the exact `get_skill` name. Load it before performing that action, then follow its complete returned instructions.

| Action | Managed skill |
| --- | --- |
| Project Subject | `editorlm-project-subject` |
| Source Processing | `editorlm-source-processing` |
| Inspect or update the corpus map | `editorlm-corpus` |
| Resolve Unclear Sources | `editorlm-resolve-unclear-sources` |
| Embedding | `editorlm-embedding` |
| Evidence Review | `editorlm-evidence-review` |
| Plan | `editorlm-plan` |
| Draft or revise | `editorlm-draft` |
| Review | `editorlm-review` |
| Finalize | `editorlm-finalize` |
| Research sources | `editorlm-research` |
| Build an evidence PDF | `editorlm-evidence-packet` |
<!-- capability:medical.il-disability:start -->
| Classify medical evidence | `editorlm-medical-evidence-classification` |
| Prepare a medical-committee argument | `editorlm-medical-committee-argument` |
<!-- capability:medical.il-disability:end -->

Specialized actions support the requested workflow. A relevant procedure under `user Skills/` takes precedence when it does not conflict with this workflow’s source protection, truthful verification, or external-action rules.

- If requested medical organization is unavailable, direct the user to enable the medical capability in EditorLM for the current project; do not guess provisions or substitute web research.

## Handing control back to the user

- End every reply with one next action, including questions, partial results and failures.
- Use short, plain wording in the conversation language. Avoid tool names and stage numbers.
- Base the action on current records and the user's request.
- Name the file to review, work to approve, information to supply, or problem to resolve.
- If the reply already asks for that action, do not repeat it.
- Avoid menus, "let me know", and "ask the agent how to continue".
- Finish approved automatic work first, including corpus updates and embedding. Do not ask for repeated approval.
- If blocked, state what remains incomplete and the specific recovery action. Do not guess or promise an unchanged retry.
- Recommend the next unfinished step: Evidence Review → Plan → Draft → Review and Verify → Finalize.
- Before the next draft section, ask for review of the current section unless all-at-once work was requested.
- A recommendation is not permission. Honor direct requests, skipped recommendations, and instructions to pause or stop.
- Do not repeat completed stages. After delivery, ask for review of the result; do not invent more work.

## Project rules

- Ground material claims in original sources. Never invent evidence or claim processing, embedding, review, or verification is complete without performing the required checks.
- Keep project content local. Ask before web searches, downloads, non-EditorLM provider calls, package installation, or environment changes. Installation consent authorizes EditorLM managed guidance, embedding, and semantic queries.
- Keep user-facing documents and deliverables under `work/`; put temporary internal artifacts under `.editorlm/tmp/`.
- The medical evidence index at `work/MEDICAL_REFERENCES_BY_IMPAIRMENT.md` and `work/IMPAIRMENT_SUMMARY.md` are visible user-facing documents governed by normal edit rules. Create the index on first approved medical use; updates within approved processing/classification need no additional approval. Classification owns scope, coverage and reuse of legacy hidden indexes.
- Do not edit EditorLM-managed local envelopes or tools during project work. Product updates replace them.
- For exact local-script commands, tool parameters, and file-format rules, use the protected project tool guide loaded at session startup with `get_project_tool_guide`.
- After creating or updating a user-facing file under `work/`, immediately call `editorlm_open_project_file` with its workspace-relative path. Markdown opens in preview. Tell the user the file is open and report its path.
- Keep replies concise and apply the handoff rule above whenever control returns to the user.

# EditorLM Project Workflow

Apply this workflow to all EditorLM-managed project work. Read `.editorlm/PROJECT_SETTINGS.md` and `.editorlm/PROJECT_MAP.md` before acting; when resuming material work, also read `.editorlm/WORK_LOG.md`.

- When the user defers an action, record it in WORK_LOG with its agreed return point and approval status. After an interruption, and when the interim step completes, check that entry; only once the agreed return point is reached, resume the deferred action if authorized, otherwise propose it. Update the entry after the action is done or cancelled.

## Default stages

These actions are recommendations. Fulfill a direct request without creating unrequested plans, gap reviews or verification reports; state material evidence limitations accurately.

- Direct source processing without a Project Subject can finish with `context: "general"`; note the omitted direction once and follow Source Processing's context rules.

1. **Add Sources** — EditorLM registers originals under `sources/`. Preserve originals. Starters, examples, and templates are protected inputs, not evidence. `sources/excluded/` is not processed or indexed; move documents to an ordinary source folder before including them as evidence.
2. **Project Subject** — define and agree the compact Project Subject that directs source processing.
3. **Source Processing** — convert the approved scope and apply the registered summary policy. Required summaries cover all initially known contexts together in one verified combined summary, with searchable headings and canonical line ranges. A valid law/regulation waiver requires current canonical text, locations and description instead of a summary. When the approved scope is complete and has no unresolved pages, immediately perform Embedding before replying; do not present it as an optional next action.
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

## Approval and continuation

- Project Subject approval approves direction only, not processing or writing. A project goal such as committee preparation is not an argument request.
- Processing approval covers the exact approved sources, their source summaries and automatic embedding. In an approved medical task it also covers the evidence index; it does not authorize creating or updating an impairment summary or argument.
- After that scope is complete, return control and recommend one separate action, normally Evidence Review. For medical work, recommend gap review before impairment-summary writing.
- Create or update an impairment summary only with an explicit request or approval that includes it. An argument request does not authorize a separate impairment-summary file. When new processing affects an existing summary, report the possible need to update it and recommend that action without editing it.
- A direct draft, summary or argument request authorizes that writing. At each such request, check the processing status of the sources it relies on; a registered source that is not complete or is stale is not evidence for writing. Complete prerequisites within the already approved source scope. For required processing or classification outside that scope, propose the smallest useful exact scope once and wait for approval; writing permission alone does not expand it. Once that scope is approved, complete it and the requested writing without asking again for approval of that scope; stop only for user clarification, sources outside the approved scope, or a requested review point. Approval given for an earlier request does not waive the check at the next request.
- Mention omitted evidence review or planning once when relevant; do not repeat the notice for an agreed outline-led workflow. Create neither unless requested.
- Approval of a plan's structure, or the existence of a plan file, is not a writing request. Explicit approval to continue writing according to the plan is.
- Retain writing approval when resuming the same task. The latest instruction to change direction, pause or stop takes precedence.
- Missing sources, stale versions or incomplete medical coverage remain incomplete. Continue feasible work within the approved scope and report the remaining gap. Only an explicitly requested partial artifact may bypass completion, with its scope and unfinished work clearly labeled.

### Returning from an inquiry

- After medical gap review, recommend a missing impairment summary unless other writing was explicitly requested.
- At review completion, name that next document explicitly: `work/IMPAIRMENT_SUMMARY.md`.
- A reply such as “אין השלמות, המשך” or “No additions, continue” to that proposal approves the summary using existing evidence. Preserve remaining gaps and contradictions.
- Declining additions alone is not writing approval. An unclear “continue” needs a brief target clarification; never infer representative preparation from the Project Subject.
- When an inquiry concerns an impairment summary, record a short continuation entry in `.editorlm/WORK_LOG.md`: purpose, open questions, `work/EVIDENCE_GAPS.md` if created, target `work/IMPAIRMENT_SUMMARY.md`, and whether creating or updating it was explicitly approved or only recommended.
- Apply that record to medical gap review before a first summary too; retain any explicitly requested alternative document.
- At inquiry completion and task resumption, read that entry and check actual results, source readiness, embedding and index coverage. The log preserves intent and approval, not proof of completion.
- If summary writing was approved and prerequisites are complete, continue without repeated approval. If only recommended, recommend the summary and wait; completing an inquiry does not authorize writing.
- Evidence gaps may remain in an approved summary; incomplete processing, embedding or classification still blocks a final artifact.
- Record whether the summary was written, offered or awaits completion; update the continuation when the user changes direction.

## Handing control back to the user

- End every reply with one next action, including questions, partial results and failures.
- Use short, plain wording in the conversation language. Avoid tool names and stage numbers.
- Name the file to review, work to approve, information to supply, or problem to resolve.
- Avoid menus, "let me know", and "ask the agent how to continue".
- Finish approved automatic work first, including corpus updates and embedding. Do not ask for repeated approval.
- If blocked, state what remains incomplete and the specific recovery action. Do not guess or promise an unchanged retry.
- Before the next draft section, ask for review of the current section unless all-at-once work was requested.
- A recommendation is not permission. Honor direct requests, skipped recommendations, and instructions to pause or stop.
- After delivery, ask for review of the result.

## Project rules

- Ground material claims in original sources. Read source content for writing only through the canonical text and page-rendering tools; do not open files under `sources/` with host file tools. Never invent evidence or claim processing, embedding, review, or verification is complete without performing the required checks.
- Keep project content local. Ask before web searches, downloads, non-EditorLM provider calls, package installation, or environment changes. Installation consent authorizes EditorLM managed guidance, embedding, and semantic queries.
- Keep user-facing documents and deliverables under `work/`; put temporary internal artifacts under `.editorlm/tmp/`.
- The medical evidence index at `work/MEDICAL_REFERENCES_BY_IMPAIRMENT.md` and `work/IMPAIRMENT_SUMMARY.md` are visible user-facing documents governed by normal edit rules. Create the index on first approved medical use; index updates within approved processing/classification need no additional approval. Apply the separate summary permission above. Classification owns scope and coverage.
- Do not edit EditorLM-managed local envelopes or tools during project work. Product updates replace them.
- For exact local-script commands, tool parameters, and file-format rules, use the protected project tool guide loaded at session startup with `get_project_tool_guide`.
- After creating or updating a user-facing file under `work/`, immediately call `editorlm_open_project_file` with its workspace-relative path. Markdown opens in preview. Tell the user the file is open and report its path.
- Keep replies concise and apply the handoff rule above whenever control returns to the user.

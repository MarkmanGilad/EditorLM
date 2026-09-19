# EditorLM Project Workflow

Apply this workflow to all EditorLM-managed project work. Read `.editorlm/PROJECT_SETTINGS.md` and `.editorlm/PROJECT_MAP.md` before acting; when resuming material work, also read `.editorlm/WORK_LOG.md`.

- When the user defers an action, record it in WORK_LOG with its agreed return point and approval status. After an interruption, and when the interim step completes, check that entry; only once the agreed return point is reached, resume the deferred action if authorized, otherwise propose it. Update the entry after the action is done or cancelled.

## Default stages

These actions are recommendations. Fulfill a direct request without creating unrequested plans, gap reviews or verification reports; state material evidence limitations accurately.

- Direct source processing without a Project Subject can finish with `context: "general"`; note the omitted direction once and follow Source Processing's context rules.

1. **Add Sources** — EditorLM registers originals under `sources/` and queues supported local extraction automatically. Extraction does not approve agent review or summarization. Preserve originals. Starters, examples, and templates are protected inputs, not evidence. `sources/excluded/` is not processed or indexed; move documents to an ordinary source folder before including them as evidence.
2. **Project Subject** — define and agree the compact Project Subject that directs source processing.
3. **Source Processing** — read current canonical text, complete the approved review scope and apply the registered summary policy. Reuse valid extraction; request conversion only when missing, failed or explicitly being corrected. Required summaries cover all initially known contexts together in one verified combined summary, with searchable headings and canonical line ranges. A valid law/regulation waiver requires current canonical text, locations and description instead of a summary. Source completion does not itself select sources for embedding.
4. **Resolve Unclear Sources** — use only when unreadable or incomplete pages prevent completion; then resume the approved Source Processing scope.
5. **Embedding** — propose useful source scopes and obtain the user's selection, unless already granted. Installation consent authorizes service usage, not automatic selection of every completed source. A selected scope has continuing embedding maintenance, including recurring usage, unless explicitly limited to one execution; record it through the Embedding skill. Current valid canonical text can be embedded before source completion.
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

<a id="embedding-scope-rule"></a>

## Embedding scope rule

Apply Default stages, item 5, together with Approval and continuation and Valid portions of sources below. Use the Embedding skill for recording the selection and distinguishing continuing maintenance from an explicitly one-time request.

## Approval and continuation

- Project Subject approval approves direction only, not agent processing or writing. Automatic local extraction requires no separate conversation approval.
- At the start of relevant project work, check source status for pending `agentMaintenance`; follow Maintained sources in Source Processing for exact continuing approvals, scope mapping and resumption within this conversation. Source maintenance alone authorizes neither work outside its recorded scope nor updates to working documents. A project goal such as committee preparation is not an argument request.
- Within an approved scope, how the work is organized is the agent's decision, including running steps in parallel and delegating to sub-agents at its own discretion, whether across sources or within one document. Approval boundaries, source protection and truthful verification apply to every agent alike, and the delegating agent remains responsible for what is submitted and written.
- Processing approval covers the exact approved sources and their source summaries. Embedding requires a selected embedding scope; if that selection was included in the approved request, retain it without another approval. In an approved medical task processing also covers the evidence index; it does not authorize creating or updating an impairment summary or argument.
- After that scope is complete, return control and recommend one separate action, normally Evidence Review. For medical work, recommend gap review before impairment-summary writing.
- Create or update an impairment summary only with an explicit request or approval that includes it. An argument request does not authorize a separate impairment-summary file. When new processing affects an existing summary, report the possible need to update it and recommend that action without editing it.
- A direct draft, summary or argument request authorizes that writing. At each such request, check the processing status of the sources it relies on; apply Valid portions of sources below to each relied-on passage. Source completion is distinct from passage usability. Complete necessary processing within the already approved source scope when the relevant passage is unavailable or invalid. For required processing or classification outside that scope, propose the smallest useful exact scope once and wait for approval; writing permission alone does not expand it. Once that scope is approved, complete it and the requested writing without asking again for approval of that scope; stop only for user clarification, sources outside the approved scope, or a requested review point. Approval given for an earlier request does not waive the check at the next request.
- Mention omitted evidence review or planning once when relevant; do not repeat the notice for an agreed outline-led workflow. Create neither unless requested.
- Approval of a plan's structure, or the existence of a plan file, is not a writing request. Explicit approval to continue writing according to the plan is.
- Retain writing approval when resuming the same task. The latest instruction to change direction, pause or stop takes precedence.
- Missing sources, stale versions or incomplete medical coverage remain incomplete. Continue supported work under Valid portions of sources; disclose or clarify gaps only where they materially affect the requested result. Do not label all writing partial merely because a source is incomplete.

### Returning from an inquiry

- After medical gap review, recommend a missing impairment summary unless other writing was explicitly requested.
- At review completion, name that next document explicitly: `work/IMPAIRMENT_SUMMARY.md`.
- A reply such as “אין השלמות, המשך” or “No additions, continue” to that proposal approves the summary using existing evidence. Preserve remaining gaps and contradictions.
- Declining additions alone is not writing approval. An unclear “continue” needs a brief target clarification; never infer representative preparation from the Project Subject.
- When an inquiry concerns an impairment summary, record a short continuation entry in `.editorlm/WORK_LOG.md`: purpose, open questions, `work/EVIDENCE_GAPS.md` if created, target `work/IMPAIRMENT_SUMMARY.md`, and whether creating or updating it was explicitly approved or only recommended.
- Apply that record to medical gap review before a first summary too; retain any explicitly requested alternative document.
- At inquiry completion and task resumption, read that entry and check actual results, source readiness, embedding and index coverage. The log preserves intent and approval, not proof of completion.
- If summary writing was approved and the relied-on passages are valid, continue under Valid portions of sources without repeated approval. If only recommended, recommend the summary and wait; completing an inquiry does not authorize writing.
- Evidence gaps may remain in an approved summary. Assess their effect on its claims under Valid portions of sources; do not equate missing processing, embedding or classification elsewhere with unusable evidence.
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

## Valid portions of sources

- Source completion, usability of a passage, and embedding eligibility are separate facts. A current, processed passage with a valid original location may support writing or verification even when another portion is incomplete. Check the passage against the evidence through the managed text/page tools and retain its version and precise location. Stale text, invalid mappings and unverified user-supplied transcription are not verified evidence.
- Assess whether the missing portion could change the requested claim or conclusion. If there is a documented basis that it does not affect the request, proceed without an extra question or warning. Qualify only affected claims and continue the supported work when a gap is material. If evidence cannot support a conclusion, do not guess; ask a focused question only when necessary. Unknown content is not irrelevant by default.
- Do not require a separate request for a partial artifact or apply a blanket partial label. Never claim full source processing, complete classification coverage or verification of an unsupported claim. Summaries, including partial summaries, and search results are navigation aids, not evidence for claims.
- Within approved scope, ordinary local search of registered processed text may locate relevant passages, including in incomplete sources. Before relying on a match, read it through the managed tools with current version and location checks. This is not permission to inspect unprocessed originals with file tools, obtain external material or broaden the scope.
- Current canonical text with valid original locations is eligible for explicitly scoped embedding before review or summary completion, including unreviewed OCR. Use the exact selected source paths; never infer a whole-corpus scope from text availability. Embedding consent and source selection do not approve additional visual work. A usable passage does not make its source complete, verify a reading, or validate an old vector. Separate permission to create an impairment summary and approval for external actions remain required.
- At each new writing or revision request, give one concise notice of pending mandatory reviews in the sources relied on. In that same notice, distinguish missing required summaries and missing or stale canonical text when present; do not call a source with valid text simply unprocessed. Then continue the requested writing from valid canonical text with appropriate qualifications. This notice does not block writing or require extra approval for partial material. Do not repeat it per section within the same request; a new request requires a fresh status check and notice. Mandatory OCR and independent-image reviews remain pending until actually resolved, even when writing or embedding proceeds. Other optional proposals remain visible and may be deferred.

## Project rules

- Ground material claims in original sources. Read source content for writing only through the canonical text and page-rendering tools; do not open files under `sources/` with host file tools. Never invent evidence or claim processing, embedding, review, or verification is complete without performing the required checks.
- Keep project content local. Ask before web searches, downloads, non-EditorLM provider calls, package installation, or environment changes. Installation consent authorizes EditorLM managed guidance, embedding, and semantic queries.
- Keep user-facing documents and deliverables under `work/`; put temporary internal artifacts under `.editorlm/tmp/`.
- The medical evidence index at `work/MEDICAL_REFERENCES_BY_IMPAIRMENT.md` and `work/IMPAIRMENT_SUMMARY.md` are visible user-facing documents governed by normal edit rules. Create the index on first approved medical use; index updates within approved processing/classification need no additional approval. Apply the separate summary permission above. Classification owns scope and coverage.
- Do not edit EditorLM-managed local envelopes or tools during project work. Product updates replace them.
- For exact local-script commands, tool parameters, and file-format rules, use the protected project tool guide loaded at session startup with `get_project_tool_guide`.
- After creating or updating a user-facing file under `work/`, follow the format-specific opening rule and the user's opening instruction. Otherwise immediately call `editorlm_open_project_file` with its workspace-relative path; Markdown opens in preview. Report its path and say it is open only if it was actually opened.
- Keep replies concise and apply the handoff rule above whenever control returns to the user.

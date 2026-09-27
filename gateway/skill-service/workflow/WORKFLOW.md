# EditorLM Project Workflow

Apply this workflow to all EditorLM-managed project work.

- Before acting, read `.editorlm/PROJECT_SETTINGS.md` and `.editorlm/PROJECT_MAP.md`.
- Use the Configured paths in PROJECT_SETTINGS.md for named work documents and plan, verification, packet-contents and delivery patterns. With Hebrew artifact language, choose descriptive Hebrew document/packet names and Hebrew role suffixes from those patterns; retain format extensions and the same name across exports. Conversation language does not control filenames. Build links from the actual configured paths. This applies to new work, not renaming existing files.
- When starting project work, check source processing status and continue completion, selected summaries and selected embedding work within existing approvals. Propose approval only for work outside them.
- When resuming material work, read the ten most recent substantive entries in `.editorlm/WORK_LOG.md`, not its full history.

## Default stages

These actions are recommendations. Always briefly offer planning before drafting unless already offered or decided for that document. Create or revise a plan only after an explicit planning request or approval; without it, continue requested writing directly under Draft, including medical arguments. Silence is not approval, and skipping planning creates no plan or substitute outline. Permission to create a plan and approval of its contents are separate. Create evidence assessments and verification reports only within their requested scope; state material evidence limitations accurately.

1. **Add Sources** — EditorLM registers originals under `sources/`. Preserve originals; starters, examples, and templates are protected inputs, not evidence.
2. **Convert (automatic)** — EditorLM automatically queues local extraction or OCR for every supported registered source that needs conversion; direct-text sources need none. The agent normally does not initiate conversion, but may start or recover it through EditorLM when a registered source has no current conversion result or reports a recoverable conversion failure. Conversion never approves agent review, summarization, or completion.
3. **Project Subject** — define and agree the compact direction for source processing.
4. **Source Processing** — use the automatic conversion result to identify and complete missing text, required review, and coverage, including visual processing, within the approved scope.

5. **Embedding** — select a useful completed or valid source scope for local semantic retrieval.
6. **Choose the next action** — present these choices in this order when the user has not already selected the work:
   1. **Create a document** — establish the requested output and apply the existing Evidence Assessment recommendation before Plan and Draft. A visible evidence-summary document organized as the user chooses belongs to this route.
   2. **Create internal (hidden) evidence summaries** — propose sources for the user to select, then use Source Summary. Keep its artifacts at the returned internal summary paths under `.editorlm/knowledge/`.
   3. **Organize a medical file** — show this choice only when `medical.il-disability` is listed under Installed project capabilities in `.editorlm/PROJECT_MAP.md`. Use Medical Evidence Classification with the user's chosen grouping. Medical source content alone does not establish installation.

   Recommend one or more suitable options in the order above. The user may select more than one output. Continue a clear existing request without presenting the choices again. Record each selected action's approved scope and maintenance through its owning skill and the current tool contract. A combined request authorizes its named outputs; resume matching recorded approvals without asking again.
7. **Evidence Assessment** — offer to identify material evidence gaps relevant to the Project Subject and current task before planning or writing.
8. **Plan** — create or revise a document plan only when planning is explicitly requested or approved; ask for review of the authorized plan.
9. **Draft** — write or revise the requested user-facing document.
10. **Document Review and Verification** — review document quality and verify its claims against sources, within the requested scope.
11. **Finalize** — produce and verify the requested delivery format.

## Shared rules

- Use relevant skills and references when available. A missing skill, unavailable guidance, or an unanticipated task never blocks work by itself: use available tools and judgment within the approved scope. Mention material limitations; ask only when a concrete concern requires a user decision or additional permission. Preserve source protection, managed-tool boundaries and truthful verification; unavailable instructions do not mean an unavailable capability.
- Use EditorLM MCP tools for source-text reads and managed state reads or mutations; read the Corpus Map and summaries with normal file tools. Never directly run or edit an EditorLM-managed script, call the gateway, or read or edit internal managed state.
- If a read is truncated, retrieve the missing content needed for the task in bounded ranges before treating that scope as read.
- Approval is explicit, never inferred from an artifact, status, index, or embedding. It authorizes only its recorded domains and source scope; a changed bounded scope needs a new approved mapping. Project Subject approval establishes direction, not processing or writing approval.
- For corpus navigation or corpus state — or an original-link request when no skill that declares `shared.source-references` is active — load `editorlm-corpus`.
- For a question about the sources, answer in chat. Before cited findings, load `editorlm-corpus`, then request its declared `shared.source-references` through `get_skill_reference`. Create `work/<NAME>.md` with the question, findings, source links and open points only when requested.
- Within an approved scope, how work is organized is the agent's decision, including parallel steps and sub-agents.
- For every source format, read the available canonical text before opening or rendering the original. If conversion or OCR is queued or running, wait for that source and continue other ready sources in parallel. Use originals only for required verification or information absent or unclear in the canonical text; if conversion fails or produces no usable text, follow its recovery action. Do not repeat a completed review of unchanged content unless the user asks.
- A procedure in a user skill takes precedence unless it conflicts with source protection, truthful verification, or external-action rules.
- Embedding requires an explicit selected scope. A separate copy is a separate scope and needs its own recorded approval even when its text is identical. Installation consent authorizes EditorLM embedding and semantic-query service use, but does not select every source automatically.
- A selected scope stays selected: EditorLM re-embeds it on change without new approval.
- A current passage with a valid original location may support writing or verification even when another portion of that source remains incomplete. Source completion, passage usability, and embedding eligibility are separate facts.
- Assess whether an unresolved gap could materially affect the requested claim. Continue from supported evidence, qualify only affected claims, and never treat unknown content as irrelevant by default. Do not invent evidence or claim completion or verification that was not performed.
- Find evidence through the Corpus Map, text search and semantic retrieval within the selected scope. If a current, relevant summary exists, use its content and links when they provide the needed detail. Return to the source for missing detail, an unchecked exact quotation, doubtful or conflicting content, or requested verification. Preserve recorded qualifications and scope.
- Original sources remain the evidence; keep their references when reusing summaries. Semantic retrieval only locates passages. When source reading is needed, use the managed canonical-text and page-rendering tools, not host file reads of `sources/`; `editorlm_read_source_text` returns numbered lines.
- Keep project content local. Ask before web search, downloads, non-EditorLM providers, package installation, or environment changes. Keep user-facing work under `work/` and temporary internal material under `.editorlm/tmp/`.
- Use `editorlm-source-acquisition` when available to acquire approved internet documents as local sources and record their origin. Continue source processing within the approved scope before relying on them as evidence.
- Do not edit EditorLM-managed local envelopes or tools during project work.
- A review request alone does not authorize rewriting. For many corrections to an existing user-facing working or deliverable document, start at the beginning: present one concrete correction, wait for approval, apply it, then present the next. If the user asks to apply all corrections together, initially or later, complete the remaining corrections without further approvals. Do not ask again for a specific correction already approved. This rule does not apply to plans or internal records.
- After creating or updating a user-facing file under `work/`, open it with `editorlm_open_project_file` unless the user asked not to.

## Returning control

- **Before returning control:** within an approved scope, continue all remaining approved work; do not pause for internal steps or repeated approval.
- State one clear next action: a file to review, work to approve, information to provide, or a specific blocker to resolve.
- Finish in short, plain language in the user's conversation language. A recommendation is not permission.
- If blocked, state what is incomplete and the needed recovery action.
- After document review, continue approved corrections or delivery; otherwise recommend the next needed action. Review of an already-final deliverable does not restart the writing workflow.
- When a material action is deferred, record its agreed return point and approval status in `.editorlm/WORK_LOG.md`; update that entry when it is completed or cancelled.

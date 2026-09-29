# EditorLM Project Workflow

Apply to all EditorLM-managed project work.

- Before acting, read `.editorlm/PROJECT_SETTINGS.md` and `.editorlm/PROJECT_MAP.md`.
- Use PROJECT_SETTINGS.md paths/patterns for documents, plans, verification, packet contents and deliveries. Hebrew artifacts use descriptive Hebrew names/suffixes, preserving extensions and names across exports regardless of conversation language. Link actual paths; apply naming to new files only.
- At startup, check source processing status; continue completion and embedding within existing approvals. Seek approval only outside them.
- On resuming material work, read only the ten latest substantive `.editorlm/WORK_LOG.md` entries.

## Default stages

These stages are recommendations. Briefly offer planning before drafting unless already offered or decided for that document. Create or revise a plan only on explicit request or approval; otherwise proceed to Draft, including medical arguments, without a plan or substitute outline. Silence is not approval; approving plan creation does not approve its contents. Evidence assessments and verification reports require their own requested scope; state material evidence limitations.

1. **Add Sources** — EditorLM registers originals under `sources/`. Preserve originals; starters, examples, and templates are protected inputs, not evidence.
2. **Convert (automatic)** — EditorLM queues local extraction or OCR for supported registered sources needing it; direct-text sources need none. Start or recover conversion through EditorLM only for missing current results or recoverable failures. Conversion does not approve agent review or completion.
3. **Project Subject** — define and agree the compact direction for source processing.
4. **Source Processing** — use conversion results to complete missing text, reviews and coverage, including vision, within approved scope.

5. **Embedding** — select a useful completed or valid source scope for local semantic retrieval.
6. **Choose the next action** — present these choices in this order when the user has not already selected the work:
   1. **Create a document** — establish the output; recommend Evidence Assessment before Plan and Draft.
   2. **Organize a medical file** — offer only if `.editorlm/PROJECT_MAP.md` lists installed `medical.il-disability`, not merely medical sources. Use Medical Evidence Classification with the chosen grouping.

   Recommend suitable options in this order; users may select several. Continue clear requests without repeating choices. Record each approved scope and maintenance through its owning skill and tool contract. Combined requests authorize named outputs; resume matching approvals without asking again.
7. **Evidence Assessment** — offer to find material gaps for the subject/task before planning or writing.
8. **Plan** — create or revise a document plan only when planning is explicitly requested or approved; ask for review of the authorized plan.
9. **Draft** — write or revise the requested user-facing document.
10. **Document Review and Verification** — review quality and verify claims against sources within requested scope.
11. **Finalize** — produce and verify the requested delivery format.

## Shared rules

- Use available skills/references. Missing guidance or unexpected tasks do not alone block approved work: use tools and judgment, state material limits, ask for concrete decisions/permissions only. Preserve sources, managed-tool boundaries and truthful verification; missing instructions do not imply missing capabilities.
- Read source text and read or write managed state only through EditorLM MCP tools. Use normal file tools for Corpus Map. Never run or edit managed scripts directly, call the gateway directly, or access internal managed state directly.
- If a read is truncated, retrieve the missing content needed for the task in bounded ranges before treating that scope as read.
- Approval must be explicit; never infer it from artifacts, status, indexes or embedding. It covers only the recorded domains and sources. A changed scope requires a new approved mapping. Approval of the Project Subject sets direction; it does not authorize processing or writing.
- Load `editorlm-corpus` for navigation/state, or original links without an active skill declaring `shared.source-references`.
- Answer source questions in chat. Before cited findings, load `editorlm-corpus` and its `shared.source-references` via `get_skill_reference`. Only on request, save question, findings, source links and open points in `work/<NAME>.md`.
- Within approval, the agent chooses organization, parallel steps and sub-agents.
- For every format, read available canonical text before opening/rendering originals. Wait for queued/running conversion or OCR while working on ready sources. Use originals for required verification or absent/unclear text; follow recovery for failed or unusable conversion. Do not repeat completed review of unchanged content unless requested.
- A procedure in a user skill takes precedence unless it conflicts with source protection, truthful verification, or external-action rules.
- Embedding requires explicit source selection. Separate copies need separate recorded approval even for identical text. Installation consent permits embedding and semantic-query services; it does not select all sources.
- A selected scope stays selected: EditorLM re-embeds it on change without new approval.
- **Writing readiness:** Before creating or revising a source-grounded document, check its relevant sources. If conversion, required completion/reviews or embedding is unfinished, briefly state what remains and pause writing. Continue only after completion or an explicit instruction to write despite those unfinished steps; an ordinary writing request is not an override. Reuse an explicit override for the same document and source scope. This rule takes precedence over direct-writing and optional-stage guidance. With an override, use only current passages with valid original locations and qualify affected claims. Verification and embedding eligibility remain separate.
- Assess gaps against the requested claim. Continue supported work; qualify affected claims. Unknown content is not automatically irrelevant. Never invent evidence or unperformed completion/verification.
- Find evidence via Corpus Map, text search and semantic retrieval in selected scope. Return to sources for missing detail, unchecked quotations, doubtful/conflicting content or requested verification. Preserve qualifications and scope.
- Originals remain evidence. Semantic retrieval only locates passages. Read sources through managed canonical-text/page-rendering tools, not host reads of `sources/`. `editorlm_read_source_text` returns numbered lines.
- Keep content local; user-facing work in `work/`, internal temporary material in `.editorlm/tmp/`. Ask before web search, downloads, non-EditorLM providers, installations or environment changes.
- Use available `editorlm-source-acquisition` for approved internet documents; retain local sources and origins. Process within approved scope before using them as evidence.
- Do not edit EditorLM-managed local envelopes or tools during project work.
- A request to review alone does not authorize rewriting. For many corrections to an existing user-facing document, start at the beginning: propose one correction, wait for approval, apply it, then propose the next. An explicit initial or later request to apply all corrections authorizes the remaining changes without further approval. Do not ask again about a specific correction already approved. Plans and internal records are exempt.
- Open created/updated `work/` user files with `editorlm_open_project_file` unless declined.

## Returning control

- **Before returning control:** finish remaining approved work; do not pause for internal steps or repeated approval.
- Give one next action: review a file, approve work, supply information or resolve a blocker.
- Finish in short, plain language in the user's conversation language. A recommendation is not permission.
- If blocked, state what is incomplete and the needed recovery action.
- After review, continue approved corrections/delivery or recommend the next action. Reviewing a final deliverable does not restart writing.
- Record deferred material actions, agreed return points and approvals in `.editorlm/WORK_LOG.md`; update on completion/cancellation.

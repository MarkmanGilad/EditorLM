---
name: source-processing
description: Cloud-managed workflow for converting an approved source scope into verified text, summaries, corpus navigation, and embedding-ready records. Use when the user asks to process, extract, OCR, summarize, or prepare source documents.
---

# Source Processing

## 1. Scope

These approval rules apply to agent completions and summaries. Automatic local extraction, local OCR, re-extraction and source-language changes do not require separate processing approval; they use the shared local queue. Reuse valid canonical text. This does not authorize agent vision/review, installing language data, obtaining external sources or embedding an unselected scope.

1. Recommend an agreed Project Subject for directed processing.
2. For an unscoped request: propose the smallest useful scope and wait for approval.
3. A direct request for one registered source approves that source only.
4. Without a Project Subject, briefly note that processing will be general, then continue the approved scope with `context: "general"` for required summaries; waived sources omit context. This does not prevent completion.
5. After Project Subject is agreed, assess whether disability regulations are relevant. If so, include their processing and embedding in the proposed scope, explain the benefit and token charge, and wait for approval. Apply the same rule if the need emerges later; never silently expand an approved scope.
6. Record the approved domains, scope and continuing maintenance before beginning agent work, using Corpus Map's Update one source procedure. Reuse matching recorded approvals and respect an explicitly one-time request; do not postpone recording until processing finishes or ask for the same approval again.

### Optional disability regulations

- These are optional capabilities, not part of every project. Check capability status before use.
- If disabled or a legacy choice is pending, offer explicit installation/activation through capability management; do not infer activation from retained law files.
- Continue generic processing when the user declines.

1. Proceed only when the user approves including the regulations. If declined, continue the other approved sources; do not block them or repeat the offer without a new reason.
2. Check the corpus map, processing status and embedding status for an existing regulations source. Reuse an unchanged completed copy and its index.
3. Otherwise copy `.editorlm/law/impairment-schedule/DisabilityStatue.html` unchanged to `sources/regulations/DisabilityStatue.html` using normal file tools. Never overwrite a different existing copy; resolve its version first. If the retained source is missing, report it; do not download a replacement without approval.
4. Process the registered copy through the HTML route and check its registered summary policy. A managed waiver requires conversion, description, corpus mapping and embedding, without a summary or extra waiver prompt. The approval covers this flow; do not ask again before embedding.
5. Identify it as legal reference material, not patient evidence. Record the retained version; do not claim it is current law without a separate currency review.

## Maintained sources

At the start of an active project conversation, inspect source processing status for `agentMaintenance`. These are pending completion/summary scopes derived from recorded continuing approvals, not permission for unrelated work. Read the source record and exact referenced approval before acting. If `canonicalTextUsable` is false, wait for local extraction; do not treat old artifacts as current. For `read_approved_scope`, continue that approved scope in this conversation without renewed approval, retaining its contexts and recurring-token consent. For `propose_scope_mapping`, propose precise current locations and obtain approval before proceeding; never reuse old page numbers automatically. Do not merge bounded approvals into whole-source permission. Waived or failed domains are not automatic continuation tasks. A finished combined summary may still have approved stale context summaries: when the task returns `contextIds`, update only those named contexts after reading the referenced approval; do not repeat the current combined summary. This handoff never starts a background agent or updates user working documents.

## 2. Process

- For scanned sources, source language is independent of conversation/output language.
- Use the source-only `languages` override on `editorlm_start_source_ocr` when needed, such as `["fra"]` for French.
- If data is missing, offer `editorlm_add_ocr_language` with the catalog locale and a stable idempotency key, then wait for native approval and terminal status.
- Never pass an approval flag, download directly, change Hebrew defaults, or expand processing scope.
- A French output request alone does not require French OCR.

1. Use EditorLM MCP tools for managed processing and review records. Never edit canonical text or review records directly.
2. First read current processing status and canonical text. Reuse valid extraction and its inventory; do not restart extraction or OCR merely to follow a route. If local extraction is queued or processing, use its existing status instead of resubmitting. For missing or failed extraction, explicit re-extraction or pending review, choose the relevant route:
   - Text, Office, HTML, spreadsheet, or selectable-text PDF: [Convertible sources](references/convertible-sources.md)
   - Image or scanned PDF: [Visual sources](references/visual-sources.md)
   - Markdown/HTML image occurrences: the linked-image section in [Visual sources](references/visual-sources.md); keep extracted text available while their mandatory review is pending.
3. All local extraction and OCR requests use the shared queue, including agent requests. Queue limits determine dispatch; a waiting request is not a failed source.

- Before offering a non-PDF optional follow-up, read the context-specific proposals through the existing review queue as described in the tool guide. Record a new finding or an explicit decline there; do not repeat a declined proposal in the same version and context without a new finding. Mandatory reviews remain separate obligations.

- Apply the tool guide's visual version and cost contracts. Before leaving handwriting unresolved, including additions in printed or selectable-text documents, apply the included Handwriting Transcription skill.

## 3. Complete

1. Use current canonical text, resolve the reported coverage gaps using the [Convertible sources](references/convertible-sources.md) fallback procedure, and follow [Summary policy](references/corpus-map.md#summary-policy). Coverage must be explicitly published for the checked source version and approved scope; status reads never create or renew it. Create one combined `GENERAL_SUMMARY.md` only when required.
2. Use `editorlm_get_source_processing_status` for the version; submit description and completion with the policy-appropriate fields through `editorlm_update_source_record` as described in [Registry updates](references/corpus-map.md). Do not edit the registry or generated map.
3. Follow the workflow's Embedding scope rule. If an embedding scope is already selected, activate `editorlm-embedding` for its execution or maintenance status. Otherwise propose a useful exact scope; do not infer selection from processing completion.
4. If pages remain unresolved: record them, use Resolve Unclear Sources, and do not mark the source complete. Current canonical text remains usable before review or summary completion. Offer explicitly scoped embedding of that text, or perform it if that scope was already selected; neither action closes the pending obligations.

### Combined summary

- These rules apply only when the registered policy requires a summary; follow Summary policy for laws and regulations.
- When summarization reveals an error or missing content, check the original within approved scope and publish any supported correction through the existing text, page-review or coverage tool before incorporating it as corrected evidence. Read the returned canonical revision and locations, then update the summary against that revision. Never correct only the summary, edit canonical files directly or guess a replacement. If publication fails, preserve uncertainty and do not report the summary as based on an updated canon. Summary publication alone does not change canonical text.

- Use a short introduction, then searchable Markdown headings by chapter, witness or topic in source order.
- Under each heading, summarize all distinct evidence relevant to the approved task.
- Do not select only principal findings or representative examples.
- Include supporting, contrary, qualifying and uncertain findings.
- Preserve material normal results, measurements, changes over time and treatment response.
- Keep context and `[L120-L245]` or `[L120]` references to this source's read version.
- Beside affected references, identify user-supplied unverified text and unresolved OCR uncertainty.
- Keep detail proportional to relevance; avoid copying the source.
- Preserve unique evidentiary information without repeating identical copies.
- There is no fixed word limit.
- Include all contexts known during initial processing together in this one summary; create no separate context summary then.
- Create no section files, section summaries or separate document map.
- Before reporting completion, check continuous full-source coverage.
- Include testimony or topics that cross internal reading boundaries.
- Preserve the relevant evidence from each range; reaching its last line or naming its topics is insufficient.
- Follow [Resume a summary](references/corpus-map.md#resume-a-summary) for progress markers, resumption, and mid-summary context changes.
- Only after initial processing is complete, add a separate summary for a newly introduced context with user approval; preserve prior summaries.
- A first Project Subject defined after general processing is also a later context; do not create its summary without approval.

### Medical index during summarization

- Under a known medical task, processing approval also approves classification of those exact sources.
- Load `editorlm-medical-evidence-classification` and follow its recording and coverage rules.
- After each summarized canonical range, save its relevant evidence in the visible index.
- A scaffold alone is not an index update.
- Do not defer substantive entries until all source summaries are finished.
- If the skill or lookup is unavailable:
  - Pause classification.
  - Ask the user to enable the medical capability in EditorLM for this project.
- Medical organization does not gate source completion or embedding.
- Medical sources alone do not activate classification.

## 4. Respond

1. Report source processing and embedding separately from their actual states, including whether local retrieval is ready in the selected scope.
2. Continue the remaining approved scope without another approval.
3. For a useful source outside that scope, ask approval to process its exact path.
4. Finish the approved medical evidence index when applicable; report the files and their folders. Apply the workflow’s Approval and continuation to the next action.
   - Do not create or update an impairment summary or argument from processing approval alone.
   - If writing was already requested, continue that approved task before replying.
5. On failure, state what failed, whether originals changed, and the exact recovery action.
6. For unresolved pages, use `editorlm-resolve-unclear-sources` to prepare the editable completion document with recovered text, marked gaps, and original-page links; ask the user to fill only what is missing.
7. Do not claim a pending or failed domain complete. An unselected embedding scope does not prevent reporting completed source processing.

## 5. Recover a completed source

1. If OCR status is `canonically_complete`, check Summary policy first. For a waived source, follow the returned next action to reconcile managed readiness or report description/version/completion without a summary. Otherwise create the missing combined summary from existing canonical text within its approval and report it. Retry map refresh if needed and follow the workflow's Embedding scope rule.
2. Do not restart OCR, call source extraction, refresh the connection, or ask the user to retry for that condition.

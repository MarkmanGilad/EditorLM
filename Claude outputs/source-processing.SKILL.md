---
name: source-processing
description: Cloud-managed workflow for converting an approved source scope into verified text, summaries, corpus navigation, and embedding-ready records. Use when the user asks to process, extract, OCR, summarize, or prepare source documents.
---

# Source Processing

## 1. Scope

1. Recommend an agreed Project Subject for directed processing.
2. For an unscoped request: propose the smallest useful scope and wait for approval.
3. A direct request for one registered source approves that source only.
4. Without a Project Subject, briefly note that processing will be general, then continue the approved scope with `context: "general"`; this does not prevent completion.
5. After Project Subject is agreed, assess whether disability regulations are relevant. If so, include their processing and embedding in the proposed scope, explain the benefit and token charge, and wait for approval. Apply the same rule if the need emerges later; never silently expand an approved scope.

### Optional disability regulations

- These are optional capabilities, not part of every project. Check capability status before use.
- If disabled or a legacy choice is pending, offer explicit installation/activation through capability management; do not infer activation from retained law files.
- Continue generic processing when the user declines.

1. Proceed only when the user approves including the regulations. If declined, continue the other approved sources; do not block them or repeat the offer without a new reason.
2. Check the corpus map, processing status and embedding status for an existing regulations source. Reuse an unchanged completed copy and its index.
3. Otherwise copy `.editorlm/law/impairment-schedule/DisabilityStatue.html` unchanged to `sources/regulations/DisabilityStatue.html` using normal file tools. Never overwrite a different existing copy; resolve its version first. If the retained source is missing, report it; do not download a replacement without approval.
4. Process the registered copy through the normal HTML route, summaries, corpus mapping, and embedding below. The approval covers this complete flow; do not ask again before embedding.
5. Identify it in summaries as legal reference material, not patient evidence. Record the retained version; do not claim it is current law without a separate currency review.

## 2. Process

- Read ranges per “Focused source reading” in the tool guide; retain `version`.

- For scanned sources, source language is independent of conversation/output language.
- Use the source-only `languages` override on `editorlm_start_source_ocr` when needed, such as `["fra"]` for French.
- If data is missing, offer `editorlm_add_ocr_language` with the catalog locale and a stable idempotency key, then wait for native approval and terminal status.
- Never pass an approval flag, download directly, change Hebrew defaults, or expand processing scope.
- A French output request alone does not require French OCR.
- Older clients without capability tools require an EditorLM update.

1. Use EditorLM MCP tools for managed processing and review records. Never edit canonical text or review records directly.
2. Choose one route per source:
   - Text, Office, HTML, spreadsheet, or selectable-text PDF: [Convertible sources](references/convertible-sources.md)
   - Image or scanned PDF: [Visual sources](references/visual-sources.md)
3. Process one scanned source at a time through OCR and page review; parallel work applies only to reading completed canonical text (see Parallel summarization).

- Follow “Source images and close-ups” in the tool guide; before leaving handwriting unresolved, including additions in printed or selectable-text documents, follow the included Handwriting Transcription skill.

## 3. Complete

1. Produce canonical text and one combined `GENERAL_SUMMARY.md`.
2. Use `editorlm_get_source_processing_status` for the version; submit a short content description, the combined summary path, context and completion through `editorlm_update_source_record` as described in [Registry updates](references/corpus-map.md). Do not edit the registry or generated map.
3. Immediately activate `editorlm-embedding` and embed the exact completed source paths under the installation consent; do this before reporting source processing as finished.
4. If pages remain unresolved: record them, use Resolve Unclear Sources, and do not mark the source complete.

### Combined summary

- Use a short introduction, then searchable Markdown headings by chapter, witness or topic in source order.
- Under each heading, record findings, qualifications and context with `[L120-L245]` or `[L120]` references to this source's read version.
- Beside affected references, identify user-supplied unverified text and unresolved OCR uncertainty.
- Keep detail proportional to relevance; avoid copying the source. There is no fixed word limit.
- Include all contexts known during initial processing together in this one summary; create no separate context summary then.
- Follow [Navigation](references/corpus-map.md#navigation) when revisiting a summary.
- For long sources, read canonical ranges and update this same summary incrementally; create no section files, section summaries or separate document map. For a long source or a scope of several sources, delegate the reading to sub-agents per Parallel summarization below; only the primary agent writes this summary.
- Before reporting completion, check full coverage and testimony or topics crossing reading ranges.
- Follow [Resume a summary](references/corpus-map.md#resume-a-summary) for progress markers, resumption, and mid-summary context changes.
- Only after initial processing is complete, add a separate summary for a newly introduced context with user approval; preserve prior summaries.
- A first Project Subject defined after general processing is also a later context; do not create its summary without approval.
- Under a known medical task, processing approval also approves classification of those exact sources. Load `editorlm-medical-evidence-classification` and update its visible evidence index alongside this summary; it owns the explicit scope and coverage rules. If the skill or lookup is unavailable, direct the user to enable the medical capability in EditorLM for this project and pause classification. Medical organization does not gate source completion or embedding; medical sources alone do not activate it.

### Parallel summarization

- This skill explicitly requests sub-agents (delegation, parallel agent work) for reading and summarizing completed canonical text. Follow [Parallel summarization](references/parallel-summarization.md).
- Split a source above 50 mapped pages (or 2,000 canonical lines without a page map) into consecutive overlapping ranges. Give each range, and each shorter source in a multi-source scope, its own sub-agent; run at most three at a time.
- Sub-agents only read their range and report; they never start OCR, review pages, correct text, update records, embed, or edit summaries or the medical index.
- The primary agent merges the returned sections into the one combined summary, checks coverage and continuity at every boundary, resolves reported flags, then reports completion and embeds.
- Without delegation tools, or for one source within the limit, keep the sequential process above.

## 4. Respond

1. After successful embedding, report that processing and embedding are complete and state whether local retrieval is ready.
2. Continue the remaining approved scope without another approval.
3. For a useful source outside that scope, ask approval to process its exact path.
4. When the relevant scope is ready, recommend reviewing evidence gaps in the conversation language.
5. On failure, state what failed, whether originals changed, and the exact recovery action.
6. For unresolved pages, use `editorlm-resolve-unclear-sources` to prepare the editable completion document with recovered text, marked gaps, and original-page links; ask the user to fill only what is missing.
7. Do not claim completion while processing or embedding is pending or failed.

## 5. Recover a completed source

1. If OCR status is `canonically_complete` but its combined summary or `CORPUS_MAP.md` are absent, use the existing canonical text to create the missing combined summary, report its path and completion through `editorlm_update_source_record`, then embed it immediately.
2. Do not restart OCR, call source extraction, refresh the connection, or ask the user to retry for that condition.

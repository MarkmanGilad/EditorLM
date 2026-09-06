---
name: source-processing
description: Cloud-managed workflow for converting an approved source scope into verified text, summaries, corpus navigation, and embedding-ready records. Use when the user asks to process, extract, OCR, summarize, or prepare source documents.
---

# Source Processing

## 1. Scope

1. Require an agreed Project Subject.
2. For an unscoped request: propose the smallest useful scope and wait for approval.
3. A direct request for one registered source approves that source only.
4. If the user explicitly skips Project Subject: mark summaries partial.
5. After Project Subject is agreed, assess whether disability regulations are relevant. If so, include their processing and embedding in the proposed scope, explain the benefit and token charge, and wait for approval. Apply the same rule if the need emerges later; never silently expand an approved scope.

### Optional disability regulations

These are optional capabilities, not part of every project. Check capability status before use. If disabled or a legacy choice is pending, offer explicit installation/activation through capability management; do not infer activation from retained law files. Continue generic processing when the user declines.

1. Proceed only when the user approves including the regulations. If declined, continue the other approved sources; do not block them or repeat the offer without a new reason.
2. Check the registry and embedding status for an existing regulations source. Reuse an unchanged completed copy and its index.
3. Otherwise copy `.editorlm/law/impairment-schedule/DisabilityStatue.html` unchanged to `sources/regulations/DisabilityStatue.html` using normal file tools. Never overwrite a different existing copy; resolve its version first. If the retained source is missing, report it; do not download a replacement without approval.
4. Process the registered copy through the normal HTML route, summaries, corpus mapping, and embedding below. The approval covers this complete flow; do not ask again before embedding.
5. Identify it in summaries as legal reference material, not patient evidence. Record the retained version; do not claim it is current law without a separate currency review.

## 2. Process

For scanned sources, source language is independent of conversation/output language. Use the source-only `languages` override on `editorlm_start_source_ocr` when needed, such as `["fra"]` for French. If data is missing, offer `editorlm_add_ocr_language` with the catalog locale and a stable idempotency key, then wait for native approval and terminal status. Never pass an approval flag, download directly, change Hebrew defaults, or expand processing scope. A French output request alone does not require French OCR. Older clients without capability tools require an EditorLM update.

1. Use EditorLM MCP tools for managed processing and review records. For handwriting close-ups only, the included Handwriting Transcription skill permits local rendering and cropping with already-installed tools; keep derivatives under `.editorlm/tmp/` and never edit canonical text or review records directly.
2. Choose one route per source:
   - Text, Office, HTML, spreadsheet, or selectable-text PDF: [Convertible sources](references/convertible-sources.md)
   - Image or scanned PDF: [Visual sources](references/visual-sources.md)
3. Process one scanned source at a time.

For handwritten text, follow the complete Handwriting Transcription skill included with these instructions before leaving a passage unresolved. This also applies to handwritten additions in otherwise printed or selectable-text documents.

## 3. Complete

1. Produce canonical text, `GENERAL_SUMMARY.md`, and `task_summaries/PROJECT_SUBJECT.md`.
2. Call `editorlm_update_corpus_map` after summaries; do not create or edit `CORPUS_MAP.md` directly.
3. Immediately activate `editorlm-embedding` and embed the exact completed source paths under the installation consent; do this before reporting source processing as finished.
4. If pages remain unresolved: record them, use Resolve Unclear Sources, and do not mark the source complete.

### General summary

1. Neutral and reusable across tasks; never task-directed.
2. Cover subject, structure, main claims, key evidence, important terms, limitations, and likely relevance.
3. Link material facts and qualifications to their original locations.
4. Scale length to the source; never pad a thin source or compress a long record.

## 4. Respond

1. After successful embedding, report that processing and embedding are complete and state whether local retrieval is ready.
2. Continue the remaining approved scope without another approval.
3. For a useful source outside that scope, ask approval to process its exact path.
4. When the relevant scope is ready, recommend reviewing evidence gaps in the conversation language.
5. On failure, state what failed, whether originals changed, and the exact recovery action.
6. For unresolved pages, use `editorlm-resolve-unclear-sources` to prepare the editable completion document with recovered text, marked gaps, and original-page links; ask the user to fill only what is missing.
7. Do not claim completion while processing or embedding is pending or failed.

## 5. Recover a completed source

1. If OCR status is `canonically_complete` but its summaries or `CORPUS_MAP.md` are absent, use the existing canonical text to create the missing summaries, call `editorlm_update_corpus_map`, then embed it immediately.
2. Do not restart OCR, call source extraction, refresh the connection, or ask the user to retry for that condition.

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

## 2. Process

1. Use EditorLM MCP tools only.
2. Choose one route per source:
   - Text, Office, HTML, spreadsheet, or selectable-text PDF: [Convertible sources](references/convertible-sources.md)
   - Image or scanned PDF: [Visual sources](references/visual-sources.md)
3. Process one scanned source at a time.

## 3. Complete

1. Produce canonical text, `GENERAL_SUMMARY.md`, and `task_summaries/PROJECT_SUBJECT.md`.
2. Call `editorlm_update_corpus_map` after summaries; do not create or edit `CORPUS_MAP.md` directly.
3. Immediately activate `editorlm-embedding` and embed the exact completed source paths under the installation consent; do this before reporting source processing as finished.
4. If pages remain unresolved: record them, use Resolve Unclear Sources, and do not mark the source complete.

## 4. Respond

1. After successful embedding, report that processing and embedding are complete and state whether local retrieval is ready.
2. If a relevant registered source remains unprocessed, end with `Next: process <exact source path>.`
3. Otherwise end with `Next: Review Evidence Gaps.`
4. On tool failure: state the failure, state whether originals changed, and give the exact recovery action.

## 5. Recover a completed source

1. If OCR status is `canonically_complete` but its summaries or `CORPUS_MAP.md` are absent, use the existing canonical text to create the missing summaries, call `editorlm_update_corpus_map`, then embed it immediately.
2. Do not restart OCR, call source extraction, refresh the connection, or ask the user to retry for that condition.

---
name: source-processing
description: Cloud-managed workflow for converting an approved source scope into verified text, summaries, corpus navigation, and embedding-ready records. Use when the user asks to process, extract, OCR, summarize, or prepare source documents.
---

# Source Processing

Turn an approved source into readable text, a neutral source summary, and a Project-Subject summary, then update corpus records.

Require an agreed Project Subject first. If it is absent, use Project Subject; continue without it only when the user explicitly asks to skip Project Subject, and label the summaries partial.

For an unscoped request, use the Project Subject, source registry, and corpus map to propose the smallest useful scope and wait for approval. A direct request to process one registered source approves only that source.

- Use only EditorLM MCP tools; do not check or use system PDF/OCR commands or managed scripts directly.
- Process one scanned source at a time.
- For every scanned source, start with `editorlm_start_source_ocr` in its default OCR mode. It routes only pages with empty/noisy output or more than 20% low-confidence content tokens to visual review. Use Agent Vision only for a named page or range when relevant OCR text cannot be used without material guessing. Do not use ad-hoc commands or environment changes.

Choose exactly one complete route; do not combine routes or return here for later steps:

- Use [Convertible sources](references/convertible-sources.md) for text, Markdown, code, Office files, HTML, spreadsheets, or a PDF with selectable text.
- Use [Visual sources](references/visual-sources.md) for an image, a scanned PDF, or a PDF with material scanned pages.

The selected route performs source text, both summaries, and corpus records. If a page cannot be converted, record it precisely as unresolved, but continue the approved source through all remaining pages and summaries. After that work, use Resolve Unclear Sources to list every unresolved page together. The source remains incomplete and cannot be embedded or used for a later source-grounded stage until unresolved material is resolved or the user explicitly skips it.

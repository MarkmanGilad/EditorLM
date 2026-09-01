---
name: source-processing
description: Process an approved source scope into local summaries, navigation, and embedding-ready records.
---

# Source Processing

Turn an approved source into readable text, a neutral source summary, and a Project-Subject summary, then update corpus records.

Require an agreed Project Subject first. If it is absent, use Project Subject; continue without it only when the user explicitly asks to skip Project Subject, and label the summaries partial.

For an unscoped request, use the Project Subject, source registry, and corpus map to propose the smallest useful scope and wait for approval. A direct request to process one registered source approves only that source.

- Use only EditorLM PDF/OCR tools; do not check or use system PDF/OCR commands.
- Process one scanned source at a time.
- For Hebrew or handwriting-heavy scans, run `ocr-source.py`. If it fails, use agent vision; do not use ad-hoc commands or environment changes.

Choose exactly one complete route; do not combine routes or return here for later steps:

- Use [Convertible sources](references/convertible-sources.md) for text, Markdown, code, Office files, HTML, spreadsheets, or a PDF with selectable text.
- Use [Visual sources](references/visual-sources.md) for an image, a scanned PDF, or a PDF with material scanned pages.

The selected route performs source text, both summaries, and corpus records. If any page cannot be converted, leave its precise unresolved record for Resolve Unclear Sources. A partial result does not complete Source Processing or permit a later stage; continue only when the user explicitly asks to skip Source Processing.

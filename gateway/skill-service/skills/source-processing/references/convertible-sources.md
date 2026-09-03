# Convertible Sources

Use this route for text, Markdown, code, Office files, HTML, spreadsheets, and PDFs with selectable text.

## 1. Convert to text

Read text directly. Otherwise use the matching approved tool in the protected project tool guide loaded with `get_project_tool_guide`. Save text and its location map under `.editorlm/processed/<source-id>/`, preserving page, sheet, slide, paragraph, row, or line structure. Never change the original.

## 2. Describe embedded images

After conversion, inspect every meaningful image, figure, chart, or scanned text block in the source visually. At its original location in processed text, add a concise `[Visual description: …]` that states only what is visible and retains the original page or location provenance. Do not replace extracted text or guess unreadable image text.

## 3. Create the summaries

Create both summaries from that text:

- `.editorlm/knowledge/documents/<source-id>/GENERAL_SUMMARY.md` is neutral and links material facts, structure, and qualifications to original locations.
- `.editorlm/knowledge/documents/<source-id>/task_summaries/PROJECT_SUBJECT.md` explains what supports, qualifies, contradicts, or leaves gaps in the current Project Subject, with original locations.

For an exceptionally long source, split canonical text at coherent headings or physical boundaries into 5,000–10,000-token files under `.editorlm/processed/<source-id>/sections/`, create `DOCUMENT_MAP.md`, summarize each section in both forms, then synthesize the document summaries.

## 4. Update the corpus

Load `editorlm-corpus`, then update `CORPUS_MAP.md`. Add the per-source marker only after conversion and both summaries are complete. Add the corpus marker only when the approved scope is complete. If no unresolved content remains, immediately activate `editorlm-embedding` and embed the exact completed source paths before replying; do not offer embedding as a choice. Use Resolve Unclear Sources only when unresolved content prevents that continuation.

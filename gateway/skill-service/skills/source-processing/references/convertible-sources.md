# Convertible Sources

Use this route for text, Markdown, code, Office files, HTML, spreadsheets, and PDFs with selectable text.

## 1. Convert to text

- Direct text needs no copy. Convert other formats with the matching managed tool.
- Retain the returned `version` and exact sheet, slide, block or page locations; do not load the full location map.
- Correct direct text with `editorlm_correct_source_text`, supplying complete text and its read version. It preserves the original; revised lines have no exact original mapping.
- If `supersededCorrection` is returned, review the retained correction against the changed original before reusing it.

## 2. Describe embedded images

- For PPTX, follow [PPTX sources](pptx-sources.md) before summarizing or reporting completion.
- For `.ipynb`, follow [Notebook sources](notebook-sources.md); stored images use the shared visual queue.
- Inspect meaningful images, figures and scanned blocks visually; describe only visible content in the summary with its original location.
- For missing PDF page text, use page review and publication. Never edit canonical text or map files manually.

## 3. Create the combined summary

- Check Summary policy in Corpus Map first. For a waived law/regulation, report description and current readiness without a summary. Otherwise follow the Combined summary rules in Source Processing; write `.editorlm/knowledge/documents/<source-id>/GENERAL_SUMMARY.md`. Ordinary HTML and legal commentary still require summaries.

## 4. Update the corpus

Load `editorlm-corpus`, then report description and completion with the source version and policy-appropriate fields through `editorlm_update_source_record`. Do not edit the map or completion markers. If no unresolved content remains, immediately activate `editorlm-embedding` and embed the exact completed source paths before replying; do not offer embedding as a choice. Use Resolve Unclear Sources only when unresolved content prevents that continuation.

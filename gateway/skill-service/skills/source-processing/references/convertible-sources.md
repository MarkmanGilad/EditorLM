# Convertible Sources

`editorlm_extract_source` uses the shared local processing queue. A `queued` response means the request is saved and waiting; `started` means it was dispatched, not that canonical text was published. Poll `editorlm_get_source_processing_status` at measured intervals while the source is queued or processing, then follow the returned state and next action. A failed run needs its reported recovery action, not continued polling or automatic resubmission. Do not resubmit the same request while it is queued or processing. Notebook output limits are retained with the request.

Use this route for text, Markdown, code, Office files, HTML, spreadsheets, and PDFs with selectable text.

## 1. Convert to text

- Selectable PDF extraction retains physical pages, repeated image/Form occurrences and catalog attachment declarations. It does not interpret graphics or process attachments. Read the unified review queue and inspect its mandatory pages and approved optional proposals with the page viewer; an empty extraction on a page does not prove that page is blank. Follow the PDF appearance contract in [Visual sources](visual-sources.md) through the unified page queue and visual submission route. Material scanned pages also require its transcription route. Keep attachment gaps independent of page review and retain original PDF page locations.

- For XLSX, follow [XLSX sources](xlsx-sources.md) for inventory, occurrence mapping, Calc limitations and completion. Binary XLS retains its existing route.

- CSV uses strict UTF-8 or BOM-marked UTF-16/32, preserves textual numbers and quoted record line breaks, and rejects malformed/oversized input. For an ambiguous legacy encoding, request an approved UTF-8 copy; do not guess a code page or modify the original. A prior csv:1 coverage report requires current extraction and explicit coverage review.

- Direct text needs no copy. Reuse current automatic extraction and its inventory. When extraction is missing or needs correction, start with the matching managed converter when available; its absence is not a reason to stop if another available local tool can inspect the approved source.
- RTF retains body text, notes, annotations, headers/footers and stored field results with logical destination and byte-range locations; these are not rendered pages. Fields are not evaluated. Inspect the registered `rtfInventory` for uninterpreted destinations; font-specific encodings, embedded objects and layout remain coverage gaps. The current contract is rtf:4. Detected pictures, including nested shape/fallback occurrences, enter the shared visual queue by original byte location; use the linked-image coverage route below with retained evidence. Picture inventory does not verify fallback fidelity. Use current extraction and explicit review before reporting completion.
- For DOCX, follow [DOCX sources](docx-sources.md) for inventory, selected-view rendering, occurrence mapping and completion.
- Retain the returned `version` and exact sheet, slide, block or page locations; do not load the full location map.
- Correct direct text with `editorlm_correct_source_text`, supplying complete text and its read version. It preserves the original; revised lines have no exact original mapping.
- If `supersededCorrection` is returned, review the retained correction against the changed original before reusing it.

## 2. Describe embedded images

- For Markdown and HTML images, follow [Linked images in Markdown and HTML](visual-sources.md#linked-images-in-markdown-and-html): read the shared queue, inspect each occurrence and publish located results with retained visual evidence through coverage submission. Text remains usable while image review is pending.
- For PPTX, follow [PPTX sources](pptx-sources.md) before summarizing or reporting completion.
- For `.ipynb`, follow [Notebook sources](notebook-sources.md); stored images use the shared visual queue.
- Inspect meaningful images, figures and scanned blocks visually. Publish their checked content into canonical text through visual review or `editorlm_submit_source_coverage` before summarizing it; a summary alone does not close an extraction gap.
- For missing PDF page text, use page review and publication. Never edit canonical text or map files manually.

## 3. Create the combined summary

- Check the source status coverage report first. Technical extraction success and an empty asset list do not prove coverage of unscanned domains. Preserve unknown, failed, unsupported and truncated content as gaps.
- Use an already available local document, spreadsheet, image or file tool to inspect each gap within the approved scope. No extra approval is needed merely because it is not an EditorLM tool. External transmission, acquisition, installation and scope expansion retain their separate approval boundaries.
- Submit checked results with `editorlm_submit_source_coverage`: current version/map hash, unique submission ID, approved scope/context, tool/version (`unknown` when unavailable), all existing domain IDs, verification basis and limitations. Present reviewed content needs result text or checked canonical line ranges. Use `document` when no precise original location is known. Optional derivatives stay under `.editorlm/tmp/` and are submitted with their hash. Never edit canonical files or the registry.
- `not_material` requires a reason based on inspected content. Unknown content or an unavailable tool is not such a reason. Report partial scope truthfully; do not claim whole-source completion from a preview. If no suitable tool remains, preserve progress and offer one concrete next action.
- HTML presentation and resource coverage rows are compact summaries; their `inventoryLocation` identifies details in the registered location map. Inspect only those referenced inventory fields with an available local tool, not the entire map. Resource summaries deduplicate identical references; objects retain per-occurrence decisions. Re-extract obsolete HTML coverage with `editorlm_extract_source` before resubmitting it.
- For HTML, static DOM text and labeled attributes do not verify page appearance or object content. Review every registered `objects` occurrence independently of `presentation` and `external-content`; retain all item IDs in coverage submissions. Template/noscript text is labeled inactive/alternative. Scripts and CSS are not executed, and resources are not loaded. Rendered page inspection can support an explicit object decision but does not automatically resolve its gap.
- For spreadsheet interpretation and presentation coverage, follow [XLSX sources](xlsx-sources.md); its interpretation checks also apply to binary XLS.

- Check Summary policy in Corpus Map first. For a waived law/regulation, report description and current readiness without a summary. Otherwise follow the Combined summary rules in Source Processing; write `.editorlm/knowledge/documents/<source-id>/GENERAL_SUMMARY.md`. Ordinary HTML and legal commentary still require summaries.

## 4. Update the corpus

Load `editorlm-corpus`, then report description and completion with the source version and policy-appropriate fields through `editorlm_update_source_record`. Do not edit the map or completion markers. Follow the workflow's Embedding scope rule, independently of source completion. Use Resolve Unclear Sources for remaining gaps without blocking valid canonical text. Keep the source incomplete until its actual obligations are resolved.

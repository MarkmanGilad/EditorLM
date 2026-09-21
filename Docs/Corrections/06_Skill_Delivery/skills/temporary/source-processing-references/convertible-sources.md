# Convertible Sources

EditorLM automatically queues initial conversion. Use `editorlm_extract_source` only when a registered supported source has no current conversion result or reports a recoverable conversion failure. It uses the shared local processing queue: `queued` means the request is saved and waiting; `started` means it was dispatched, not that canonical text was published. Poll `editorlm_get_source_processing_status` at measured intervals while the source is queued or processing, then follow the returned state and next action. A failed run needs its reported recovery action, not continued polling or duplicate resubmission. Do not resubmit the same request while it is queued or processing. Notebook output limits are retained with the request.

Use this route for text, Markdown, code, Office files, HTML, spreadsheets, and PDFs with selectable text.

## 1. Automatic conversion and recovery

- Selectable PDF extraction retains physical pages, repeated image/Form occurrences and catalog attachment declarations. It does not interpret graphics or process attachments. Load `source.visual` before its visual route, including material scanned pages. Keep attachment gaps independent of page review and retain original PDF page locations.

- For XLSX, load `source.xlsx` for inventory, occurrence mapping, Calc limitations and completion. Binary XLS retains its existing route.

- For an ambiguous legacy CSV encoding, request an approved UTF-8 copy; do not guess a code page or modify the original.

- Direct text needs no copy. Reuse current automatic extraction and its inventory. When a registered supported source has no current extraction or reports a recoverable failure, start the matching managed converter; its absence is not a reason to stop if another available local tool can inspect the approved source.
- RTF locations are logical destinations and byte ranges, not rendered pages. Use the recorded coverage gaps and load `source.visual` before reviewing detected pictures.
- For DOCX, load `source.docx` for inventory, selected-view rendering, occurrence mapping and completion.
- Retain the returned `version` and exact sheet, slide, block or page locations; do not load the full location map.
- Correct direct text with `editorlm_correct_source_text`, supplying complete text and its read version. It preserves the original; revised lines have no exact original mapping.
- If `supersededCorrection` is returned, review the retained correction against the changed original before reusing it.

## 2. Describe embedded images

- For Markdown and HTML images, load `source.visual`: read the shared queue, inspect each occurrence and publish located results with retained visual evidence through coverage submission. Text remains usable while image review is pending.
- For PPTX, load `source.pptx` before summarizing or reporting completion.
- For `.ipynb`, load `source.notebook`; stored images use the shared visual queue.
- Inspect meaningful images, figures and scanned blocks visually. Publish their checked content into canonical text through visual review or `editorlm_submit_source_coverage` before summarizing it; a summary alone does not close an extraction gap.
- For missing PDF page text, use page review and publication. Never edit canonical text or map files manually.

## 3. Complete text coverage

- Check the source status coverage report first. Technical extraction success and an empty asset list do not prove coverage of unscanned domains. Preserve unknown, failed, unsupported and truncated content as gaps.
- Use an already available local document, spreadsheet, image or file tool to inspect each gap within the approved scope. No extra approval is needed merely because it is not an EditorLM tool. External transmission, acquisition, installation and scope expansion retain their separate approval boundaries.
- Submit checked results with `editorlm_submit_source_coverage`: current version/map hash, unique submission ID, approved scope/context, tool/version (`unknown` when unavailable), all existing domain IDs, verification basis and limitations. Present reviewed content needs result text or checked canonical line ranges. Use `document` when no precise original location is known. Optional derivatives stay under `.editorlm/tmp/` and are submitted with their hash. Never edit canonical files or the registry.
- `not_material` requires a reason based on inspected content. Unknown content or an unavailable tool is not such a reason. Report partial scope truthfully; do not claim whole-source completion from a preview. If no suitable tool remains, preserve progress and offer one concrete next action.
- HTML presentation and resource coverage rows are compact summaries; their `inventoryLocation` identifies details in the registered location map. Inspect only those referenced inventory fields with an available local tool, not the entire map. When current status identifies obsolete HTML coverage, recover it with `editorlm_extract_source` before resubmitting it.
- For HTML, static DOM text and labeled attributes do not verify page appearance or object content. Review every registered `objects` occurrence independently of `presentation` and `external-content`; retain all item IDs in coverage submissions. Template/noscript text is labeled inactive/alternative. Scripts and CSS are not executed, and resources are not loaded. Rendered page inspection can support an explicit object decision but does not automatically resolve its gap.
- For spreadsheet interpretation and presentation coverage, load `source.xlsx`; its interpretation checks also apply to binary XLS.

## 4. Continue

When the approved text scope and its coverage are current, continue to Source Summary. It applies summary policy, creates a required combined summary, records source state, and continues to Embedding. If a material item cannot be completed from the original evidence, load `source.resolve-unclear`; valid located text remains separately usable, but the source stays incomplete.

# EditorLM Project Tool Guide

## Optional capabilities and OCR languages

On package-capable clients, `editorlm_manage_capabilities` provides status, catalog, install, enable, disable, update, repair and interrupted-operation resume. Mutations require native user confirmation; retain the operation ID and query status rather than repeating installation. Never pass URLs, commands, skill bodies or an approval boolean.

`editorlm_add_ocr_language` uses the same installer for a catalog locale such as `fr`. It does not change project defaults or authorize processing. After completion, resume only the already-approved source with its source-specific language override. If any selected agent installation is still pending, EditorLM refuses unrelated package changes, including OCR languages; explain that the pending agent must first be retried or explicitly deselected. Older clients without these tools require an EditorLM update. Medical tools and skills require explicit project activation; retained law files alone do not enable them.

Use these product tools; do not edit their scripts or make direct gateway calls. EditorLM registers and reconnects its MCP tools automatically; never ask the user to run a command or edit configuration to repair tool access.

## MCP tools

| Tool | Use | Approval |
| --- | --- | --- |
| `editorlm_project_status` | Check source and embedding readiness. | None |
| `editorlm_quote_embedding` | Prepare embedding for ready sources. | Installation consent |
| `editorlm_embed_sources` | Embed the quoted sources. | Installation consent |
| `editorlm_embedding_status` | Check embedding status and stale sources. | None |
| `semantic_search_sources` | Search embedded project sources by exact source paths. Verify material claims against original evidence. | Installation consent; source processing requires scope approval |
<!-- capability:medical.il-disability:start -->
| `search_impairment_schedule` | Search the managed impairment schedule and verify candidate law section IDs. | Enabled medical capability and current entitlement required |
<!-- capability:medical.il-disability:end -->
| `editorlm_open_project_file` | Open an existing project file; Markdown opens in preview. Open every created or updated file under `work/`. | None |
| `editorlm_get_source_processing_status` | Read actionable per-source processing state without loading source text. | None |
| `editorlm_extract_source` | Extract one supported source beneath `sources/`. | Source Processing scope |
| `editorlm_start_source_ocr` | Start OCR or prepare selected pages for Agent Vision. | Source Processing scope |
| `editorlm_get_source_review_queue` | Read only pages that currently require review. | Source Processing scope |
| `editorlm_get_source_unresolved_pages` | Read only completed pages recorded as unresolved, with their page number and note. | Resolve Unclear Sources scope |
| `editorlm_open_source_page` | Open one exact original PDF page for review or verification. | None |
| `editorlm_get_rendered_source_page` | Return one rendered OCR page directly to the conversation for visual verification. It does not open a user-visible PDF. | None |
| `editorlm_submit_source_page_review` | Submit one reviewed page without publishing canonical text. | Source Processing scope |
| `editorlm_complete_source_review` | Validate review completeness and publish canonical text. | Source Processing scope |
| `editorlm_build_evidence_pdf` | Build an evidence PDF from a validated selection. | Approved page list |
| `editorlm_finalize_document` | Produce HTML or PDF from a Markdown work product. | Finalize request |
| `editorlm_finalize_word` | Produce a DOCX with managed template and Hebrew support. | Finalize request |
| `get_project_workflow` | Load the protected project workflow. Required at the start of every session. | Installation consent |
| `get_project_tool_guide` | Load this protected tool guide. Required at the start of every session. | Installation consent |
| `get_skill` | Load complete instructions for the selected managed skill. | Installation consent |


## Conversion

Directly readable Markdown, plain text, source code, and supported text configuration are reconciled automatically. For a supported conversion, use `editorlm_extract_source`. For scanned or image sources, start `editorlm_start_source_ocr` in its default OCR mode; it queues only empty/noisy pages or pages with more than 20% low-confidence content tokens. Work only from `editorlm_get_source_review_queue`; submit each page with `editorlm_submit_source_page_review` and call `editorlm_complete_source_review` only after the queue is resolved. During later summarization or verification, use Agent Vision for a named unreviewed page only when relevant OCR cannot be used without material guessing. Never guess unreadable text or run managed scripts directly.

<!-- editorlm-evidence-pdf-tool: v2 -->
## Evidence PDF

Follow the active `editorlm-evidence-packet` skill and use `editorlm_build_evidence_pdf` with its approved selection.

<!-- editorlm-hebrew-docx-tool: v1 -->
## Hebrew DOCX

Follow the active `editorlm-finalize` skill. Use `editorlm_finalize_word`; do not create DOCX output with ad hoc `python-docx` code.

## Word DOCX

For Markdown or HTML under `work/`, use `editorlm_finalize_word`. Hebrew/RTL output selects the managed DOTX template; when several DOTX templates are eligible, present their filenames for the user to choose.

## HTML and PDF

Follow the active `editorlm-finalize` skill and use `editorlm_finalize_document`. It accepts only Markdown inputs and HTML/PDF outputs under `work/`.

## PDF links

Link an original PDF page as `vscode://editorlm.editorlm/open-pdf?path=<URL-encoded project-relative PDF path>&page=<1-based page>`.

# EditorLM Project Tool Guide

## Optional capabilities and OCR languages

On package-capable clients, `editorlm_manage_capabilities` provides status, catalog, install, enable, disable, update, repair and interrupted-operation resume. Mutations require native user confirmation; retain the operation ID and query status rather than repeating installation. Never pass URLs, commands, skill bodies or an approval boolean.

`editorlm_add_ocr_language` uses the same installer for a catalog locale such as `fr`. It does not change project defaults or authorize processing. After completion, resume only the already-approved source with its source-specific language override. If any selected agent installation is still pending, EditorLM refuses unrelated package changes, including OCR languages; explain that the pending agent must first be retried or explicitly deselected. Older clients without these tools require an EditorLM update. Medical tools and skills require explicit project activation; retained law files alone do not enable them.

Use these product tools; do not edit their scripts or make direct gateway calls. EditorLM registers and reconnects its MCP tools automatically; never ask the user to run a command or edit configuration to repair tool access.

## MCP tools

- Source completion requires current canonical text, applicable locations, description and the registered summary policy. Required sources need a combined summary; valid law/regulation waivers do not. Follow Corpus Map's Summary policy contract.
- `editorlm_update_source_record` accepts `summaryRequirement`, `description` and `complete: true` together. Omit policy `sourceSha256` and `decidedAt`; the tool stamps the verified version hash and current time. Agent law classification requires current canonical ranges; a user decision requires the exact request quote. The quote is an agent report, not independent proof of consent. Managed identity is internal; never submit the `editorlm` origin.
- A waived source has no active summary/context paths. Revoke the waiver before creating a summary. Check scoped status to reconcile a managed source after conversion; unscoped status only reports registered readiness. Use project/embedding status and available tools for retrieval, not the map's waiver line.

| Tool | Use | Approval |
| --- | --- | --- |
| `editorlm_project_status` | Source and embedding readiness. | None |
| `editorlm_quote_embedding` | Prepare ready-source embedding. | Installation consent |
| `editorlm_embed_sources` | Embed quoted sources. | Installation consent |
| `editorlm_embedding_status` | Embedding readiness. | None |
| `semantic_search_sources` | Navigate embedded sources; verify material claims against originals. | Installation consent; processing still requires scope approval |
<!-- capability:medical.il-disability:start -->
| `search_impairment_schedule` | Navigate and verify impairment-schedule candidates. | Enabled medical capability and current entitlement |
<!-- capability:medical.il-disability:end -->
| `editorlm_open_project_file` | Open an existing project file; open every changed `work/` file. | None |
| `editorlm_get_source_processing_status` | Current registered processing state and version. | None |
| `editorlm_get_source_record` | One registered source record when status is insufficient. | None |
| `editorlm_read_source_text` | Approved canonical text with locations and version. | Approved source scope; as writing evidence: complete sources only |
| `editorlm_correct_source_text` | Publish a complete direct-text correction without changing the original. | Approved correction |
| `editorlm_update_source_record` | Report versioned navigation and completion. | Approved source scope |
| `editorlm_update_corpus_map` | Retry a failed map refresh. | None |
| `editorlm_extract_source` | Managed conversion, including optional notebook output limits. | Source Processing scope |
| `editorlm_start_source_ocr` | Managed OCR or selected-page visual review. | Source Processing scope |
| `editorlm_get_source_review_queue` | Pending page reviews. | Source Processing scope |
| `editorlm_get_source_unresolved_pages` | Completed unresolved-page records. | Resolve Unclear Sources scope |
| `editorlm_open_source_page` | Open an original PDF page. | None |
| `editorlm_get_rendered_source_page` | View a registered page, slide or asset; page and asset_id are alternatives. | Existing requested source scope; no processing changes |
| `editorlm_get_source_visual_review` | Bounded slide/cell asset queue with current versions. | Source Processing scope |
| `editorlm_submit_source_visual_review` | Record one occurrence or up to 50 items atomically; publish qualified visual readings. | Source Processing scope |
| `editorlm_get_source_contact_sheet` | Page-navigation sheet; not transcription evidence. | Existing requested source scope; no processing changes |
| `editorlm_submit_source_page_review` | Submit a reviewed page. | Source Processing scope |
| `editorlm_complete_source_review` | Publish reviewed canonical text. | Source Processing scope |
| `editorlm_build_evidence_pdf` | Build the approved evidence packet. | Approved page list |
| `editorlm_check_references` | Technical reference check; not claim verification. | Requested technical check |
| `editorlm_finalize_document` | Produce HTML or PDF delivery. | Finalize request |
| `editorlm_finalize_word` | Produce managed DOCX delivery. | Finalize request |
| `get_project_workflow` | Protected project workflow. | Installation consent |
| `get_project_tool_guide` | Protected tool guide. | Installation consent |
| `get_skill` | Complete selected managed skill. | Installation consent |


## Conversion

Follow the active `editorlm-source-processing` skill. Use EditorLM managed tools only; never guess unreadable text or run managed scripts directly.

- Status `path_collision` lists conflicting physical spellings: ask the user to rename one file, then refresh registration and status. Do not select one spelling silently. Project status exposes these items in `pathCollisions`.

## Delivery

- Follow the active `editorlm-finalize` skill and its approval boundary for DOCX, HTML or PDF delivery.
<!-- editorlm-hebrew-docx-tool: v1 -->
- Use its managed Word route for DOCX.
<!-- editorlm-evidence-pdf-tool: v3 -->
- For evidence PDFs, follow the active `editorlm-evidence-packet` skill and its approved selection contract.

## Focused source reading

- For writing, review and research, source content comes only from `editorlm_read_source_text` and `editorlm_get_rendered_source_page`. A file under `sources/` opened with host file tools is not evidence; an incomplete registered source requires Source Processing first.
- Read only approved canonical source content. Retain the returned `version` and exact locations; never invent a location, load the full location map or write a replacement lookup script.
- A version mismatch requires rereading the affected scope. Check returned direct-text provenance and any superseded correction before reuse.
- Submit complete user page transcriptions with `text_origin: "user_supplied_unverified"`; use `original_verified` only after checking the original. Publish through `editorlm_complete_source_review`, then update affected summaries.

## Original PDF links

Link an original PDF page as `vscode://editorlm.editorlm/open-pdf?path=<URL-encoded project-relative PDF path>&page=<1-based page>`.

## Source images and close-ups

- Use `editorlm_get_rendered_source_page` for every source-page view or close-up; never write rendering scripts.
- Handwriting follows the complete Handwriting Transcription skill and has no per-value call budget.
- For other text, select numbers or words by importance to the summary or conclusion, not OCR confidence. Before citing a conclusion-changing scanned value, check its line even on a reviewed page. Allow one close-up call per value; skip immaterial, independently corroborated or already-resolved values. Reuse resolved readings. Corroboration does not visually verify unreadable text.
- Retain the returned `sourceSha256` for follow-up views. A review image may represent an older source version; viewing does not update registration or permit review submission against that stale version.
- Image creation is not visual verification. A contact sheet is navigation only and cannot be submitted as completed OCR review.

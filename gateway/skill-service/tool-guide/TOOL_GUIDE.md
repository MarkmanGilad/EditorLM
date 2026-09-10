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
| `editorlm_project_status` | Check source and embedding readiness. | None |
| `editorlm_quote_embedding` | Prepare embedding for ready sources. | Installation consent |
| `editorlm_embed_sources` | Embed the quoted sources. | Installation consent |
| `editorlm_embedding_status` | Check embedding status and stale sources. | None |
| `semantic_search_sources` | Search embedded project sources by exact source paths. Verify material claims against original evidence. | Installation consent; source processing requires scope approval |
<!-- capability:medical.il-disability:start -->
| `search_impairment_schedule` | Search the managed impairment schedule and verify candidate law section IDs. | Enabled medical capability and current entitlement required |
<!-- capability:medical.il-disability:end -->
| `editorlm_open_project_file` | Open an existing project file; Markdown opens in preview. Open every created or updated file under `work/`. | None |
| `editorlm_get_source_processing_status` | Poll registered state without reading originals; see Corpus Map Navigation for version checks before reading. | None |
| `editorlm_get_source_record` | Read one full registered source record when status is insufficient. | None |
| `editorlm_read_source_text` | Read numbered canonical lines or exact locations; optional literal `query` stays within that range. Returns locations, links, `version`, `truncated` and `continuation`. | Approved source scope |
| `editorlm_correct_source_text` | Publish complete corrected direct text with the read `version` and `text_origin`; preserves the original and invalidates summaries. | Approved correction |
| `editorlm_update_source_record` | Save allowed navigation fields with the read source version; validate completion and refresh the map. | Approved source scope |
| `editorlm_update_corpus_map` | Retry a failed map refresh; not required on routine reads. | None |
| `editorlm_extract_source` | Extract one supported source beneath `sources/`. | Source Processing scope |
| `editorlm_start_source_ocr` | Start OCR or prepare selected pages for Agent Vision. | Source Processing scope |
| `editorlm_get_source_review_queue` | Read only pages that currently require review. | Source Processing scope |
| `editorlm_get_source_unresolved_pages` | Read only completed pages recorded as unresolved, with their page number and note. | Resolve Unclear Sources scope |
| `editorlm_open_source_page` | Open one exact original PDF page for review or verification. | None |
| `editorlm_get_rendered_source_page` | View a registered PDF/image page or up to six overlapping close-ups, from the current source or its stored OCR version. | Existing requested source scope; no OCR or state changes |
| `editorlm_get_source_contact_sheet` | Numbered JPEG navigation sheet for 1–10 current-source pages/frames; not transcription evidence. | Existing requested source scope; no state changes |
| `editorlm_submit_source_page_review` | Submit one reviewed page without publishing canonical text. | Source Processing scope |
| `editorlm_complete_source_review` | Validate review completeness and publish canonical text. | Source Processing scope |
| `editorlm_build_evidence_pdf` | Build an evidence PDF from a validated selection. | Approved page list |
| `editorlm_check_references` | Check Markdown citations, versions, local links, explicit anchors and mapped page bounds; no claim verification or external access. | Requested technical check |
| `editorlm_finalize_document` | Render prepared `work/<id>.delivery.md` as HTML or PDF. | Finalize request |
| `editorlm_finalize_word` | Produce a DOCX with managed template and Hebrew support. | Finalize request |
| `get_project_workflow` | Load the protected project workflow. Required at the start of every session. | Installation consent |
| `get_project_tool_guide` | Load this protected tool guide. Required at the start of every session. | Installation consent |
| `get_skill` | Load complete instructions for the selected managed skill. | Installation consent |


## Conversion

Directly readable Markdown, plain text, source code, and supported text configuration are reconciled automatically. For a supported conversion, use `editorlm_extract_source`. For scanned or image sources, start `editorlm_start_source_ocr` in its default OCR mode; it queues only empty/noisy pages or pages with more than 20% low-confidence content tokens. Work only from `editorlm_get_source_review_queue`; submit each page with `editorlm_submit_source_page_review` and call `editorlm_complete_source_review` only after the queue is resolved. For visual-reading selection and limits, follow “Source images and close-ups” below. Never guess unreadable text or run managed scripts directly.

- Status `path_collision` lists conflicting physical spellings: ask the user to rename one file, then refresh registration and status. Do not select one spelling silently. Project status exposes these items in `pathCollisions`.

## Delivery

- Follow the active `editorlm-finalize` skill for DOCX, HTML or PDF delivery from prepared `work/<id>.delivery.md`; convert citations and remove internal version metadata first.
<!-- editorlm-hebrew-docx-tool: v1 -->
- Use `editorlm_finalize_word` for DOCX; do not create DOCX output with ad hoc `python-docx` code. Hebrew/RTL output selects the managed DOTX template; when several DOTX templates are eligible, present their filenames for the user to choose.
- Use `editorlm_finalize_document` for HTML/PDF outputs under `work/`; it accepts prepared `.delivery.md` inputs, rejects active technical citations and does not resolve sources.
<!-- editorlm-evidence-pdf-tool: v3 -->
- For evidence PDFs, follow the active `editorlm-evidence-packet` skill and use `editorlm_build_evidence_pdf` with its approved selection.
- For new sectioned packets use schema 4 with `sections`, explicit `documents`, and `index: {title}` under the evidence-packet selection contract. The builder renders short section contents and document tables; no separate cover files or finalization call. Schema 3 remains supported for existing/flat selections.
- Technical checks reopen the written PDF and verify page order, internal links and section bookmarks. The response reports visual review as not performed; inspect generated pages with a compatible renderer or open the PDF for user review.
- Rendering/navigation errors report the detected LibreOffice version when available. Correct selection errors without changing approved evidence; report unexplained errors instead of repeating unchanged input.

## Focused source reading

- Call `editorlm_read_source_text` with `source` and `line_start`/`line_end`, or exact `location`/`location_end`. Retain the returned numbered canonical lines, locations, links and `version`; never guess locations, load the full location map or write a lookup script.
- `line_end` beyond the source is clipped; `rangeClipped` reports it. A terminal newline adds no extra line to `totalLines`.
- `textOrigin` identifies direct-text provenance; mapped sources report provenance per location. Check `supersededCorrection` before reusing an old correction.
- Example: `{ "source": "sources/report.pdf", "location": "page[2]", "location_end": "page[4]", "query": "finding" }`.
- Optional `query` searches only within the selected range. Search is literal and case-sensitive; `context_lines` is 0–10. No fuzzy matching.
- Defaults: 100 lines and 12,000 characters for serialized line records; maxima: 300 and 40,000. Version/continuation metadata is additional.
- If `truncated`, resend `source` with the returned `continuation` fields unchanged. A version mismatch requires rereading the affected scope.
- Unmapped separators have no location. Direct text without a map supports canonical lines only; non-PDF links open the original without jumping to a cell, slide or block.
- Submit complete user page transcriptions with `text_origin: "user_supplied_unverified"`; use `original_verified` only after checking the original. Publish through `editorlm_complete_source_review`, then update affected summaries.

## Original PDF page links

Link an original PDF page as `vscode://editorlm.editorlm/open-pdf?path=<URL-encoded project-relative PDF path>&page=<1-based page>`.

## Source images and close-ups

- Use `editorlm_get_rendered_source_page` for every source-page view or close-up; never write rendering scripts.
- Handwriting uses the complete Handwriting Transcription skill: overlapping crops covering the page, up to six per call, without a per-value budget.
- For other text, focus mainly on numbers and select words or numbers by importance to the summary or conclusion, not OCR confidence. Inspect the full page first; before citing a conclusion-changing scanned value, check its line even on a reviewed page. Allow one close-up call per value, batching up to six crops; skip immaterial, independently corroborated or already-resolved values. No word-by-word crops or just-in-case page scans; further Agent Vision only if the crop is inconclusive. Reuse resolved readings for corrections/publication; corroboration does not visually verify unreadable text.

- Call `editorlm_get_rendered_source_page` with registered `source` and physical `page` (1-based; image frames follow OCR order). Choose `mode: "review"` for the stored OCR snapshot, `"current"` for the current source. Default `"auto"` prefers an available OCR snapshot; a missing referenced snapshot fails rather than substituting a newer source.
- Retain returned `sourceSha256` as optional `source_sha256` on follow-up requests. Check `origin`, `currentSourceSha256`, `registeredSourceSha256` and the three `*Matches*` comparisons (`match`, `mismatch`, `unknown`). A current source may be newer than registration; a review image may represent an older version. Viewing never updates registration or permits stale review submission.
- Use either `crop: {left, top, right, bottom}` or `crops: [...]` (1–6, returned in order). Coordinates are fractions 0–1 of the full rotated page with origin at top left; boxes need positive area and cannot extend outside the page. `rotation` is absolute clockwise 0/90/180/270 after built-in PDF/EXIF orientation. Omission preserves snapshot orientation, or uses 0 for current sources.
- `long_edge_px` sizes the returned region: default 1,600, range 256–3,200. PDF close-ups render the region directly; images and OCR snapshots cannot supply detail beyond native pixels. Each image has an adjacent text block with `imageId`, source/version/page, requested and effective crop, pixel box, dimensions, `scale` and `scaleUnit` (`pdf_canvas_unit` or `base_image_pixel`).
- `reduced` and `reductionReasons` describe meaningful tool-side resizing; up to two extra pixels from outward PDF crop rounding are preserved without resizing or a reduction flag. Use these diagnostics under the handwriting or other-text rule above. `detailLimited` indicates insufficient native image detail. A viewer may shrink the image further without the tool knowing. Image creation is not visual verification.
- Up to 4,000,000 encoded image bytes each and 7,000,000 together; the complete MCP response including base64 is capped at 10,000,000 bytes. If bounded resizing cannot fit, request fewer crops or a narrower region. Invalid crop/page/version, unavailable snapshot, changed input, unsafe path, runtime or cache-limit errors do not change processing state; resolve the stated cause before retrying.
- `editorlm_get_source_contact_sheet` takes `source`, inclusive `page_start`/`page_end` (at most 10) and optional `source_sha256`. It returns a current-source JPEG navigation sheet, at most 2,400px, with physical page labels and cell boxes. The visible ASCII label `Source <sha12> | pages a-b` identifies the source fingerprint and page range; metadata retains the full path and SHA-256. Open individual pages or crops for reading; never submit a sheet as completed OCR review.
- Derived images stay in the disposable `.editorlm/tmp/render/` cache, capped at 256,000,000 bytes with least-recently-used eviction at launch/allocation. Active reads are protected. Source files, OCR snapshots/manifests, corrections, queues and corpus records are not changed. No rendering script, OCR run or installation is needed merely to view a source.

## Summary reporting

Load `editorlm-corpus` and follow “Update one source” and “Additional approved context” in its included Corpus Map reference.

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
| `editorlm_quote_embedding` | mode estimate counts total input locally without account, index or saved quote; mode quote (default) saves a changed-input quote with snapshot, allowance and expiry. Both may refresh source readiness, never create coverage approval. Incomplete corpus requires explicit ready-source scope. | Estimate is local; embedding remains under installation consent |
| `editorlm_embed_sources` | Embed quoted sources. | Installation consent |
| `editorlm_embedding_status` | Embedding readiness. | None |
| `semantic_search_sources` | Navigate eligible indexed sources; returns results, searchedSourcePaths and excludedSources. Verify material claims against originals. | Installation consent; processing still requires scope approval |
<!-- capability:medical.il-disability:start -->
| `search_impairment_schedule` | Navigate and verify impairment-schedule candidates. | Enabled medical capability and current entitlement |
<!-- capability:medical.il-disability:end -->
| `editorlm_open_project_file` | Open an existing project file; open every changed `work/` file. | None |
| `editorlm_get_source_processing_status` | Computes current readiness; may read source/artifact bytes. detail summary (default) or record (requires source, returns sources[0].record and summaryPaths). Reads do not save; refresh true saves readiness changes and reports refreshChanges/refreshError. Never creates coverage approval. | Read-only by default; refresh must be explicit |
| `editorlm_read_source_text` | Approved canonical text with locations and version. | Approved source scope; current valid passages under the workflow passage policy |
| `editorlm_correct_source_text` | Publish a complete direct-text correction without changing the original. | Approved correction |
| `editorlm_update_source_record` | Report versioned navigation and completion. | Approved source scope |
| `editorlm_update_corpus_map` | Retry a failed map refresh. | None |
| `editorlm_extract_source` | Managed conversion, including optional notebook output limits. | Source Processing scope |
| `editorlm_start_source_ocr` | Managed OCR or selected-page visual review. | Source Processing scope |
| `editorlm_get_source_review_queue` | item_type page (default), visual or all; status pending (default), unresolved or all filters work only. view history shows resolved decisions. Follow nextCursor; limit 1-50. | Source Processing or Resolve Unclear Sources scope |
| `editorlm_open_source_page` | Open an original PDF page. | None |
| `editorlm_get_rendered_source_page` | View a registered page, slide or asset (view_kind: page, default), or a page-navigation sheet (view_kind: sheet, page_start/page_end). Sheets are not transcription evidence. | Existing requested source scope; no processing changes |
| `editorlm_submit_source_page_review` | item_type page (default): one OCR/vision item; visual: one occurrence or 1-50 same-version items atomically. Visual publication updates canonical text; OCR still needs complete_source_review. | Approved processing/review scope |
| `editorlm_complete_source_review` | Publish reviewed canonical text. | Source Processing scope |
| `editorlm_build_evidence_pdf` | Build the approved evidence packet. | Approved page list |
| `editorlm_check_references` | Technical reference check; not claim verification. | Requested technical check |
| `editorlm_finalize_document` | Produce HTML or PDF delivery. | Finalize request |
| `editorlm_finalize_word` | Produce managed DOCX delivery. | Finalize request |
| `get_project_workflow` | Protected project workflow. | Installation consent |
| `get_project_tool_guide` | Protected tool guide. | Installation consent |
| `get_skill` | Complete selected managed skill. | Installation consent |


## Conversion

XLSX visual items use original sheet/anchor locations. For a viewed image marked `embeddedImageReviewEligible`, submit embedded-image mapping with asset ID/hash and visual plus occurrence/context basis. Each occurrence needs its own decision. Charts and transformed images require inspected Calc derivative mapping (path/id/hash, pages and identification basis). Calc views frozen stored results and exposed hidden sheets; display clipping and stale stored results remain limitations. Unsupported objects, failed rendering or uncertain mapping remain unresolved. XML-derived text does not replace visual evidence or close other coverage gaps. Legacy XLSX completion without current inventory requires re-extraction; coverage submission cannot replace it. Calc and the XLSX inventory select the same OOXML Fallback branches. Missing or ambiguous fallback blocks rendering. After a rendering-policy change, inspect a fresh derivative before renewing affected reviews.

Follow the active `editorlm-source-processing` skill. Use EditorLM managed tools only; never guess unreadable text or run managed scripts directly.

- Status `path_collision` lists conflicting physical spellings: ask the user to rename one file, then refresh registration and status. Do not select one spelling silently. Project status exposes these items in `pathCollisions`.

## Delivery

- Follow the active `editorlm-finalize` skill and its approval boundary for DOCX, HTML or PDF delivery.
<!-- editorlm-hebrew-docx-tool: v1 -->
- Use its managed Word route for DOCX.
<!-- editorlm-evidence-pdf-tool: v3 -->
- For evidence PDFs, follow the active `editorlm-evidence-packet` skill and its approved selection contract.

## Focused source reading

- During approved Source Processing, if a managed converter or renderer leaves a coverage gap, use a suitable already available local tool and publish its checked result through `editorlm_submit_source_coverage`. The Source Processing fallback contract governs scope, provenance and separate external-action approval. This does not make unregistered host-tool output ready evidence for writing.

- For writing, review and research, source content comes only from `editorlm_read_source_text` and `editorlm_get_rendered_source_page`. A file under `sources/` opened with host file tools is not evidence; an incomplete source may contain usable processed passages under Valid portions of sources. Local search of registered processed text within approved scope may locate them; reread matches through managed tools with current version and location checks before relying on them.
- Read only approved canonical source content. Retain the returned `version` and exact locations; never invent a location, load the full location map or write a replacement lookup script.
- A version mismatch requires rereading the affected scope. Check returned direct-text provenance and any superseded correction before reuse.
- Submit complete user page transcriptions with `text_origin: "user_supplied_unverified"`; use `original_verified` only after checking the original. Publish through `editorlm_complete_source_review`, then update affected summaries.

## Original PDF links

PDF coverage uses `pdf:3`; renew older `pdf:1`/`pdf:2` reports. Preserve `pdf-uninterpreted-content` independently of page appearance when the inventory records annotations, unsupported resources or incomplete trees. Inspect it and publish material content before resolving it; coverage submission cannot omit it. A current PDF inventory is required for coverage publication.

Current PDF extraction/OCR completion supplies a physical-page inventory. The unified queue returns one row per page with independent transcription and appearance obligations. Use page submission for OCR transcription; for appearance use visual submission with `element_id`, current version/map hash and `mapping: {kind: "original_pdf", page, source_sha256, review_scope: "whole_physical_page", basis}`. Reviewed appearance requires visual text and origin; unresolved appearance uses a note without mapping. Inspect the complete original page; crop-only inspection and OCR confirmation do not prove appearance coverage. Same-source completed appearance decisions survive OCR publication. Inventory counts do not process attachments or missing page text. Prior `pdf:1` coverage requires renewal; old PDFs without inventory acquire it through current extraction/OCR completion.

Link an original PDF page as `vscode://editorlm.editorlm/open-pdf?path=<URL-encoded project-relative PDF path>&page=<1-based page>`.

## Source images and close-ups

- Use `editorlm_get_rendered_source_page` for supported source-page views and close-ups. An uncovered format or component during approved Source Processing follows the fallback contract above.
- Handwriting follows the complete Handwriting Transcription skill and has no per-value call budget.
- For other text, select numbers or words by importance to the summary or conclusion, not OCR confidence. Before citing a conclusion-changing scanned value, check its line even on a reviewed page. Allow one close-up call per value; skip immaterial, independently corroborated or already-resolved values. Reuse resolved readings. Corroboration does not visually verify unreadable text.
- Retain the returned `sourceSha256` for follow-up views. A review image may represent an older source version; viewing does not update registration or permit review submission against that stale version.
- Image creation is not visual verification. A contact sheet is navigation only and cannot be submitted as completed OCR review.

## Semantic search eligibility

`semantic_search_sources` returns `status`, `results`, `searchedSourcePaths` and `excludedSources` (sourcePath/reason). It excludes unregistered, missing, unready or outdated indexed sources before limiting results and rechecks after the query; it never expands scope or deletes vectors during a query. `no_eligible_candidates` returns no results and skips query embedding when known before the query. Readiness checks may refresh source records; storage/corruption errors are failures, not ordinary exclusions. Follow Valid portions of sources: inspect relevant exclusions, qualify only affected claims, and use current mapped local passages when appropriate. An exclusion does not authorize processing, fresh embedding or use of stale vectors. Estimate, quote and embedding completion gates remain unchanged.

For an existing DOCX, `editorlm_finalize_word` with `render_only: true` returns a read-only `validation` report before review rendering. An optional project-relative DOCX/DOTX `template` enables structural comparison. Omit `output`; unchecked references, directionality, template or visual checks must not be described as passed.

DOCX creation also validates before publication and returns `validation`. It adapts the private converter output to existing template styles/list definitions and explicit bidi metadata; unsupported template requirements fail without publication. Both Word and fallback conversion honor the selected template. This adaptation does not run on an existing DOCX in `render_only` mode.

Available format-appropriate generators may create deliverables under `work/`; managed creation remains available. `.delivery.md` is required for the managed Markdown creation route only. Existing artifacts go directly to format-specific validation and available visual review without a Markdown round-trip. Template/RTL, citation conversion, source protection and external-action approvals apply equally to every generator.

`editorlm_finalize_document` defaults to `mode: "create"` with a prepared delivery Markdown and required `output`. For an existing `work/*.html` or `work/*.pdf`, use `mode: "validate"`, matching `format`, and no `output`. Validation preserves the input hash, checks local structure and internal link targets, and distinguishes unchecked template/visual/external-reference checks. PDF review images are produced only with an available local renderer; inspect them before claiming visual verification. HTML validation does not execute scripts or fetch external resources, and currently reports that isolated HTML rendering is unavailable.

DOCX/HTML/PDF validation checks supported cross-document local references too: target-file existence and, for targets under `work/`, HTML anchors, DOCX bookmarks and explicit PDF `#page=N` bounds. Word's separate anchor is checked alongside its relationship target. Files outside the project, symlinks/junctions, network/application URLs, query-dependent navigation and unsupported fragments remain unchecked. Source fragments require canonical source-location verification; a target/location check is neither evidence verification nor a viewer-click test.

For DOCX viewing, use `editorlm_get_rendered_source_page` with a Writer derivative page number and `mode: "auto"` or `"current"`; `view_kind: "sheet"` provides navigation. Existing LibreOffice is required; do not install it automatically. Read the returned derivative ID/hash and `writer-page` label. These are temporary rendered pages, not original PDF page locations or verified component mappings. Keep citations tied to the original DOCX logical location. DOCX `review` snapshots are not supported. Use the shared visual queue for DOCX occurrences. Writer-based reviewed/not-material submissions require mapping: derivative_path/id/sha256 from the viewing response, page_start/page_end actually inspected, and basis explaining identification of this exact occurrence. Optional crop is a normalized rectangle on one page. The tool retains a durable derivative snapshot; it does not prove the agent’s semantic judgment. Keep ambiguous mappings unresolved.

DOCX direct-image review: when the visual queue returns `embeddedImageReviewEligible: true`, inspect the original image with `asset_id` and its logical occurrence context. If these suffice, submit `mapping: {kind: "embedded_image", asset_id, asset_sha256, basis, context_basis}`. Explain what was seen and why the image plus source context resolve this exact occurrence; identical image bytes never merge distinct occurrences. This route retains the original image hash and logical location, without inventing a derivative page. If layout is material or context ambiguous, use the Writer mapping above or leave unresolved. Floating, cropped, transformed, grouped, effect-bearing and unsupported components cannot use this route. A missing eligibility flag also requires Writer or approved re-extraction. Changing the retained image invalidates the saved review. Neither route automatically closes all source-coverage domains.

Writer link policy: passive Word hyperlinks keep their displayed text, but their external destinations are removed only from the private rendering copy. The original stays unchanged, and the derivative records the copy hash and removed relationship identities. External images/templates and disguised active link references remain blocked. Simple and balanced complex Word fields render only their stored results, including supported nested fields. Instructions and field controls are removed from the private copy; no recalculation or external loading is performed. Thus a saved PAGE result may differ from the temporary Writer page number. The derivative records each frozen field and a stored-content-only limitation: review its meaning and currency independently before closing coverage. Missing results, malformed field boundaries and unevaluated revision field instructions stay blocked with a diagnostic; never enable updates or network loading to bypass it.

DOCX headers/footers have separate logical occurrences for each section and default/first/even variant, including inherited variants. Inspect `docxInventory.sections` for eligibility and display conditions. An eligible variant need not occur on a physical page: a one-page section with a distinct first-page header may never display its default header. Inactive variants are explicitly excluded. Do not equate section index with page number or infer a printed occurrence without inspecting the derivative. Old inventories/bindings below version 3 require approved re-extraction; no automatic reprocessing is performed.

Writer current-view policy: the private copy retains inserted/moved-to content, excludes deleted/moved-from content, comments and previous property revisions, then freezes surviving field results. Original source bytes and original component addresses remain preserved in provenance. This is not acceptance of changes in the source file. Inspect the result before resolving revision/comment gaps. Structural revision cases such as deleted paragraph/row markers, cell revisions or custom-XML revision ranges remain blocked with `writer_revision_structure_unverified`; do not claim those views were verified.

Writer review freshness: saved Writer mappings require the current renderer installation fingerprint and font-content hashes to match their derivative manifest. Queue/status checks only read local state; they do not launch Office, render, or rewrite reviews. A changed or unavailable environment returns affected occurrences to pending in the queue and blocks completion. Inspect a fresh derivative and resubmit; previous decisions remain context only. Legacy manifests without this environment identity also require renewed review. Direct embedded-image decisions depend on their original image/context, not on Writer availability.

DOCX component inventory: current extraction preserves readable descendants of unknown Word blocks while recording an explicit gap, including empty unknown components. Property subtrees remain explicit appearance/semantic review gaps. Inventory/binding v5 and docx:7 coverage reject prior approvals; approved re-extraction and review are required, with no automatic conversion during setup.

SmartArt/chart stored-label extraction selects only the supported AlternateContent fallback. Missing fallbacks remain gaps; neither available labels nor a successful Writer conversion prove the diagram appeared or its relationships were understood.

Writer uses the same supported AlternateContent fallback as extraction. In the private copy it removes inactive choices before rendering, records the selection with the original address, and refuses missing/ambiguous fallback with writer_alternate_fallback_unavailable. This deliberately verifies the selected fallback view, not every alternate SmartArt layout. Old Writer mappings require renewed viewing/submission under the current derivative policy; original source bytes remain unchanged.

# 6. MCP and Local Tools

## Contents

- [Purpose and process boundary](#purpose-and-process-boundary)
- [Connection flow](#connection-flow)
- [MCP tool catalog](#mcp-tool-catalog)
- [Retired and merged tool names](#retired-and-merged-tool-names)
- [Managed Python tools](#managed-python-tools)
- [Source conversion details](#source-conversion-details)
- [Automatic processing queue and ownership](#automatic-processing-queue-and-ownership)
- [OCR and visual review details](#ocr-and-visual-review-details)
- [Evidence packets and finalization](#evidence-packets-and-finalization)
- [Safety and recovery](#safety-and-recovery)
- [Files and implementation](#files-and-implementation)
- [Adding or changing a tool](#adding-or-changing-a-tool)

## Purpose and process boundary

MCP is the controlled interface between the agent host (Codex or Claude Code) and EditorLM. It exposes local document operations and narrow managed-service reads without giving the agent credentials, arbitrary process execution or unrestricted access to application state. The agent calls named tools; it never runs project scripts directly.

Three processes are involved. The stdio MCP server (`src/mcp/server.ts`) runs under the EditorLM-retained private Node runtime and holds no secrets beyond the bridge descriptor it reads. The VS Code extension owns the bridge server, the registry, the embedding index and the managed-service clients. Managed Python tools (`.editorlm/tools/*.py`) run only as child processes of `ManagedToolService` (`src/tools/managedToolService.ts`) under the private Python 3.12.10 runtime (`EDITORLM_MANAGED_RUNTIME`, checked by `runtime_guard.py`). Extraction and OCR are started automatically by the extension's Source Processing queue as well as on agent request; both paths use the same queue and the same Python tools.

## Connection flow

The generic tool-result envelope is host-specific: Codex receives one compact JSON text block, without a duplicate `structuredContent` body. Claude Code keeps the full structured body and a matching compact text fallback. JSON formatting whitespace is removed, not whitespace inside source strings. Source-text and line-metadata results are hard-limited to 9,500 tokens, measured on the doubly serialized MCP text form with `o200k_base` and a UTF-8 fallback.

```text
Agent host (Codex: user-level config; Claude Code: project .mcp.json)
  -> stdio JSON-RPC 2025-06-18 (`src/mcp/server.ts`, serverInfo "editorlm", version = client version)
      -> method/tool/argument validation; workspace_root must match the registered project
      -> local capability state `.editorlm/state/capabilities.json` must list the calling host
      -> `LocalExtensionBridgeClient` (`src/mcp/bridgeClient.ts`) selects a live descriptor for the project
          -> authenticated named pipe / Unix socket (secret, projectRoot, method, params, host)
              -> extension bridge (`src/integrations/editorLmBridge.ts`) validates secret, workspace, trust, host
                  -> TypeScript service, managed Python tool, or pinned HTTPS gateway client
```

Launch: `server.js --bridge-registry <dir>` with optional `--project-root <absolute>` and `--agent-host codex|claude-code` (default `codex`). Without `--project-root` the server walks up from its working directory to the first folder containing `.editorlm/PROJECT_MAP.md`.

Descriptors: each VS Code window writes `bridge-<id>.json` (schema 2) into the registry directory with a random secret, PID, workspace root, pipe name, creation time and a seven-day `expiresAt`, mode `0600` where POSIX modes apply. The client reads all descriptors, keeps those for the same workspace that have not expired, tries the newest first and never repeats a call in another window after a lost reply, because the operation may already have had effects.

Host gating: `tools/list` returns the 29 core tools and adds `search_impairment_schedule` only when the bridge reports `medical.il-disability` enabled (30 tools with medical); when no live bridge answers, only core tools are listed. `tools/call` fails with `workspace_mismatch` when `workspace_root` names another project, and with `capability_provider_not_enabled`, `capability_project_not_configured` or `capability_state_repair_required` according to the local capability state. The `editorlm/setup-check` method is used by `src/integrations/mcpSetupCheck.ts` to confirm that the host, provider package and registration agree. Existing Codex registration is rewritten with the new tool's approval on the next extension activation.

Results: every tool returns its JSON result as a text block and as `structuredContent`; errors are normalized by `src/shared/publicError.ts` into `{error, message}` with `isError: true`. `editorlm_get_rendered_source_page` returns MCP image blocks assembled by `renderedMcpResult` (`src/tools/renderedSourcePage.ts`); a response larger than 10,000,000 bytes fails with `render_payload_limit` ("request fewer crops"). The managed-guidance tools also place the body in `structuredContent.body` for Claude Code ([Chapter 4](04_Managed_Skills_and_Agent_Hosts.md#agent-host-integration)).

Timeouts and output bounds (`ManagedToolService.run`): 15 minutes for `ocr-source.py`, 240 seconds for `finalize-word.py`, 120 seconds for every other script; stderr is kept to its last 64 KiB and reduced to a focused diagnostic; `render-source-page.py` reports structured `{code, message}` diagnostics on stderr.

## MCP tool catalog

Every tool accepts an optional `workspace_root`. "Version" means the source version binding `{sourceId, versionId (v1, v2…), canonicalRevision, sourceSha256, canonicalTextSha256}` (`sourceVersionBindingProperties` in `server.ts`); it is copied from status, text reads or the review queue, never reconstructed.

### Capability and project state

| Tool | Purpose | Key parameters / modes | Returns |
| --- | --- | --- | --- |
| `editorlm_manage_capabilities` | Inspect or change optional capability packages through the native installer. | `action`: `status`, `catalog`, `install`, `enable`, `disable`, `update`, `repair`, `resume`; `ids[]` (1–100); `operation_id` (64 hex); `idempotency_key` (8–128 chars). | Capability status, catalog or operation record; mutations always require native user confirmation. |
| `editorlm_add_ocr_language` | Request a signed OCR language package for a catalog locale. | `language` (for example `fr`), `idempotency_key`. | Operation record; changes no project default and processes nothing. |
| `editorlm_project_status` | Whole-project readiness. | none | Account allowance snapshot, corpus mapping, `processedSources` (complete under summary policy), `embeddableSources` (current usable canonical text with valid locations, even with pending reviews or summaries), `pathCollisions` with physical spellings, index state. |

### Embedding and retrieval

| Tool | Purpose | Key parameters / modes | Returns |
| --- | --- | --- | --- |
| `editorlm_quote_embedding` | Local token estimate or saved embedding quote. | `mode`: `estimate` (local tokenizer, no account, index or saved quote) or `quote` (default: changed input against the index, saved with account snapshot, allowance, expiry); `sources[]` (required in an incomplete corpus); `source_scopes{path → {kind: whole_source} \| {kind: source_locations, versionId, locations[≤10000]}}` with one entry per explicit source. | `mode`, `tokenBasis`, `totalInputTokens` / `changedInputTokens` (legacy `inputTokens`), quote id and expiry. Neither mode calls the provider or saves readiness. |
| `editorlm_embed_sources` | Execute exactly one current quote. | `quote_id` (UUID). | Publication result; `embedding_in_progress` when maintenance or another execution owns a selected source. |
| `editorlm_embedding_status` | Index readiness and stale sources against current canonical evidence. | `sources[]`. | Per-source index state, model, cached account snapshot; may read source text, never writes readiness. |
| `semantic_search_sources` | Search eligible indexed chunks. | `query` (≤4000), `scope[]`, `limit` 1–20 (default 8). | `status` (`ok`, `no_eligible_candidates`, …), `results[]` with `reviewState`, `reviewSuggestions`, `sourceRevision`, current path and exact locations; `searchedSourcePaths`; `partialSources[]` (`approved_locations_only`, `missing_current_chunks`); `excludedSources[]` (path + reason). Ineligible or stale candidates are filtered before and after ranking; `no_eligible_candidates` skips the query embedding. |

### Optional medical lookup

| Tool | Purpose | Key parameters / modes | Returns |
| --- | --- | --- | --- |
| `search_impairment_schedule` (medical capability only) | Search the protected Israeli impairment schedule or fetch one provision. | `query` (≤500, diagnosis/function/symptom/finding terms only — never a patient identifier, narrative or document), `chapter`, `provision_id`, `limit` 1–20, `view`: `structured` (default) / `source` / `both` (source views require `provision_id`; the bridge extracts only that provision from the retained local law HTML via `extractLawProvision`). | `view`, `dataset_version`, `source_version`, `source_sha256`, `currency_warning`, `structured_interpretation`, and for source views `source_text` + `source_locator`. |

### Source state and records

| Tool | Purpose | Key parameters / modes | Returns |
| --- | --- | --- | --- |
| `editorlm_get_source_processing_status` | Per-source readiness computed from current local evidence. | `source` (optional); `detail`: `summary` (default) / `record` (one source; adds computed `record`, `approvals`, `maintenanceScopes`, `summaryPaths`); `refresh`: `false` (read-only, default) / `true` (saves readiness changes under lock, returns `refreshChanges` / `refreshError`). | `sources[]` each with `state` (see below), `format`, `sourceState` (identity, version, four domains), `canonicalText{usable, verification, version, reviewState}`, `coverage{complete, report, requiredDomains}`, `locationMapSha256`, `summaryRequirement`, `supersededCorrection`, `agentMaintenance{canonicalTextUsable, tasks[{domain, approvalId, nextAction: read_approved_scope \| propose_scope_mapping, contextIds?}]}`, `identityInquiry`, `nextAction` / `nextActionArgs`, `errorCode`; `excludedCount`. |
| `editorlm_read_source_text` | Read or literally search a bounded range of one canonical source. | `source`; range by `line_start`/`line_end` or `location`/`location_end` (`page[2]`, `slide[1]`, `Sheet1!A1`); `query` (≤500, literal, case-sensitive) + `context_lines` 0–10; `max_chars` 1000–40000; `max_lines` 1–1000; continuation `cursor_line`/`start_column`; optional full `version`. | One compact numbered `text` string (`[12]`, `[12:45]` on a continued line; `?` marks qualified text), `matches[]`, `version`, compact `reviewState`, `rangeClipped`, `supersededCorrection` and continuation. Exact locations are intentionally separate. |
| `editorlm_get_source_line_metadata` | Resolve cited canonical lines to exact original locations. | `source`, required full `version`, `line_ranges[]` (1–20 line numbers or `{start,end}` ranges; current coverage ≤500, changed-version coverage ≤100); `detail`: `full` (default) / `links`. Overlaps and duplicates merge. | `full` gives one record per mapping entry with requested ranges, source location, source range, identity-bound `link` and review/provenance. `links` gives only requested ranges, source location and link per record. A version for the same source but no longer current returns `versionStatus: changed`, the current version and `currentLineTexts` in either detail mode to compare before citation; its link identifies the current version. |
| `editorlm_correct_source_text` | Publish complete corrected text for a direct-text source as a derived canonical file. | `source`, `text` (≤2,000,000), `text_origin`: `original_verified` / `user_supplied_unverified`, full `version` (required). | New version; original preserved; summaries invalidated. Not for OCR sources. |
| `editorlm_update_source_record` | Report navigation, completion, policy, approvals, contexts, identity decisions and acquisition. | `source`; `version` (required except for `identityResolution`); `fields`: `description` (≤2000), `generalSummaryPath`, `context`, `complete`, `summaryComplete`, `summaryRequirement{status required\|waived, decidedBy agent\|user, reason law_default\|user_decision, explanation, userRequestQuote, classification{version, lineRanges[1–20] "[L1-L2]"}}`, `contextSummary{id, path, context, complete}`, `approval{id, domains[extraction\|completion\|summary\|embedding], scope whole_source\|source_locations{versionId, locations}, contexts[], replacesApprovalIds[], maintainOnUpdate, requestQuote}`, `identityResolution{inquiryRevision, selectedSourceId\|null, requestQuote}`, `acquisition{sourceUrl, repositoryUrl, commitSha (40 hex), repositoryPath, acquiredSourceSha256}`. | Updated record and new version; corpus map refreshed (a refresh error does not undo the save). The tool stamps `sourceSha256` / `decidedAt` on policies and identity/time on approvals; the `editorlm` (managed) origin is never agent-settable. |
| `editorlm_update_corpus_map` | Regenerate `.editorlm/knowledge/corpus/CORPUS_MAP.md` from the registry. | none | Map path; used to retry a failed automatic refresh; never reads originals. |
| `editorlm_check_references` | Technical check of Markdown citations. | `documents[1–50]`. | Findings with status `valid` / `broken` / `not_evidence` / `stale` / `unverifiable` / `not_checked` for `[sources/path#L…]` citations, `editorlm-source-ref` comments, `editorlm-source-versions` metadata, summary `[L…]` ranges, working anchors and identity-bound `open-pdf` links (page bounds from location maps). Never opens pages or URLs, never verifies claim support. |

Per-source `state` values produced by `getSourceProcessingStatus`: `queued`, `processing`, `automatic_processing_pending` (direct text awaiting registration publication), `extractable`, `extractable_or_ocr_required`, `registered` (text present, not yet evaluated), `awaiting_review`, `awaiting_visual_review`, `canonically_complete`, `complete`, `partial` (obsolete extractor, missing XLSX/HTML inventory or coverage gaps), `stale` (bytes changed since the last publication), `failed` (with diagnostic), `processing_recovery_needed`, `identity_unresolved`, `path_collision`, `unsupported`, `incorrectly_placed`.

### Extraction, OCR and review queue

| Tool | Purpose | Key parameters / modes | Returns |
| --- | --- | --- | --- |
| `editorlm_extract_source` | Queue managed conversion of one supported source. | `source`; `notebook_output_limits{max_output_lines ≤1,000,000, max_output_bytes ≤64,000,000, max_total_output_bytes ≤128,000,000}` (re-extracts an unchanged notebook with new limits). | `{status: queued \| started, source, requestId}`; poll status, do not resubmit. |
| `editorlm_start_source_ocr` | Queue OCR or agent-vision preparation for one PDF or image. | `source`; `mode`: `ocr` (default) / `agent_vision` / `agent_vision_pages` (+ `pages` "1,3-5"); `languages[]` (1–12 installed ISO-639-3 codes, source-only override). | `queued` / `started`; identical pending requests coalesce. |
| `editorlm_get_source_review_queue` | Read version-bound review work for one source. | `source`; `item_type`: `page` (default, transcription items) / `visual` (images, vector proposals, Office/notebook occurrences, Markdown/HTML/RTF pictures) / `all` (context proposals first, then both) / `proposal` (non-PDF findings for `context_id`, default `general`); `status`: `pending` (default) / `unresolved` / `all` (work views only); `view`: `work` / `history` (resolved decisions; status ignored); `cursor` (≤180) and `limit` 1–50 (default 20). | Items with identity, page or `elementId`, mode, obligations (`transcription`, `appearance{required, status, suggestion}`), `ocrReviewReasons`, `reviewMethod`, `embeddedImageReviewEligible`, `evidenceUnavailable`, `optionalSuggestions.offeredPageCount`; queue `version` including `reviewRevision`; `location_map_sha256`; `nextCursor`. Cursors expire when reviews or filters change. |
| `editorlm_submit_source_coverage` | Publish explicit version-bound coverage domains and alternative-tool results. | `source`, `submission_id`, `version`, `location_map_sha256`, `scope{kind whole\|partial, context, description}`, `tool{name, version}`, `domains[1–1000]{id, domain, status reviewed\|not_material\|pending\|unresolved, presence present\|absent\|unknown, scanned, capabilities[detect\|extract\|render\|verify], note, basis, canonicalRanges}`, `results[≤100]{id, domain_id, source_location (or `document`), location_basis, text, verification, limitations}`, `derivative{path, sha256}` (retained image/page evidence under `.editorlm/tmp/`). | New canonical revision; results enter canonical text with agent-reported provenance; all existing domain ids must be retained; an identical retry is accepted only while its revision is current. |
| `editorlm_submit_source_page_review` | Record one page decision, one or up to 50 visual decisions, or an optional-finding proposal. | `item_type`: `page` (default) / `visual` / `proposal`; `version` (+ `reviewRevision` for pages); `location_map_sha256`. Page: `item_id`, `status` `confirmed` / `corrected` / `unresolved`, `reviewed_text`, `text_origin`, `note`. Visual: `element_id` or `items[≤50]{element_id, status reviewed\|not_material\|unresolved\|deferred, note, reviewed_text (≤16000 in batch), text_origin visual_transcription\|visual_description, mapping}`; `mapping` is Writer/Calc `{derivative_path, derivative_id, derivative_sha256, page_start, page_end, basis, crop?}`, `{kind: embedded_image, asset_id, asset_sha256, basis, context_basis}` or `{kind: original_pdf, page, source_sha256, review_scope: whole_physical_page, basis}`. Proposal: `status suggested` (+ `context_id`, `location`, `finding`) or `declined` (+ `item_id`, `request_quote`). | Recorded decision. Visual publication updates canonical text immediately and invalidates affected summaries; page decisions wait for `complete_source_review`; proposals change nothing but their own record. |
| `editorlm_complete_source_review` | Validate the transcription queue and publish reviewed corrections. | `source`. | Record, `version`, `summaryPaths`, `refreshChanges`; missing mandatory decisions reject completion without deleting valid text; same-source appearance decisions and coverage results are retained; pending appearance or attachment items stay open. |

### Visual review and coverage

| Tool | Purpose | Key parameters / modes | Returns |
| --- | --- | --- | --- |
| `editorlm_get_rendered_source_page` | Return a page or asset image (with up to six close-ups) or a numbered navigation sheet. | `source`; `view_kind`: `page` (default) / `sheet` (`page_start`/`page_end`, ≤10 pages; cannot be mixed with page/asset/crop fields); `page` or `asset_id` (`asset-<64hex>`) or `review_element_id` (`docx-\|xlsx-<64hex>`); `mode`: `auto` (prefers an OCR snapshot) / `current` / `review` (stored snapshot or retained Office evidence); `source_sha256`, `location_map_sha256`; `long_edge_px` 256–3200; `rotation` 0/90/180/270; `crop` or `crops[≤6]` (fractions 0–1). | Image blocks plus metadata: origin (`writer_derivative`, `calc_derivative`, OCR snapshot, original), `unitKind` (`writer-page`, `calc-page`, `slide`, …), derivative id/hash, `sourceSha256`, `reduced` / `detailLimited`, `visualFidelity` (`limited` for Impress, `embedded_image_only` for assets), `navigationOnly` for sheets. Viewing never changes processing or review state. |

### Evidence use and reading

Reading tools are `editorlm_read_source_text`, `editorlm_get_source_line_metadata`, `editorlm_get_rendered_source_page`, `semantic_search_sources` and `editorlm_check_references` (above). Read source content with the first tool and resolve every citation with the second; source content for writing, review and research comes only from the text or rendered-page routes. A file under `sources/` opened with host file tools is not evidence (`WORKFLOW.md` project rules).

### Delivery and references

| Tool | Purpose | Key parameters / modes | Returns |
| --- | --- | --- | --- |
| `editorlm_build_evidence_pdf` | Build an evidence packet from a validated selection file. | `selection_path` (JSON under `.editorlm/tmp/`, schema 4 for sectioned packets, schema 3 still accepted). | PDF under `work/` and manifest under `.editorlm/knowledge/evidence/`; `visualReview: not_performed`. |
| `editorlm_finalize_document` | Create HTML/PDF from `work/<id>.delivery.md`, or validate an existing `work/*.html` / `work/*.pdf`. | `source`; `format`: `html` / `pdf`; `mode`: `create` (default, requires `output`) / `validate` (no `output`, input hash preserved). | Output path; `validation{structure, references, template, visual}` with `not_checked` dimensions; PDF `review` images via PDFium. |
| `editorlm_finalize_word` | Create a DOCX from `work/<id>.delivery.md`, or validate and render an existing DOCX. | `source` (`work/*.delivery.md`, or `work/*.docx` with `render_only`); `output`; `template` (project-relative DOCX/DOTX); `open_in`: `word` (default) / `none`; `render_only`. | Output; `validation` (structure, template, references, directionality, visual); `review.pages[].imagePath` from Word PDF export, or `reason` `word_unavailable` / `word_unavailable_on_platform`. |

### Opening

| Tool | Purpose | Key parameters / modes | Returns |
| --- | --- | --- | --- |
| `editorlm_open_project_file` | Open an existing workspace-relative file in VS Code. | `path`. | `{path}`; Markdown opens with `vscode.openWith` in the managed editor `editorlm-rtf-markdown-editor.editor`, other files with `vscode.open` (`editorLmBridge.ts`). The workflow requires it after every user-facing `work/` change. |
| `editorlm_open_source_page` | Open one exact original PDF page in the managed viewer. | `source`, `page` (≥1). | `{path, page}`; page navigation carries request/view identifiers and tab restore (`src/integrations/pdfViewer.ts`, `pdfPageNavigation.ts`); refused for `identity_unresolved` sources. |

### Managed guidance

| Tool | Purpose | Key parameters / modes | Returns |
| --- | --- | --- | --- |
| `get_project_workflow` | Load the protected project workflow. | none | Body (text; also `structuredContent.body` for Claude Code) + `version`, `minimumClientVersion`, `sha256`, `expiresAt`, `requestId`, `droppedCapabilities`. |
| `get_project_tool_guide` | Load the protected Tool Policy and Topic Index for the current platform (`windows` / `macos` / `linux`), or one named topic from its index. | optional `topic` | Response echoes `topic` (`null` for the index); an unknown topic returns `project_tool_guide_topic_unknown`. |
| `get_skill` | Load one managed skill with its assembled references. | `name` (≤100, exact envelope name). | Body + `name`, `version`, `minimumClientVersion`, `sha256`, `expiresAt`, `requestId`. |

Common contracts across the catalog:

- **Reads never write.** Status, text reading, queue reads, estimate/quote and search compute readiness from current bytes without saving; only `refresh: true`, publications and completion gates persist (`inspectSourceReadiness` vs `refreshSourceReadiness` in `src/sources/sourceRegistry.ts`).
- **Approvals are recorded, not inferred.** `fields.approval` records an explicit user request with an immutable id, domains, exact scope and quote; no tool creates coverage or approval as a side effect.
- **Version binding.** A rejected stale version means re-reading the affected scope; page reviews additionally carry the queue's `reviewRevision`.
- **Locks.** OCR and review reads and writes share one per-source lock taken before the registry lock (`src/shared/ownedFileLock.ts`); heavy operations are limited to `maximumHeavySourceOperations = 2` (`src/sources/sourceOperationRegistry.ts`); all publishers check `assertCanonicalWriterAvailable`, so an active extraction worker blocks a competing correction until release.
- **Canonical text usability** is one shared read-only check (`inspectCanonicalTextReadiness`, `src/sources/canonicalTextReadiness.ts`) used by reading, estimate/quote/embed and search: current registered version, committed publication with matching text/map hashes and valid locations. It does not require completion, a summary or any review; it returns `reviewState` (`pendingOcrPages`, `unresolvedOcrPages`, `pendingVisualItems`, `pendingDomains`) and `unverifiedVisualItems` so that unreviewed OCR and partially reviewed Office text are readable, summarizable, embeddable and searchable with qualifications.

## Retired and merged tool names

The rearrangement consolidated 35 definitions into the 28 core + 1 medical tools above. Old names still appear in older documents and in the legacy Codex config template (`legacyTools` in `codexMcpConfig.ts`, recognized only to replace it).

| Former tool or asset | Current equivalent |
| --- | --- |
| `editorlm_get_source_contact_sheet` | `editorlm_get_rendered_source_page` with `view_kind: "sheet"`. |
| `editorlm_estimate_embedding_tokens` | `editorlm_quote_embedding` with `mode: "estimate"`. |
| `editorlm_get_source_unresolved_pages` | `editorlm_get_source_review_queue` with `status: "unresolved"` (`all` = pending ∪ unresolved; resolved items only in `view: "history"`). |
| `editorlm_get_source_record` | `editorlm_get_source_processing_status` with `detail: "record"`; `refresh: true` is the only saving path. |
| `editorlm_get_source_visual_review` | `editorlm_get_source_review_queue` with `item_type: "visual"` / `"all"`. |
| `editorlm_submit_source_visual_review` | `editorlm_submit_source_page_review` with `item_type: "visual"` (single or `items[≤50]`). |
| `extract-html.py` | `html_source.py`, called by `extract-source.py` (adapter `html:4`); the old file is deleted from `.editorlm/tools/` when its hash matches a shipped version. |
| `build_hebrew_docx.py` | Retired; `finalize-word.py` + `docx_creation.py` + `docx_validation.py` are the Word route. |

Retained after evaluation: `editorlm_open_project_file` and `editorlm_open_source_page` (page opening carries request/view identifiers and tab restore that a generic host open cannot replace); `editorlm_manage_capabilities` and `editorlm_add_ocr_language` stay separate; `editorlm_submit_source_coverage` is the alternative-tool ingestion route and is not merged into review submission. The internal service methods `getSourceUnresolvedPages`, `getSourceVisualReview`, `getSourceContactSheet`, `estimateEmbeddingTokens` and `getSourceRecord` remain in `managedToolService.ts` as adapters; only the MCP names were removed. Alongside the consolidation, the "only complete sources are evidence" rule was replaced by the Valid-portions policy, the OCR `confirmed` status is rejected for agent-vision items at submission time in both the TypeScript and Python readers, and semantic search filters ineligible candidates instead of failing a scope.

## Managed Python tools

`src/project/projectAssets.ts` copies these 25 files byte-for-byte from `resources/project-shell/tools/` into `.editorlm/tools/` on setup and every update (`managedToolAssets`). They are product code; a user project must not patch them.

| File | Role |
| --- | --- |
| `runtime_guard.py` | Requires the configured private EditorLM runtime (`EDITORLM_MANAGED_RUNTIME`) and rejects direct or source-tree execution. |
| `project_layout.py` | Layout-version and evidence-path checks (`require_evidence_source`, `existing_project_path`) kept in parity with TypeScript. |
| `registry_state.py` | Python side of the shared registry lock (`registry_lock`, 30 s deadline → `registry_busy`), file fingerprints, ownership-token check (`processor_operation`), revision renewal, corpus rendering and atomic publication (`save_registry_state`). |
| `source_state.py` | Registry schema 2 validation, the four domains × five states, `freshVersion`, `synchronize_published_source_state`, `valid_active_source_operations`. |
| `source_coverage.py` | Coverage domains per format, adapter versions, `coverage_domain_complete`, `valid_coverage`. |
| `visual_source_contract.py` | Visual map schema 5, `DOCX_INVENTORY_VERSION = 5`, `VisualAssets`, `valid_visual_map`, DOCX mapping validation. |
| `xlsx_inventory_contract.py` | Map schema 7 / `xlsxInventory` validation (`valid_xlsx_extraction_map`). |
| `extract-source.py` | Entry point for HTML, RTF, CSV, XLSX/XLS, PDF, DOCX, PPTX and notebooks: snapshots the source, dispatches to the format module, writes `parsed-text.txt` + `location-map.json`, computes coverage and publishes state. |
| `html_source.py` | Static DOM text with block grouping, labelled attributes and per-occurrence object inventory. |
| `pdf_source.py` | Selectable-text extraction and the physical page inventory (`PDF_INVENTORY_VERSION = 2`): images, vector paint, geometry, clipping, scan classification, attachments. |
| `docx_source.py` | OOXML inventory (`inventory_docx`), selected-view text, logical locations, visual occurrences and dependency identities. |
| `xlsx_source.py` | XLSX inventory (schema 7) and cell extraction with `openpyxl`; XLS cells with `xlrd`. |
| `pptx_source.py` | Slide, shape and note extraction with visual candidates (schema 5). |
| `notebook_source.py` | Cell, output and stored-image extraction without execution; per-output limits. |
| `office_renderer.py` | Isolated LibreOffice rendering: Writer private-copy preparation (`select_current_document_view`, `freeze_document_fields`, `prepare_document_copy`), `SpreadsheetRenderer` (`prepare_spreadsheet_copy`), `PresentationRenderer`, environment validation. |
| `ocr-source.py` | OCR / agent-vision engine (`PROCESSOR_VERSION 9`, `SCHEMA_VERSION 2`): page rendering, Tesseract, TSV quality, review queue, corrections, early publication, completion. |
| `render-source-page.py` | Page, crop, asset and sheet rendering (`VERSION 6`) from current sources, OCR snapshots, Office derivatives and retained evidence; cache with leases (`CACHE_BYTES 256 MB`). |
| `build-evidence-pdf.py` | Transactional packet entry point: publication lock, source snapshots, assembly, atomic PDF + manifest publication, interrupted-publish recovery. |
| `evidence_pdf.py` | Selection validation (schema 3/4), cover/contents rendering, page assembly, bookmarks and links, post-write verification. |
| `finalize-document.py` | Markdown → HTML (Pandoc 3.10.2) → PDF (headless LibreOffice) creation and validation of existing HTML/PDF. |
| `document_validation.py` | Read-only HTML/PDF validation and PDF review rendering (100-page and 25 M-pixel limits). |
| `finalize-word.py` | Word COM via PowerShell on Windows or Pandoc fallback with the selected template; validation, review rendering, `open_in`. |
| `docx_creation.py` | Normalizes converter output to the template's styles, list definitions and bidi/language metadata. |
| `docx_validation.py` | Read-only DOCX structure, template comparison, references and directionality checks. |
| `local_document_links.py` | Cross-document local link inspection shared by the three delivery validators. |

## Source conversion details

### Pipeline shape

1. **Automatic registration** ([Chapter 5](05_VS_Code_Extension.md#source-registration-and-processing-state)): the extension's watcher batches events under `sources/**` (750 ms), reconciles the settled inventory and registers supported files; a separate 60 s absence window delays only deletion. `sources/starter`, `sources/examples`, `sources/templates`, `sources/excluded` and `.editorlm/excluded` are outside the corpus; `work/` is never inspected.
2. **Direct-text route** (Markdown, plain text, code, structured text; `isDirectTextSourcePath` in `src/shared/sourceFormats.ts`): published during registration itself without Python — the file is its own canonical text (`lastProcessed.kind = "text-validated"`), with a literal `directTextCoverage` and, for Markdown, a `markdownImageInventory`. Clean text ends with extraction `finished` and completion `not_required`; Markdown with linked images leaves completion `pending` with the image count. HTML is not direct text.
3. **Automatic extraction** (`src/sources/automaticSourceExtraction.ts`): every registered, supported, non-direct-text evidence source without a current canonical publication and not under identity inquiry gets an `extractionRequest` (`processor: "ocr"` for PDF and images, `"extract"` otherwise) and enters the queue (next section). OCR languages come from the source's `ocrLanguageSelection`, else a previous publication, else project settings (default `eng+heb`).
4. **Canonical publication**: `.editorlm/processed/<source-id>/parsed-text.txt` + `location-map.json` (schema 4 base; 5 for PPTX and notebooks; 6 for DOCX; 7 for XLSX) with a coverage report; `registry_state.py` verifies the ownership token, rejects publication when the bytes changed, rebinds the map to the current hashes, commits text and map as one unit and projects the domains (extraction `finished`; completion `not_required` only when no gaps and no review items remain, otherwise `pending` with counts; summary and embedding reset to `pending` when the canonical revision changed).
5. **Agent work within the approved scope**: coverage gaps, mandatory reviews, description, summary and completion through the tools above. **Embedding** of a selected scope is independent of completion.

Supported converter formats (`extract-source.py::SUPPORTED`): `.html/.htm`, `.rtf`, `.csv`, `.xlsx`, `.xls`, `.pdf`, `.docx`, `.pptx`, `.ipynb`. Extractor `processorVersion`: 4 for DOCX and RTF; 2 for PDF, notebooks, PPTX, CSV and XLSX; 1 otherwise. Coverage domains and adapters (`source_coverage.py`):

| Format | Domains | Coverage adapter | Map schema / inventory |
| --- | --- | --- | --- |
| text / code / structured-text | text | `:1` | direct text |
| markdown | text, linked-content | `:1` | direct text + `markdownImageInventory` |
| csv | cells | `csv:2` | 4 |
| excel (xlsx / xls) | cells, objects, presentation, external-content, structure | `:1` | 7 with `xlsxInventory` (xlsx only) |
| html | text, objects, presentation, external-content | `html:4` | 4 |
| rtf | text, objects, presentation | `rtf:4` | 4 |
| pdf | text, appearance, attachments | `pdf:5` | 4 + `pdfInventory` v3 |
| image | appearance | `:1` | OCR manifest |
| docx | text, structure, objects, presentation | `docx:7` | 6 + `docxInventory` v5 |
| pptx | text, visuals | `:1` | 5 |
| notebook | text, visuals | `:1` | 5 |
| opaque | structure, content | `:1` | — |

A domain is complete only when `reviewed` or `not_material`, with one exception: a PDF `attachments` domain that is `pending` / `unknown` with zero occurrences, `completionRequired: false` and inventory basis `catalog_scan_no_findings` or `attachment_scan_limit_no_findings`. Older adapters are rejected for new coverage submissions (CSV needs processor 2, RTF 3+, DOCX inventory 5, PDF inventory 3). This does not add a PDF migration or automatic re-extraction path; setup never reprocesses automatically.

### PDF (`pdf_source.py`, `ocr-source.py`, `src/shared/pdfReview.ts`, `src/sources/pdfReview.ts`)

- **Selectable text** is extracted with `pypdf` into `page[N]` locations with typed `sourcePath` / `pageNumber`; a page without `/Contents` is kept in the inventory without reading a missing stream. Selectable text counts as usable when at least 75 % of its characters are readable (`selectable_is_usable`).
- **Physical page inventory** (`inventory_pdf`): per page and per occurrence, image XObjects and inline images (including repeated uses inside Forms, `MAX_FORM_DEPTH 16`, `MAX_OPERATIONS 200000`), vector paint operations, CropBox/MediaBox, rotation, real geometry (`cm` matrices, `q/Q`, Form `Matrix` / `BBox`, rectangular and convex-polygon clipping). Unknown or unbalanced clipping leaves `regionStatus: unknown` and the image stays mandatory. Identity is source SHA-256 + page + occurrence path.
- **Scan classification**: one non-stencil raster covering ≥95 % of the CropBox area and each dimension (`SCAN_PAGE_COVERAGE = .95`) after transformation and clipping is a page scan if all other visible occurrences are valid ImageMask stencils contained in its visible polygon. Selectable overlays remain supported. Inventory v3 binds base and mask occurrence IDs; `/SMask` and `/Mask` do not exempt an additional raster, so multi-raster MRC can still require appearance review on every page. Scans have no extra appearance obligation, but independent images still need review. `scanDetectionLimits` records that no structural classifier exists for pictures inside a scan; the completion note and `CORPUS_MAP.md` show the affected pages.
- **Review-route safety**: preparation preflights all effective page modes under the source lock before rendering or OCR. Existing OCR cannot become agent vision; protected vision cannot become OCR. Explicit unchanged selectable text may acquire a pending transcription obligation while retaining native provenance. A rejected request records `source_review_route_conflict` without replacing canonical text, maps, decisions or review queues; status presents the existing source state and the failed attempt together.
- **Empty vision recovery**: an untranscribed vision preparation may return to OCR only with hash-verified empty raw text, an existing decision log containing no decision for that page, no `nativeTextBaseline`, and no text in any current canonical page entry (which must be `agent-vision-unreviewed`). Missing or invalid evidence is not proof of emptiness. This exception does not restore the old workflow of OCR first and vision rerouting later: review existing OCR in its queue, and select vision before producing OCR for that page. One protected page rejects the whole request, including changes to unselected pages.
- **Degenerate image geometry**: a known visible polygon with zero or numerically degenerate area (≤`1e-12` PDF area units) is recorded as `outside_crop`. Its occurrence remains in the inventory but is excluded from the visible per-page image count and appearance obligations. Unknown geometry is still mandatory.
- **Appearance obligations** (`pdf:5`): mandatory only for detected independent raster images; text-only pages get `appearanceBasis: no_visual_components_detected`. Vector-only drawing is an optional proposal (`status: suggested`, `appearance.status: not_required`) offered once per source with `optionalSuggestions.offeredPageCount`; a decline is recorded as `deferred` with a note.
- **Attachments**: catalog-reachable EmbeddedFiles name trees, associated files, page annotations and structure elements are scanned with `MAX_ATTACHMENT_NODES 10000`, depth 32 and cycle detection; payloads are never opened. `attachmentsStatus=unknown` without declarations is nonblocking; actual declarations and malformed or cyclic structures remain `pdf-uninterpreted-content` gaps.
- **Physical page links**: `editorlm_get_source_line_metadata.locations[].link` = `vscode://editorlm.editorlm/open-pdf?sourceId=<registered sourceId>&versionId=<registered versionId>&page=<1-based page>` (plus `canonicalRevision` for canonical text; `src/sources/pdfEvidenceLink.ts`); `path` is only a display hint. Opening resolves the current path by identity and checks the hash; a deleted identity reports deletion, a superseded version offers the current document at page 1 without verifying the old citation, an unresolved identity refuses, and path-only links display an identity-verification limitation.

### DOCX (`docx_source.py`, `office_renderer.py`, `visual_source_contract.py`, `src/shared/visualSourceContract.ts`, `src/sources/visualReview.ts`)

- **Inventory** (`DOCX_INVENTORY_VERSION = 5`, coverage `docx:7`, map schema 6): bounded package scan (non-ZIP, path traversal, entity declarations and missing relationship parts are rejected); `packageParts` lists every part with hash, size and outcome; an uninterpreted part is a gap. Text is kept per body paragraph, table cell (`gridSpan` / `vMerge`, nested tables), text box, VML shape, header/footer story and referenced footnote/endnote, with logical `sourceLocation` (`unitKind: docx-element`) and story counters; `w:cr`, `w:noBreakHyphen` and `w:softHyphen` are preserved; unknown elements produce a gap while readable descendants are kept; property subtrees (`pPrChange`, `sectPrChange`, …) are explicit review gaps.
- **Visual occurrences**: every drawing / pict is an occurrence with `elementId` (part + structural path + context) and `candidateSha256` (XML plus linked dependencies); identical media bytes never merge occurrences. Inline PNG/JPEG are published as `[image: images/<hash>.<ext>]` markers through `VisualAssets`; complex components as `[visual: asset-…]`. Chart/SmartArt labels come only from the supported AlternateContent Fallback and are published as `stored-visual-label` text; alt text and `docPr` titles are metadata.
- **Headers/footers**: six roles per section (default / first / even × header / footer) with inheritance and activation recorded in `docxInventory.sections`; eligibility is not proof that a variant printed.
- **Writer private copy**: the current view keeps insertions and moveTo, drops deletions, moveFrom, comments and previous property revisions (structural revision cases block with `writer_revision_structure_unverified`); simple and balanced complex fields are frozen to stored results (missing results or malformed boundaries block with `writer_field_update_unverified`); passive hyperlinks keep their text and lose their destination in the copy only; external images, templates and active references block; the same AlternateContent fallback as extraction is selected (`writer_alternate_fallback_unavailable` otherwise). Derivative identity includes the Writer version, options, font-file signatures and installation fingerprint; environment validation is supported on Windows and macOS (`writer_environment_unsupported_platform` elsewhere; a symlink or junction under the LibreOffice root fails with `writer_environment_directory_link`).
- **Rendering and mapping**: `mode: auto|current` renders Writer pages (`origin: writer_derivative`, `unitKind: writer-page`); `asset_id` returns the embedded image without Writer. A resolved decision needs a Writer mapping (derivative path/id/hash, inspected `page_start`/`page_end`, `basis`, optional single-page `crop`) or, when the queue marks `embeddedImageReviewEligible: true` (simple inline picture without crop, rotation, flip, offset, hiding, effect or unknown extension), the `embedded_image` mapping. Floating, cropped, transformed, grouped or unsupported components need Writer or stay unresolved. After a batch is validated, the PDF and manifest are retained beside the source artifacts before the registry pointer moves.
- **Completion**: `docxInventoryBinding` ties the inventory to source, text and map hashes; coverage submission requires a valid inventory; no DOCX domain closes automatically, and plain text with zero visual assets still needs explicit coverage (but no rendering).

### XLSX and XLS (`xlsx_source.py`, `xlsx_inventory_contract.py`, `src/shared/xlsxInventory.ts`, `office_renderer.py::SpreadsheetRenderer`)

- **Inventory** (`.xlsx` only; map schema 7, `sourceContainer: xlsx`): in-memory OOXML read with part-count and size limits; per sheet name, order, visibility and part; per drawing object the relationship, anchor, cell anchor (or `cell=null` with `locationStatus: uncertain`), geometry XML and signed dependencies. A chart is a `graphicFrame` with exactly one chart; a picture is one `pic`; groups and composites are `unsupported`. Chart identity binds worksheet, workbook, styles and sharedStrings data. Three uses of one media part are three occurrences.
- **Cells**: `openpyxl` read-only with `data_only=False`; sheet headings, row values, `Sheet!C2` references, formulas preserved, hidden sheets included; cached results are distinguished from fresh calculation. Old XLSX records without `sourceContainer` / inventory are `partial` and need re-extraction.
- **Calc rendering** (`prepare_spreadsheet_copy`, policy `stored-cell-results-only-v1; passive-links-removed; hidden-sheets-shown; alternate-fallback-v1`): the private copy freezes formulas to stored results, converts string results to literal text, removes passive hyperlink relationships, exposes hidden sheets and deletes `calcChain`; missing stored results, non-passive external links, macros, unsupported formula contexts and non-local chart references are rejected before Office runs. Pages are `calc-page` / `calc_derivative`; clipped cell text in the render never overrides canonical cell text.
- **Review**: plain `oneCellAnchor` images marked `embeddedImageReviewEligible` use the `embedded_image` mapping; charts and transformed images need a Calc derivative mapping; Writer derivatives are rejected for XLSX; unsupported objects stay unresolved. Interpretation and presentation gaps (percent formats, comments, external links, formulas) are separate coverage domains.
- **XLS** (binary): `xlrd` cell extraction with raw numeric values; every domain starts `pending`; no OOXML inventory and no rendering.
- **CSV**: strict UTF-8 or BOM-marked UTF-16/32; leading zeros and quoted line breaks preserved; ambiguous encoding, NUL bytes, unclosed quotes and oversize input are rejected explicitly (no code-page guessing); `row[N]` locations; adapter `csv:2`.

### PPTX (`pptx_source.py`, `office_renderer.py::PresentationRenderer`)

OOXML extraction with slide, part and shape provenance (`slide[N]`, component and speaker-note locations, grouped shapes, hidden slides, canonical SmartArt text, tables); malformed XML, external references, OLE and UTF-16 entity declarations are rejected. Visual candidates (images, diagrams, equations, unknown objects; deduplicated image bytes with separate occurrence decisions) enter the shared visual queue (map schema 5). Rendering uses isolated LibreOffice Impress with a limited fidelity policy: only installed Calibri / Calibri Light theme fonts may be patched into a temporary copy, hidden slides render once each in order, no note pages, timeout `min(600, max(80, slides × 5))` seconds; responses carry `renderer: impress`, `unitKind: slide`, `visualFidelity: limited`. Text and table values come from canonical extraction; obscured content, conflicting labels or meaningful colour differences stay unresolved. There is no OCR route for presentations.

### Notebooks (`notebook_source.py`)

`.ipynb` cells are extracted without execution: Markdown, code, text outputs and stored images with cell/output locations. Per-output defaults are 2000 lines and 256,000 bytes, 2,000,000 bytes in total (`DEFAULT_LIMITS`), with `MAX_ASSET_BYTES 32,000,000`; truncation leaves a prefix and an explicit marker (a coverage gap, not a waiver) and can be widened through `editorlm_extract_source.notebook_output_limits` on the unchanged notebook. Unsupported MIME bundles produce pathless unresolved candidates; later cells continue; SVG viewing fails explicitly. Public Colab `/drive/<id>` notebooks are downloaded with host network tools after approval, saved under `sources/retrieved/colab/`, registered and recorded through `fields.acquisition` (no commit SHA); Colab-on-GitHub goes through `editorlm-github-projects`.

### HTML, RTF, linked images, images and handwriting

- **HTML** (`html_source.py`, `html:4`): static DOM text with block grouping and labelled attributes (`alt`, `title`, `aria-label`, `placeholder`); scripts and CSS are never executed, resources never loaded; `img`, `picture`, `svg`, `canvas`, `object`, `embed`, `video`, `audio`, `image` and `use` are inventoried per occurrence; `template` / `noscript` text is labelled inactive; presentation and external-content rows are compact summaries pointing to `inventoryLocation` in the map.
- **RTF** (`extract-source.py`, `rtf:4`, processor 4): body, footnotes, annotations, headers/footers and `fldrslt` with logical destination and original byte-range locations; declared code pages, `\u` escapes, surrogate pairs and `uc` are handled strictly; binary payloads never leak; malformed input is rejected. `pict` occurrences (including inside shape/fallback groups, up to 900 with an explicit gap beyond) enter the visual queue by byte location; an image-only RTF publishes empty text plus pending image work; fields are not evaluated.
- **Markdown/HTML linked images** (`src/shared/markdownImages.ts`, `src/sources/linkedImageReview.ts`): Markdown image syntax, reference-style images and embedded `<img>` tags are inventoried by file position and original reference (literal syntax inside code or comments excluded); HTML uses the DOM inventory. Each occurrence appears in the queue with `reviewMethod: "source_coverage"` and is closed only through `editorlm_submit_source_coverage` with a located result and a retained image/page `derivative` (path + SHA-256 under `.editorlm/tmp/`, snapshotted immutably by the publisher). Alt text or canonical ranges alone cannot verify an image; missing or inaccessible images stay unresolved while the surrounding text stays usable; references never authorize fetching.
- **Images** (PNG, JPEG, BMP, TIFF, WebP): text scans use `ocr-source.py` OCR; an identified independent photograph, illustration or diagram uses `mode: "agent_vision"` and needs a complete visible transcription/description or an explicit unresolved result. A filename or a successful OCR run does not classify an unknown image as text-only.
- **Handwriting**: the `editorlm-handwriting-transcription` body (included in source-processing, review and resolve-unclear-sources) requires inspecting the original or the OCR snapshot at a useful level of detail, inline uncertainty markers, no translation, no invented confidence and no per-value call budget.

### Registry, identity and versions

The tools above read and write the registry (schema 2) and the embedding index (schema 8) through the contracts owned by [Chapter 3](03_Technical_Architecture_and_Repository.md#registry-schema-2): permanent `sourceId`, monotonic `versions[vN]`, the four domains × five states, recorded approvals, `activeOperations`, `extractionRequest`, `deletedSources` and `unresolvedIdentities`, all published under the shared lock with a `.bak`. The Python side (`source_state.py`, `registry_state.py`) validates the same schema and rejects schema 1 without migration. Two tool-facing consequences: `canonicalRevision` advances only on a text or location change, an OCR-language change or a correction — a rename publishes new bound metadata copies (new `reviewRevision`) without raising it, and `processing_recovery_needed` keeps the identity when a move exposes missing artifacts; and while a path is listed in `unresolvedIdentities` nothing is processed, inherited, opened or searchable until `fields.identityResolution` decides ([identity reconciliation](03_Technical_Architecture_and_Repository.md#source-identity-versions-and-reconciliation); extension behaviour in [Chapter 5](05_VS_Code_Extension.md#identity-reconciliation)).

## Automatic processing queue and ownership

`SourceProcessingQueue` (`src/sources/sourceProcessingQueue.ts`), one per project root, is scheduling only; the registry is authoritative across windows and processes.

- **Trigger and boundary.** After each reconciliation and on project open, `src/extension.ts` calls `resumeAutomaticSourceWork` → `ManagedToolService.resumeSourceProcessing` → `enqueueAutomaticSourceExtraction`, gated by a trusted workspace, a single project root and valid initialization; granting trust wakes pending work; a workspace-folder change disposes queues before resuming. No agent is involved and no tokens are consumed.
- **Requests** live on the record (`extractionRequest`: `{id, sourceId, versionId, sourceSha256, requestedAt, processor: "ocr"|"extract", mode, languages, pages?, notebookLimits?, operationId?}`; `src/sources/sourceProcessingRequests.ts`). An identical request coalesces; a request with new input (languages, pages, notebook limits) replaces a queued target but never displaces a running run's right to publish. Agent calls to `editorlm_extract_source` / `editorlm_start_source_ocr` go through `queue.submit` and return `queued` (accepted, waiting for capacity or stability — not a process and not a sixth state) or `started`.
- **Ownership** (`activeOperations`, `src/shared/sourceOperations.ts`, `src/sources/sourceOperationRegistry.ts`): claimed and released under the registry lock (`acquireRegisteredSourceOperation`, `finishRegisteredSourceOperation`); one canonical writer per source (extraction and completion share the slot), at most two heavy extraction operations per project (`maximumHeavySourceOperations = 2`). The worker spawns `extract-source.py` or `ocr-source.py` with `EDITORLM_SOURCE_OPERATION` carrying the token; Python refuses to publish without a matching token (`processor_operation`). `activeOperations` replaced the former `ocr-jobs` files; run status (`running` with `ownerPid`, `queued`, `failed` with code) is projected from the registry (`ocrJob()` in `managedToolService.ts`).
- **Stability before dispatch** (`observeStableSource`, `sourceFileStability.ts`): two stat samples 200 ms apart, hash compared with the requested `sourceSha256`, then a third stat; a changing, missing or locked file keeps the request waiting with backoff `2000 ms × 2^(attempts−1)` (max ×8); after four attempts the request fails with a bounded note for the still-matching version only.
- **Version fencing.** Each run binds `sourceId`, `versionId`, `sourceSha256` and expected `canonicalRevision`; on every pump the queue aborts workers whose source changed identity or version, was deleted, moved or lost ownership (the abort reaches the child process); publication is decided under the lock by operation id and revision (`assertSourceOperation`), so a stale owner that reappears is rejected. A timeout alone never permits overwriting.
- **Recovery.** `recoverInterruptedSourceOperations` runs on each pump and before embedding acquisition: an operation whose owner PID no longer exists is released and its `processing` domain returned to `pending` ("The previous worker exited; resume the uncommitted work."); age is never proof of death. Disposal aborts workers, keeps ownership until the process closes and preserves unpublished requests.
- **Failures.** Missing language pack, converter or dependency, a protected file or an unsupported format becomes `failed` with the reason (`lastAttempt.errorCode`); nothing is installed or downloaded; external links and attachments are not fetched. Ongoing saves and temporary locks stay `pending` with bounded retries; a missing embedding budget stays `pending` and is re-checked on account refresh or project open.
- **Embedding maintenance** (`src/embedding/sourceEmbeddingMaintenance.ts`) is the parallel automatic path for a recorded continuing embedding approval: it claims `activeOperations.embedding` for every source in an internal quote or none (`acquireRegisteredEmbeddingOperations`) and shares that ownership with manual `editorlm_embed_sources` (a conflict is `embedding_in_progress`). Its wake conditions, budget waiting and outcome notes are described in [Chapter 5](05_VS_Code_Extension.md#embedding-and-semantic-retrieval).
- **Agent completions** never run in the background. Status exposes `agentMaintenance` tasks (`read_approved_scope`, `propose_scope_mapping`) for pending completion or summary domains under a valid continuing approval; the agent continues them in the next conversation without renewed approval ([Chapter 4](04_Managed_Skills_and_Agent_Hosts.md#managed-skill-catalog)).

## OCR and visual review details

### OCR engine (`ocr-source.py`)

- Usable selectable pages are preserved; only non-selectable or defective pages are rendered with `pypdfium2` at 300 DPI (`OCR_DPI`), with OSD orientation attempts, Tesseract 5 (`eng+heb` default, per-source `--languages` override; runtime under `%LOCALAPPDATA%\EditorLM\runtime\ocr\tesseract-<ver>`, `~/Library/Application Support/EditorLM/runtime/ocr/…` or `$XDG_DATA_HOME/EditorLM/runtime/ocr/…`) and TSV confidences. Artifacts: `ocr/pages/page-NNNN.png`, `ocr/raw/page-NNNN.txt|.tsv`, `review-queue.json`, `corrections.jsonl`, `OCR_REVIEW.md`.
- Modes: `ocr`; `agent_vision` (all non-selectable pages rendered for agent transcription, no Tesseract); `agent_vision_pages` (selected pages, the rest on OCR) — yielding recognition modes `ocr`, `agent-vision`, `mixed`.
- **Mandatory review reasons, one authority**: `empty-output` (cleaned text empty), `character-noise` (share of alphanumeric, whitespace and allowed punctuation `< 0.75`), `low-confidence-rate` (content words via `is_content_token` — Latin, Hebrew or digit-bearing tokens; low = `confidence < 70.0`; flagged when `len(low) * 5 > content_count`, so exactly 20 % or exactly 70 do not qualify; no ratio on a zero denominator). Only `ocr-source.py` computes these; `src/shared/pdfReview.ts` and the skills consume `ocrReviewReasons` from the manifest. These are defined detectors with limits, not proof that all gibberish or uncovered scripts are caught.
- **Early publication**: OCR publishes a canonical generation before review (`complete_review(publish_pending=True)`) with `visualReviewStatus: pending` on queued pages, `lastAttempt.outcome = review-required` and `lastProcessed.kind = *-unreviewed`; the manifest keeps `reviewStatus: required`. That text is readable, summarizable, embeddable and searchable in an explicit scope with the pending state visible. `editorlm_complete_source_review` republishes with corrections; only `failed` counts as recovery in `basicProcessing.ts`.
- **Recovery and reuse**: `REUSABLE_OCR_PROCESSOR_VERSIONS = {4,5,6,7,8,9}`; reuse checks artifact hashes, reconstructs a missing image without re-recognition and a missing recognition file without re-rendering; a full corrected transcription survives for the same source and page mode; a raw `confirmed` survives only if the regenerated text hash matches; recorded decisions missing from artifacts stop the run before canonical text is replaced (`ocrRecordedDecisionCount`). Work files are separated by `sourceBinding` (identity, content version, environment/mode hash); older generations are kept.

### Mandatory versus optional review

Mandatory: pages with any of the three OCR reasons, and identified independent images with their own visual content in every format (PDF raster XObjects, DOCX/XLSX/PPTX/notebook occurrences, Markdown/HTML/RTF pictures, standalone images). Optional: vector-only drawing proposals in PDFs and context-specific non-PDF proposals (`item_type: proposal`). A decoded text-only scan is not an image obligation; there is no per-page appearance requirement and no requirement to view every page looking for unreported images. Mandatory items cannot be closed by publication, embedding, summary, deferral or `not_material` without inspection; a confirmed OCR transcription never certifies an image; an agent-vision page needs `corrected` (full transcription) or `unresolved`. Completion is `not_required` only when the publisher finds no gaps and no review items; it becomes `finished` when a review actually took place (`hasRecordedSourceReview`); otherwise it is `pending` with counts ("Mandatory review remaining: OCR pages N; visual occurrences M…").

### Queue axes, modes and decisions

The queue has two independent axes plus a view: `item_type` × `status` × `view` (see the catalog). A PDF with a current inventory returns one row per physical page with independent `transcription` and `appearance` obligations; `visual` filters by appearance; vector-only rows are `suggested` / `not_required`. A family that does not apply to a source returns an empty list; every item carries the queue `version` with `reviewRevision` and the `location_map_sha256`.

| Page mode (from the OCR manifest) | Meaning | Valid page decisions |
| --- | --- | --- |
| `selectable` | usable selectable PDF text preserved | none needed |
| `ocr` | Tesseract text; queued when a reason applies | `confirmed` (raw text complete), `corrected` (+ full `reviewed_text`), `unresolved` (+ note) |
| `agent-vision` | page rendered for agent transcription | `corrected` (+ full text) or `unresolved`; `confirmed` rejected before write |
| user completion | text merged from `work/UNREADABLE_PAGES.md` | `corrected` with `text_origin: user_supplied_unverified` (or `original_verified` after checking) |

`correction_resolves_page` (Python) and `readCorrections` (TypeScript) agree: an item leaves the work list on a valid `corrected` / `unresolved`, or `confirmed` only in `ocr` mode; both validate `textOrigin`; a historic invalid `confirmed` on an agent-vision item remains work and may be superseded without deleting history; unmapped or duplicate corrections raise explicit errors.

Visual decisions (`item_type: visual`): `reviewed` needs `reviewed_text` + `text_origin`; `not_material` needs a reason; `unresolved` a note and no mapping; `deferred` only for PDF vector proposals. Resolved DOCX/XLSX/PDF decisions need the format's mapping. A batch is validated atomically (foreign or duplicate ids, stale version, snapshot changes and write failures leave the registry untouched), then canonical text is updated with a distinct origin and affected summaries are invalidated.

Proposals (`item_type: proposal`, `src/sources/visualReview.ts`): `suggested` registers a finding for a context (`optionalReviewItems[] = {itemId: "proposal-<sha256(sourceId, sourceVersion, contextId, findingFingerprint)>", sourceVersion, contextId, location, finding, findingFingerprint}`); `declined` with the returned `item_id`, current version and exact `request_quote` stores `proposalDecision {status: declined, sourceVersion, contextId, findingFingerprint, decidedAt, requestQuote}`. Decisions are fingerprinted so repeats do not reopen; history keeps them; a mandatory item cannot be declined this way; proposals never change canonical text, coverage or domain state; the `all` view lists proposals first under one `nextCursor`. PDFs keep the per-page `deferred`-with-note contract.

### Coverage receipts and retained visual evidence (`src/sources/retainedVisualEvidence.ts`, `visualReview.ts`, `render-source-page.py`)

Every published Office review binds source, occurrence, context hash, evidence bytes (PDF or image plus manifest) and inspected page range; a shared validator checks existence and signatures. Writer/Calc or font changes alone do not reopen a saved review; new renders and new mappings validate the environment before and after publication. `mode: review` + `review_element_id` + `source_sha256` + `location_map_sha256` resolves the retained PDF/image and rasterizes from it without Office, also after cache cleanup (the render cache, `CACHE_BYTES 256 MB`, is pruned with leases; retained evidence is outside it). Missing or damaged evidence yields a focused error, never a silent fresh render; it downgrades only the dependent occurrences to `unresolved` / `evidenceUnavailable` (their recorded readings stay in canonical text with `verification: "evidence_unavailable"`), and restoring unchanged evidence restores verification without a new review. Linked-image coverage submissions retain the `derivative` immutably under the publisher's control.

### Rendering contract

`render-source-page.py` (VERSION 6) with `mode: review` opens the stored OCR snapshot (or retained Office evidence), `current` the current source, `auto` prefers an OCR snapshot for pages. `long_edge_px` defaults to 1,600 (256–3,200); each image carries `imageId`, origin (`current_source | ocr_snapshot | writer_derivative | calc_derivative`), fingerprint comparisons, scale and `reduced` reasons. Limits (`src/tools/renderedSourcePage.ts`): ≤6 images per call, ≤4,000,000 bytes per image, ≤7,000,000 bytes total, ≤10,000,000 bytes per MCP reply, a 20-megapixel working bitmap and 120 s runtime; PDF regions render only the region; raster sources are never upscaled. Sheets (≤10 pages, one JPEG ≤2,400 px) are `navigationOnly`. The cache `.editorlm/tmp/render/<sha12>/` is keyed by fingerprint, route, page, size, rotation, crop, format and renderer version, capped at 256,000,000 bytes with LRU eviction, an OS lock and per-call read leases. Each response reports source and derivative hashes; a stale `source_sha256` fails explicitly; viewing never changes processing or review state. The tool guide's cost rule: one close-up call per material value, none for immaterial, corroborated or already-resolved values; corroboration is not visual verification; handwriting has no call budget.

### User completion (Resolve Unclear Sources)

Unresolved pages and visual items are presented in `work/UNREADABLE_PAGES.md` with recovered text, `[TO COMPLETE: …]` gaps and identity-bound page links; user additions are merged and submitted as `corrected` with `text_origin: "user_supplied_unverified"`, then published through `editorlm_complete_source_review`; affected summaries are updated against the new version. A skipped page keeps coverage partial without blocking scoped embedding of valid text.

## Evidence packets and finalization

### Evidence packets (`build-evidence-pdf.py`, `evidence_pdf.py`, `src/tools/evidenceSelection.ts`)

The selection JSON under `.editorlm/tmp/` is schema 4 for sectioned packets (`outputPath` under `work/`, `index{title}`, ordered `sections[{id, title, summary, pages[{sourcePath, pageNumber, reason}], documents[{id, title, date, dateType, summary, sourceLabel, kind, firstOccurrence, lastOccurrence, summaryBasis}]}]`); schema 3 (flat `pages` or sections without documents) remains accepted; schemas 1–2 are rejected. Exactly one of `pages[]` or `sections[]` is present; section `id` matches `[A-Za-z0-9_-]+` and `flat` is reserved; in schema 4 `documents[]` must cover every page occurrence. Sources must be registered original PDFs outside `sources/starter|examples|templates`; duplicates, output outside `work/` and unknown fields such as `coverPdfPath` are rejected, identically in `src/tools/evidenceSelection.ts` and `evidence_pdf.py`. The builder takes a publication lock, snapshots the exact sources and their hashes, renders contents and section covers (plain text → HTML → LibreOffice Writer with an internal row-layout pass), recalculates page numbers until contents and cover counts stabilize (at most six passes), assembles original pages unmodified with `pypdf` (pages copied as objects), converts marker URIs to `/GoTo` links, adds outlines, bookmarks and back links, verifies `sourceSha256` against the registry before assembly and again before publication, verifies order, link targets and outlines by reopening the written PDF, and publishes the PDF and manifest (`.editorlm/knowledge/evidence/`: original hashes, occurrences, document ranges, link rectangles) atomically through a `schemaVersion 1` transaction under `.editorlm/tmp/evidence-publish/` that never overwrites an existing pair and is recovered after interruption. The result reports `visualReview: not_performed`; the skill inspects the rendered index and cover pages or asks the user to.

### Word (`finalize-word.py`, `docx_creation.py`, `docx_validation.py`, `local_document_links.py`)

Creation takes `work/<id>.delivery.md` (citations converted, internal metadata removed) → clean HTML → installed Word through PowerShell COM on Windows (optional DOTX template; `.editorlm/templates/defaults/Hebrew-Template.dotx` is the default for Hebrew content) or the Pandoc 3.10.2 fallback (`--reference-doc` with the selected template, never a silent default). `docx_creation.py` adapts converter output to existing template styles (FirstParagraph/BodyText/Compact → Normal, Table → Table Grid when undefined), native list definitions restarting at 1, and bidi/language run metadata; unsupported template requirements fail without publication. `validate_docx` runs before publication and rendering (structure, template comparison, references, directionality; `not_checked` for unperformed checks). `render_only: true` validates an existing `work/*.docx` (optional template comparison) and renders review pages through Word PDF export + PDFium (`review.pages[].imagePath` under `.editorlm/tmp/`), returning `word_unavailable` / `word_unavailable_on_platform` when Word cannot run; `open_in` controls whether the document stays open. Any other generator's DOCX goes straight to `render_only` validation.

### HTML and PDF (`finalize-document.py`, `document_validation.py`)

`create`: Pandoc `gfm-raw_html → html5` with a managed RTL-aware template; PDF through headless LibreOffice from the intermediate HTML. `validate`: no output, input hash preserved; HTML checks UTF-8 decoding, `html/body` inventory, unique local anchors and cautious `base` handling (no script execution or resource loading; isolated HTML rendering is reported unavailable); PDF checks strict `pypdf` parsing, page count, page rectangles and local destinations, rejecting encrypted or corrupt files; PDF review images via PDFium are limited to 100 pages and 25 M pixels per page. All three validators check cross-document local links (`local_document_links.py`): file existence in the project and, for `work/` targets, unique HTML anchors, unique DOCX bookmarks (relationship target plus Word's separate `w:anchor`) and explicit PDF `#page=N` bounds; external, symlink, application, query and unsupported fragments stay `not_checked`.

Temporary files stay under `.editorlm/tmp/`. Ready-for-review images are not visual verification; the finalize skill requires actual inspection or an explicit statement that visual QA was unavailable.

## Safety and recovery

- Tools accept workspace-relative paths and independently enforce containment and role (`sources/`, `work/`, `.editorlm/tmp/`, managed state); `project_layout.py` and the TypeScript path helpers agree.
- No tool accepts shell commands, URLs, credentials, an arbitrary Python path or an agent-supplied approval flag; capability mutations need native confirmation.
- The extension chooses the private runtimes and fixed script paths (`.editorlm/tools/<script>`, `managed_tool_missing` when absent); `runtime_guard.py` rejects other interpreters.
- Output is bounded (`maxOutputBytes`, 64 KiB stderr tail) and mapped to curated diagnostics (`sourceProcessingDiagnostic`).
- Timeouts: 15 minutes OCR, 240 seconds Word finalization, 120 seconds otherwise; Impress renders scale with slide count; Office subprocesses are killed on timeout (`office_timeout`).
- Registry, OCR queue and evidence publication use locks and atomic replacement with `.bak` copies; interrupted runs are released and returned to `pending`; interrupted packet publication is recovered from its transaction file.
- Originals are opened read-only and fingerprinted before and after material work; a changed original invalidates the run, never the published previous generation.
- Reads never save readiness; `refresh: true` is the only explicit read-side save.
- Managed scripts are product code copied on update; a defective script is reported and fixed by a product release, not patched in the project.

## Files and implementation

| File | Role |
| --- | --- |
| `src/mcp/server.ts` | MCP protocol loop, tool schemas, argument validation, host and capability gating, dispatch, text/structured/image result wrapping. |
| `src/mcp/bridgeClient.ts` | Descriptor discovery, live-window selection, socket authentication, timeouts, typed bridge calls. |
| `src/integrations/editorLmBridge.ts` | Extension-side bridge server: descriptor writing, secret/trust/host/workspace validation, managed-tool dispatch, file and page opening, readiness receipts. |
| `src/integrations/bridgeSecurity.ts`, `mcpRuntime.ts`, `mcpSetupCheck.ts`, `nodeRuntime.ts` | Timing-safe secret comparison, retained runtime installation, discovery probe, private Node lookup. |
| `src/tools/managedToolService.ts` | Subprocess boundary and orchestration for every local operation: status computation, queue dispatch (`runQueuedSource`), review queue, submissions, rendering, delivery. |
| `src/tools/renderedSourcePage.ts`, `sourceReviewRequest.ts`, `evidenceSelection.ts` | Rendering argument/result handling, review submission argument shaping, selection validation. |
| `src/sources/sourceRegistry.ts`, `src/shared/sourceState.ts`, `sourceStatePublication.ts` | Registry schema 2, domain states, readiness inspection/refresh, domain projection. |
| `src/sources/sourceDiscovery.ts`, `sourceReconciliation.ts`, `basicProcessing.ts`, `sourceFileStability.ts` | Registration, batching, direct-text route, stability sampling. |
| `src/sources/automaticSourceExtraction.ts`, `sourceProcessingQueue.ts`, `sourceProcessingRequests.ts`, `sourceOperationRegistry.ts`, `src/shared/sourceOperations.ts` | Automatic request creation, queue, persisted requests, ownership and recovery. |
| `src/sources/sourceIdentity.ts`, `summaryPolicy.ts`, `canonicalTextReadiness.ts` | Identity reconciliation and inquiries, summary waivers, shared usability check. |
| `src/sources/sourceText.ts`, `referenceChecker.ts`, `pdfEvidenceLink.ts` | Canonical reading/search/correction, reference checking, identity-bound links. |
| `src/sources/pdfReview.ts`, `src/shared/pdfReview.ts`, `visualReview.ts`, `linkedImageReview.ts`, `retainedVisualEvidence.ts`, `src/shared/visualSourceContract.ts`, `xlsxInventory.ts`, `markdownImages.ts`, `sourceCoverage.ts` | Review queue construction, decision validation, proposals, retained evidence, inventory contracts, coverage. |
| `src/shared/writerEnvironment.ts`, `writerEnvironmentProbe.ts` | LibreOffice environment identity and validation. |
| `src/embedding/*` | Project status, quote/estimate, execution, index (schema 8), maintenance, semantic search. |
| `src/integrations/pdfViewer.ts`, `pdfPageNavigation.ts` | Managed PDF viewer and identity-bound page opening. |
| `src/gateway/*GatewayClient.ts` | Managed-service reads reached through the bridge. |
| `resources/project-shell/tools/*.py` | The 25 managed Python implementations listed above. |

## Adding or changing a tool

1. Define shared public behaviour and approval boundaries in the Tool Policy and Topic Index, action-specific procedure in its named topic and the owning skill ([Chapter 4](04_Managed_Skills_and_Agent_Hosts.md#maintenance-guidance)); keep thresholds and schemas single-owner.
2. Add or change the schema and dispatch in `src/mcp/server.ts`; keep the tool description accurate (for example the evidence-packet description still says "schemaVersion 3 only" while the builder and skill use schema 4 — update it with the next change).
3. Add the typed bridge case in `src/integrations/editorLmBridge.ts` only when the operation crosses into the extension host.
4. Implement validation and execution in a focused TypeScript service; use a managed Python asset only when document-runtime libraries require it, and add it to `managedToolAssets` in `src/project/projectAssets.ts`.
5. Add the name to `editorLmMcpTools` in `src/integrations/codexMcpConfig.ts` so the Codex registration allowlists it; Claude Code needs no per-tool entry.
6. If a Python asset changes, keep `project_layout.py`, `runtime_guard.py`, the Node/Python registry and coverage contracts (`source_state.py` ↔ `sourceState.ts`, `source_coverage.py` ↔ `sourceCoverage.ts`, `visual_source_contract.py` ↔ `visualSourceContract.ts`, `xlsx_inventory_contract.py` ↔ `xlsxInventory.ts`) and their tests in parity; bump the relevant processor, inventory or adapter version when outputs change and decide how status treats older records.
7. Add negative tests for path traversal, workspace mismatch, stale versions, untrusted workspaces, malformed output, interruption and repeated calls ([Chapter 8](08_Testing_Build_Installation_and_Operations.md)).
8. Raise the affected managed bodies' `minimumClientVersion` and the client floors in `managedContentMinimumVersions`, bump the package version, and release.

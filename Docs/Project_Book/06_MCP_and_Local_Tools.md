# 6. MCP and Local Tools

## Contents

- [Purpose and process boundary](#purpose-and-process-boundary)
- [Connection flow](#connection-flow)
- [MCP tool catalog](#mcp-tool-catalog)
- [Managed Python tools](#managed-python-tools)
- [Source conversion details](#source-conversion-details)
- [OCR and visual review details](#ocr-and-visual-review-details)
- [Evidence packets and finalization](#evidence-packets-and-finalization)
- [Safety and recovery](#safety-and-recovery)
- [Files and implementation](#files-and-implementation)
- [Adding or changing a tool](#adding-or-changing-a-tool)

## Purpose and process boundary

MCP is the controlled interface between Codex/Claude Code and EditorLM. It exposes local document operations and narrow managed-service reads without giving the agent credentials, arbitrary process execution, or unrestricted access to application state.

The stdio MCP server runs under an EditorLM-retained private Node runtime. Local Python tools run only through `ManagedToolService` with the EditorLM private Python 3.12.10 runtime and installed dependencies. The agent calls named tools; it does not invoke project scripts directly.

## Connection flow

```text
Agent host
  -> stdio JSON-RPC (`src/mcp/server.ts`)
      -> validate MCP method, tool, arguments, registered workspace, selected host
      -> local bridge client reads live descriptors
          -> authenticated named pipe / Unix socket
              -> VS Code extension bridge validates secret, workspace, trust, host
                  -> local TypeScript service, managed Python tool, or pinned HTTPS client
```

Each VS Code window writes a bridge descriptor containing a random secret, PID, workspace root, pipe name, creation time, and expiry, requesting file mode 0600 where the platform honors POSIX modes. The MCP process selects a live matching descriptor. Dead descriptors are pruned conservatively. A lost reply is not blindly repeated in another window when the operation may have had effects.

## MCP tool catalog

### Capability and project state

| Tool | Purpose and behavior |
| --- | --- |
| `editorlm_manage_capabilities` | Reads catalog/status or requests install, enable, disable, update, repair, or resume. Mutations use an idempotency key and always trigger native confirmation. |
| `editorlm_add_ocr_language` | Requests a signed OCR-language package such as French; it neither changes defaults nor processes a source. |
| `editorlm_project_status` | Returns account snapshot, registered/processed/mapped counts, completion, path collisions, embeddable count, and index state. |

### Embedding and retrieval

| Tool | Purpose and behavior |
| --- | --- |
| `editorlm_quote_embedding` | `mode: estimate` counts all selected complete input without account/index/quote creation; `mode: quote` saves a quote for changed input with allowance and expiry. Neither calls the provider. |
| `editorlm_embed_sources` | Executes one saved quote, sends only changed chunk text, checkpoints batches, recovers uncertain completion, and stores vectors locally. |
| `editorlm_embedding_status` | Reports indexed source/chunk counts, stale sources, model, and cached account snapshot. |
| `semantic_search_sources` | Filters ineligible/stale chunks before ranking, embeds a bounded query when needed, rechecks currentness, and returns results plus explicit excluded-source diagnostics. |

### Optional medical lookup

| Tool | Purpose and behavior |
| --- | --- |
| `search_impairment_schedule` | Searches structured Israeli impairment provisions or retrieves one provision as structured data, exact locally extracted source text, or both. It accepts only diagnosis/function/symptom/finding terms—never patient identity or narrative—and is visible only when the medical capability is enabled. |

### Project and source state

| Tool | Purpose and behavior |
| --- | --- |
| `editorlm_open_project_file` | Opens an existing safe workspace-relative file; Markdown uses the maintained RTF editor. |
| `editorlm_get_source_processing_status` | Read-only readiness inspection by default; `refresh` explicitly reconciles state. `detail` selects summary or full record. |
| `editorlm_read_source_text` | Reads bounded canonical line ranges or searches within one approved source, with exact locations, version, and continuation. |
| `editorlm_correct_source_text` | Publishes a complete approved correction for a direct-text source, preserving the original and invalidating derived summaries. |
| `editorlm_update_source_record` | Atomically reports versioned description, summary policy, summary paths/coverage, medical progress, and completion; tool stamps protected metadata and refreshes corpus. |
| `editorlm_update_corpus_map` | Retries map generation from the registry; does not accept arbitrary map content. |
| `editorlm_check_references` | Technically validates source/version/line/page links, anchors, duplicates, and delivery constraints; never claims evidence support. |

### Conversion, OCR, and visual review

| Tool | Purpose and behavior |
| --- | --- |
| `editorlm_extract_source` | Converts an approved source into canonical text, typed locations and format inventories; writes processing state and invalidates affected derived artifacts. Extraction does not approve coverage. |
| `editorlm_submit_source_coverage` | Publishes explicit version-bound coverage and alternative text with provenance; unknown content remains a gap. |
| `editorlm_start_source_ocr` | Starts asynchronous OCR, whole-source agent vision, or selected-page agent vision with validated page/language scope. |
| `editorlm_get_source_review_queue` | Unified page/visual queue with pending/unresolved filters and resolved history. Each occurrence retains its own decision and source identity. |
| `editorlm_open_source_page` | Opens an exact original PDF page in the local custom viewer. |
| `editorlm_get_rendered_source_page` | Returns a page/crop or `view_kind: sheet` navigation image; supports original assets and DOCX Writer derivatives with separate identities. Viewing records no review. |
| `editorlm_submit_source_page_review` | Records page review or up to 50 visual occurrence decisions atomically. `confirmed` is allowed only for OCR-mode pages; agent vision requires complete transcription or unresolved. |
| `editorlm_complete_source_review` | Requires every queue item, then atomically publishes reviewed canonical text and locations. |

### Estimates and delivery

| Tool | Purpose and behavior |
| --- | --- |
| `editorlm_build_evidence_pdf` | Builds an evidence packet and mapping from a validated approved selection file under the project. |
| `editorlm_finalize_document` | Converts delivery Markdown to managed HTML or PDF under `work/`. |
| `editorlm_finalize_word` | Creates or render-checks a DOCX using Word when available or the validated fallback; supports controlled open destination. |

### Managed guidance

| Tool | Purpose and behavior |
| --- | --- |
| `get_project_workflow` | Fetches the complete shared workflow with current optional-capability sections. |
| `get_project_tool_guide` | Fetches the complete platform-specific tool contract. |
| `get_skill` | Fetches one exact authorized complete managed skill and its declared references. |

The current local MCP server advertises 29 tools when the medical capability is enabled and 28 otherwise. Local acceptance and release/host acceptance are tracked separately.

## Managed Python tools

These source files live under `resources/project-shell/tools/` and are copied byte-for-byte into `.editorlm/tools/` during setup/update.

| File | What it does and how |
| --- | --- |
| `project_layout.py` | Shared layout-version and canonical evidence-path checks used by Python tools; kept in parity with TypeScript. |
| `runtime_guard.py` | Requires the configured private EditorLM runtime and rejects unsupported direct/source-tree execution. |
| `registry_state.py` | Python side of shared registry locking, fingerprinting, summary-policy invalidation, corpus rendering, and atomic state publication. |
| `html_source.py` | HTML extraction and bounded component inventory used by the shared extraction entry point. |
| `docx_source.py` | DOCX OOXML inventory, selected-view text, logical locations, visual occurrences and dependency identities; unrecognized content remains explicit. |
| `notebook_source.py` / `pptx_source.py` | Notebook/slide extraction and visual inventories; notebook code is never executed. |
| `office_renderer.py` | Isolated LibreOffice rendering with format-specific policies, source/environment provenance and private-copy preparation. |
| `visual_source_contract.py` / `source_coverage.py` | Versioned visual/coverage contracts and explicit completion gates, paired with TypeScript validators. |
| `extract-source.py` | Main converter for HTML, RTF, CSV, XLSX/XLS, PDF, DOCX, and PPTX; emits canonical text and format-aware locations, validates source version, and publishes state. |
| `ocr-source.py` | OCR/vision preparation and completion engine: renders pages, runs private Tesseract, parses TSV, scores anomalies, builds review queue, consumes corrections, and publishes canonical text only after complete review. |
| `render-source-page.py` | Renders safe page/crop/contact-sheet images from registered source snapshots; validates bounds, manages cache/leases, and limits output. |
| `build-evidence-pdf.py` | Transactional packet entry point: locks publication, snapshots exact sources, invokes assembly, publishes PDF/map pair, and recovers interrupted owned output. |
| `evidence_pdf.py` | Validates schema 3/4 selection, renders cover/index HTML, invokes LibreOffice, copies original pages, adds bookmarks/internal links, and verifies annotations/page signatures. |
| `finalize-document.py` | Validates `work/` Markdown, removes internal managed HTML, renders safe HTML, and converts to PDF with available managed renderer. |
| `finalize-word.py` | Uses Windows Word automation when available, otherwise Pandoc fallback; validates DOCX, template, open mode, PDF export, and review rendering. |
| `docx_creation.py` | Private Pandoc-output normalization used by active Word finalization; never a general in-place document repair tool. |
| `docx_validation.py` / `document_validation.py` | Read-only structural validation for existing/generated DOCX and HTML/PDF deliverables. |
| `local_document_links.py` | Bounded local reference inspection shared by delivery validators. |

## Source conversion details

`extract-source.py` chooses by registered extension and never uses filenames supplied outside the approved project root. It snapshots source hash/metadata before conversion and verifies it again before publication.

- HTML preserves headings, paragraphs, lists, tables, and links with anchor/location information.
- RTF uses deterministic local conversion.
- CSV records row/column locations and normalized cell text.
- XLSX/XLS records workbook sheet/cell/row/column locations and stable displayed values.
- Selectable PDF records page ranges and text.
- DOCX records body/table/textbox/story text, selected chart/diagram labels, component gaps and distinct visual occurrences with original logical locations. Writer pages are derivative locations, never original PDF pages. Resolved reviews require a verified occurrence mapping or eligible original-image review; changed evidence or Writer environment blocks readiness.
- PPTX records slides and element text.

Conversion publishes `parsed-text.txt`, `location-map.json`, registry state, and processing log. It does not summarize or embed; those remain agent/tool orchestration steps.

## OCR and visual review details

OCR is deliberately asynchronous. `start_source_ocr` launches a detached managed job and returns a processing state. The agent may start another separately approved source, then polls status. When ready, every queued page is visually inspected in batches of at most ten.

The queue is tied to a source SHA-256 and immutable page snapshots. Render requests must retain that version; a changed current source cannot replace the reviewed snapshot. Unknown item IDs are errors. Completion records every item; confirmed resolves OCR-mode items only, corrected supplies complete transcription, and unresolved preserves a limitation that blocks full readiness. Visual decisions use the same queue with separate occurrence IDs and publication contracts.

Tesseract output is a draft. The agent, not OCR confidence alone, decides the reviewed text. Handwriting uses the specialized transcription guidance. Unresolved content remains qualified and blocks full source completion/embedding until handled.

## Evidence packets and finalization

Evidence selection is a user-approved JSON manifest. The tool verifies every source hash and page, rejects duplicates and output outside `work/`, snapshots originals, creates cover/index pages, assembles original PDF pages without modifying them, adds internal navigation, and publishes a mapping under `.editorlm/knowledge/evidence/`. A PDF plus mapping is one transactional pair.

HTML/PDF finalization creates from Markdown or validates an existing supported deliverable without modifying it. Word finalization uses the active Word/Pandoc paths, private normalization and structural validation before publication; render-only validation does not repair the original. The retired Hebrew builder is no longer installed. Temporary files stay under `.editorlm/tmp/`; visual verification requires actual inspection of available rendered output.

## Safety and recovery

- Tools accept workspace-relative paths and independently enforce containment and role (`sources/`, `work/`, managed state).
- No tool accepts shell commands, URLs, credentials, arbitrary Python path, or an agent-supplied approval flag.
- The extension chooses the private runtime and fixed script path.
- Output is bounded and stderr is mapped to curated diagnostics.
- Long OCR has a 15-minute local tool timeout; evidence/finalization have operation-specific deadlines.
- Registry and evidence publication use locks and atomic replacement.
- Original sources are opened read-only and fingerprinted before/after material work.
- Managed scripts are product code copied on update; user projects must not patch them.

## Files and implementation

| File | Role |
| --- | --- |
| `src/mcp/server.ts` | Complete MCP protocol, JSON-RPC loop, tool schemas, argument validation, capability filtering, dispatch, and structured/text response wrapping. |
| `src/mcp/bridgeClient.ts` | Descriptor discovery, live-process/workspace selection, socket authentication, timeout handling, and typed bridge calls. |
| `src/integrations/editorLmBridge.ts` | Extension-side bridge server, secret/trust/host/workspace validation, hosted-client ownership, managed-tool dispatch, and safe error mapping. |
| `src/integrations/bridgeSecurity.ts` | Timing-safe secret equality. |
| `src/integrations/mcpRuntime.ts` | Retained versioned runtime installation/pruning. |
| `src/integrations/mcpSetupCheck.ts` | Actual configuration/runtime tool-discovery probe. |
| `src/integrations/nodeRuntime.ts` | Finds private SQLite-capable Node. |
| `src/tools/managedToolService.ts` | Safe subprocess boundary and TypeScript orchestration for all local Python operations. |
| `src/tools/renderedSourcePage.ts` | Rendering validation and MCP image result assembly. |
| `src/tools/evidenceSelection.ts` | Shared validation/diagnostic translation for evidence manifests. |
| `src/sources/sourceText.ts` | Canonical read/search/correction implementation behind source-text tools. |
| `src/sources/referenceChecker.ts` | Technical reference checker behind `editorlm_check_references`. |
| `src/embedding/*` | Project status, quote, embedding, index, and semantic search behind retrieval tools. |
| `src/gateway/*GatewayClient.ts` | Authenticated managed-service calls reached through the bridge. |
| `resources/project-shell/tools/*.py` | Installed local managed implementations listed above. |

## Adding or changing a tool

1. Define the public behavior and approval boundary in the managed tool guide/skill.
2. Add or change the schema and dispatch in `src/mcp/server.ts`.
3. Add typed bridge behavior only if the operation crosses into the extension host.
4. Implement validation and execution in a focused TypeScript service; use an installed managed Python asset only when document-runtime libraries require it.
5. Keep the Codex MCP allowlist in `codexMcpConfig.ts` synchronized.
6. If a Python asset changes, keep `projectAssets.ts`, private-runtime guards, Node/Python registry contracts, and package tests synchronized.
7. Add negative tests for path traversal, workspace mismatch, stale versions, untrusted workspaces, malformed output, interruption, and repeated calls.
8. Update managed guidance versions/catalog and release documentation.

## Local notebook and visual-source candidate (2.2.7)

The unshipped candidate registers `.ipynb` as a converted source and extracts stored cells, bounded text outputs and image assets without execution. `editorlm_extract_source.notebook_output_limits` controls re-extraction limits. `editorlm_get_rendered_source_page` accepts either a page/slide or a registered `asset_id`; the visual queue and submission tools record occurrence-specific decisions and publish qualified visual readings into versioned canonical text.

Notebook completion requires current visual coverage and the existing summary policy. Truncated text remains visibly marked and does not itself block completion; omitted content is not evidence. PPTX remains partial because the Impress/PowerPoint Hebrew comparison has not passed fidelity acceptance. SVG viewing is explicitly unavailable pending a safe Draw route. Slide/cell citations open the original file with a readable unit label, without invented fragments. These behaviors await installed-host acceptance and publication; the live service still uses catalog 63's interim PPTX rule.

## Public repository inspection and acquisition

The managed `editorlm-github-projects` skill uses existing Git/network tools for approved public-repository inspection and acquisition. Inspection stays under `.editorlm/tmp/`; approved evidence files retain relative paths under `sources/retrieved/github.com/<owner>-<repo>/` and record pinned provenance through `editorlm_update_source_record.fields.acquisition`. Source Processing owns conversion, summaries and embedding. The 2.2.9 client already bundles the envelope; local catalog 69 and signed core 2.2.0 activate it only after coordinated publication. Live-host/network acceptance and publication are still pending.

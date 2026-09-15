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
| `editorlm_quote_embedding` | Creates a local 15-minute quote for exact current sources/chunks; no provider request. |
| `editorlm_embed_sources` | Executes one saved quote, sends only changed chunk text, checkpoints batches, recovers uncertain completion, and stores vectors locally. |
| `editorlm_embedding_status` | Reports indexed source/chunk counts, stale sources, model, and cached account snapshot. |
| `semantic_search_sources` | Embeds a bounded query when not cached, ranks local vectors, and returns compact source/location pointers and excerpts. |

### Optional medical lookup

| Tool | Purpose and behavior |
| --- | --- |
| `search_impairment_schedule` | Searches structured Israeli impairment provisions or retrieves one provision as structured data, exact locally extracted source text, or both. It accepts only diagnosis/function/symptom/finding terms—never patient identity or narrative—and is visible only when the medical capability is enabled. |

### Project and source state

| Tool | Purpose and behavior |
| --- | --- |
| `editorlm_open_project_file` | Opens an existing safe workspace-relative file; Markdown uses the maintained RTF editor. |
| `editorlm_get_source_processing_status` | Reconciles and returns current registered state for one source or aggregate readiness. |
| `editorlm_get_source_record` | Returns one validated registry record when status is insufficient. |
| `editorlm_read_source_text` | Reads bounded canonical line ranges or searches within one approved source, with exact locations, version, and continuation. |
| `editorlm_correct_source_text` | Publishes a complete approved correction for a direct-text source, preserving the original and invalidating derived summaries. |
| `editorlm_update_source_record` | Atomically reports versioned description, summary policy, summary paths/coverage, medical progress, and completion; tool stamps protected metadata and refreshes corpus. |
| `editorlm_update_corpus_map` | Retries map generation from the registry; does not accept arbitrary map content. |
| `editorlm_check_references` | Technically validates source/version/line/page links, anchors, duplicates, and delivery constraints; never claims evidence support. |

### Conversion, OCR, and visual review

| Tool | Purpose and behavior |
| --- | --- |
| `editorlm_extract_source` | Converts one approved supported non-visual source into canonical text and location map. |
| `editorlm_start_source_ocr` | Starts asynchronous OCR, whole-source agent vision, or selected-page agent vision with validated page/language scope. |
| `editorlm_get_source_review_queue` | Returns the pending page-review manifest after OCR/vision preparation. |
| `editorlm_get_source_unresolved_pages` | Returns unresolved records after completed review for user completion. |
| `editorlm_open_source_page` | Opens an exact original PDF page in the local custom viewer. |
| `editorlm_get_rendered_source_page` | Returns one registered source page/region image with source/page/version/hash metadata. |
| `editorlm_get_source_contact_sheet` | Returns a page-navigation sheet; it is not transcription evidence. |
| `editorlm_submit_source_page_review` | Records one complete confirmed, corrected, or unresolved reviewed page, optionally qualified as user-supplied. |
| `editorlm_complete_source_review` | Requires every queue item, then atomically publishes reviewed canonical text and locations. |

### Estimates and delivery

| Tool | Purpose and behavior |
| --- | --- |
| `editorlm_estimate_embedding_tokens` | Counts deterministic chunks/tokens for completed sources without sending provider data. |
| `editorlm_build_evidence_pdf` | Builds an evidence packet and mapping from a validated approved selection file under the project. |
| `editorlm_finalize_document` | Converts delivery Markdown to managed HTML or PDF under `work/`. |
| `editorlm_finalize_word` | Creates or render-checks a DOCX using Word when available or the validated fallback; supports controlled open destination. |

### Managed guidance

| Tool | Purpose and behavior |
| --- | --- |
| `get_project_workflow` | Fetches the complete shared workflow with current optional-capability sections. |
| `get_project_tool_guide` | Fetches the complete platform-specific tool contract. |
| `get_skill` | Fetches one exact authorized complete managed skill and its declared references. |

The MCP server advertises 32 tools when the medical capability is enabled and 31 otherwise.

## Managed Python tools

These source files live under `resources/project-shell/tools/` and are copied byte-for-byte into `.editorlm/tools/` during setup/update.

| File | What it does and how |
| --- | --- |
| `project_layout.py` | Shared layout-version and canonical evidence-path checks used by Python tools; kept in parity with TypeScript. |
| `runtime_guard.py` | Requires the configured private EditorLM runtime and rejects unsupported direct/source-tree execution. |
| `registry_state.py` | Python side of shared registry locking, fingerprinting, summary-policy invalidation, corpus rendering, and atomic state publication. |
| `extract-html.py` | Specialized deterministic HTML extraction with cleaned text, link destinations, headings/anchors, locations, registry/log publication. |
| `extract-source.py` | Main converter for HTML, RTF, CSV, XLSX/XLS, PDF, DOCX, and PPTX; emits canonical text and format-aware locations, validates source version, and publishes state. |
| `ocr-source.py` | OCR/vision preparation and completion engine: renders pages, runs private Tesseract, parses TSV, scores anomalies, builds review queue, consumes corrections, and publishes canonical text only after complete review. |
| `render-source-page.py` | Renders safe page/crop/contact-sheet images from registered source snapshots; validates bounds, manages cache/leases, and limits output. |
| `build-evidence-pdf.py` | Transactional packet entry point: locks publication, snapshots exact sources, invokes assembly, publishes PDF/map pair, and recovers interrupted owned output. |
| `evidence_pdf.py` | Validates schema 3/4 selection, renders cover/index HTML, invokes LibreOffice, copies original pages, adds bookmarks/internal links, and verifies annotations/page signatures. |
| `finalize-document.py` | Validates `work/` Markdown, removes internal managed HTML, renders safe HTML, and converts to PDF with available managed renderer. |
| `finalize-word.py` | Uses Windows Word automation when available, otherwise Pandoc fallback; validates DOCX, template, open mode, PDF export, and review rendering. |
| `build_hebrew_docx.py` | Builds mixed Hebrew/English DOCX content from Markdown into a template, preserving styles, bidirectional runs, numbering, and package structure. |

## Source conversion details

`extract-source.py` chooses by registered extension and never uses filenames supplied outside the approved project root. It snapshots source hash/metadata before conversion and verifies it again before publication.

- HTML preserves headings, paragraphs, lists, tables, and links with anchor/location information.
- RTF uses deterministic local conversion.
- CSV records row/column locations and normalized cell text.
- XLSX/XLS records workbook sheet/cell/row/column locations and stable displayed values.
- Selectable PDF records page ranges and text.
- DOCX records paragraphs/headings/tables and document locations.
- PPTX records slides and element text.

Conversion publishes `parsed-text.txt`, `location-map.json`, registry state, and processing log. It does not summarize or embed; those remain agent/tool orchestration steps.

## OCR and visual review details

OCR is deliberately asynchronous. `start_source_ocr` launches a detached managed job and returns a processing state. The agent may start another separately approved source, then polls status. When ready, every queued page is visually inspected in batches of at most ten.

The queue is tied to a source SHA-256 and immutable page snapshots. Render requests must retain that version; a changed current source cannot replace the reviewed snapshot. Corrections are append-only JSONL records with unique item IDs, except a previously unresolved item may receive one later full correction. Completion requires each queued item to be resolved as confirmed, corrected, or unresolved.

Tesseract output is a draft. The agent, not OCR confidence alone, decides the reviewed text. Handwriting uses the specialized transcription guidance. Unresolved content remains qualified and blocks full source completion/embedding until handled.

## Evidence packets and finalization

Evidence selection is a user-approved JSON manifest. The tool verifies every source hash and page, rejects duplicates and output outside `work/`, snapshots originals, creates cover/index pages, assembles original PDF pages without modifying them, adds internal navigation, and publishes a mapping under `.editorlm/knowledge/evidence/`. A PDF plus mapping is one transactional pair.

HTML/PDF finalization starts from Markdown under `work/`. Word finalization can use a protected starter/template and Windows Word's HTML import, then save/export and render for review. The fallback produces DOCX through Pandoc and the managed Hebrew builder. Every path and format is validated; temporary files stay under `.editorlm/tmp/`.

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

> Archived on 2026-09-24. Historical plan/evidence; current behavior is described in the [Project Book](../../Project_Book/00_README.md). Remaining work is tracked in the active planning documents; this archive does not claim unresolved acceptance passed.

# 08A — Tool description revision

Status: **approved and implemented in client 2.5.14 on 23.09.2026; final live-host acceptance remains pending.** No separate index was added. The managed router discovers tools before loading workflow; descriptions have a 1,900-character ceiling based on the reported Claude configuration. Companion [08](08_Tool_Contract_Error_Reduction.md) records behaviour changes and verification. The earlier Low/High comparison remains cancelled; a new current-versus-baseline Osmo comparison was requested after release, as recorded in 08.

## Implementation measurements and acceptance status

All 30 source-catalog descriptions now start with the purpose sentences below. The real stdio server's `tools/list` response is tested under both host modes for purpose, encoding and length; generated AGENTS.md and CLAUDE.md are tested for discovery ordering. These are transport/template tests, not observed model behaviour.

| Measure (all 30 tool descriptions only) | Before | After |
| --- | ---: | ---: |
| Characters | 14,704 | 18,535 |
| Tokens (`tiktoken`, `o200k_base`) | 2,596 | 3,441 |

The increase is **3,831 characters (26.1%) / 845 tokens (32.5%)**, not the early approximately 10% estimate. These totals exclude parameter schemas and do not mean every definition is loaded at once. On-demand loading limits actual context cost to the definitions requested; Codex metadata listing prints only purpose sentences. No separate guide or unconditional repeat listing was added.

Longest descriptions: `update_source_record` 1,849; `check_references` 1,820; `submit_source_page_review` 1,594; `semantic_search_sources` 1,239; `get_rendered_source_page` 1,047 characters. Per-tool before/after counts: `.test-runtime/08-description-measurements.json`.

**Remaining acceptance:** the current live Codex `ALL_TOOLS` was inspected again and still contains the previous installed definitions (29 exposed tools); `.test-runtime/08-existing-host-observation.json` records this explicitly. No claim is made that the final descriptions have reached that session. Fresh Codex/Claude model sessions must still verify final visibility, the exact router instruction, and recovery after compaction. The earlier Claude evidence remains in `.test-runtime/08-claude-probe/`; no new live Claude run or installer release is claimed.

## 1. What each host actually shows the agent (verified 23.09.2026)

**Codex (observed code-mode sessions).** The model discovers EditorLM entries by filtering `ALL_TOOLS` inside `exec` and printing matches. Each entry carries the tool description and a generated TypeScript declaration. The current session independently confirms that numeric limits, patterns and defaults are absent from those declarations. Property-description retention is inconsistent: both `update_source_record` and `submit_source_page_review` lose even their top-level `version` descriptions, while `submit_source_coverage` retains the nested `source_location` description. Do not generalize this renderer's behaviour to every host/version or treat top-level properties as a guaranteed carrier. Examples from the earlier runs:
- `limit?: number;` in the review queue: no maximum 50, no default 20 (→ T01).
- `max_chars?: number; max_lines?: number;`: no 40,000/1,000 (→ T02).
- `approval?: { contexts: Array<string>; id: string; … }`: the contexts description and the id pattern are invisible (→ T05, T07).
- The declaration of `update_source_record` carries no property comments; some rules are still visible in its tool description. A missing nested description does not imply that the rule is absent everywhere.

**Claude Code (live probe by the separate reviewer; saved evidence inspected independently on 23.09.2026).** Evidence: [probe README](../../../.test-runtime/08-claude-probe/README.md), [e1](../../../.test-runtime/08-claude-probe/e1.jsonl), [e2](../../../.test-runtime/08-claude-probe/e2.jsonl), [e6](../../../.test-runtime/08-claude-probe/e6.jsonl), [e7](../../../.test-runtime/08-claude-probe/e7.jsonl), [e8](../../../.test-runtime/08-claude-probe/e8.jsonl), all local diagnostics outside Git. The server `probe.cjs` serves the 29-tool snapshot in `tools.jsonl`, copied byte-for-byte from `.test-runtime/08-tools-list.jsonl`; the original configs retain their cloud paths, while `mcp.local.json` points to the local server for a future replay. See README for replay preparation and limitations. Inspection confirms the recorded calls and synthetic responses; it is not a new Claude run. The upfront-loading and truncation observations remain README-only console reports, not preserved raw results. The aborted `.test-runtime/08-claude-contract-probe/` attempt is unrelated evidence and must not be used to substantiate these results.
- In one tested configuration only tool **names** were in context; the model loaded a tool's definition through tool search. With `ENABLE_TOOL_SEARCH=auto` the reported run loaded definitions upfront. Record the exact configuration rather than calling names-only loading a universal default.
- A loaded definition is complete: nested property descriptions, patterns, maxima and defaults were all visible (e.g. `limit` max 50/default 20, the `approval.id` pattern, the `approval.contexts` description).
- **Console-only truncation observation:** with CLAUDE_CODE_MAX_MCP_DESCRIPTION_LENGTH unset, the reviewer reports a 2,048-character description cutoff and `[truncated]`, while a long property description remained visible. The README also reports a 4096 override in that cloud environment and a binary default of 2048. Neither the console output nor the binary inspection is preserved here; retain 1,900 as a conservative design ceiling and capture a raw truncation/delivery check during implementation validation.
- **No client-side validation:** `limit: 100` and `approval.id: "approved-a.pdf"` reached the server unchanged. 08 W1 is required for Claude Code as well.
- In the reported response probe the model received `structuredContent` when present rather than `content`; preserve the complete workflow body there and keep the text fallback for the other host.
- Asked to read the whole text and the whole queue in as few calls as possible, Claude chose exactly `max_chars: 40000`, `max_lines: 1000` and `limit: 50`. This run supports the value of visible constraints; it does not establish that visibility is the sole cause of T01/T02 or that a model will always obey visible limits. Keep W1/W2 for both hosts.
- Side observation: the model flagged `get_project_workflow`'s "Follow it without reproducing it" as a possible embedded instruction against the user when the user asked to quote the result. Not changed here; noted for the guidance owner.

Separate tool discovery from the full call contract; do not assume identical loading behaviour across hosts. Consequences:
1. **The first sentence must state the purpose**, because Codex models filter by name and often print or read only the start.
2. **Put the concise call-critical rules in the tool description itself.** Schema keywords remain authoritative for validation (08 W1). Property comments are useful supplements, not a guaranteed carrier.
3. Preserve useful property descriptions, but do not duplicate every schema constraint in prose. Verify visibility using actual host entries, not a locally invented approximation of their renderer.

## 2. Editing rules

- Add only what an agent needs to form a valid call or avoid a wrong one: limits, defaults that change behaviour, which values go with which mode, and what must exist before the call.
- No method advice, no repetition of skills or Workflow, no restating what the TS declaration already shows (names, types, enums, required).
- Fix inaccurate or contradictory wording.
- All 30 opening sentences are in scope, plus the targeted contract clarifications below. The previous +10% / 13-tools estimate is withdrawn. Measure the final merged descriptions and actual host entries; see section 5. No blanket prose transcription of the schema and no new detailed Tool Guide.

## 3. Cross-cutting fixes

- **Encoding.** Two descriptions contain double-encoded UTF-8: `findingâ€”never` (`search_impairment_schedule`) and `0â€“1` (`renderCropSchema`). Replace them with the intended dash. Add a test that no description contains known mis-encoding patterns (`â€`, `Ã`, `Â`, U+FFFD); correct Unicode already in use (such as `1–20`) stays allowed.
- **Version objects.** Keep the short property instruction `Copy the returned version object unchanged, all fields included.` where appropriate, without repeating it within a property description. Critical exceptions and the page `reviewRevision` requirement also belong in the tool description.

## 4. Changes per tool (final wording)

Only changed parts are shown. "Tool:" replaces the whole tool description; "`prop`:" replaces or adds that top-level property description.

### `editorlm_read_source_text`
- `max_chars`: `Character budget; see tool description for defaults and caps. Response size may stop a read earlier.` (with 08 W2)
- `max_lines`: `Line budget; follow returned continuation.`
- `location`: append `Line bounds may narrow the selected location.` (The implementation intersects the two; they are not mutually exclusive.)
- `query`: `Literal, case-sensitive search within the selected range, with context_lines around matches.`
- Tool: drop the last sentence `Check text provenance and any superseded correction before reuse.` (unclear what to check; provenance is returned per line as a qualification).
- Tool: append `Budgets default to 20000 characters and 300 lines; max_chars must be at least 1000 and max_lines at least 1. Larger budgets are capped at 40000 characters and 1000 lines. Follow continuation unchanged. Search context_lines is 0-10, default 2.`

### `editorlm_get_source_line_metadata`
- Tool: `Return exact original locations and identity-bound links for 1-20 canonical line numbers or ranges. Total covered lines per request: at most 500, or 100 when the supplied version is no longer current. detail: links returns locations and links; full (default) adds mapping ranges and available provenance/qualifications, not ordinary line text. Copy the complete saved version unchanged. If versionStatus is "changed", returned locations and currentLineTexts describe current lines with the same numbers, which may not match the relied-on passage. Do not cite through them: refresh the summary or reading, then look up again.`
  - Replaces the sentence "With an older version … returns current metadata and current line text so it can be compared before citation", which invites comparing and citing instead of refreshing (contradicts plan 07).
  - The response's own `limitation` text (`sourceText.ts` 243, "compare them before relying on or citing this passage") must change to the same rule; see 08 W3. Otherwise the description and the response contradict each other.

### `editorlm_correct_source_text`
- Tool: `Publish complete corrected text for one direct text source (text, Markdown, code, CSV, structured text) as a derived canonical file. text must be the complete file, not a fragment. Preserves the original and invalidates summaries. Not for PDF, image or OCR sources: correct OCR pages with editorlm_submit_source_page_review.`

### `editorlm_update_source_record`
- Tool (complete final description, including the opening; 1,849 characters):
  `Save descriptions, summary registration, approvals and identity decisions in a source record. Results: description, generalSummaryPath, context, complete, summaryComplete. A registered summary must exist at summaryPaths.combined with [L1] or [L1-L2] references and no progress marker; context names its Project Subject context, or general. Completion needs canonical readiness and description. approval alone records explicit user words, never inferred consent: id is project-unique per source, 1-128 letters/digits/_/-, first alphanumeric; reuse only for an identical retry. contexts contains registered context-summary IDs, [] for combined, never a label; requestQuote is exact user wording. identityResolution alone omits version. contextSummary alone registers an approved later context at contexts/<id>.md after a combined summary exists; it does not block primary readiness. Law waiver: summaryRequirement, description and complete together, no summary/context; support with classification ranges or exact userRequestQuote. Omit summaryRequirement.sourceSha256/decidedAt; the tool stamps them. acquisition may stand alone or accompany compatible navigation fields, never approval/identityResolution: HTTP(S) sourceUrl and matching acquiredSourceSha256; GitHub also needs repositoryUrl, commitSha, repositoryPath and a commit-pinned URL. No credentials; saved provenance is immutable. Copy the complete current version, except identityResolution. On stale rejection recheck affected evidence; only an approval-only canonical republication with unchanged sourceId/versionId/sourceSha256 permits copying fresh status. Preserve valid maintainOnUpdate scope; new scope or required remapping needs approval. Lifecycle tools own conversion, review, coverage and embedding; never write these here or edit the registry. Saves regenerate the Corpus Map.`
- `version`: `Copy the complete current version; omit for identityResolution. Follow the tool description's stale-version rules.`
- `fields`: `Use the call forms and approval/acquisition rules in the tool description.`
- Nested `approval.id`, `approval.contexts`: retain the precise schema descriptions for hosts that expose them.

### `editorlm_get_source_processing_status`
- `detail`: `summary (default) or record; record requires one source and returns the full record, version and summaryPaths.`

### `editorlm_submit_source_coverage`
- `results`: `Alternative results entering canonical text.`
- Keep the existing nested `source_location` description; the critical rule is also carried in the tool description below. Do not add duplicate descriptions for `domains` or `location_map_sha256`.
- Tool: append `Copy the complete version and locationMapSha256 from source status (null when no map exists). For a result with no precise location, use source_location document; never invent a page or cell.`

### `editorlm_start_source_ocr`
- `mode`: `Choose OCR or agent transcription preparation as described above.`
- Tool: append `Default mode ocr performs OCR; agent_vision prepares all pages, agent_vision_pages only the listed pages. Correct OCR errors through page review, not route changes.`

### `editorlm_get_source_review_queue`
- `limit`: `Items per page; see tool description for default and cap.`
- Tool: append `limit is at least 1, default 20, capped at 50; follow nextCursor unchanged. Copy the complete returned version, including reviewRevision, into page submissions.`

### `editorlm_submit_source_page_review`
- Count clarification from the implementation review: off-queue decisions do not add original mandatory queue items. Published `unresolved` decisions increase `ocrUnresolvedCount` and block source completion until resolved. They appear under `status: unresolved`; corrected decisions appear under `view: history`. Both carry `agentInitiated: true` and the latest `decisionHash`. History remains resolved-only. The real MCP/Python regression verified visibility before the follow-up added these markers; the reported empty-queue dead end did not reproduce.

- Tool (complete final description including W6 and the opening; 1,594 characters; do not append W6 again):
  `Record one review decision for a page, visual item or proposal. Copy the complete queue version. page (default) requires reviewRevision: confirmed only for queued OCR; corrected needs complete page reviewed_text; unresolved needs note. text_origin: original_verified, or user_supplied_unverified for corrected only. Non-queued OCR/agent-vision page IDs are page- plus the physical 1-based page padded to at least four digits, e.g. page-0007; selectable pages are excluded. To replace a decision use supersedes, its latest hash from submission or review_already_submitted, and note the error; never replace user-supplied text. When you find a material OCR error, submit corrected (unresolved if unreadable) with an error note even off-queue, then call editorlm_complete_source_review to publish. No duty to inspect unflagged pages. visual: element_id or items batch (1-50); every decision needs note and current location_map_sha256. reviewed needs reviewed_text (max 16000) and text_origin visual_transcription or visual_description; not_material needs its reason in note. Both need mapping; PDF uses original_pdf. unresolved/deferred take no mapping, text or text_origin. deferred is only for optional PDF vector suggestions, never mandatory appearance or DOCX/XLSX. proposal (non-PDF): suggested needs context_id, exact location (or L1-L2), finding; declined needs returned item_id and exact user request_quote. Proposal decisions are not review evidence. Visual text is agent-reported transcription/description and invalidates affected summaries; validation does not establish semantic truth.`
- Add the `supersedes` schema/property description specified in 08; the rule is already present in the tool description.
- `item_id`: `Queue itemId, or the non-queued physical-page ID described above.`
- `version`: `Copy the queue's version object unchanged; for item_type page it must include reviewRevision.`

### `editorlm_complete_source_review`
- Tool: `Publish the reviewed OCR/agent-vision text of one source. Requires a submitted decision for every queued page item; otherwise returns the pending items and changes nothing. For PDF, retains verified same-source whole-page appearance decisions; transcription completion alone does not resolve pending appearance or attachment coverage.`

### `semantic_search_sources`
- `scope`: `Registered source paths beneath sources/ to search; omit to search all eligible sources.`
- `limit`: `Maximum returned results; bounds and default are in the tool description.`
- Tool: append `limit is 1-20, default 8; omit scope to search all eligible sources.`

### `search_impairment_schedule`
- Fix the broken dash; `limit`: `Maximum returned results; bounds and default are in the tool description.`
- Tool: append `limit is 1-20, default 8.`

### `editorlm_open_project_file`
- Tool: append `If the host cannot open files, report the path for the user; do not claim it was opened.`

## 5. Tool discovery and description length

**No separate index.** The observed Claude configuration exposes tool names and uses tool search for deferred definitions; another tested configuration loads definitions upfront. Codex exposes `ALL_TOOLS` with each name and description. The generated index in the workflow response, proposed earlier, is withdrawn; nothing is added to the workflow response or `PROJECT_MAP.md`.

**Independent Codex discovery check (23.09.2026).** A real `functions.exec` call filtered the current `ALL_TOOLS` by `mcp__editorlm__` and printed every name plus its first description sentence. It returned all 29 exposed EditorLM tools, no tool execution and no missing rows: 4,054 characters as LF-separated `name: sentence` lines, versus 34,048 characters for the full host entries including declarations. The medical capability is absent in this session; 30 is the source catalog count, not a required live count. Seven current first sentences exceed 120 characters (longest 235), supporting the purpose-first rewrite. Evidence: `.test-runtime/08-codex-discovery-probe.json` (local diagnostic, not a project artifact). This verifies discovery now, not instruction retention after compaction.

**Claude Code discovery check (23.09.2026, Claude Code 2.1.280, synthetic task and server, draft CLAUDE.md).** In e7 ("summarize sources/claim.pdf") the agent loaded and called the workflow, then selected five additional definitions through ToolSearch but invoked only get_source_processing_status and read_source_text. It printed no tool list. In e8 the explicit request for descriptions led it to select all 29 definitions. Thus do not require a descriptions listing in Claude startup; use names and fetch definitions as needed. The saved draft still puts workflow loading first, so e7/e8 do not validate the revised router ordering below. Evidence: [e7](../../../.test-runtime/08-claude-probe/e7.jsonl), [e8](../../../.test-runtime/08-claude-probe/e8.jsonl). The server log contains portions of e7 and e8; earlier calls are corroborated by tool-use and tool-result pairs in their Claude streams.

Reproducible metadata-only expression for this Codex host (no new product tool or runtime):

```javascript
const rows = ALL_TOOLS.filter(t => t.name.startsWith('mcp__editorlm__')).map(t => {
  const description = t.description.split('\n\nexec tool declaration:')[0];
  const purpose = description.match(/^.*?[.!?](?:\s|$)/s)?.[0].trim() ?? description;
  return `${t.name}: ${purpose}`;
});
text(rows.join('\n'));
```

Match sentence-ending punctuation followed by whitespace/end, not the first dot: current descriptions contain filenames such as `.delivery.md`. Read full definitions only for selected tools; listing purposes does not load every call contract.

**Discovery instruction** in the managed `AGENTS.md` template (`resources/project-shell/AGENTS.md`, refreshed through the existing managed-asset path), replacing the inaccurate `The MCP tool catalog already provides tool descriptions and schemas.`:

`Before the first EditorLM call, discover its available tools: in Codex, print mcp__editorlm__ names and first description sentences from ALL_TOOLS; in Claude Code, use the available names and tool search when definitions are deferred. Read each tool's full available definition before first use; rediscover if no longer in context.`

Place this discovery instruction before the startup get_project_workflow call; otherwise the first required tool call precedes discovery. The managed asset path renders AGENTS.md for Codex and CLAUDE.md for Claude Code (`src/project/projectAssets.ts`). Verify both generated routers. Do not claim persistent AGENTS.md visibility in both hosts or across compaction: this probe did not test that. Existing workflow-reload guidance stays; discovery is repeated only when the names/definitions are no longer in context, not before every call.

**Remaining discovery validation.** The Codex metadata experiment exercised the intended listing logic, not an agent obeying the exact final router sentence. Claude e7/e8 used an earlier draft with different startup ordering. Neither experiment tested compaction. During implementation validation, run a bounded synthetic task under the final generated router in each host, verify definition retrieval before first use and the expected host-specific discovery behaviour, then check recovery after context compaction. Record whether instructions/definitions remain available or are rediscovered; do not assume persistent memory. Do not add another guide or unconditional repeated listing to compensate for an untested assumption.

**Opening sentences.** The first sentence of every description states the tool's purpose (at most 120 characters), because that is what a listing shows. Use the sentences below; keep every contract clause of the former opening in the rest of the description (in particular `finalize_document`'s `work/<document-id>.delivery.md` input and non-rewriting validation, `finalize_word`'s converted citations/no internal version metadata, `get_rendered_source_page`'s ten-page sheet limit, `correct_source_text`'s direct-text formats, `read_source_text`'s current-summary/verification use condition).

| Tool | Opening sentence |
| --- | --- |
| `get_project_workflow` | Load the project workflow; call it at session start and again after context loss. |
| `get_skill` | Load the core instructions of one EditorLM skill. |
| `get_skill_reference` | Load a reference declared by the loaded skill core. |
| `editorlm_project_status` | Report account allowance and project corpus, embedding and completion readiness. |
| `editorlm_manage_capabilities` | Inspect, install, enable, disable, update or repair EditorLM capability packages. |
| `editorlm_add_ocr_language` | Request an additional OCR language package. |
| `editorlm_open_project_file` | Open a project file for the user in VS Code. |
| `editorlm_get_source_processing_status` | Report per-source readiness, version, pending work and next action. |
| `editorlm_extract_source` | Queue text extraction of one supported source. |
| `editorlm_start_source_ocr` | Queue OCR or agent-vision preparation for one PDF or image source. |
| `editorlm_submit_source_coverage` | Publish coverage decisions and alternative results for content the extractor cannot represent. |
| `editorlm_update_source_record` | Save descriptions, summary registration, approvals and identity decisions in a source record. |
| `editorlm_update_corpus_map` | Retry Corpus Map rendering after a source-record save reported refreshError. |
| `editorlm_get_source_review_queue` | List pending page, visual and proposal review items of one source. |
| `editorlm_get_rendered_source_page` | View an image of a source page, frame, derivative or asset, with close-ups. |
| `editorlm_open_source_page` | Open one original PDF page for the user in VS Code. |
| `editorlm_submit_source_page_review` | Record one review decision for a page, visual item or proposal. |
| `editorlm_complete_source_review` | Publish the reviewed OCR or agent-vision text of one source. |
| `editorlm_read_source_text` | Read or search numbered canonical text of one source. |
| `editorlm_get_source_line_metadata` | Get original locations and links for canonical line numbers. |
| `editorlm_correct_source_text` | Publish complete corrected text of one direct text source (not OCR). |
| `editorlm_check_references` | Check references, versions and anchors in project Markdown documents. |
| `semantic_search_sources` | Search indexed source chunks by meaning. |
| `editorlm_quote_embedding` | Estimate or quote embedding cost for selected sources. |
| `editorlm_embed_sources` | Execute one saved embedding quote. |
| `editorlm_embedding_status` | Check embedding readiness and stale sources. |
| `search_impairment_schedule` | Search or retrieve provisions of the Israeli impairment schedule. |
| `editorlm_build_evidence_pdf` | Build an evidence PDF from an approved page selection. |
| `editorlm_finalize_document` | Create or validate an HTML or PDF deliverable. |
| `editorlm_finalize_word` | Create, prepare or render a Word (DOCX) deliverable. |

**Length ceiling.** The reported Claude Code probe observed a 2,048-character tool-description cutoff in its tested configuration. Keep every final tool description at or below **1,900 characters**, including its purpose sentence and all W6 text. The two long descriptions in section 4 are now consolidated below that limit, rather than postponing shortening to implementation. Retain call forms, required fields, limits/IDs, version rules, correction duty and evidence-status qualifications. Compress repetition first; never move the sole copy of a necessary rule to a property comment, which Codex may omit. Do not raise the host truncation limit. Test actual delivered descriptions as well as source lengths.

**Measure during implementation:** description characters per tool (before/after), the longest five, and one real host listing per host after the change.

**Implementation readiness (23.09.2026 review).** Ready to begin the combined 08/08A implementation. Remaining evidence limitations do not block coding: conservative description length and on-demand discovery are supported without assuming a universal host default. Before claiming completion, capture final-description visibility/no truncation, validate both generated router orderings and run the specified behavioural tests. This is a technical readiness conclusion, not a claim that implementation or release verification has occurred.

## 6. Tools with opening-only changes

`editorlm_manage_capabilities`, `editorlm_add_ocr_language`, `editorlm_project_status`, `editorlm_quote_embedding`, `editorlm_embed_sources`, `editorlm_embedding_status`, `editorlm_extract_source`, `editorlm_open_source_page`, `editorlm_get_rendered_source_page`, `editorlm_update_corpus_map`, `editorlm_build_evidence_pdf`, `editorlm_check_references`, `editorlm_finalize_document`, `editorlm_finalize_word`, `get_project_workflow`, `get_skill_reference`, `get_skill`. Their opening wording changes under section 5; preserve the existing contract clauses. This is not a claim that every schema constraint is visible in prose. `editorlm_check_references` carries the medical-evidence document format by an earlier decision; that format is not reopened here.

## 7. Tests

- No description in `tools` contains a mis-encoding pattern (`â€`, `Ã`, `Â`, U+FFFD); valid Unicode is allowed.
- Test the tool descriptions themselves for the critical budget, approval, version and mode rules above, with no dependency on property comments. Inspect actual Codex host entries after implementation, especially update_source_record and submit_source_page_review; verify the same contract in the actual Claude Code definition when that host is available. Never substitute a hand-built "Codex view" for this check. Preserve a bounded regression snapshot of the relevant host output, not an entire source corpus or conversation.
- Verify that visual submissions describe mandatory note for all statuses and the 16,000-character text limit; acquisition-only registration remains supported; stale-source guidance respects valid maintainOnUpdate scope; metadata full mode does not promise ordinary line text.
- Existing guidance tests that pin description text (`mcpGuidance.test.ts`) are updated for the changed sentences only.
- Every description's first sentence equals its table sentence (section 5), ends with a period and is at most 120 characters; opening rewrites keep the listed contract clauses.
- Every tool description is at most 1,900 characters.
- The router test checks discovery before the workflow call in both generated AGENTS.md and CLAUDE.md, and rediscovery only when context is missing. No new index is appended to workflow responses.
- Host acceptance includes the exact final router sentence and recovery after compaction as described in section 5. Distinguish source-template assertions from observed agent behaviour; report any unavailable compaction test explicitly.
- After implementation, inspect the installed Claude Code configuration (deferred or upfront definitions), verify critical schema fields and absence of `[truncated]`, and inspect one real Codex `ALL_TOOLS` listing. Do not require names-only startup as a universal invariant. Record sizes in the implementation report. No agent comparison experiment is required.

## Post-implementation live evaluation — 23.09.2026

The completed 2.5.15 Codex experiment is recorded in [08B](08B_Osmo_Comparison.md). Every session received the complete router, but two source workers printed all full tool definitions instead of the concise discovery list, causing aggregate clipping. One used read_source_text in the same cell that reprinted its definition, before the model could inspect it. The purpose-first descriptions and per-description ceiling therefore do not guarantee compliant discovery or complete aggregate output. All 78 inspected skill/reference/workflow deliveries were complete; no compaction occurred. New Claude execution and compaction recovery remain unverified. The approved separate-output follow-up belongs to the next release, and does not solve oversized individual tool results by itself.

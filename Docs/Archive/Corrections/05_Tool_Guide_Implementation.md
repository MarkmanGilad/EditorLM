> Archived on 2026-09-24. Historical plan/evidence; current behavior is described in the [Project Book](../../Project_Book/00_README.md). Remaining work is tracked in the active planning documents; this archive does not claim unresolved acceptance passed.

# 05 — Tool Policy and Topic Index: implementation record

Status: historical implementation from 2026-09-20 in the working tree, not yet committed; package `2.4.4`, managed catalog `154`, main policy `1.1.3` (after follow-up 05a below). The approved 06B decision supersedes this mechanism for the next delivery: the Tool Guide is retired rather than shortened. This record preserves the work that exists until 06A performs the coordinated removal.

## Approved retirement — supersedes the future use of this mechanism

The replacement has no Tool Policy, Topic Index, topic documents, or `get_project_tool_guide` call. Each former rule has one home only: an MCP tool description/schema for that tool's contract; the owning skill/reference for an action-specific procedure; or `WORKFLOW.md` for exactly two cross-tool rules — managed work uses MCP only, and approval is explicit and scope-limited.

06A must remove the main guide and all six topics; `projectToolGuide` from `gateway/skill-service/manifest.json`; the service route, store, client, bridge, MCP registration, config allowlists and deadline handling for `get_project_tool_guide`; startup calls from the project-shell routers; health/smoke/deployment-snapshot handling; and all tests that name a guide file, topic, or response. `projectAssets.ts` has no Tool Guide installation path, so it needs no deletion. Update MCP descriptions before or in the same change, then remove the obsolete assertions. Do not retain a short policy document.

## Historical implementation result

`get_project_tool_guide` remains the only client-visible tool. Without `topic` it returns the compact **Tool Policy and Topic Index**; with one known topic it returns only that topic. The response always echoes `topic` (`null` for the index). The server returns `project_tool_guide_topic_unknown` as a distinct 404; malformed manifest records remain managed-content faults.

The index carries only cross-tool policy: version and continuation handling, evidence and approval rules, medical activation, native confirmation, visual verification/cost, grouped approval boundaries, and the six-topic loading index. It is 581 whitespace-delimited words / 4,214 characters before the shared protection wrapper. MCP descriptions and schemas remain authoritative for tool purpose, fields, values and result shapes.

The retained topic documents are deliberate intermediate homes, not a second schema layer. They contain procedure, product boundaries and cross-tool conditions that MCP cannot state. Schema-shaped duplication was removed. The next skills/reference revision may merge a topic into its owning reference, but must update the manifest, index and tests in the same change.

## Delivered mechanism

- `gateway/skill-service/manifest.json` declares six versioned topics under `projectToolGuide`; the main policy now requires client `2.4.4`.
- The service, gateway client, bridge and MCP schema accept optional validated `topic`; the client checks the returned identity and applies a separate `guide-topic` compatibility floor.
- Health and the production smoke check load every topic. The smoke suite now exercises 40 authenticated checks across two hosts and both capability contexts.
- Tests moved content assertions to the responsible topic. The delivery markers remain in `delivery-validation`; the PDF-link contract is tested from the Project Book rather than duplicated in the policy.

## Topic set

| Topic | Load before |
| --- | --- |
| `source-records` | Completion, summaries, approvals, identity or recovery actions. |
| `pdf-review` | PDF queue, OCR, images, vector proposals, attachments or original-page links. |
| `office-review` | DOCX/XLSX viewing and occurrence review. |
| `coverage-and-proposals` | Coverage fallbacks, linked images, transcriptions or optional proposals. |
| `search-and-embedding` | Quotes, scoped embedding or semantic search. |
| `delivery-validation` | Deliverable finalization or validation. |

## Verification

- `.test-runtime\\Scripts\\python.exe -m unittest discover -s gateway/skill-service -p 'test_*.py'`
- Focused TypeScript gateway, MCP, managed-content, asset and PDF-navigation tests.

The managed-service suite passes 147 tests. The focused TypeScript tests pass. A later full `npm run compile` is currently blocked by unrelated, already-dirty `src/sources/sourceText.ts` contract changes and their dependent tests; those errors do not involve the topic mechanism files.

The former scope excluded retiring `get_project_tool_guide` or moving its rules. That exclusion is superseded by the approved retirement above.

## Follow-up 05a — content lost in the trim (review of 2026-09-20; applied 2026-09-20, uncommitted)

This is a follow-up to the implementation above, not part of it: the mechanism and the trimmed policy are implemented; the restorations below are a separate, pending change. Method: the original guide at commit `903f341` (`gateway/skill-service/tool-guide/TOOL_GUIDE.md`, 4,657 whitespace-delimited tokens by `wc -w`, 35,693 bytes) was compared sentence by sentence with the current policy and topics (identical in `Docs/Archive/Corrections/Tool_Guide/` and `gateway/skill-service/tool-guide/`). For every removed sentence the alternative home was checked: the tool description or schema in `src/mcp/server.ts`, a skill or reference, a topic, `WORKFLOW.md` or the Project Book. Most removals are covered. The items below are not, or became misleading. Placement follows one test: a single tool's contract goes to that tool's description or schema; a rule that spans tools or states a product decision goes to the policy or a topic. Each description addition is one clause, within the section-5 boundary of completing a gap rather than absorbing the guide. Items the user's review (2026-09-20) reclassified are marked.

### A. Tool description or schema (`src/mcp/server.ts`)

| # | Lost content | Destination | Proposed wording |
| --- | --- | --- | --- |
| 3 | Check direct-text provenance and any superseded correction before reuse. | `editorlm_read_source_text` description | "Check the returned text provenance and any superseded correction before reuse." |
| 5 | A pending selected agent installation blocks unrelated package changes, including OCR languages; the agent must explain that the pending agent is retried or explicitly deselected first. | `editorlm_manage_capabilities` and `editorlm_add_ocr_language` descriptions | "While a selected agent installation is pending, other package changes (including OCR languages) are refused until it is retried or explicitly deselected." |
| 7 | Retrying an identical coverage submission is allowed only while its published revision remains current. | `submission_id` description in `editorlm_submit_source_coverage` | "Reuse the same submission_id only for an identical retry while the published revision is still current." |
| 8 | OCR page submissions carry the queue's review revision. | `reviewRevision` field description in `editorlm_submit_source_page_review` (currently undescribed) | "Copy reviewRevision from the current review queue; it changes after renames and republication." |
| 9 | In the `all` view proposals precede review items under one cursor; continue until `nextCursor` is null even when a page contains only proposals. (The `general` default of `context_id` is already in the schema — not repeated.) | `editorlm_get_source_review_queue` description | "The all view lists proposals before review items under one nextCursor; continue until it is null even when a page holds only proposals." |
| 10 | `optionalSuggestions.offeredPageCount` is the source of the combined vector-only proposal count. | `editorlm_get_source_review_queue` description (response fields) | "PDF vector-only rows are summarized in optionalSuggestions.offeredPageCount for one combined proposal per source." |

### B. Policy or topic

| # | Lost content | Destination | Proposed wording |
| --- | --- | --- | --- |
| 1 | A file under `sources/` opened with host file tools is not evidence (explicit sentence; the Osmo evasion case). | Policy, evidence rule | "A file under `sources/` opened with host tools is not evidence." |
| 2 | Never load the full location map (also pinned by `test_skill_store.py` line 305). | Policy, evidence rule | "Never invent a location, load the full location map or write a replacement lookup." |
| 11 | Never guess unreadable text. | Policy, evidence rule | append "or guess unreadable text". |
| 4 | Close-up rule lost two product decisions: selection by importance to the summary or conclusion, not OCR confidence; and the exemptions (immaterial, independently corroborated, already-resolved values). `visual-sources.md` line 60 refers to "the tool guide's one-call-per-value cost rule, including its exemptions", which currently do not exist. | Policy, visual-verification rule | "For other text, select values by importance to the summary or conclusion, not by OCR confidence; allow one close-up per value; skip immaterial, independently corroborated or already-resolved values and reuse resolved readings." |
| 6 | After an OCR language is installed, resume only the already-approved source with its source-specific language override. Reclassified by the user: the tool cannot know which source was approved, so this is policy, not a description of `editorlm_add_ocr_language`. | Policy, packages sentence | "After an OCR language is installed, resume only the already-approved source, passing the language as its source-only `languages` override." |
| — | Retained law files alone do not enable medical tools. Already in `source-processing/SKILL.md` line 22; kept in the policy as a cross-tool product limit (user's decision). | Policy, capabilities sentence | "Medical tools and skills require explicit project activation; retained law files alone do not enable them." |
| 12 | `search-and-embedding`: "Omit it only for sources approved in full" is wrong — `source_scopes` is omitted as a whole only when every selected source is approved in full; otherwise a fully approved source gets a `whole_source` entry beside the `source_locations` entries. The schema states this correctly; the topic contradicts it. | `search-and-embedding`, Scope and quotes | "Omit the whole object only when every selected source is approved in full; otherwise give a fully approved source a `whole_source` entry beside the `source_locations` entries." |
| 13 | `source-records`: "or a separate new source" dropped "without inherited approvals". Covered by the schema, but the consequence belongs next to the choice. | `source-records`, identity bullet | "or a separate new source without inherited approvals". |

### C. Verified as covered elsewhere (no action)

`item_type` values, mapping shapes and `whole_physical_page`, `text_origin` values, `null` in `selectedSourceId`, "omit page for one-page evidence", `review_element_id`, the `general` default of `context_id` — all in the schemas; "open every changed `work/` file" in `WORKFLOW.md` line 113; the `hebrew-docx-tool`/`evidence-pdf-tool` markers in `delivery-validation`; the 750 ms watcher batching, 60 s absence window and OCR threshold formula in the Project Book (chapters 5 and 06); the PDF-link URI contract in Project Book chapter 06. Reclassified here by the user's review: template adaptation not running in `render_only` (`finalize/references/docx-templates.md` line 35), the unavailable isolated HTML renderer (`finalize/SKILL.md` line 30), and the `rtf:4` shape/fallback picture limitation (`convertible-sources.md` line 16) are already covered and are not restored.

### Execution

Policy and topic changes (section B) are applied to both copies — `Docs/Archive/Corrections/Tool_Guide/` and `gateway/skill-service/tool-guide/` — so they stay identical, with the manifest versions of the policy and the touched topics bumped; description changes (section A) are code in `src/mcp/server.ts` with the corresponding assertion updates. Both are part of the same uncommitted working-tree change as the implementation above and go into its commit.

Applied 2026-09-20 (working tree, not committed): section B in `gateway/skill-service/tool-guide/` (policy `1.1.2` → `1.1.3`; `source-records` and `search-and-embedding` `1.0.0` → `1.0.1`; catalog `153` → `154`), with the `Docs/Archive/Corrections/Tool_Guide/` copies re-synced from the gateway files (they had drifted on the plan-04 line-metadata wording); section A as six one-clause additions in `src/mcp/server.ts` (descriptions of `editorlm_read_source_text`, `editorlm_manage_capabilities`, `editorlm_add_ocr_language`, `editorlm_get_source_review_queue`; field descriptions of `submission_id` and `reviewRevision`). Two assertion strings in `test_skill_store.py` (lines 251 and 302) follow the new policy wording. Verified: managed-service suite 147 tests OK under Python 3.12; `tsc --noEmit` clean; focused TypeScript tests pass except the `serverSkillAssets` test that spawns the system `python` (or `EDITORLM_TEST_SERVICE_PYTHON`) to run the managed-service suite: it fails when that interpreter lacks `httpx` (three deployment test modules fail to import) or is older than 3.12 (`PurePath.relative_to(walk_up=…)`); both were observed, and neither involves the changed files. The six description contracts are pinned in `test/mcpStage8.test.ts` (tool-surface test) so a future trim cannot drop them silently.

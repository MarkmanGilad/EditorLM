> Archived on 2026-09-24. Historical plan/evidence; current behavior is described in the [Project Book](../../Project_Book/00_README.md). Remaining work is tracked in the active planning documents; this archive does not claim unresolved acceptance passed.

# 08 — Implementation plan: tool-contract error reduction

Status: **completed and closed by user decision on 23.09.2026. W1–W9 and 08A were implemented in 2.5.14, with follow-up fixes deployed and published in 2.5.15.** It supersedes the proposal in [Tool_Contract_Error_Reduction_Proposal_HE.md](Tool_Contract_Error_Reduction_Proposal_HE.md), which remains as the evidence record. Every cause below was re-checked against the audit logs and the code on 23.09.2026, on top of client 2.5.13.

Precondition removed: the user cancelled the Astra Low/High comparison on 23.09.2026. No new tool, agent-management mechanism, migration, or limit increase.

## Closure — 23.09.2026

The user closed plan 08 as completed. The unimplemented separate-output router rule, its clipped-content recovery sentence and associated content/live-host checks are transferred to [plan 11](../../Corrections/11_Tool_Result_Aggregation_Plan.md), which now owns their implementation and acceptance. No remaining implementation is assigned to plan 08. Historical verification limitations remain recorded as limitations, not as passed checks; closure does not claim native Mac or compaction verification. Earlier pending-release statements below describe the 2.5.14 checkpoint and are superseded by the published 2.5.15 follow-up and completed comparison.

## Implementation verification — 23.09.2026 (historical checkpoint)

Deployment follow-up: production now runs commit `95c615fb` with catalog 163; live health, authenticated signed capability catalog and anonymous-access rejection passed. Windows 2.5.14 installation and its Codex MCP registration are confirmed. Fresh-session and compaction acceptance remain open. See the 23.09.2026 deployment entry in Project Book chapter 11 and `.test-runtime/08-deployment-check.json`.


W1–W9 and companion 08A are implemented on `main`. Client version is 2.5.14; cloud catalog and skill bodies are unchanged. At the user's request, the matching VSIX, Windows EXE and macOS ZIP were packaged under `release/candidates/`; isolated VSIX loading and Mac archive/shared-VSIX verification passed. Native installation and final host acceptance remain pending; installers have not been promoted or uploaded.

- The validator checks raw MCP arguments before routing and checks the entire published schema at startup. It omits supplied string values from errors, including arbitrary unknown field names; constraints and known schema paths remain visible.
- Read budgets clamp with `appliedLimits`; metadata errors count unique covered lines. Approval-only canonical republication gets specific retry guidance without relaxing identity/version validation.
- Page submissions retain append-only decision hashes; TS and Python agree on exact UTF-8 line hashing without LF/CRLF. Both preparation and ordinary source renaming preserve retained chain bytes. Existing unresolved-to-corrected and invalid-vision-confirmation repair paths remain compatible. User-supplied text cannot be replaced.
- Completion prechecks release the lock before Python; the authoritative Python precondition does not write a failure record. Tests exercise the real MCP router, service forwarding and Python CLI publication, including republication after completion.
- W8 reproduction is recorded above and in `.test-runtime/08-replay-result.json`. Fallback bridge diagnostics retain only error class, code and phase locally; no raw exception is exposed to the agent.
- Verification evidence: `.test-runtime/08-broad-tests.log`, `08-recheck.log`, `08-integration.log`, `08-python-final.log`, and `08-description-measurements.json`. Migration-containing test files are excluded under the repository's no-migrations instruction. The broad run initially found two obsolete expectations/mirrors and an unrelated local Python import-path defect in `regulationRetrieval.test.ts`; the explicit local test import path and affected assertions/mirror were corrected and rechecked.
- The subsequent packaging gate ran the full Node test command with a migration/legacy/upgrade name filter: **865 passed, 0 failed, 4 conditional skips** (869 selected tests), plus the service's 122 Python tests. The three new Python publication/retention/CLI tests passed separately. A transient Windows `EBUSY` in Mac-consent test cleanup was fixed with bounded removal retries; no product behaviour or assertion was bypassed. Final packaging log: `.test-runtime/08-package-release-final.log`.
- Generated Codex and Claude routers are tested for discovery before workflow loading. Final-description delivery and exact-router behaviour in freshly loaded model sessions, including compaction recovery, are still unverified; the existing Codex session exposes the old installed descriptions (`08-existing-host-observation.json`). Programmatic MCP transport checks are not a substitute for those observations. See 08A for measured overhead.

At this historical checkpoint, final host acceptance was pending. The subsequent 2.5.15 release and comparison are recorded below; unperformed checks remain unverified despite administrative closure.

## Original diagnostic evidence

Sources: `.test-runtime/plan14-host-codex-06-osmo-astra-mud8tyf3` (run A: 13 sources, four persistent workers, 66 failed calls counted from the successful start) and `…-mudawszx` (run B: one fresh agent per source, 90 failed calls so far), plus `host-tool-audit.jsonl` and `.editorlm/state/processing-log.jsonl` in each.

| ID | Failure | A | B | Proven cause | Unit |
| --- | --- | ---: | ---: | --- | --- |
| T01 | `invalid_review_filter` | 7 | 9 | Always `limit: 100`, while the maximum is 50. The message lists every filter. | W1, W2 |
| T02 | `Invalid source text range or limit` | 4 | 10 | `max_chars` 48k–90k (maximum 40,000) and `max_lines` 1,400–2,000 (maximum 1,000). | W1, W2 |
| T03/T04 | `Requested coverage exceeds 500/100 lines` | 9 | 1 | Links requested for a whole document. The 100-line cap applies when `versionStatus` is `changed`. | W3 |
| T05 | `Approval contexts must name existing…` | 13 | 12 | `contexts: ["Medical evidence classification"]`, a copy of the sibling `context` label. | W4 |
| T06 | `Approval ID already belongs to a different request` | 8 | 0 | One user request reported for several sources under one `id`. Approvals are keyed per project and bound to one `sourceId`. Run B used a new ID per source and never hit this. | W4 |
| T07 | `Invalid approval report` | 4 | 0 | All four IDs ended in `.pdf`. The ID pattern forbids `.`. This followed directly from T06. | W1, W4 |
| T09 | `Source version changed` (approval) | 1 | 0 | An approval-only report was sent while OCR republished (`canonicalRevision` 0). | W4 |
| T10 | `stale_ocr_state` | 2 | 9 | **All 11** omitted `version.reviewRevision`. It is not in `required`, and code compares it strictly. | W5 |
| T11 | `review_item_not_found` | 12 | 38 | **All 50** were whole-page `corrected` submissions for OCR pages never in the queue. The agent had visually found material OCR errors. Two route-change attempts for the same purpose were rejected as `Review route conflict`. There is no supported path: `correct_source_text` rejects OCR sources. | W6 |
| T14 | `managed_tool_failed` (`ocr-source.py`, exit 1) | 1 | 4 | **All 5** are `OCR review is incomplete; missing: page-…` in `processing-log.jsonl`. `complete_source_review` was called with pending items. The wrapper reports "no recognized cause". The failure is also written as `lastAttempt.outcome: failed`. | W7 |
| T13 | `acceptance_bridge_error` | 1 | 4 | **All 5** are `update_source_record` with `generalSummaryPath` + `context` + `complete: false`. Probable cause: the summary file does not exist yet. `existingProjectPath` then throws a plain `Error` with code `ENOENT`, which `publicError` cannot classify. Not yet reproduced. | W8 |
| T08 | `ocr_not_started` | 1 | 0 | The queue was read while OCR preparation was still running. | W9 |
| T12 | `acceptance_ui_unavailable` | 3 | 0 | Test bridge only. The message already says to report the path. | No change |

The schema states most of these limits, but the observed Codex declarations omit numeric limits, patterns and defaults; property-description retention varies, including loss of top-level descriptions in complex tools ([08A](08A_Tool_Description_Revision.md) §1). The server also lacks generic schema validation, although individual operations perform their own checks. Two complementary fixes follow: concise call-critical rules in tool descriptions, verified in actual host output (08A), and schema validation with precise errors and safe ceilings (W1, W2). Do not infer that all nested descriptions are always lost or that top-level comments always survive.

## Work units

### W1 — MCP argument validation against the published schema

- Add `src/mcp/argumentValidation.ts`: a validator for the JSON Schema subset used in `tool()` definitions.
  - Enforced constraints — every keyword the current `tool()` schemas use: `type` (including type arrays and `integer`), `enum`, `const`, `minimum`, `maximum`, `minLength`, `maxLength`, `pattern`, `format` (`uuid` is enforced; server.ts line 343), `minItems`, `maxItems`, `uniqueItems`, `required`, `properties`, `additionalProperties` (both `false` and a schema, e.g. the `oneOf` value schema at line 336), `minProperties`, `maxProperties` (line 334), `items`, `oneOf`.
  - Annotations, skipped: `description`, `default`.
  - A keyword in neither list fails at startup, so the validator never silently accepts an unchecked schema. A new `format` value is also unknown until it is implemented.
- Neither host validates for us: the 23.09.2026 Claude Code probe sent `limit: 100` and an `approval.id` with `.pdf` straight to the server (08A §1), and Codex does the same.
- In `callTool` (`src/mcp/server.ts`), validate `call.arguments` against the tool's `inputSchema` before the `switch`. Validate the raw arguments, before `reviewSubmissionArguments` or `renderedToolArguments` transform them.
- Error format: code `invalid_tool_arguments`, `publicMessage = true`, one message per first failing field, for example:
  - `fields.approval.id: must match ^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$ (letters, digits, "_" and "-" only; received "approved-medical-001-025.pdf").`
  - `limit: maximum is 50 (received 100).`
  - Echo received values only for numbers, enums and identifier-like strings of 80 characters or less. Never echo `requestQuote`, `reviewed_text`, `text`, `note`, `finding` or other free text.
  - For `oneOf`, list the accepted shapes.
- Where the schema and the implementation disagree, align the schema to the implemented contract. Do not loosen the validator.
- Existing tests: tests of valid behaviour pass unchanged; a failure there means the schema is wrong. Tests that expect an error whose contract changes on purpose are updated, and only those listed here:
  - `test/mcpStage8.test.ts` line 269: `semantic_search_sources` with `limit: 21` now expects `invalid_tool_arguments` with a `limit` message instead of `invalid_tool_request`. This tool is not clamped (W2 covers only three fields).
  - Any further expectation change found during implementation is added to this list, with its reason, before the test is edited.
  - Implementation audit: `mcpGuidance.test.ts` transport fixtures sent `fields` to read/status tools; those are invalid against their existing schemas. Remove that irrelevant fixture field for those tools, preserving all transport assertions. The update-record fixture retains fields.
  - `mcpStage8.test.ts` pins the complete `detail` schema; include its new 08A description. `sourceText.test.ts` changes comparison wording to refresh-before-citation and coverage errors to the named count/maximum contract (W3). `ocrReviewState.test.ts` separates missing reviewRevision from genuinely stale versions (W5).
  - `mcpStage8.test.ts` also pins the removed provenance sentence and superseded review wording; replace those assertions with 08A's approved prose checks. Transport fixtures remain otherwise unchanged.
  - `sourceRegistryState.test.ts` approval rejection assertions change from the old combined messages to project-unique IDs, `approval.requestQuote`, and unsupported-key errors (W4). The approved bootstrap mirror under `06_Skill_Delivery/bootstrap/AGENTS.md` follows the new router; cloud skill bodies and catalog versions do not change.

### W2 — Read budgets are ceilings, not errors

These three fields request "as much as allowed". Continuation already exists, so reduce oversized values instead of rejecting them:

- `get_source_review_queue.limit` → at most 50.
- `read_source_text.max_chars` → at most 40,000.
- `read_source_text.max_lines` → at most 1,000.

Changes:

- Remove `maximum` from these three schema properties and state the ceiling in their descriptions (text below).
- Keep `minimum`. In `sourceText.ts` `integer()`, apply `minimum 1000` to `max_chars` to match the schema.
- Clamp in `getSourceReviewItems`, in the `item_type: "all"` branch (`managedToolService.ts` 346) and in `readSourceText`. Report `appliedLimits: { field: applied }` in the response only when a value was reduced.
- Keep hard rejection for invalid pairs (`line_end < line_start`), non-integers and values below the minimum. Give each its own message naming the field. Split `integer()`'s single message into per-field messages.

### W3 — Metadata coverage errors (T03, T04)

In `normaliseLineRanges` (`sourceText.ts` 115), the error names the covered line count, the applicable maximum and its condition:

- `Requested coverage is 1,284 lines; the maximum is 500 per request. Split the ranges into several requests, or request passage endpoints only.`
- When the version changed: `…; the maximum is 100 because versionStatus is "changed" — refresh the relied-on summary or reading instead of retrieving more lines.`

The limits do not change. Add the ceiling to the `line_ranges` description (08A).

In the same function's changed-version response (`sourceText.ts` 243), replace the `limitation` text with: `The requested version is no longer current. The returned locations and currentLineTexts describe the current lines with the same numbers and may not match the passage relied on. Do not cite through them: refresh the relied-on summary or reading, then look up again.`

### W4 — Approval reports (T05, T06, T07, T09)

In `sourceRegistry.ts` 571–594:

- **Per-field errors.** Replace the combined `Invalid approval report…` message with separate messages for `id` pattern, unsupported key, `domains`, `scope`, `requestQuote` and `contexts`. The `validSourceApproval` failure must name the field that failed.
- **`contexts`.** The error names the unknown value and lists the registered context-summary IDs of this source, or says `This source has no separate context summaries; use [] for the combined summary.`
- **Reused `id`.** Replace the contradictory `preserve it and report a new ID` with:
  - `Approval ID "<id>" is already recorded for another source or with different content. Approval IDs are unique per project: report this source with its own ID (for example "<id>-<source stem>"), letters, digits, "_" and "-" only. This does not create or widen user approval.`
  - The identical-retry path (`alreadyRecorded: true`) stays unchanged.
- **Approval-only report after republication (T09).** When `fields` holds only `approval` and only `canonicalRevision`/`canonicalTextSha256` differ, the message becomes:
  - `Canonical text was republished after this version was read. An approval report does not depend on text content: copy the current version from editorlm_get_source_processing_status and resend.`
  - Result reports keep the existing "recheck the relevant source" wording.
  - No validation is relaxed.

### W5 — Missing `reviewRevision` is not staleness (T10)

In `submitSourcePageReview` (`managedToolService.ts` 516–518), check before the stale comparison:

- A missing or non-string `version.reviewRevision` → `review_revision_missing`: `Page review requires version.reviewRevision. Copy the complete version object returned by editorlm_get_source_review_queue for this source; no queue refresh is needed if you already have it.`
- A value that does not match `^[a-f0-9]{64}$` → `invalid_review_version`.
- Only a well-formed but different value keeps `stale_ocr_state`.

**Error precedence.** At the MCP boundary W1 runs first: a present non-string or malformed reviewRevision returns `invalid_tool_arguments` naming `version.reviewRevision`. A missing property passes the shared schema and reaches the page-specific `review_revision_missing` check. Direct internal calls retain the defensive W5 codes above. Test both entry paths explicitly; do not promise `invalid_review_version` for an MCP call already rejected by its schema. Do not weaken the schema to force the internal code through.

Leave the schema unchanged, because the same `version` object serves `visual` and `proposal`. Add the requirement to the `reviewRevision` property description (below).

### W6 — Agent-initiated correction of a non-queued OCR page (T11) — approved 23.09.2026

The need is real, and it is the rule of 19.09.2026: a whole-page visual check when summarizing reveals something illogical. Today the only outcome is repeated failures, and the correction is lost. `complete_review` in `ocr-source.py` already publishes a correction for any page in the manifest (only the TS gate refuses it), so the change is small.

**User rule (23.09.2026): when the agent finds a material OCR error on a page, it must correct it** — submit the page as `corrected`, or `unresolved` when the original cannot be read, and publish it. Leaving a known material error in the canonical text is not allowed. The rule applies to errors actually found; it does not add an obligation to inspect pages that were not flagged.


- In `submitSourcePageReview`: when `item_id` is not queued but is a manifest page ID (`page-` plus the 1-based physical page number padded to four digits, e.g. `page-0007`) with mode `ocr` or `agent-vision`, accept `status: "corrected"` or `"unresolved"` with a non-empty `note` stating the observed error. Append the correction with `"agentInitiated": true`.
  - Reject `confirmed` for a non-queued page with `invalid_review`: `confirmed applies only to queued items.`
  - Reject `selectable` pages with `review_item_not_found`, with a message that says so.
  - A later correction of an already decided page is allowed (see "Superseding a decision" below).
- The submission does not add an original mandatory queue item or change coverage counts. An agent-initiated unresolved decision appears in the unresolved view and, after publication, increases ocrUnresolvedCount and blocks source completion until resolved. A corrected decision appears in history; both views expose agentInitiated and decisionHash. After submitting, the agent calls `complete_source_review` to publish. This must also work after an earlier completion, which republishes; test it explicitly.
- `OCR_REVIEW.md` lists agent-initiated pages separately.

**Superseding a decision.** Today a page decided `confirmed` or `corrected` cannot receive another decision. The rule is enforced three times: TS submit (`managedToolService.ts` 520–528), TS correction reading (around 885), and Python `read_corrections` (`ocr-source.py` 926). Without a change, a material error found later stays blocked, contrary to the rule above. Change all three the same way:
- A new `corrected` (or `unresolved`) entry may replace an earlier `confirmed`, `corrected` or `unresolved` decision of the same page when it carries `supersedes`: the SHA-256 of the replaced entry's JSON line, and a non-empty `note` naming the error. A `supersedes` that does not match the current latest entry is rejected as stale (`review_decision_stale`), so two agents cannot overwrite each other blindly.
- `corrections.jsonl` stays append-only; the latest entry in the chain is published, earlier entries remain as history, and `OCR_REVIEW.md` shows the replacement.
- **Preparation/retention is also in scope.** `ocr-source.py` currently rewrites corrections.jsonl from only the latest retained decisions during OCR preparation (around lines 810-828). Preserve the complete retained chain for each retained page, including its referenced ancestors; do not serialize only its last entry. Preserve the old generation as evidence when preparing a new one; never leave a dangling supersedes hash. This protects current-contract evidence during ordinary preparation, not legacy migration.
- Define the hash as SHA-256 over the exact UTF-8 JSON-line bytes excluding the LF/CRLF terminator. Preserve those bytes for retained entries rather than parsing and reserializing them with different whitespace/key order. TS submission, TS reader and Python reader must agree on this rule.
- Add supersedes to the page-only allowlist in `src/tools/sourceReviewRequest.ts`, the service forwarding/signature and the MCP schema. Visual/proposal submissions must still reject it. Verify the full MCP-to-publication path, not just the internal submit method.
- An entry with `textOrigin: "user_supplied_unverified"` is never replaced by the agent; a suspected error there is reported to the user (`review_decision_user_supplied`).
- Applies to queued and agent-initiated pages, before and after publication; after publication, `complete_source_review` republishes.
- The submit response and the `review_already_submitted` message return the hash of the current latest entry, so the agent can supersede without reading the file.
- The existing `replacesInvalidConfirmed` repair path is kept and expressed through the same mechanism if that is simpler; the implementer decides and records it.
- In the `source_review_route_conflict` message (`managedToolService.ts` 898), add: `To correct OCR text on a page, submit it with editorlm_submit_source_page_review; do not change its route.`
- The `review_item_not_found` message distinguishes "already decided" (a correction exists) from "not a page of this source".

### W7 — Completion with pending items (T14)

- In `completeSourceReview` (`managedToolService.ts`): run a pre-check inside `withOcrReview` — compare the queued item IDs with the recorded corrections. If any are missing, throw `ocr_review_incomplete` with the missing items (at most 20 plus a count): `Pending review items: page-0005, page-0006, page-0025. Submit them before completing; nothing was changed.`
- **Release the lock before starting the script.** `withOcrReview` holds the per-source `ocr-review-locks` lock, and `ocr-source.py` acquires the same lock; starting the script inside the wrapper would deadlock. The pre-check returns, the lock is released, and only then `run("ocr-source.py", …)` is called.
- The authoritative check stays in Python under its own lock: the existing condition in `complete_review` (around line 970) becomes a coded exception, printed as `EDITORLM_DIAGNOSTIC ocr_review_incomplete`, so a submission or change between the pre-check and the script is still caught. Map it in `sourceProcessingDiagnostic`. Do not write `lastAttempt.outcome: failed` or a failed log entry for this precondition, since no operation started.

### W8 — Summary registration before the file exists (T13)

1. **First, reproduce:** copy run B's project and replay one failing request from the audit (for example `sources/medical-076-100.pdf` at 23:43:07) against `updateSourceNavigation` with the summary file absent. Proceed with step 2 only if this reproduces the failure. Otherwise, record the actual cause here before changing code.
2. **In `summaryArtifact`:** convert a missing file into `RegistryError`: `Summary file not found at <expected path>. Write the summary before registering its path.`
   - Reproduced during implementation in an isolated run-B copy (`.test-runtime/08-replay-result.json`): the historical version first rejects as stale because the saved project advanced; replaying the same fields at its current version with the summary absent reaches unclassified `ENOENT` in `safeProjectFile`/`realpath`. Original evidence is unchanged.
3. **Generally:** in the product bridge (`editorLmBridge.ts`) and the test bridge (`test/plan14_host_bridge.cjs`), when `publicError` falls back, record the error class, `code`, and the operation phase in the local diagnostic log, and in the test audit. Never include the message text, paths or stack in the tool response.

### W9 — Queue read before OCR is ready (T08)

In `ocrRoot` (`managedToolService.ts` 850), before throwing `ocr_not_started`, consult the record:

- An active extraction/completion operation → `ocr_in_progress`: `OCR preparation is running; check editorlm_get_source_processing_status before reading the queue.`
- `lastAttempt.outcome: failed` → `ocr_failed`, pointing to the status tool.
- Otherwise, the current message stays.

No automatic OCR start.

## Tool description edits

All wording changes, including those required by W2, W5, W6 and W7, are in [08A — Tool description revision](08A_Tool_Description_Revision.md), which also records what each host actually shows the agent. The `supersedes` property (W6) is worded as follows and is added to 08A's `submit_source_page_review` entry when W6 is implemented:

- **`submit_source_page_review.supersedes`** (`type: string`, `pattern: ^[a-f0-9]{64}$`): `Hash of the current decision of this page, returned by the previous submission or by review_already_submitted. Required to correct an already decided page; the new decision needs a note naming the error. User-supplied text cannot be replaced.`
- **Correction-rule contract:** finding a material OCR error requires corrected (unresolved if unreadable), an error note even off-queue, and publication through complete_source_review; there is no duty to inspect unflagged pages. 08A's consolidated submit_source_page_review description already contains this rule and supersedes handling. Use that complete wording; do not append duplicate clauses and exceed the 1,900-character ceiling.

08A also contains the successful metadata-only Codex discovery check (29 available tools, names and purpose sentences together). No separate tool index or workflow-response addition is required. Discovery precedes the first workflow call in the managed host routers. The length/visibility checks apply to final combined descriptions, and Claude loading mode is configuration-dependent. A successful single model run does not waive validation or establish a universal error cause.

## Tests

- **W1:** each enforced keyword, accepting and rejecting cases, including `format: "uuid"`, `minProperties`/`maxProperties` and a schema-valued `additionalProperties`. `oneOf` for `line_ranges` and `scope`. Annotations are ignored. No echo of free-text fields. An unknown keyword fails at startup. The full `tools` list validates at startup. Existing MCP tests (`mcpStage8`, `mcpGuidance`, `mcpBridgeRegistry`, `projectWorkflow`) pass, except the expectations listed in W1.
- **W2:** 50/51/100 for `limit` (51 and 100 return 50 items at most, with `appliedLimits`). 40,000/90,000 for `max_chars` and 1,000/2,000 for `max_lines`. `max_chars: 500` is rejected by name. The pair error is separate. Continuation still works after clamping.
- **W3:** 500/501 lines; a sum of ranges over the limit; overlaps counted once; 100/101 lines with a changed version, where the message names the condition; the changed-version `limitation` text no longer invites comparing and citing.
- **W4 (`sourceRegistry.test.ts`):**
  - A label in `contexts` → a message listing the valid IDs, or saying there are none.
  - The same `id` for a second source → the new message, with the earlier approval unchanged.
  - An identical retry → `alreadyRecorded`.
  - Two sources with distinct IDs in parallel both succeed.
  - An `id` with `.` → the pattern message from W1.
  - An approval-only report after republication → the new message; after copying the current version it succeeds.
- **W5 (`ocrReviewState.test.ts` plus MCP boundary tests):** missing, malformed, stale and valid `reviewRevision`. MCP missing returns review_revision_missing; malformed/non-string returns invalid_tool_arguments at the named field. Direct calls retain the defensive W5 errors. `visual` and `proposal` submissions are unaffected.
- **W6:**
  - A non-queued OCR page `corrected` with a note is accepted and published as `ocr-reviewed-corrected` with `agentInitiated`. The original mandatory queue count is unchanged; an unresolved decision increases the published unresolved count and blocks completion until corrected.
  - A non-queued page with `confirmed` is rejected; a malformed or non-existent page ID (`page-7`, `page-9999`) is rejected with a message stating the format.
  - A `selectable` page is rejected.
  - Superseding: `confirmed` → `corrected` and `corrected` → `corrected` with a matching `supersedes` succeed and publish the latest; history remains in `corrections.jsonl`; a stale `supersedes` is rejected; a missing `supersedes` keeps `review_already_submitted` with the current hash; a `user_supplied_unverified` entry cannot be replaced. TS and Python readers accept the same chains and reject the same invalid ones.
  - Submitting after completion, then completing again, republishes without losing earlier corrections — for a new page and for a superseded one.
  - Reprepare an unchanged source through a supported retention path after multiple superseding decisions: all referenced ancestors and hashes survive, both readers accept the retained chain, and publication uses the latest decision. Exercise UTF-8 text and LF/CRLF terminators under the defined byte-hash rule.
  - Submit supersedes through the actual MCP router and service forwarding; page submission succeeds and visual/proposal mixed-field requests fail.
- **W7 (`managedProcessDiagnostics.test.ts` + Python):** complete with pending items → `ocr_review_incomplete` with the list, no script run, no `lastAttempt` change. A complete call with nothing pending runs the script and finishes (no lock wait; guards against the deadlock). A Python-side race produces the same code.
- **W8:** the reproduction from step 1. Registering a missing summary → the named `RegistryError`. An unclassified exception is logged locally with its class and phase, and the response contains no path or message.
- **W9:** preparation in progress, failed, and not started each give their own code.

## Order and completion

1. W5, W7 and W1 first: single cause each, largest proven share.
2. Then W2, W4, W3, W9.
3. W8 after its reproduction step.
4. W6 (approved).

One code round with guidance: client bump, catalog unchanged unless a description moves into guidance.

Done when:

- all tests above pass and the full suite shows no new failures;
- `Docs/Project_Book` chapter 06 (EN+HE) describes the new errors, clamping and agent-initiated page correction;
- `Repository_Context.md` lists this plan as implemented.

A new agent experiment is not part of this plan and needs its own decision.

Technical review on 23.09.2026: ready for the combined 08/08A implementation. Claude evidence is linked in 08A under `.test-runtime/08-claude-probe/`; Codex discovery evidence is `.test-runtime/08-codex-discovery-probe.json`. The saved streams substantiate definition discovery, selected constraints and synthetic invalid calls; the upfront-loading and 2,048-character cutoff reports remain console-only. Keep the 1,900-character design ceiling and capture final host delivery during validation. The bounded contract/discovery checks in 08A (including the exact final router wording and compaction recovery) are implementation acceptance checks, not a renewed model-comparison experiment. No implementation or release is claimed by this review.

## Review follow-up — 23.09.2026

The reported off-queue dead end was tested against the existing implementation before product edits: a real MCP submission of unresolved on an unqueued PDF OCR page, Python publication, both page/all unresolved views, correction and republication all passed. `projectPdfReview` already includes a correction in `hasReviewItem`; the general page queue also enumerates unresolved corrections independently of original queue membership. No queue-inclusion rewrite was required. Added `agentInitiated: true` and the current `decisionHash` to these rows in unresolved work and corrected history in both queue paths. History retains its resolved-only meaning; unresolved decisions belong to the work view.

Unknown-field errors now list schema-owned allowed fields instead of reflecting arbitrary caller keys (even short identifiers can contain private data). The shared identifier pattern now gives plain-language length/character rules and explicitly forbids dots before dispatch. Regression coverage includes actual MCP rejection without bridge invocation, off-queue unresolved publication/counts and correction/history, and the general page queue. Tool descriptions and initial instruction budgets are unchanged. Validation: compile plus 49 focused tests; evidence `.test-runtime/08-followup-build.log` and `08-followup-tests.log`. This follow-up is packaged in 2.5.15. Production source commit ca530ec1 is deployed; the matched installer set is published privately and the explicitly approved new Osmo run started on 23.09.2026 at 10:12:41 UTC.

## Renewed Osmo evaluation — 23.09.2026

The user requested a new comparison after packaging and deployment; this supersedes cancellation of comparisons only for the current-versus-baseline experiment, not the abandoned Low/High experiment. Prepared an isolated originals-only copy of the 13 baseline B sources (`mudawszx`), with matching source/subject hashes, effective prompt, Astra low, four concurrent workers, a fresh worker per source and fresh final merger. Runtime and all 25 managed scripts are pinned to the extracted verified 2.5.15 VSIX. The user explicitly approved OpenAI processing of the medical source payload after automatic action review requested clarification. The new run started at 10:12:41 UTC with root thread `01a0cdc0-d77c-7933-90dd-eaa831ab00f7`; all 15 sessions completed at 10:59:31 UTC. See [08B](08B_Osmo_Comparison.md) for final results and limitations. Evidence/preparation: `.test-runtime/08-2515-new-run.json` and `.test-runtime/08-2515-evaluation/`.

Final historical baseline accounting: 15 sessions, 426 model responses; input 26,794,512 including cached 24,853,248, uncached input 1,941,264, output 188,291. Bridge-only counting found 90 failures; including 34 pre-bridge rejections observed in native sessions reconstructs 124 failures over 936 model tool calls (13.25%). No historical wire capture exists, so unseen pre-bridge results cannot be excluded. The new harness captures wire requests/results, including schema errors before the bridge.

The historical baseline has 19 clipped output messages, but all 49 guidance-containing outputs retain complete skill/reference/workflow bodies; clipping within two combined guidance/data outputs affected neighboring data. No context compaction occurred. Current composed workflow is 1,642 tokens versus 1,569 previously; the largest current core is 1,358 tokens and reference 997. The workflow has a character gate rather than the core/reference token gate; its measured size is well below 9,500 tokens. These measurements do not prove retention after compaction or independently establish live delivery; final live findings appear below. Six skill bodies and the workflow differ from baseline, so the comparison measures the current product rather than isolating tool-description effects.

## Approved follow-up — separate tool outputs (23.09.2026)

Transferred to [plan 11, section B](../../Corrections/11_Tool_Result_Aggregation_Plan.md#b-scope-and-transferred-router-rule) on 23.09.2026 at the user's request when closing plan 08. The approved router location and separate-output decision are preserved there, together with the recovery sentence and all related implementation and acceptance work. This rule was not implemented in 2.5.15; it is no longer an open task under plan 08.

## Completed comparison result — 23.09.2026

The authorized run reduced failed MCP calls from 124/936 reconstructed baseline calls to 7/920 exact new calls (13.25% to 0.76%). Total input plus output rose 4.39%; uncached input rose 4.20%. All 78 checked guidance bodies were intact, but 13 ordinary data/catalog outputs clipped. The approved separate-output router sentence does not cover a single oversized check_references response; that requires its own bounded result design. Two baseline verification artifacts are missing in the new run; the wrapper configuration-invariance check failed although Codex exited successfully. Full evidence and limits: [08B](08B_Osmo_Comparison.md). No code changes were made during the experiment.

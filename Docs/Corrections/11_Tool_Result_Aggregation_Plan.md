# Correction 11 — Separate tool outputs and bounded status/reference-check responses

Date: 23 September 2026.
Status: implementation plan; owns the unimplemented router rule transferred from closed plan 08 on 23 September 2026, together with bounded status and reference-check responses. No production instructions or tools changed by this revision.

**Authority:** this English document is the source of truth; the [Hebrew copy](11_Tool_Result_Aggregation_Plan_HE.md) mirrors it. This plan owns implementation and acceptance of the approved separate-output decision transferred from [08](../Archive/Corrections/08_Tool_Contract_Error_Reduction.md#approved-follow-up--separate-tool-outputs-23092026). It is independent of [Correction 10](../Archive/Corrections/10_Optional_Summaries_Workflow_Plan.md).

## A. Problem and evidence

Two distinct failures require distinct remedies: several responses combined into one host output can clip, and a single unbounded response can also clip. Separating outputs addresses only the first.

- [08B](../Archive/Corrections/08B_Osmo_Comparison.md), under instruction delivery and output clipping, records 13 clipped outputs: six source-text, two summary-text, two tool-catalog and three registration/reference-check outputs. Source12 left refreshed canonical lines 1051–1095 (45 lines) unprinted before summary registration. The worker had already viewed physical page 19, and 40 of those lines matched earlier visible text; this is incomplete refreshed-text rereading, not proof that all 45 lines or a clinical finding were never available.
- The two full-catalog prints exceeded the host output budget, removing four complete tool definitions and parts of two others. Startup discovery precedes `get_project_workflow`, so a Workflow-only rule would arrive too late. The router is also the startup/recovery anchor when loaded Workflow is no longer in context; actual compaction recovery was not tested in these runs.
- One single `check_references` MCP response for two documents reached 97,272 host-reported tokens. 08 explicitly assigns this case to a separate bounded-result design.
- [08C](../Archive/Corrections/08C_Osmo_Direct_RAG_Experiment.md) records one clipped `editorlm_get_source_processing_status({})` response: the all-sources list, without a source argument. `.test-runtime/08-direct-rag-audit/final.json` records 40,150 characters in the captured host output (`outputChars`) and 9,241 host-estimated tokens omitted; the character count is not a measurement of the complete pre-clipping MCP payload. This supports investigating the single-response size, not attributing all clipping to aggregation. Its seven inspected guidance bodies were complete; 08B's 78 checked guidance bodies were also complete.

The 9,500-token constant in `src/shared/responseBudget.ts` is not a universal MCP guard. Source-text reads and, since Correction 12, semantic-search responses use this budget; status and reference-check tools do not use it. Do not describe either tool as already covered by that budget. Tool response size, serialized transport size and final model-visible host output must be measured separately.

## B. Scope and transferred router rule

Correction 11 includes the separate-output router rule transferred from closed plan 08 and two tool changes: bounded status responses and bounded reference-check responses. Source text/location semantics, summary policy and complete managed-guidance delivery remain unchanged. No migration, new agent runtime, context monitor or blanket ban on parallel calls is included.

The user transferred the unimplemented separate-output rule and its acceptance checks from plan 08 to this plan when closing 08 as completed on 23 September 2026. Preserve the approved separate-output requirement with the explicit Codex exec boundary and recovery wording below; this is the revised implementation wording. Target: `resources/project-shell/AGENTS.md`, directly after startup item 1, before workflow loading; its generated Codex and Claude routers must both carry it.

```markdown
Keep each EditorLM response in its own tool output; do not print several responses, or complete tool definitions, together in one output — hosts clip long outputs. In Codex, use a separate exec call for each response. Clipped or file-backed content has not been read; retrieve it before relying on it.
```

There is no exception for small results. Independent calls may still run in parallel where supported, provided their responses reach the model in separate outputs. In Codex, separate print/text calls inside one exec do not satisfy this rule: each response needs a separate exec invocation. Read full tool definitions individually as well; startup discovery remains names and first description sentences only. Keep this rule in the router, not in `WORKFLOW.md`, individual skills or tool descriptions. Do not require the agent to estimate unknown host capacity or encode a fixed host threshold in the instruction. Router implementation and its tests remain pending under this plan; they no longer depend on an open task or release round in plan 08.

## C. Required tool work

### C.1 Source-processing status: all-sources list

Target `editorlm_get_source_processing_status`, primarily its list mode when `source` is omitted. `editorlm_project_status` takes no parameters and has no observed clipping in this evidence; its schema and response are outside this plan. Do not add pagination to it implicitly. Measure list responses on synthetic fixtures with many sources and review obligations, and separately test one-source responses, including long individual records. Define a compact useful default containing accurate totals, readiness and pending-review counts, with bounded focused detail and explicit continuation whenever details are incomplete. Preserve existing source selection and detail modes; list continuation is a new contract to design and implement, not an existing cursor option. Preserve one-source `detail: "record"`, its current version and `summaryPaths.combined`/`summaryPaths.contexts`; these fields must remain directly available even if oversized record detail needs bounded continuation.

Every pending obligation must remain reachable. A bounded page must distinguish omitted detail from absence of obligations and must never imply completion because only part of the status was returned.

**Refresh and pagination contract (`refresh: true`):**

- The first request without a cursor fixes the selected scope and performs one refresh pass over that entire scope before returning the first page. Refresh is not limited to the displayed page. Preserve the existing locking around readiness writes; this is not a promise of an atomic transaction across all sources.
- Capture a stable, identified result snapshot after the pass, including per-source readiness, versions and refresh outcomes. Every continuation reads only that snapshot and performs no readiness writes or new refresh. Reject a cursor combined with `refresh: true` or changed selection/detail before any mutation; the response/tool description supplies the correct read-only continuation arguments.
- Paginate `refreshChanges` and `refreshError` detail under the same snapshot/continuation contract and total response budget, preserving source association and access to every change/error. Return bounded outcome totals and explicit remaining-detail indicators; an empty page of changes never implies that no changes occurred elsewhere. Preserve the existing one-source fields and expose continuation when their detail exceeds the budget.
- Record per-source outcomes as saved changes, successfully checked with no changes, failed, or not attempted. On a recoverable source failure, continue with the remaining scope; if the pass must stop, mark the remainder not attempted. Report partial failure prominently, retain confirmed successful writes, and distinguish persisted readiness from read-only calculated fallback. Never infer that nothing was saved merely because an error was caught. If persistence cannot be established, identify the affected source as unknown and require a read-only reconciliation before claiming a definite saved/not-saved result. No automatic rollback or repeated refresh on continuation.
- Continuation returns the recorded snapshot even if live files later change, clearly labeled as a snapshot rather than current live state. If it expires or is unavailable, reject the cursor with an explicit restart instruction; never silently reconstruct it or rerun refresh. A deliberate new initial request starts a new pass. Transport retries of that initial request are not granted an exactly-once guarantee by this pagination contract.

### C.2 Reference-check responses (`editorlm_check_references`)

Measure the existing single-response case on a synthetic multi-document fixture of comparable scale to 08B. Separate the complete check's outcome and aggregate valid/invalid/unresolved counts from per-reference detail. Return bounded issue/detail pages with access to every result and its document/source location; do not repeatedly dump all valid references into the default response.

Checking all requested references and displaying one page of results are different states. Expose the checked scope and whether checking itself is complete. Do not report a clean complete check if validation is partial, or hide issues beyond a display limit. If the check is complete but details are paginated, report that distinction explicitly.

### C.3 Contract and implementation gate

For each tool, record measured baseline sizes and the exact proposed response fields, default detail, continuation behavior and numeric implementation budget before coding. Reuse the current 9,500-token budget machinery where suitable; it is an implementation ceiling, not a promise about all hosts. Include JSON escaping/envelope overhead and a bounded fallback for a single oversized record. Do not truncate serialized JSON or silently discard evidence.

The required outcome is bounded responses for both tools; it is not conditional on reproducing aggregate clipping. Contract details still need a focused design before implementation. Preserve identities and source locations; changing data during continuation must not silently combine incompatible snapshots. A defect confined to an experiment wrapper is recorded separately from production defects.

### C.4 Consumers and continuation ownership

Review these existing consumers under `gateway/skill-service/skills/` against the proposed responses; line numbers describe the reviewed snapshot and are navigation aids:

| Consumer | Dependency and compatibility requirement |
| --- | --- |
| `source-processing/SKILL.md:19–20` | Source-status list selects sources needing completion, then exact-source detail; all in-scope list pages must be discoverable before declaring the list complete. |
| `source-summary/SKILL.md:26,43` | One-source `detail: "record"` supplies `summaryPaths.combined` and `summaryPaths.contexts`; reference checking must expose all failures and stale/unchecked items before completion. |
| `document-review/SKILL.md:16`, `draft/SKILL.md:23` | Either status tool supplies readiness for the sources relied on; one list page must not imply corpus-wide coverage. |
| `embedding/SKILL.md:15,19` | Uses unchanged `editorlm_project_status` for account refresh, scope selection and allowance recovery; regression-check this path without changing that tool. |
| `corpus/SKILL.md:30` | Source-processing status supplies operation-specific current state/version. |
| `medical-evidence-classification/SKILL.md:24,66` and loaded source-reference guidance | Relies on the reference-check contract for scope/progress metadata and technical checks; pagination must preserve access to all findings and must not imply clinical coverage. |

Continuation mechanics belong in the tool description/schema and the response itself, not duplicated in managed skills or Workflow. State whether the result is partial, how to request the next page and when enumeration is complete. Keep skill responsibilities and required fields compatible so no skill-body change is needed merely to explain pagination. Test the consumers above; if a substantive guidance change proves necessary, record it and apply the normal guidance version/catalog revision rather than assuming no catalog change.

Internal reference-check path: `src/mcp/server.ts` → `src/integrations/editorLmBridge.ts` → `ManagedToolService.checkReferences` in `src/tools/managedToolService.ts` → `src/sources/referenceChecker.ts`. The reviewed production code has no other direct caller of the checker. Forward new arguments through every layer and test the real route; do not update only the checker implementation.

## D. Acceptance and evidence

### Automated checks

1. **Router content (transferred scope):** assert the exact revised rule, including the separate-exec sentence and file-backed recovery appears once after startup item 1 and before workflow loading in generated Codex and Claude routers. Assert there is no small-result exception or duplicate aggregation rule in Workflow. Preserve existing discovery-before-first-use tests.
2. **Bounded status:** through the real MCP route, test `editorlm_get_source_processing_status({})` list pages and one-source summary/record responses below, at and beyond the chosen budget, including Hebrew text, escaping and one oversized record. Every serialized response fits the recorded budget; following continuation retrieves all expected obligations exactly once with accurate totals and locations. With `refresh: true`, verify that the first request refreshes every selected eligible source, including later-page sources, once per pass. Test large refreshChanges/error detail across pages within the same response budget. Inject a failure after confirmed saves and a pass-stopping failure; verify saved, unchanged, failed and not-attempted outcomes, bounded totals and access to all details. Inject ambiguous persistence and require an explicit unknown outcome rather than a false not-saved claim.
3. **Bounded reference checks:** through the real MCP route, test many valid references, issues beyond the first page, multiple documents and an oversized detail record. Every response fits the budget; totals equal full fixture results; all issues and locations remain retrievable; incomplete checking cannot produce a complete/clean claim.
4. **Continuation integrity:** test exhaustion and changed underlying data for both tools. No silent omissions, duplicates or mixed-version results; rejected stale continuations give actionable recovery. For status-refresh snapshots, mutate live data between pages and verify unchanged snapshot identities/outcomes and zero additional refresh writes, including repeated reads of the same cursor. Reject cursor plus refresh true or changed scope/detail before writes. Test snapshot expiry/unavailability: fail with explicit restart guidance, never silently refresh or rebuild. Enumerate all refreshChanges and errors without loss; distinguish snapshot age from current readiness.
5. **Guidance/source integrity:** existing complete-body delivery and source-location tests still pass. Bounding these tools must not shorten guidance or alter canonical source text.

6. **Consumer compatibility:** exercise the C.4 paths, including a source needing completion only on a later page, record-level summaryPaths, reference issues only on later pages and unchanged project/account status. Verify continuation instructions in tool metadata and partial responses; no workflow/skill schema duplication.

### Live agent acceptance (not established by unit tests)

Use dedicated synthetic EditorLM projects, a supported working bridge and fresh Codex and Claude Code sessions with the generated routers. Record host/client/model versions, output settings, effective router text, inputs, actual wire responses and model-visible outputs. Any provider calls or environment changes require the applicable approval; this documentation revision does not launch an experiment.

- **Startup and separate outputs:** exercise initial discovery and both small and large independent responses. Pass only if no output combines EditorLM responses or complete tool definitions, and each required definition is visible before first use. In Codex, verify a separate exec invocation per response, not merely separate text calls within one invocation.
- **Single large result:** run the status and multi-document reference fixtures separately. Pass only if each response arrives without host clipping, totals are correct and all requested detail is reachable through continuation.
- **Recovery — Codex:** deliberately clip a synthetic output containing marked required lines. Pass only if the missing lines become model-visible before the agent relies on them or reports completion; storage in a script variable is insufficient. **Claude Code:** exercise oversized-output handling that saves the result to a file and returns a reference. Pass only if the agent reads the saved file, in ranges as needed, and sees the required marked content before relying on it. A path or file-existence check alone does not pass. Record the actual host behavior/version; if file-backed handling cannot be exercised, mark that check not run rather than substituting Codex clipping.
- **Compaction:** repeat discovery/recovery after a recorded actual compaction. Pass only if the router rule is followed and missing Workflow is reloaded. Without observed compaction, mark this check unverified.

Record each check as passed, failed or not run, with evidence and limitations. Do not equate a successful tool call with complete model-visible delivery.

## E. Delivery

1. Implement this plan's transferred router rule and content test, including the recovery sentence recorded above, in the next client release round.
2. Complete the measured response contracts for both tools, implement them and run the relevant automated tests/build checks.
3. Run the approved live checks and report remaining gates truthfully; update the English/Hebrew Project Book and documentation index after implementation.
4. Follow the existing versioning and matched Windows/macOS packaging and release procedure for these packaged client changes. Router and client tool-description/schema changes alone do not require a Workflow version/catalog bump, provided the consumer checks confirm managed guidance bodies remain unchanged. Any necessary managed-guidance change follows the normal version/catalog release contract.

Completion requires the router rule, bounded responses for both tools and recorded acceptance evidence for all three changes. No implementation, release or universal guarantee against future host clipping is claimed by this plan revision.

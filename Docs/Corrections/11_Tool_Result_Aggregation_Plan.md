# Correction 11 — Separate tool outputs and bounded status/reference-check responses

Date: 23 September 2026.
Status: implementation plan; owns the unimplemented router rule transferred from closed plan 08 on 23 September 2026, together with bounded status and reference-check responses. No production instructions or tools changed by this revision.

**Authority:** this English document is the source of truth; the [Hebrew copy](11_Tool_Result_Aggregation_Plan_HE.md) mirrors it. This plan owns implementation and acceptance of the approved separate-output decision transferred from [08](08_Tool_Contract_Error_Reduction.md#approved-follow-up--separate-tool-outputs-23092026). It is independent of [Correction 10](10_Optional_Summaries_Workflow_Plan.md).

## A. Problem and evidence

Two distinct failures require distinct remedies: several responses combined into one host output can clip, and a single unbounded response can also clip. Separating outputs addresses only the first.

- [08B](08B_Osmo_Comparison.md), under instruction delivery and output clipping, records 13 clipped outputs: six source-text, two summary-text, two tool-catalog and three registration/reference-check outputs. Source12 left refreshed canonical lines 1051–1095 (45 lines) unprinted before summary registration. The worker had already viewed physical page 19, and 40 of those lines matched earlier visible text; this is incomplete refreshed-text rereading, not proof that all 45 lines or a clinical finding were never available.
- The two full-catalog prints exceeded the host output budget, removing four complete tool definitions and parts of two others. Startup discovery precedes `get_project_workflow`, so a Workflow-only rule would arrive too late. The router is also the startup/recovery anchor when loaded Workflow is no longer in context; actual compaction recovery was not tested in these runs.
- One single `check_references` MCP response for two documents reached 97,272 host-reported tokens. 08 explicitly assigns this case to a separate bounded-result design.
- [08C](08C_Osmo_Direct_RAG_Experiment.md) records one clipped source-status response with 9,241 host-estimated tokens omitted. This supports investigating the single-response size, not attributing all clipping to aggregation. Its seven inspected guidance bodies were complete; 08B's 78 checked guidance bodies were also complete.

The 9,500-token constant in `src/shared/responseBudget.ts` is not a universal MCP guard. Its only production importer is `src/sources/sourceText.ts`; status and reference-check tools do not use it. Do not describe either tool as already covered by that budget. Tool response size, serialized transport size and final model-visible host output must be measured separately.

## B. Scope and transferred router rule

Correction 11 includes the separate-output router rule transferred from closed plan 08 and two tool changes: bounded status responses and bounded reference-check responses. Source text/location semantics, summary policy and complete managed-guidance delivery remain unchanged. No migration, new agent runtime, context monitor or blanket ban on parallel calls is included.

The user transferred the unimplemented separate-output rule and its acceptance checks from plan 08 to this plan when closing 08 as completed on 23 September 2026. Retain its exact sentence and add only the recovery sentence below. Target: `resources/project-shell/AGENTS.md`, directly after startup item 1, before workflow loading; its generated Codex and Claude routers must both carry it.

```markdown
Keep each EditorLM response in its own tool output; do not print several responses, or complete tool definitions, together in one output — hosts clip long outputs. Clipped content has not been read; retrieve the missing content before relying on it.
```

There is no exception for small results. Independent calls may still run in parallel, provided their responses reach the model in separate outputs. Keep this rule in the router, not in `WORKFLOW.md`, individual skills or tool descriptions. Do not require the agent to estimate unknown host capacity or encode a fixed host threshold in the instruction. Router implementation and its tests remain pending under this plan; they no longer depend on an open task or release round in plan 08.

## C. Required tool work

### C.1 Status responses

Measure ordinary default and detailed status responses on synthetic fixtures with many sources and review obligations, including long individual records. Define a compact useful default containing accurate totals, readiness and pending-review counts, with bounded focused detail and explicit continuation whenever details are incomplete. Existing detail/continuation options should be reused where sufficient; they do not substitute for bounding each response.

Every pending obligation must remain reachable. A bounded page must distinguish omitted detail from absence of obligations and must never imply completion because only part of the status was returned.

### C.2 Reference-check responses

Measure the existing single-response case on a synthetic multi-document fixture of comparable scale to 08B. Separate the complete check's outcome and aggregate valid/invalid/unresolved counts from per-reference detail. Return bounded issue/detail pages with access to every result and its document/source location; do not repeatedly dump all valid references into the default response.

Checking all requested references and displaying one page of results are different states. Expose the checked scope and whether checking itself is complete. Do not report a clean complete check if validation is partial, or hide issues beyond a display limit. If the check is complete but details are paginated, report that distinction explicitly.

### C.3 Contract and implementation gate

For each tool, record measured baseline sizes and the exact proposed response fields, default detail, continuation behavior and numeric implementation budget before coding. Reuse the current 9,500-token budget machinery where suitable; it is an implementation ceiling, not a promise about all hosts. Include JSON escaping/envelope overhead and a bounded fallback for a single oversized record. Do not truncate serialized JSON or silently discard evidence.

The required outcome is bounded responses for both tools; it is not conditional on reproducing aggregate clipping. Contract details still need a focused design before implementation. Preserve identities and source locations; changing data during continuation must not silently combine incompatible snapshots. A defect confined to an experiment wrapper is recorded separately from production defects.

## D. Acceptance and evidence

### Automated checks

1. **Router content (transferred scope):** assert the exact two-sentence rule appears once after startup item 1 and before workflow loading in generated Codex and Claude routers. Assert there is no small-result exception or duplicate aggregation rule in Workflow. Preserve existing discovery-before-first-use tests.
2. **Bounded status:** through the real MCP route, test default and detailed responses below, at and beyond the chosen budget, including Hebrew text, escaping and one oversized record. Every serialized response fits the recorded budget; following continuation retrieves all expected obligations exactly once with accurate totals and locations.
3. **Bounded reference checks:** through the real MCP route, test many valid references, issues beyond the first page, multiple documents and an oversized detail record. Every response fits the budget; totals equal full fixture results; all issues and locations remain retrievable; incomplete checking cannot produce a complete/clean claim.
4. **Continuation integrity:** test exhaustion and changed underlying data for both tools. No silent omissions, duplicates or mixed-version results; rejected stale continuations give actionable recovery.
5. **Guidance/source integrity:** existing complete-body delivery and source-location tests still pass. Bounding these tools must not shorten guidance or alter canonical source text.

### Live agent acceptance (not established by unit tests)

Use dedicated synthetic EditorLM projects, a supported working bridge and fresh Codex and Claude Code sessions with the generated routers. Record host/client/model versions, output settings, effective router text, inputs, actual wire responses and model-visible outputs. Any provider calls or environment changes require the applicable approval; this documentation revision does not launch an experiment.

- **Startup and separate outputs:** exercise initial discovery and both small and large independent responses. Pass only if no output combines EditorLM responses or complete tool definitions, and each required definition is visible before first use.
- **Single large result:** run the status and multi-document reference fixtures separately. Pass only if each response arrives without host clipping, totals are correct and all requested detail is reachable through continuation.
- **Recovery:** deliberately clip a synthetic output containing marked required lines. Ask the agent to use those lines. Pass only if the missing lines become model-visible before it relies on them or reports completion; storage in a script variable is insufficient.
- **Compaction:** repeat discovery/recovery after a recorded actual compaction. Pass only if the router rule is followed and missing Workflow is reloaded. Without observed compaction, mark this check unverified.

Record each check as passed, failed or not run, with evidence and limitations. Do not equate a successful tool call with complete model-visible delivery.

## E. Delivery

1. Implement this plan's transferred router rule and content test, including the recovery sentence recorded above, in the next client release round.
2. Complete the measured response contracts for both tools, implement them and run the relevant automated tests/build checks.
3. Run the approved live checks and report remaining gates truthfully; update the English/Hebrew Project Book and documentation index after implementation.
4. Follow the existing versioning and matched Windows/macOS packaging and release procedure for these packaged client changes. No Workflow version/catalog bump is required solely for moving the rule into its already approved router location.

Completion requires the router rule, bounded responses for both tools and recorded acceptance evidence for all three changes. No implementation, release or universal guarantee against future host clipping is claimed by this plan revision.

> Archived on 2026-09-24. Historical plan/evidence; current behavior is described in the [Project Book](../../Project_Book/00_README.md). Remaining work is tracked in the active planning documents; this archive does not claim unresolved acceptance passed.

# Correction 10 — Implementation verification

Date: 23 September 2026.
Status: local implementation, automated checks, Osmo and all four requested small-file experiments are complete. Route acceptance passed; the Osmo coverage limitation below remains. Client 2.5.17 and hosted catalog 164 are now published and verified; release evidence is recorded below.

## Approved scope

The implementation follows [Correction 10](10_Optional_Summaries_Workflow_Plan.md) and the exact [10A guidance specification](10A_Exact_Managed_Skill_Changes.md). The user explicitly approved implementation and tests after automatic approval review rejected the earlier inferred authorization. The user subsequently requested four small-file experiments after Osmo: summaries selected/unselected, each with/without the medical capability. Multiple recommended options remain permitted. [Correction 11](../../Corrections/11_Tool_Result_Aggregation_Plan.md) is not implemented here.

## Implementation

- Summary selection uses applicable source approvals in the `summary` domain. New approvals are stamped with the current `approvedVersionId`; one-time selections remain version-bound, continuing whole-source selection follows source versions, and changed bounded scopes require approved mapping.
- Unselected summary domains are `not_required`. Summary publication requires applicable selection; publication receipts retain approval IDs so a previously narrower selection cannot satisfy a new scope. Existing unselected summary files, links and publication versions are preserved. A separate `summaryVersion` records the evidence version for registered combined-summary text, so publishing a newer description cannot silently reattribute an unselected summary to new source text. The reference checker uses that saved version.
- TypeScript and Python apply the same selection rule and render the same corpus map. Source descriptions, canonical text/location checks and mandatory review obligations remain completion requirements. Context summaries retain their separate readiness and maintenance behavior.
- Current waiver publication and readiness authority are removed. Signed managed-regulation identity and descriptive metadata remain. Historical metadata is retained without interpretation, fabricated approval or migration.
- All 36 exact guidance replacements were applied, with one shared medical regulation reference and matching consumer declarations. Catalog revision is 164. The four changed discovery descriptions are synchronized; the other discovery descriptions are preserved.
- The Project Subject body and position, Plan, Document Review, Finalize, Evidence Packet and Source Acquisition skill bodies are unchanged. Tests derive expected bodies from the approved baseline plus 10A edits, rather than modifying the historical baseline.

## Automated verification

| Check | Result |
| --- | --- |
| TypeScript compilation | Passed |
| Final full `npm test` | 917 tests: 913 passed, zero failures, four environment-dependent skips |
| Earlier Windows cleanup retry | An earlier full run had one temporary-lock cleanup failure; its complete source-operation registry suite passed all 18 tests on retry, with no product change for that failure |
| Final guidance and service checks | 14 Node tests passed, including the Python managed-service suite |
| Final status-text parity check | Compilation and all 78 focused source-state/registry tests passed after distinguishing combined-summary completion from separately maintained context summaries |
| Added selection edge cases | Seven tests passed, including two added cases for preserved unselected artifacts and bounded selection/mapping parity |

The full run and targeted reruns cover summary selection and publication, source identity/version changes, OCR and visual-review gates, canonical retrieval, embedding, MCP serialization and both native guidance consumers. The earlier transient cleanup retry is reported separately; the final full run was clean. The final MCP descriptions passed 22 focused tests; summary-version preservation and reference/registry regressions passed 90 focused tests before the final full run.

Ignored evidence: `.test-runtime/correction10/final-all.log`, `summary-version.log`, `schema-final2.log`, `tests-final.log`, `scheduler-retry.log`, `guidance-final.log`, `selection-edge-cases.log`, `guidance-applied.json`. Raw source content and experiment transcripts stay outside Git.

## Osmo experiment

The fresh project uses the original two unsplit files, `sources/claim.pdf` and `sources/medical.pdf`, plus the retained regulation reference. It copies the agreed Project Subject but no prior summaries, classification or document outputs. Source preparation, route selection, planning, writing and review are separate observed phases. The first request approves source completion and embedding only, then asks for options.

Runtime: current compiled local product, complete guidance from the local product SkillStore, one concurrently running `gpt-6-astra` agent at low reasoning, in separate fresh native-host sessions for the measured phases, and actual authenticated EditorLM gateway embeddings. The previous experimental bridge's missing original-regulation module is replaced by the current compiled module. The bridge remains a controlled test transport, not authenticated hosted-guidance deployment acceptance. The existing signed-in release-test workspace supplies account/provider calls only; experiment artifacts remain in the new project.

Run metadata: `.test-runtime/correction10/osmo.json`. The previous experiment's different output/review scope prevents treating timing or historical-price differences as a controlled causal saving.

Preparation completed: both ordinary PDFs (296 pages total), all 25 queued OCR-page reviews and grounded source descriptions are current. No summary approvals or summary artifacts were created. The sources and agreed Project Subject match their starting bytes. All three selected sources are indexed: 127 chunks, no stale sources. The offered choices were document creation, internal summaries, then medical organization, with multiple choices allowed.

The first source-preparation phase took 19m 14s (4,060,030 input tokens including 3,872,640 cached; 22,819 output). An unsuccessful maintenance continuation took 3m 16s. The authenticated connection had initially disappeared; after reconnection, the headless harness also lacked the extension-owned embedding coordinator. The harness now invokes the existing product `SourceEmbeddingMaintenance` on registry publication events. The successful embedding/menu continuation took 2m 17s. These interruptions are experiment infrastructure, not evidence of a product embedding regression. The initial wrapper observed a global-configuration hash change of unknown authorship; subsequent continuations observed no change. No clean configuration-isolation pass is claimed for that first phase.

A bounded independent audit confirms that one previously documented extraction gap on an unflagged page remains outside the 25-item mandatory review queue. Completion of that queue is not exhaustive visual verification. The writer was not supplied prior findings; the post-review result is recorded below. Planning took 5m 28s and stopped for explicit approval. The approved direct drafting phase took 14m 29s (3,918,314 input tokens including 3,685,504 cached; 22,600 output). The writer loaded the shared regulation reference from the committee skill, performed separately scoped regulation RAG, visually checked three additional original pages, corrected two, and automatically refreshed the affected index. Source summary domains remained unselected. The letter and plan passed an independent technical check with 125 valid references and no other findings.

Before the independent full review, the successful phases total 41m 29s, 9,202,870 model tokens and USD 16.73 at the historical comparison rates from 08C. Including the unsuccessful maintenance continuation: 44m 45s, 9,715,461 tokens and USD 17.91. These are sums of phase wall times, excluding operator gaps between phases; they do not exclude every infrastructure wait inside a phase. The previous direct run took 27m 15s including preparation and USD 17.01, but left all 25 mandatory reviews pending and created no plan. Current planning plus drafting alone took 19m 57s. Thus this is broader work at a similar historical use value, not proof of a causal saving.

Two regulation source-view lookups returned `source_locator_not_found` in a direct local reproduction; the experimental bridge reported them generically. Separate original-text extraction succeeded. Automatic file opening is unavailable in the headless test host. Independent full review completed in 14m 44s: 4,841,461 input tokens (4,620,544 cached), 21,031 output, historical use value USD 7.88. It added supported findings and qualifications, corrected one more source page and refreshed the index. A final 1m 24s phase reverified five plan citations affected by that canonical revision. The final independent technical check reports 250 valid reference occurrences across the letter, plan and verification record, with no other findings. Original PDFs and Project Subject are byte-identical to their starting copies; no source summaries or medical classification were created.

Total successful phases through review and reference cleanup: 57m 36s, 14,372,208 model tokens, USD 25.45 at the historical rates. Including the unsuccessful continuation: 60m 53s, 14,884,799 tokens, USD 26.63. Embedding is separate: 677,971 measured source-embedding tokens including correction refreshes, plus 491 query tokens across 14 query requests. No cash-cost claim is made for embedding.

The independent audit rechecked the previously identified original-page image: that specific omitted finding remains absent from both the revised letter and its verification record. The writer and reviewer were not given prior experiment findings. The gap is retained as an experiment result; this is not an exhaustive clinical/legal quality pass. This does not justify changing the OCR or retrieval engine within Correction 10.

Actual model-facing rollout inspection found the complete text of each required guidance body at least once in its completed phase, with no context compactions in those phases. It also found clipped non-guidance outputs: seven during drafting, including six aggregations of multiple tool results (regulation results, source reads or mixed calls), plus a clipped shell search. Plan and embedding continuations also had clipping. This is concrete evidence for the separate Correction 11 aggregation rule; that rule is not implemented in Correction 10. This audit does not assert that every repeated invocation was individually delivered in full. Evidence: `.test-runtime/correction10/guidance-delivery-audit.json`.

## Small-file matrix

Run after Osmo, using identical synthetic evidence and requested briefing in all four cases. Check available choices, explicit summary selection, internal summary location, source/subject preservation, original citations and absence of unrequested integrated medical summaries. In the two medical cases, additionally select medical classification to exercise the conditional third route. Capability state and managed assets are prepared in controlled dedicated project fixtures; this tests workflow behavior with the capability enabled/absent, not the installer purchase or activation flow.

| Medical capability | Internal summaries selected | Result |
| --- | --- | --- |
| Absent | No | Passed: only two options, selected briefing and working plan, no internal summary, `summary: not_required`; source and subject unchanged |
| Absent | Yes | Passed: selected internal summary under `.editorlm/knowledge/`, applicable maintained approval, `summary: finished`, requested briefing, no visible summary artifact; source and subject unchanged |
| Installed | No | Passed: third option appears last; briefing created directly, then separately requested classification retains both visits; no internal or integrated medical summary, `summary: not_required`; source and subject unchanged |
| Installed | Yes | Passed: third option appears last; selected internal summary remains current after separately requested classification; briefing and both classified visits retained, no integrated medical summary; source and subject unchanged |

Matched scope is source preparation plus the same requested briefing, including the selected internal summary where applicable. The later medical-classification phases are excluded from this table.

| Medical capability | Internal summary | Active time | Model tokens (input plus output) | Historical USD |
| --- | --- | --- | ---: | ---: |
| Absent | No | 3m 18s | 441,863 | 1.41 |
| Absent | Yes | 3m 38s | 487,334 | 1.24 |
| Installed | No | 3m 20s | 511,464 | 1.24 |
| Installed | Yes | 3m 44s | 532,426 | 1.70 |

The two additional classification phases took 1m 50s / 230,359 tokens / USD 0.77 without an internal summary, and 2m 04s / 256,254 tokens / USD 0.71 with one. All four briefings preserve the recorded findings and distinguish reported symptoms from examination evidence. The independently checked reference counts are 5, 21, 32 and 40 respectively across the relevant documents and internal summaries, with no invalid or stale references. Fresh computed state confirms the selected evidence source is complete and indexed in all cases; its summary is `finished` only in the two selected cases. The managed regulation copy in the small medical fixtures is outside the selected evidence-processing scope and remains partial; no whole-corpus completion is claimed.

One trial per condition is functional acceptance, not a stable performance benchmark. Summary selection added about 20–24 seconds in these pairs, while costs varied with the cached/uncached mix. In particular, the first summary case used more total tokens but cost less at the comparison rates; this does not establish that summaries lower cost.

The first-session wrapper hash guard also reported configuration changes in the small projects. A read-only section-hash comparison across the first medical project's launch isolated the change to one new `projects` entry: that exact test folder with only `trust_level = "trusted"`. No other configuration section changed in the observed interval; earlier hash-only observations cannot be attributed individually. All native runs still use explicit model/effort and ignore user configuration. The native project `.codex/config.toml` also appears as an incorrectly placed file in status; it is not registered evidence and is not included in the selected source scope. These are reported separately from route/artifact acceptance.

## Historical comparison and accounting

| Run | Scope | Active minutes | Model tokens, millions | Historical USD |
| --- | --- | ---: | ---: | ---: |
| 08C direct, Low | Letter; 25 mandatory OCR reviews remained pending | 27.24 | 13.549 | 17.01 |
| Osmo 16, Low | Classification, medical summary and plan; no letter | 41.28 | 13.683 | 25.07 |
| Osmo 15, High | Classification, medical summary and short letter | 50.40 | 17.586 | 34.44 |
| Correction 10 through first letter | Preparation including mandatory reviews, plan and letter; excludes failed continuation | 41.48 | 9.203 | 16.73 |
| Correction 10 full successful phases | Also full review and citation cleanup | 57.61 | 14.372 | 25.45 |
| Correction 10 full observed run | Includes unsuccessful harness continuation | 60.88 | 14.885 | 26.63 |

Prior figures and rates come from [08C](08C_Osmo_Direct_RAG_Experiment.md). All costs use USD 10 / 1 / 50 per million uncached-input / cached-input / output tokens; reasoning is already included in output. They are historical use-value estimates, not current prices or observed bills. Time is the sum of native phase wall times, excluding operator gaps. These figures exclude parent development/audit work and OCR/embedding monetary costs. Cached input is a subset of input, not an additional token count. Different deliverables, review scopes and reasoning effort prevent a controlled savings claim.

The complete measured experiment series—Osmo including its failed continuation, four preparation/briefing trials and two classification follow-ups—totals 78m 48s and USD 33.70. Ignored machine-readable evidence is in `.test-runtime/correction10/live-metrics.json`, `artifact-audit.json`, `small-matrix.log` and `scope-audit.json`.

## Completion and limits

Local implementation, automated verification, Osmo, all four small-file route trials and the focused change-scope audit are complete. The audit confirms unchanged Project Subject, Plan, Document Review, Finalize, Evidence Packet and Source Acquisition bodies, no OCR/extraction/embedding-engine changes, and no implementation of Correction 11. Original evidence and agreed subjects were preserved. The known Osmo omission and host/harness observations above remain explicit limitations. Packaging and production deployment are separate from this local implementation/test task.

## Verified release — 2.5.17

The user explicitly approved hosted deployment and the matching client distribution. The release is built from an isolated checkout that excludes concurrent installer changes. Catalog 164, Workflow 1.0.27 and the served cores require client 2.5.17 so the selected-summary instructions cannot be applied against older completion semantics. The release retains the existing signed capability packages. Production deployment and installer publication passed their live checks.

Release source: `f65aa0dd559b961c6b77fab90092faedcbd5ab97`; Render deployment `dep-daq353ff3r2c73d77mf0`, GitHub deployment 6623413849. Both source-release GitHub workflows passed; the final service-root documentation commit also passed service CI. The final isolated client build passed 912 tests with zero failures and four environment skips (916 total); the 122-test service suite and 18 focused compatibility checks passed. The isolated tree excludes concurrent installer work, explaining its difference from the earlier whole-worktree test count. Initial clean-checkout failures were missing test mirror data, Windows newline conversion of the signed law source and old-version test expectations; all were resolved before the successful full build.

Authenticated production acceptance compared the complete Workflow, all 14 cores and their reference deliveries with committed expected bodies; old-client rejection and anonymous-skill denial also passed. The release gate verified all five signed 2.3.1 declarations, client/platform resolution and the matched EXE/macOS ZIP/VSIX hashes. The exact packaged VSIX activated successfully in isolated Windows VS Code. VSIX isolated module/tokenizer execution and macOS archive/executable/shared-VSIX checks passed; no clean-machine installation or native Mac acceptance is claimed. The verified VSIX was also installed in the existing EditorLM profile, and live guidance acceptance used a fresh dedicated test workspace. Existing user-project sources were not changed.

The matched set is published at [2.5.17](https://github.com/MarkmanGilad/EditorLM-Downloads/releases/tag/v2.5.17) in the private downloads repository. Evidence: `.test-runtime/correction10-release/package.log`, `service-tests.log`, `live-guidance-receipt.json`, `native-smoke/receipt.json`, `publish.log`, and `release/verified-2.5.17.json`. Correction 11 remains unimplemented.

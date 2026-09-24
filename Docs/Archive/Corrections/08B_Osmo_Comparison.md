> Archived on 2026-09-24. Historical plan/evidence; current behavior is described in the [Project Book](../../Project_Book/00_README.md). Remaining work is tracked in the active planning documents; this archive does not claim unresolved acceptance passed.

# 08B — Osmo tool-contract comparison

Status: release 2.5.15 published and deployed; the authorized comparison finished on 23.09.2026. Tool-call failures fell substantially, but total tokens increased. Output clipping and acceptance limitations remain; see below.

## Release and experiment

Client 2.5.15 was packaged for Windows and macOS from one verified VSIX, committed as `ca530ec1189505cc400c033b6304a41d22d4c9e3`, pushed and deployed in Render `dep-dapq9mbtqb8s73ddqs80`. Health/catalog authentication checks passed. The matched installer set is published in the private [downloads release](https://github.com/MarkmanGilad/EditorLM-Downloads/releases/tag/v2.5.15). There were 868 passing Node tests, zero failures and four conditional skips; native Mac execution is not claimed.

The user explicitly approved both installer upload and processing the 13 medical source copies in OpenAI Codex with `gpt-6-astra`, reasoning `low`, up to four fresh source workers at once, then a fresh merger. A coordinator orchestrates the run. Actual worker model/effort settings were checked in session records. Sources and agreed subject are hash-identical to baseline B; originals remain unchanged. The effective task prompt differs only by the isolated project path. Product code and all 25 managed scripts are pinned to the extracted verified VSIX; the test bridge supplies controlled current-product guidance/account responses, so this run is separate from authenticated deployment acceptance.

Baseline B: `plan14-host-codex-06-osmo-astra-mudawszx`, root `01a0cb6f-dc8e-7930-a1f3-37fff3d2f87d`. New run: `plan14-host-codex-06-osmo-astra-mudxuhi1`, root `01a0cdc0-d77c-7933-90dd-eaa831ab00f7`, started 2026-09-23 10:12:41 UTC. Private source copies, transcripts and diagnostic scripts stay under `.test-runtime/` outside Git.

## Measurement rules

- Include coordinator, all source workers and merger; distinguish a partial run from a complete one.
- Count actual model MCP requests, including validation rejected before the bridge. Baseline has no wire capture: 918 bridge requests minus 16 automatic capability requests plus 34 observed pre-bridge rejections reconstructs 936 agent calls and 124 failures. This is stronger than the earlier 90 bridge-only failures, but unprinted pre-bridge replies cannot be excluded. New wire logging directly counts request/response pairs. Classify invalid arguments, response-budget refusals and source-state errors separately; report successful normalization separately.
- Input tokens include cached input. Report cached and uncached input separately; total means input plus output, not billable cost. Tokenizer measurements of static guidance are not actual provider usage.
- Compare complete guidance bodies with their expected hashes and model-visible output, not merely the presence of a truncation warning. Distinguish individual EditorLM continuation from host clipping of an aggregate output.
- Verify completion and whether omitted source ranges were subsequently read; no comprehensive clinical-quality verification is claimed.

## Completed comparison

| Metric | Baseline B | 2.5.15 | Change |
| --- | ---: | ---: | ---: |
| Completed sessions | 15 | 15 | Same |
| Model responses | 426 | 374 | −12.21% |
| Agent MCP calls | 936 reconstructed | 920 exact | −1.71% |
| Failed calls | 124 (13.25%) | 7 (0.76%) | −94.35% count |
| Input tokens including cache | 26,794,512 | 27,970,533 | +4.39% |
| Cached input | 24,853,248 | 25,947,776 | +4.40% |
| Uncached input | 1,941,264 | 2,022,757 | +4.20% |
| Output tokens | 188,291 | 196,259 | +4.23% |
| Input plus output | 26,982,803 | 28,166,792 | +4.39% |
| Largest request input | 164,013 | 197,634 | +20.50% |
| Compactions | 0 | 0 | Untested recovery |
| Clipped host outputs | 19 | 13 | Includes different content types |

New failures: two schema rejections for more than 20 metadata ranges; five response-budget refusals despite valid numeric arguments. No new source-state/approval/version failures occurred. No oversized successful calls or applied-limit responses were observed, so this run does not demonstrate clamping in action. Five response-budget refusals remain an improvement opportunity; their precise implementation cause was not established by this observational run.

The equal 13-source-worker scope consumed 21,342,904 total tokens versus 21,388,734 (−0.21%), while uncached input rose 13.34%. End-to-end token usage therefore did not improve; lower tool-error frequency cannot be equated with token savings or equal document quality.

Finished 10:59:31 UTC, duration 46m50s. All 15 sessions completed on actual Astra/low settings. Thirteen current source summaries are registered, with zero pending/unresolved OCR and unchanged originals. Both main documents and both plans exist. Two standalone VERIFICATION.md files present in baseline were not produced; reference checks passed but are not a substitute for those artifacts or a clinical review. Treat output scope as similar, not identical.

The Codex process exited 0, but the wrapper exited 1 on its configuration-invariance postcheck: the global config hash changed, with mtime near startup (10:12:42 UTC), writer unknown. Launch used --ignore-user-config and explicit flags; actual model/effort are confirmed in every session. The result and transcripts were retained. This is a recorded acceptance failure, not a clean harness pass.

Baseline failures: 38 nonqueued-review rejections; 34 pre-bridge invalid review requests; 12 invalid approval contexts; 10 invalid text budgets/ranges; 9 invalid queue limits; 9 missing review revisions classified as stale; 4 completion failures; 4 generic bridge errors; one metadata-range cap; one response-token-budget refusal; one missing version; one duplicate review.

## Instruction and source-output integrity

Baseline: 19 clipped host outputs, but complete bodies in all 49 outputs containing skill/reference/workflow guidance. Two combined outputs containing guidance were clipped only in neighboring data. No compaction occurred, so post-compaction retention is untested.

The current composed workflow is 1,642 `o200k_base` tokens versus 1,569 previously (+73, 4.65%). Largest current core: 1,358 tokens; reference: 997; generated router: 234. These are below the 9,500 core/reference response ceiling. Workflow has a character gate rather than that token gate. Tool-description length (maximum 1,849 under the 1,900 project ceiling) is a different measurement from full tool schemas or combined function output.

The 9,500 ceiling in EditorLM text/metadata responses does not prevent host truncation when an agent prints multiple responses together. In baseline source08, four source reads were printed through one function output: 15,411 reported tokens against the default 10,000 output budget, with 5,411 omitted. Numbered text jumped from line 551 to 1195. Subsequent cached-text printing recovered 599 of the 643 fully omitted lines; lines 552–595 were not found in later numbered-text outputs. Images or earlier revisions may mitigate that gap, so this is not proof of an omitted clinical finding.

Completed source-worker audit: six outputs clipped ordinary source text. Later visible canonical reads recovered all examined missing rows in source03 (1 row), source04 (323), source05 (17), source06 (734) and source07 (37). Source12 lost 132 rows and reread 87, leaving refreshed-text rows 1051–1095 (45 rows) unprinted before summary registration. The worker had already viewed physical page 19 and submitted its correction; 40 of these 45 lines match earlier visible text exactly. This is incomplete refreshed-text rereading, not evidence that all 45 lines or a clinical finding were never available.

Two full-catalog prints, in source07 and source12, exceeded the function output budget (11,120 reported tokens versus 10,000). They removed four entire definitions and parts of two others despite each tool description being below its ceiling. Neither worker used five of the affected tools. Source12 reloaded the complete read definition before first use; source07 printed that definition and invoked its first read in the same cell, so the model saw the definition only after the invocation. The latter does not satisfy definition-before-first-use. Both workers received the complete router; this was not caused by router truncation.

Two final-merger ordinary summary/status outputs clipped. One inner shell call requested 16,000 output tokens, but its outer function output retained the default 10,000 budget. Subsequent reads restored the audited substantive summary content: all 969 noncomment lines of at least 40 characters across 13 summaries were visible verbatim in model tool outputs. Short lines/headings and comprehension are not covered by this check. Final totals: 13 clipped outputs—six source-text, two summary-text, two tool-catalog and three registration/reference-check outputs. All 78 skill/reference/workflow bodies in 75 successful guidance responses matched both wire hashes and complete model-visible text. Encrypted child handoff payloads can be compared for transport equality; their plaintext token size cannot be inferred from ciphertext.

One clipped reference-check result was a single MCP response for two documents, reported by the host as 97,272 tokens. The agent retained it in a variable and subsequently printed the valid/error counts and both issues, corrected them, then obtained 1,514 valid document references with no issues and 1,178 valid summary references with no issues. Printing each tool response separately cannot by itself prevent this single-result case. All 15 router bodies were delivered intact; all 14 initial child handoff ciphertexts matched their parent copies (plaintext content/length not independently observable); no compaction occurred, so recovery after compaction remains untested.

## Context window versus tool-output limits

The context window is the total model input capacity, not a guarantee that each tool delivers an arbitrarily large result. EditorLM imposes its own 9,500 estimated-token ceiling on serialized source-text/metadata responses (`src/shared/responseBudget.ts`); this includes JSON encoding and a 64-token envelope reserve, and uses the larger of tokenizer count and the UTF-8 estimate. It is not a universal Codex document-reading limit. Bounded source reads return continuation information so the remaining text can be requested.

A separate host output budget applies to printed function results. The observed default in this experiment is 10,000 tokens per function output; ordinary source text, tool definitions and guidance can all be clipped there. The function tool exposes an output-budget option, but increasing it is not an unconditional guarantee of delivery. Several individually bounded MCP replies printed together can exceed that aggregate budget. Missing output must be reread and coverage verified; retaining text in a script variable does not mean the model has seen it. No context compaction is needed for this failure to occur.

## Limits of comparison

Workflow and six skill bodies differ from baseline in addition to tool-contract changes. This is a comparison of the current product against the historical run, not an isolated causal test of tool descriptions. A single stochastic run, altered host versions and the baseline's resumed startup clarification also limit causal interpretation. Fewer tokens alone do not prove equal document quality; completion and text-delivery checks must be reported alongside usage.

## Follow-up

The approved router sentence in plan 08 addresses aggregate printing only and is not included in the evaluated 2.5.15 runtime. A complete remedy must also handle an oversized individual reference-check result, preserve access to every issue, and verify continuation/recovery rather than rely on a larger context window. Do not present the current run as proof that instruction discovery is fully compliant or all outputs are complete. No product code was changed during this comparison.

## Local evidence

- `.test-runtime/08-2515-new-run.json`, `08-2515-artifacts.json`, `08-2515-package.log`, `08-2515-publish.log`, `08-2515-deployment-check.json`.
- `.test-runtime/08-2515-evaluation/baseline.json`, `analyze_run.py`, `new-final.json`, `final.json`.
- `instruction-audit.json`, `instruction-audit-newrun.json`, `instruction-wire-newrun.json`, discovery/handoff reports and scripts in the same evaluation directory.
- `structural-comparison.json`, `clipped-source-recovery.json`, `clipped-source-recovery-baseline.json`.

- Final structural/configuration checks: `final-structural-comparison.json`, `config-hash-observation.json`; clipping recovery: `clipping-recovery-audit.md`, `merger-summary-visibility.json`, `router-delivery-newrun.json`, `instruction-final-summary.json`.

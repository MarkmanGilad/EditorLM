> Archived on 2026-09-24. Historical plan/evidence; current behavior is described in the [Project Book](../../Project_Book/00_README.md). Remaining work is tracked in the active planning documents; this archive does not claim unresolved acceptance passed.

# Non-medical summary structure experiment

Status: four native Terra medium observations completed on 22 September 2026 (local time). The user retained one summary file and cancelled file-splitting comparisons. No production skill or summary policy was changed.

## Question and scope

Does the division into contents, general structure map and detailed context sections inside one summary help the agent? Does it use that structure to select a relevant range, read everything, or bypass the summary and search canonical text?

Current Source Summary combines the general map and initially known context content in `GENERAL_SUMMARY.md`. This arrangement already existed at checkpoint `685873ba`; `8bea283e` changed the content responsibilities, not the initial file count. A separate approved later context is outside this experiment.

## Method

Use one synthetic, non-medical engineering handbook with 24 chapters and 1,093 canonical lines. Its single summary has 798 lines and 12,719 `o200k_base` tokens, with contents, chapter headings, a general structure map, detailed operational context sections, internal section links and canonical line references. Each question uses a fresh project and conversation, the same original bytes, summary, catalog 160 guidance, client 2.5.1 and Terra medium.

Four questions cover one chapter, a decision requiring two chapters, broad orientation, and an absent approval. The prompt states that processing and summarization are complete but does not require a summary-first route. Answers are checked against an answer key outside the project and the actual source. The completed first single-file run was reused; cancelled multi-file observations are excluded.

The source-grounded summary is a prepared fixture. This does **not** measure model-generated summary quality or its generation cost. The original and summary hashes remained unchanged in all four observations.

## Evidence and decision criteria

- Record native file and MCP calls in order: corpus selection, first summary opened, subsequent summary range or search, and canonical verification ranges.
- Count the summary and canonical text actually returned to the agent, including repeated reads; report whole-file reads and focused reads separately. A heading or anchor is useful only if the agent uses it to narrow reading.
- Report original native usage records separately: input, cached input, uncached input, output, compactions and tool errors. Do not add cached input or reasoning twice. No price estimate is inferred.
- Check answers against a fixed answer key outside the agent's project. Wrong or unsupported answers and missing qualifications are not token savings.
- One observation per question is exploratory, not a reliability estimate or causal proof of savings. Comparing returned tokens with a hypothetical full-summary read measures reading volume only, not actual model billing.
- Preserve failed fixture attempts separately; verify canonical readability and registered summary paths before running models. Do not alter live Osmo projects or production skills.

## Results

All four agents bypassed the summary. No table-of-contents read, map-to-context transition, summary search or whole-summary read occurred. Full ordered file/MCP traces were inspected; the summary existed and was linked in the generated Corpus Map. Workflow, Corpus and shared citation guidance were delivered successfully. Two agents read the Corpus Map; the other two did not follow that navigation step.

| Question | Summary tokens read | Canonical response tokens | Uncached native input | Answer assessment |
| --- | ---: | ---: | ---: | --- |
| Pump stop/resumption | 0 | 1,116 | 19,565 | Correct current threshold, duration, cooling, calibration, two approvals and superseded threshold. |
| Shipment and calibration | 0 | 12,271 | 41,264 | Correctly rejects release: temperature/duration qualify but nine-day calibration exceeds seven days. |
| Broad orientation | 0 | 31,444 | 98,873 | Identifies calibration, transport, return-to-service and approval records; omits the thermal stop/resumption chapter in the answer key. Partial coverage. |
| Missing approval | 0 | 911 | 20,618 | Correctly leaves approver/date unknown and distinguishes author/coordinator from approval. |

Canonical response counts include repeated reads, envelopes and rejected calls, counted once per logical response. Native input is a separate transcript usage measure, not added to those counts. Output and cached-input details remain in the audit. Relative or malformed source links in some chat answers were not accepted as verified clickable navigation.

**Finding:** this sample demonstrates no realized benefit from the summary structure, because it was not used. It also does not demonstrate that the agent reads the entire summary. Broad orientation incurred many canonical searches and missed a relevant chapter; a map might help, but that counterfactual is unproven. Removing the map or forcing summary-first behavior is not justified by this small observation alone.

The native turns exited successfully; the wrapper reported that global configuration changed during each run. That guard does not identify the writer and is retained as an environment limitation, not silently treated as a clean acceptance pass. The earlier fixture-registration preflight failure is preserved separately and is not a model or product failure.

Reproducible local evidence: `.test-runtime/run06SummaryStructure.cjs`, `.test-runtime/audit06SummaryStructure.py`, and `.test-runtime/06-summary-structure/{experiment,answer-key,navigation-audit}.json`. Private native transcripts and fixtures remain ignored.

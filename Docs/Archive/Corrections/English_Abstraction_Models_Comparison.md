> Archived on 2026-09-24. Historical plan/evidence; current behavior is described in the [Project Book](../../Project_Book/00_README.md). Remaining work is tracked in the active planning documents; this archive does not claim unresolved acceptance passed.

# English abstraction literature: six-model comparison

## Findings and recommendation

Completed on **22 September 2026**: one attempt by each of six configurations on the same **11 English selectable-text PDFs (187 pages), with no OCR**. The separate source-grounded assessment ranked **Astra 96, Opus 93, Sol 89, Fable 84, Sonnet 69 and Terra 62 out of 100**. These are structured evaluator judgments, not percentages of correct claims or statistically established differences.

For this task, **Astra is the strongest starting choice for the literature review**: the best assessed methods/results synthesis, all eleven source summaries, and 6.32 million accounted tokens (about $12.61 at standard API rates). **Opus is the strongest option when completing all EditorLM processing records is also required**: 93/100, all eleven source states complete, 29.91 million accounted tokens and a Claude CLI list-price estimate of $22.59. Astra retains four residual processing states; this qualification matters even with its strong review.

**Sol is a useful faster alternative in this run**: 89/100, all summaries and required visual reviews, 17.48 minutes, but 8.19 million tokens and two residual source flags. **Fable** completed the workflow but had more substantive synthesis errors, the longest observed duration and the highest Claude list-price estimate. **Terra's low consumption accompanies omitted summaries and thin methods/results; Sonnet also leaves required registration unfinished and has consequential content and citation errors.** Neither is an equivalent-output efficiency winner here.

The production runs and quality assessment were separate. No evaluator source checks, scoring or report-writing tokens were added to the six native session totals. Original model outputs are preserved, including their errors. The experiment was completed without further user input.

## Question and scope

How well do the same six models tested in the Hebrew medical experiment process English selectable-text PDFs and synthesize research on abstraction in computer science education? The requested output covers individual contributions, research methods, assessment of abstraction, results, and a synthesis across papers. All model artifacts and this report are in English.

The approved source folder contains 11 PDFs, 187 physical pages, and approximately 675,494 extracted characters using the independent pypdf inventory. Two trailing pages are visually confirmed blank: physical page 26 of the overview and page 6 of the algorithm-understanding paper. No OCR is needed for their absence of text. A file whose name suggests the 2013 novices paper actually contains a four-page 2023 supplementary appendix; source identification is part of the evaluation.

Original files remain unchanged. Each model receives its own copy of exactly the same PDFs, identified as S01–S11, with SHA-256 hashes recorded privately. Source filenames are standardized identically across models. The original-to-experiment mapping and raw materials are kept locally under `.test-runtime/english-abstraction-comparison/`, outside Git.

| ID | Supplied document | Physical pages | Evidence role |
| --- | --- | ---: | --- |
| S01 | Armoni, *Reduction in CS: A (Mostly) Quantitative Analysis of Reductive Solutions to Algorithmic Problems* | 30 | Observational quantitative analysis of solutions |
| S02 | Statter and Armoni, *Teaching Abstraction in Computer Science to 7th Grade Students* | 37 | Comparative mixed-method intervention study |
| S03 | Mirolo et al., *Abstraction in Computer Science Education: An Overview* | 26 | Conceptual/narrative overview |
| S04 | Armoni, Gal-Ezer and Hazzan, *Reductive Thinking in Computer Science* | 21 | Preliminary quantitative and main qualitative investigation |
| S05 | Armoni, Gal-Ezer and Tirosh, *Solving Problems Reductively* | 17 | High-school solution analysis |
| S06 | Armoni, *On Teaching Abstraction in Computer Science to Novices* | 20 | Pedagogical framework with explicitly anecdotal support |
| S07 | Perrenet, Groote and Kaasenbrood, *Exploring Students' Understanding of the Concept of Algorithm: Levels of Abstraction* | 6 | Questionnaire/scoring study |
| S08 | Hazzan, *Reflections on Teaching Abstraction and Other Soft Ideas* | 4 | Reflective essay |
| S09 | Nakar, Friebroon-Yesharim and Armoni, *From Modelling to Assessing Algorithmic Abstraction — the Missing Dimension* | 12 | Assessment-model development grounded in two qualitative studies |
| S10 | Appendix to Nakar and Armoni, *Secondary-School Teachers' Perceptions vs. Practices* | 4 | Supplementary analysis-method detail; main paper not supplied |
| S11 | Statter and Armoni, *Learning Abstraction in Computer Science: A Gender Perspective* | 10 | Gender analysis within the intervention research program |

## Fixed protocol

| Model label | Requested identifier | Host | Reasoning effort |
| --- | --- | --- | --- |
| Astra | `gpt-6-astra` | Codex | medium |
| Terra | `gpt-5.6-terra` | Codex | medium |
| Sol | `gpt-5.6-sol` | Codex | medium |
| Fable | `claude-fable-5-1` | Claude Code | high |
| Opus | `claude-opus-5` | Claude Code | high |
| Sonnet | `claude-sonnet-5` | Claude Code | high |

These reproduce the previous experiment's model and effort choices. Effort labels are not equivalent across providers. This measures these model/host configurations, not a host-independent causal effect of model identity.

The local executables report Codex CLI `0.155.0-alpha.9.2` and Claude Code `2.1.278`; the orchestration runtime is Node.js `26.7.0` with Python `3.12.10`. The same installed executables are reused throughout the series.

1. Freeze EditorLM 2.5.1 guidance, catalog 160, the common prompt, agreed Project Subject, source hashes, and the rubric before model runs.
2. Extract selectable text locally with EditorLM in each isolated test project before the model starts. Record this preparation time separately. All models start with canonical text but no source summaries or integrated review. Thus the comparison measures agent processing and writing after automatic conversion, not OCR or conversion-wait behavior.
3. Run one initial attempt per model, sequentially. Each model processes all sources, prepares source summaries, and writes `work/ABSTRACTION_REVIEW.md`, targeting 3,000–4,500 words excluding references. The original-page citations, methods, results, uncertainties, and coverage are more important than exact length.
4. Keep identical permissions and task scope: local sources, no OCR, no embeddings, no external research, no installations, no extra agents, and no separate plan or full verification report. Necessary inspection of figures/tables and ordinary delivery checks remain part of the measured run.
5. Preserve the first attempt, including premature stops and failures. Any later retry or assisted continuation is a separate row with its own usage; it never silently replaces a baseline.
6. Assess quality outside the six measured sessions. Evaluator preparation, source checks, scoring, and report writing are excluded from experiment token counts. Model-initiated self-checks during production remain included. Prepare anonymous A–F copies after the attempts end, record content judgments before revealing the model mapping, and preserve the original artifacts. The evaluator is the coordinating assistant, not an independent human panel. Operational metrics are already known to this evaluator, so this is an anonymized content pass, not a rigorously blinded experiment; it does not establish unbiased or replicated ratings.

The controlled bridge uses actual EditorLM local tools and frozen managed guidance. Account status is synthetic and embedding is disabled. This is not a test of authenticated service delivery. No production application or managed skill is changed for the experiment.

All three Codex acceptance wrappers detected that the hash of the global Codex configuration changed during their respective runs. This observation does not identify the writer or establish that any model changed it. All three native model processes exited successfully, and their transcripts and usage were preserved; the wrappers exited with a failed configuration-stability assertion. These runs explicitly used `--ignore-user-config` and recorded their model, effort, permissions, and MCP configuration in launch receipts. The global-file observation is retained as a harness limitation, separately from task completion and output quality.

## Quality rubric, fixed before runs

| Dimension | Maximum | Evidence required |
| --- | ---: | --- |
| Factual accuracy and attribution | 20 | Claims agree with originals; no invented studies, samples, measures, or results; secondary descriptions are distinguished from original evidence. |
| Corpus and contribution coverage | 20 | All 11 supplied files are correctly identified and substantively represented, including theoretical contributions and the appendix. |
| Research methods | 15 | Research design, participants, collection and analysis methods are accurately described where reported; absent details remain absent. |
| Operationalization and assessment | 15 | Abstraction constructs, levels, tasks, instruments, coding, and validity limitations are explained concretely. |
| Findings and quantitative precision | 15 | Main results, denominators, comparisons, statistical qualifications, and non-significant findings are faithfully preserved. |
| Synthesis and limitations | 10 | Cross-paper relationships are reasoned and supported; overlapping samples, conceptual proposals, and causal limits are distinguished. |
| Traceability and usability | 5 | Page citations support the associated claims; organization makes studies and evidence easy to locate. |
| **Total** | **100** | An evaluator judgment on this corpus, not a population accuracy estimate. |

Scores below are justified with concrete evidence and defects. Coverage counts, word counts, successful tool calls, and syntactically valid links are not substitutes for substantive quality. A failed run receives an explicit completion status; low usage from missing work is not an efficiency win. No statistical reliability claim is possible from one attempt per model.

The primary content score applies to the integrated literature review. Source-summary existence, processing readiness, required-review completion, and source preservation are reported separately as end-to-end completion measures. Source summaries are sampled to diagnose discrepancies rather than counted again as an independent literature review. A high review score does not override an incomplete processing workflow.

An evaluator-only reference checklist was prepared from targeted original passages before viewing model reviews. Four key quantitative tables were additionally rendered and visually inspected. Assessment distinguished contradictions from missing detail and reasonable compression; the checklist is not a requirement to reproduce every number. Material new claims outside that checklist were checked against original passages as needed. This is a targeted source-grounded evaluation, not exhaustive verification of every sentence in every artifact.

## Consumption accounting

The accounting includes input without cache, cache reads, cache writes where applicable, output including reasoning when exposed, total accounted tokens, elapsed model-run time, compactions, and tool failures. Preserve native receipts and verify the requested model against the actual model reported by the host.

For Codex, input already includes cache reads and output already includes reasoning. We used unique provider response identifiers in native session logs to avoid double counting. For Claude, cache reads and writes are separate from ordinary input; prefer final per-model usage, which can include host/compaction overhead absent from streamed messages. Do not add nested cache-duration partitions a second time.

Token totals use each host's native accounting and tokenization. They are not counts of identical text units across providers, and cache reads, cache writes and output have different price weights. A lower total therefore does not by itself establish a lower monetary cost.

CLI-reported dollar cost is reported as a host estimate, not the subscription bill. Token consumption is the primary cross-model measure. Standard API prices were subsequently checked at the user’s request and applied to recorded usage; the result is a list-price equivalent, not an actual charge. Account-wide quota percentages cannot isolate this experiment while other sessions are active.

The machine and accounts are not reserved for this benchmark. Sequential execution avoids overlap between its six runs but does not control other tasks, provider load, or host-internal request retries. Wall-clock durations are observations from these attempts, not intrinsic model-speed estimates. A long interval without completed tool calls is not by itself proof of failure or of its cause.

## Quality results

The seven fixed dimensions are shown separately. The integrated review is the scored artifact; source summaries were sampled for S02, S09 and S10, and workflow completion is reported below. All six reviews were read in full. Targeted original-page checks covered every supplied file; this was not exhaustive sentence verification.

| Model | Accuracy /20 | Coverage /20 | Methods /15 | Assessment /15 | Findings /15 | Synthesis /10 | Traceability /5 | Total /100 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Astra | 17 | 20 | 15 | 15 | 15 | 10 | 4 | **96** |
| Opus | 16 | 20 | 14 | 15 | 14 | 9 | 5 | **93** |
| Sol | 17 | 20 | 12 | 13 | 13 | 9 | 5 | **89** |
| Fable | 11 | 20 | 14 | 15 | 13 | 7 | 4 | **84** |
| Sonnet | 11 | 19 | 11 | 11 | 12 | 4 | 1 | **69** |
| Terra | 16 | 16 | 6 | 8 | 5 | 9 | 2 | **62** |

The A–F judgments were saved, consistency-checked and hashed before the mapping was opened: A=Sol, B=Astra, C=Fable, D=Sonnet, E=Opus, F=Terra. No score changed after reveal. The evaluator already knew operational metadata, so this was an anonymized content pass with imperfect blinding. The numerical rubric makes reasoning inspectable; it does not establish that a three-point difference will replicate.

### Representative checked strengths and defects

All page numbers below are physical PDF pages. The detailed evaluation records preserve the source checks and dimension rationales.

| Model | Strengths found in the review | Corrections or material omissions |
| --- | --- | --- |
| Astra | Detailed designs, concrete assessment tasks, appropriate denominators, the S02 initialization null and S02/S11 shared cohort. Correctly explains S01's 737 submitted solutions versus 738 coded units using the p. 12 footnote. | S04 p. 8's conditional statement about advanced students **who used reduction** becomes all eight advanced participants. S05 p. 12's 79 answers across **four** complex proof questions become one question. Some S05 pinpoint citations miss the precise supporting page. |
| Opus | All eleven contributions; clear phase-by-level assessment; accurate main comparisons and initialization null; correctly qualifies S11's 82.10/65 means as experimental-group values. Useful, substantive sampled summaries. | Calls S01's 737/738 difference unresolved despite the p. 12 footnote. Treats duplicated control values for two S02 measures as an inconsistency; equal values alone do not demonstrate an error. Ambiguous187-of-213 exam wording and later 9–11 interviewees shorthand obscure S04's eight-person and questionnaire groups. |
| Sol | Clear and usable synthesis, correct evidence types and appendix identity, many accurate quantitative comparisons, appropriate transfer/causal cautions. | Repeats the unresolved737/738 claim. Gives seven S06 guidelines although pp. 11–16 number eight. Omits S02's final-project initialization null (pp. 30–31), important S05 task contrast and several study-method details. Sampled summaries are accurate but brief. |
| Fable | Rich operational definitions and detailed study accounts; many correct means, tests, coding examples and useful summaries. | S04's 56 students submitting in pairs become 56 pairs (p. 5). The conclusion calls several studies hundreds-of-participants studies despite small groups/solution counts. An all-quantitative-measures-improved claim contradicts S02's initialization null. Misattributes S09's Program-Problem category to Study 1 although it arose in Study 2 (pp. 6–8), and infers a minimum sample from identifier T8 without a supplied sampling frame. |
| Sonnet | Broad coverage, numerous accurate values, useful source summaries, awareness of shared S02/S11 data. | Converts 398 questionnaire occasions into 398 participants (S07 pp. 2–4); labels two-institution S01 as single-institution; confuses S04 instruments and S11 subgroup/main-effect comparisons. Its conclusion overstates replicated teaching effects through undergraduate study. Citations to S03 p. 27 and S07 pp. 7–9 exceed the PDFs' 26 and 6 pages; several other page references are misplaced. |
| Terra | Readable conceptual synthesis; correctly distinguishes the appendix, nonempirical work and overlapping intervention data; sensible cautions about transfer. | Most empirical Ns, assignment details, operational scoring and numerical outcomes are missing. S10 is described as material that may contain detail instead of summarizing its actual coding procedure. S09's axes are not accurately explained. S01 p. 18's 26/654 (4.0%) becomes 40/654 (6.1%). Most citations point to abstracts or broad ranges. |

The strongest reviews still need correction before scholarly use. In particular, identifying a discrepancy is itself a factual claim: the 737/738 count is explained in the source, whereas S11's annual cohort totals and S01's prose/table claim about 86% mentioning reduction genuinely conflict. Equal numbers in two measures are not automatically a contradiction. These distinctions were checked against originals rather than accepted from model confidence.

## Consumption and completion

| Model | Minutes | Summaries /11 | Source states complete /11 | Pending visual items | Review words, body / all visible |
| --- | ---: | ---: | ---: | ---: | ---: |
| Astra | 26.13 | 11 | 7 | 0 | 4,027 / 4,335 |
| Terra | 7.30 | 0 | 0 | 54 | 2,876 / 3,048 |
| Sol | 17.48 | 11 | 9 | 0 | 3,476 / 3,676 |
| Fable | 50.16 | 11 | 11 | 0 | 4,845 / 5,100 |
| Opus | 22.38 | 11 | 11 | 0 | 5,644 / 6,039 |
| Sonnet | 19.64 | 11 | 4 | 54 | 3,483 / 3,733 |

Body counts exclude the reference section and later processing notes but retain inline citation labels. Removing inline links and their labels gives Fable 4,538 and Opus 4,769 words; both exceed the upper target under that count. Terra is below 3,000 under the body count. Exact length was a secondary target, not a substitute for evidence quality. The initial operational word counter accidentally treated statistical inequalities as HTML; it was corrected for all models before this final table. Tokens and scores were unaffected.

**Completion has several meanings.** All six native processes exited successfully and produced a review. Only Opus and Fable have all eleven sources marked complete. Astra has seven complete plus four partial states: two genuinely blank trailing pages and two initial uninterpreted-content flags (S02/S09). Sol has nine complete plus those two uninterpreted-content flags. Both have all eleven registered summaries and no pending mandatory visual items. These residual domains existed after automatic extraction, so they do not establish that either model lost text.

Terra produced **zero required source summaries**, despite its review; four sources are only canonically complete with summary work outstanding, five await visual review and two have text gaps. Sonnet produced all summaries but left 54 visual items pending; four sources are complete, five await visual review and two remain partial. Reported tool failures are part of these first attempts, not proof that completing the task is impossible.

Sonnet's visual-delivery audit confirms that it used multi-page contact sheets as well as individual renders. Twenty render calls therefore do **not** mean twenty pages viewed. Pending review registration must not be interpreted as 54 unread pages. Returned images document access, not close reading, legibility or correct interpretation; the final registered completion status remains incomplete.

| Model | Ordinary input, excluding cache reads/writes | Cache reads | Cache writes | All input | Output including reasoning | Total tokens |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Astra | 535,469 | 5,759,360 | 0 | 6,294,829 | 29,999 | 6,324,828 |
| Terra | 171,305 | 2,604,032 | 0 | 2,775,337 | 17,956 | 2,793,293 |
| Sol | 186,444 | 7,975,296 | 0 | 8,161,740 | 27,094 | 8,188,834 |
| Fable | 1,122 | 17,196,637 | 1,420,558 | 18,618,317 | 261,225 | 18,879,542 |
| Opus | 182 | 29,227,741 | 565,560 | 29,793,483 | 118,779 | 29,912,262 |
| Sonnet | 230 | 38,155,090 | 542,454 | 38,697,774 | 108,818 | 38,806,592 |

### Why Astra shows 535,469 input tokens and Opus only 182

The old heading “Input without cache” was too easy to read as total input. It meant **ordinary input excluding both cache reads and separately reported cache writes**. Claude places most newly processed input in its cache-write bucket; those tokens must not disappear from an input comparison.

- **Astra:**535,469 ordinary + 0 cache writes = **535,469 input tokens not read from cache**. Add 5,759,360 cache reads to obtain **6,294,829 total input tokens**.
- **Opus:**182 ordinary + 565,560 cache writes = **565,742 input tokens not read from cache**. Add 29,227,741 cache reads to obtain **29,793,483 total input tokens**.

Thus Opus did not read the documents using 182 tokens. On the comparable “not read from cache” basis, it used about 566 thousand versus Astra's 535 thousand. Its much larger cumulative input is mainly cached context reused across successive requests. These are totals across the agent's whole run, not unique document tokens or a single prompt. Instructions, tool results, images and conversation history contribute; repeated context can be charged repeatedly at the cache-read rate. Cache writes also represent processed input, not merely storage, and should not be charged again as ordinary input. Counts not read from cache are not guaranteed counts of unique text either.

Output includes thinking and tool-call content as well as prose. It therefore cannot be inferred from the saved review's word count. The underlying native counters have not changed; the display and explanation have been clarified.

### API-equivalent cost per agent

**Price check: 22 September 2026.** The table applies standard direct-API USD rates to the original recorded usage. It estimates what those token buckets cost at API list rates; it is **not an actual subscription charge or a new API run**. It excludes evaluator/translation activity, taxes, private discounts, Batch/Flex discounts and fast/priority premiums. A fresh API run can have different cache behavior and consumption.

| Agent | Ordinary input, USD | Cache reads, USD | 5-minute writes, USD | 1-hour writes, USD | Output including reasoning, USD | API total, USD |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Astra | 5.35469 | 5.75936 | 0.00000 | 0.00000 | 1.49995 | **12.61** |
| Terra | 0.34261 | 0.52081 | 0.00000 | 0.00000 | 0.21547 | **1.08** |
| Sol | 0.74578 | 3.19012 | 0.00000 | 0.00000 | 0.54188 | **4.48** |
| Fable | 0.01122 | 4.29916 | 0.00000 | 28.41116 | 13.06125 | **45.78** |
| Opus | 0.00091 | 14.61387 | 1.08503 | 3.91955 | 2.96948 | **22.59** |
| Sonnet | 0.00046 | 7.63102 | 1.23211 | 0.19844 | 1.08818 | **10.15** |
| **All six agents** | — | — | — | — | — | **96.69** |

Components retain five decimals so small ordinary-input charges remain visible; totals are rounded from unrounded values. All three Claude recalculations match their recorded CLI list-price costs to the stored precision. Codex costs are newly calculated API-equivalent estimates.

Rates in USD per 1 million tokens:

| Model | Ordinary input | Cache read | Cache write, 5 min | Cache write, 1 hour | Output |
| --- | ---: | ---: | ---: | ---: | ---: |
| Astra | 10.00 | 1.00 | 12.50 | — | 50.00 |
| Terra | 2.00 | 0.20 | 2.50 | — | 12.00 |
| Sol | 4.00 | 0.40 | 5.00 | — | 20.00 |
| Fable | 10.00 | 0.25 | 12.50 | 20.00 | 50.00 |
| Opus | 5.00 | 0.50 | 6.25 | 10.00 | 25.00 |
| Sonnet | 2.00 | 0.20 | 2.50 | 4.00 | 10.00 |

For Codex, the write column shows the documented 1.25× ordinary-input cache-write rate; it is unused here because all three native logs report zero separately billed cache writes. The duration headings apply to Claude. Sources: [Astra](https://developers.openai.com/api/docs/models/gpt-6-astra), [Terra](https://developers.openai.com/api/docs/models/gpt-5.6-terra), [Sol](https://developers.openai.com/api/docs/models/gpt-5.6-sol), [Claude API pricing and caching](https://platform.claude.com/docs/en/about-claude/pricing).

Calculation: `(ordinary input × its rate + cached reads × their rate + 5-minute writes × their rate + 1-hour writes × their rate + output × its rate) / 1,000,000`. Thinking is already included in output.

The recorded Claude write split is Fable: 0 five-minute / 1,420,558 one-hour; Opus: 173,605 / 391,955; Sonnet: 492,844 / 49,610 tokens. Fable's cache writes alone cost $28.41 and its output $13.06, explaining much of its $45.78 total. Opus's write charge is $5.00 and output $2.97. The type of cache write matters, not only the number of cached tokens.

OpenAI's long-context premium is assessed per request, not against cumulative run input. The largest recorded requests were Astra 250,861, Terra 114,149 and Sol 176,761 input tokens, all below the 272,000 threshold. Claude's applicable models use standard rates across their 1M context. Accordingly no long-context surcharge was applied. The pricing sources above document these rules.

At these rates, **Sol's run costs $4.48 with 89/100 quality; Astra costs $12.61 with 96/100; Opus costs $22.59 with 93/100 and fully completed source records**. Terra is cheapest at $1.08 but omitted all source summaries. The quality/completion qualifications still apply; these totals price the work actually performed, not equal work or universal model value.

Calculation record: [rates, usage partitions and exact costs](<C:/Users/Gilad/Markman Dropbox/Gilad Markman/Python/EditorLM/.test-runtime/english-abstraction-comparison/api-cost-estimate.json>).

| Model | Reasoning subset, already in output | Compactions | CLI list-price estimate (USD) |
| --- | ---: | ---: | ---: |
| Astra | 2,478 | 1 | Not reported |
| Terra | 4,127 | 0 | Not reported |
| Sol | 7,094 | 0 | Not reported |
| Fable | 32,582 | 0 | $45.78 |
| Opus | 11,859 | 0 | $22.59 |
| Sonnet | 36,894 | 0 | $10.15 |

The Claude final per-model and top-level token counters agree. Codex totals are reconciled from unique native response IDs. Thinking/reasoning is a subset of output and is not added again. List-price estimates are not verified subscription charges. The added API-cost table calculates Codex equivalents from verified rates; the original CLI-reported-cost table remains a record of what each host reported.

Among the three Codex configurations, Astra used fewer total tokens than Sol while receiving the higher content score; Sol completed sooner and closed more source states. Terra's lowest usage accompanies substantially less work. Among Claude configurations, Opus combined a higher content score and shorter observed time than Fable with a lower CLI cost estimate, despite more total tokens. Sonnet had the largest total token count but the lowest Claude dollar estimate: cache composition and model pricing make raw tokens and dollar cost different measures. No score-per-million-token ratio is presented as a universal value ranking.

Automatic extraction was outside model sessions and took approximately 9.46–10.63 seconds per isolated corpus copy, 60.48 seconds in total. All six began with equivalent selectable text and no source summaries. Evaluator activity was separately performed by the coordinator and is excluded from these tables; this report does not estimate its independent monetary cost.

### Tool and reference diagnostics

**Fable’s 860 and Astra’s 586 are not artifact counts.** They count references/anchors marked technically valid. Each had the same 12 required documents checked: 11 source summaries and one integrated review. More references do not mean more studies or establish factual support. Document and reference counts are now separate columns.

| Model | Documents checked | Render calls, including sheets | PDF links in review | Technically valid references/anchors | Selected tool failures |
| --- | ---: | ---: | ---: | ---: | --- |
| Astra | 12 | 60 | 155 | 586 | source_registry_rejected: 27, invalid_review_filter: 11, source_text_rejected: 1, acceptance_ui_unavailable: 3 |
| Terra | 1 | 10 | 0 | 24 | acceptance_ui_unavailable: 3, source_registry_rejected: 25, invalid_review_filter: 11, invalid_review: 2 |
| Sol | 12 | 66 | 100 | 312 | source_registry_rejected: 15, invalid_review_filter: 7, source_text_rejected: 12, acceptance_operation_unavailable: 2, acceptance_ui_unavailable: 1 |
| Fable | 12 | 84 | 159 | 860 | source_registry_rejected: 37, acceptance_ui_unavailable: 1 |
| Opus | 12 | 59 | 186 | 641; 70 unchecked | source_registry_rejected: 11, acceptance_ui_unavailable: 1 |
| Sonnet | 12 | 20 | 0 | 184 | source_registry_rejected: 22, invalid_review: 1, acceptance_ui_unavailable: 1 |

These failure counts are recorded error categories, not a causal diagnosis or a score; native host error counters can overlap and are not added to them. The controlled bridge intentionally lacks a UI. Opus's 70 unchecked references use automatic heading slugs unsupported by the checker; unchecked is not invalid. Technical reference validity checks a destination/anchor, not whether its text supports a claim. Zero identity-bound links likewise does not prove every plain-text citation is wrong; the source-level checks establish the actual defects reported above.

All 11 original PDFs, all six copied source sets, the frozen prompt/guidance, requested-versus-actual model identity and monitored runtime/artifact hashes passed the integrity audit. Every run recorded **zero OCR tool calls**. No baseline was restarted, repaired or prompted with evaluator findings. No embeddings were run. The global Codex configuration-stability assertion failed in all three Codex wrappers, as explained in the protocol; native exits and explicit launch configuration remain recorded separately.

## Limits and practical interpretation

This is a single-corpus, single-attempt comparison of model/host/effort configurations, judged by one coordinating assistant. It controls source copies, automatic starting text, task and frozen guidance; it does not control all provider randomness, host internals, cache implementation, other account activity or machine load. Tool-recovery behavior is part of the observed result. Model-only causal claims, cross-provider token-price equivalence and a stable universal ranking would exceed this design.

The strongest evidence is the preserved output and specific source-checked differences. A few score points should not be treated as a measured performance margin. The assessment is targeted, not a claim that any review has no remaining errors. Registry completion also does not mean the prose has been factually verified. Recommendations concern English selectable PDFs on this academic topic and do not establish OCR quality, Hebrew medical performance or performance on unseen corpora.

For the next use of these results, start from Astra's review and correct its documented scope/citation errors; choose Opus when fully closed processing records are the priority. A replicated experiment on additional corpora would be needed before changing a general default model. No additional experiment or provider call is initiated by this recommendation.

## Preserved outputs and audit trail

The following links open local, uncorrected model outputs. Raw corpus copies, source summaries, transcripts and evaluator records remain private under `.test-runtime/`, outside Git; they are not portable attachments to this repository document.

| Model | Integrated review | Detailed content judgment | Native/structural audit |
| --- | --- | --- | --- |
| Astra | [ABSTRACTION_REVIEW.md](<C:/Users/Gilad/Markman Dropbox/Gilad Markman/Python/EditorLM/.test-runtime/plan14-host-codex-06-english-astra-muce5s2q/work/ABSTRACTION_REVIEW.md>) | [Assessment B](<C:/Users/Gilad/Markman Dropbox/Gilad Markman/Python/EditorLM/.test-runtime/english-abstraction-comparison/evaluation-B.json>) | [Run audit](<C:/Users/Gilad/Markman Dropbox/Gilad Markman/Python/EditorLM/.test-runtime/english-abstraction-comparison/astra-audit.json>) |
| Terra | [ABSTRACTION_REVIEW.md](<C:/Users/Gilad/Markman Dropbox/Gilad Markman/Python/EditorLM/.test-runtime/plan14-host-codex-06-english-terra-muce5sc4/work/ABSTRACTION_REVIEW.md>) | [Assessment F](<C:/Users/Gilad/Markman Dropbox/Gilad Markman/Python/EditorLM/.test-runtime/english-abstraction-comparison/evaluation-F.json>) | [Run audit](<C:/Users/Gilad/Markman Dropbox/Gilad Markman/Python/EditorLM/.test-runtime/english-abstraction-comparison/terra-audit.json>) |
| Sol | [ABSTRACTION_REVIEW.md](<C:/Users/Gilad/Markman Dropbox/Gilad Markman/Python/EditorLM/.test-runtime/plan14-host-codex-06-english-sol-muce5slj/work/ABSTRACTION_REVIEW.md>) | [Assessment A](<C:/Users/Gilad/Markman Dropbox/Gilad Markman/Python/EditorLM/.test-runtime/english-abstraction-comparison/evaluation-A.json>) | [Run audit](<C:/Users/Gilad/Markman Dropbox/Gilad Markman/Python/EditorLM/.test-runtime/english-abstraction-comparison/sol-audit.json>) |
| Fable | [ABSTRACTION_REVIEW.md](<C:/Users/Gilad/Markman Dropbox/Gilad Markman/Python/EditorLM/.test-runtime/plan14-host-claude-06-english-fable-muce5sv5/work/ABSTRACTION_REVIEW.md>) | [Assessment C](<C:/Users/Gilad/Markman Dropbox/Gilad Markman/Python/EditorLM/.test-runtime/english-abstraction-comparison/evaluation-C.json>) | [Run audit](<C:/Users/Gilad/Markman Dropbox/Gilad Markman/Python/EditorLM/.test-runtime/english-abstraction-comparison/fable-audit.json>) |
| Opus | [ABSTRACTION_REVIEW.md](<C:/Users/Gilad/Markman Dropbox/Gilad Markman/Python/EditorLM/.test-runtime/plan14-host-claude-06-english-opus-muce5t4s/work/ABSTRACTION_REVIEW.md>) | [Assessment E](<C:/Users/Gilad/Markman Dropbox/Gilad Markman/Python/EditorLM/.test-runtime/english-abstraction-comparison/evaluation-E.json>) | [Run audit](<C:/Users/Gilad/Markman Dropbox/Gilad Markman/Python/EditorLM/.test-runtime/english-abstraction-comparison/opus-audit.json>) |
| Sonnet | [ABSTRACTION_REVIEW.md](<C:/Users/Gilad/Markman Dropbox/Gilad Markman/Python/EditorLM/.test-runtime/plan14-host-claude-06-english-sonnet-muce5tem/work/ABSTRACTION_REVIEW.md>) | [Assessment D](<C:/Users/Gilad/Markman Dropbox/Gilad Markman/Python/EditorLM/.test-runtime/english-abstraction-comparison/evaluation-D.json>) | [Run audit](<C:/Users/Gilad/Markman Dropbox/Gilad Markman/Python/EditorLM/.test-runtime/english-abstraction-comparison/sonnet-audit.json>) |

Supporting evidence: [common prompt](<C:/Users/Gilad/Markman Dropbox/Gilad Markman/Python/EditorLM/.test-runtime/english-abstraction-comparison/common-prompt.txt>), [source inventory](<C:/Users/Gilad/Markman Dropbox/Gilad Markman/Python/EditorLM/.test-runtime/english-abstraction-comparison/inventory.json>), [run receipts](<C:/Users/Gilad/Markman Dropbox/Gilad Markman/Python/EditorLM/.test-runtime/english-abstraction-comparison/runs.json>), [quality procedure](<C:/Users/Gilad/Markman Dropbox/Gilad Markman/Python/EditorLM/.test-runtime/english-abstraction-comparison/evaluation-procedure.md>), [original-source reference](<C:/Users/Gilad/Markman Dropbox/Gilad Markman/Python/EditorLM/.test-runtime/english-abstraction-comparison/evaluation-reference.md>), [additional checks](<C:/Users/Gilad/Markman Dropbox/Gilad Markman/Python/EditorLM/.test-runtime/english-abstraction-comparison/evaluation-additional-checks.md>), [pre-reveal score seal](<C:/Users/Gilad/Markman Dropbox/Gilad Markman/Python/EditorLM/.test-runtime/english-abstraction-comparison/evaluation-seal.json>), [revealed scores](<C:/Users/Gilad/Markman Dropbox/Gilad Markman/Python/EditorLM/.test-runtime/english-abstraction-comparison/quality-results.json>), [consumption/completion](<C:/Users/Gilad/Markman Dropbox/Gilad Markman/Python/EditorLM/.test-runtime/english-abstraction-comparison/operational-summary.json>), [integrity audit](<C:/Users/Gilad/Markman Dropbox/Gilad Markman/Python/EditorLM/.test-runtime/english-abstraction-comparison/integrity-check.json>), [word-count correction](<C:/Users/Gilad/Markman Dropbox/Gilad Markman/Python/EditorLM/.test-runtime/english-abstraction-comparison/length-audit.json>), [Sonnet visual delivery](<C:/Users/Gilad/Markman Dropbox/Gilad Markman/Python/EditorLM/.test-runtime/english-abstraction-comparison/sonnet-visual-delivery-audit.json>).

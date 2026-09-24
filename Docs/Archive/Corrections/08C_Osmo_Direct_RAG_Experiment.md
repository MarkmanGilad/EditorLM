> Archived on 2026-09-24. Historical plan/evidence; current behavior is described in the [Project Book](../../Project_Book/00_README.md). Remaining work is tracked in the active planning documents; this archive does not claim unresolved acceptance passed.

# 08C — Osmo direct writing with RAG

Status: the authorized single-agent experiment completed at 12:28:22 UTC on 23.09.2026. A direct committee-preparation letter was written without preliminary summaries or classification. Clinical/legal quality equivalence is not established.

## Question and authorized output

Can one Astra Low agent write the committee-preparation letter directly from two original Osmo documents through semantic retrieval, without preliminary source summaries or a medical classification artifact? The user requests sections by relevant disability provisions, supported medical/functional status, the strongest relevant supporting documents, required further evidence, and exact applicable provisions. Favorable evidence is emphasized without fabricated facts or omission of material qualifications that would make a claim misleading. No submission to a committee is authorized.

## Protocol

1. Copy only the two originals (111 and 185 pages) and existing compact Project Subject into a new isolated project. No prior canonical text, summaries, classifications or index are copied.
2. Extract/OCR locally and retain original page provenance. Measure local processing separately. Extraction does not establish that OCR is fully reviewed.
3. Embed both medical source paths and the separately identified local DisabilityStatue.html using real EditorLM authenticated embedding (text-embedding-3-large). Vectors and index remain in the isolated project. Provider embedding usage is separate from model input/output usage.
4. Start one fresh gpt-6-astra / low session, with multi-agent disabled. Use actual RAG for discovery and bounded source/page inspection for verification. No GENERAL_SUMMARY, source classification, medical summary or preliminary plan. The user's explicit direct-writing instruction overrides recommended preliminary workflow. Refresh affected embeddings if canonical text is corrected.
5. Write work/MEDICAL_COMMITTEE_PREPARATION.md. A final verification record is allowed. Record unresolved evidence, reference checks, duration, tokens, failed calls, retrieval use, output clipping and any unapproved intermediate artifacts.

## Scope and limitations

This is a direct-RAG workflow test, not an experiment placing the entire corpus into a single prompt. Full reading is not forbidden when needed for evidence, but must be measured and distinguished from retrieval-led writing. A completed letter is not proof of complete corpus coverage or a clinical/legal assessment. No prior experiment diagnoses, topic lists or outputs are supplied to the writer. No external browsing, downloads or installation are allowed during the model run.

Runtime is the extracted verified 2.5.15 VSIX. Managed guidance uses the current controlled fixture from 08B; real embedding/account requests pass through the existing authenticated dedicated release-test workspace. This bridge uses real provider vectors, not simulated embeddings. It is an experiment harness, not full production-host acceptance. Existing unrelated development changes are excluded.

## Local evidence

Private material remains outside Git. Preparation metadata: .test-runtime/08-direct-rag-run.json. Project: .test-runtime/plan14-host-codex-06-osmo-astra-mue1ux7b. Its .editorlm/tmp/ contains the exact prompt, direct-rag-experiment.json, preprocessing log and eventual readiness receipt. Harness scripts: prepare08DirectRag.cjs, setup08DirectRag.cjs, preprocess08DirectRag.cjs, 08-direct-rag-host-bridge.cjs, 08-direct-rag-runner.cjs.

## Regulations in retrieval — user clarification

The user explicitly requested regulations in RAG too. The local original resources/Law/DisabilityStatue.html is copied into the isolated sources/ and extracted through the product tool. Semantic retrieval can locate relevant provisions; dedicated regulation tools and original text verify exact identifiers, thresholds and wording. Clinical retrieval and regulation retrieval use separate source scopes, so a statutory rule cannot be mistaken for evidence about the patient. Receipt: .editorlm/tmp/direct-rag-law-ready.json. This tests the supplied local regulation edition, not independently verified legislative currency.

## Guidance discovery gap identified during preparation

The existing medical-evidence-classification/references/topic-summary.md explicitly directs semantic_search_sources scoped to the registered regulation copy when structured provision lookup is empty or ambiguous. However, medical-committee-argument/SKILL.md assumes an existing medical summary and does not direct regulation-RAG discovery. A direct writer can therefore miss this instruction. The experiment prompt explicitly supplies it. Future product guidance should check whether the regulation copy is actually indexed, state when scoped semantic lookup is useful, and require exact original-text verification. Do not assert that every project already has regulations embedded. No managed skill was changed for this experiment.

## Preparation completed

Fresh OCR ran from 12:01:07 to canonical publication at 12:05:48 UTC. Two medical sources were indexed by 12:06:57 (71 chunks; measured provider input 354,533 embedding tokens). Regulations were indexed by 12:07:43 (55 chunks; 243,089 embedding tokens). Total: three sources, 126 chunks, 597,622 provider embedding tokens, no stale indexed sources. These use the embedding tokenizer and are not directly comparable to o200k_base text counts or writing-model usage. An earlier idle preparatory attempt was corrected before OCR; no writing model was running then. OCR review remains pending where flagged; extraction/indexing does not certify visual accuracy.

Writer thread: 01a0ce2a-ab26-7300-8c32-6654f0cf6284. Exact single-agent launch and prompt are in .editorlm/tmp/codex-directrag-launch.json and prompt-directrag.txt.

## Completed result

Output: `.test-runtime/plan14-host-codex-06-osmo-astra-mue1ux7b/work/MEDICAL_COMMITTEE_PREPARATION.md` (40,214 characters; 59,164 bytes; 283 lines). It has 12 numbered impairment sections, supporting medical references, relevant regulatory clauses and additional evidence requests. There are 46 original-PDF link occurrences and 41 regulation-file link occurrences; these are not unique-document counts. Only the agreed Project Subject and this letter exist in work/. A recursive check found no GENERAL_SUMMARY.md, MEDICAL_EVIDENCE.md, MEDICAL_SUMMARY.md or PLAN.md artifact.

| Metric | Direct RAG run |
| --- | ---: |
| Actual model/effort/sessions | gpt-6-astra / low / 1 |
| Writing time | 20m 05s |
| Fresh preparation through three-source embedding | 6m 36s |
| Elapsed active preparation start to writer completion, including launch gap | 27m 15s |
| Model responses | 104 |
| Input tokens including cache | 13,529,659 |
| Cached input tokens | 13,250,688 |
| Uncached input tokens | 278,971 |
| Output tokens including reasoning | 19,345 |
| Input plus output | 13,549,004 |
| Largest single request input | 236,688 |
| Context compactions | 0 |
| Exact MCP calls / failures | 93 / 4 |
| Semantic searches | 13: eight medical, five regulations |
| Source-text reads | 33 |
| Rendered-source-page requests | 1 |
| Reference findings | 132 valid; no invalid findings |

Embedding is a separate provider/model measurement: 597,622 tokens for initial medical/regulatory embedding, plus 604 measured query-embedding tokens across 13 unique query requests. Do not combine this with model tokens as a common tokenization or call it cash cost. Preparation time excludes initial environment setup and an idle preparatory attempt corrected before actual OCR. Only the selected original copies were processed; no previous summaries or topic lists were supplied.

## Delivery integrity and acceptance limitations

- All seven loaded guidance bodies (workflow, four cores, two references) matched complete text in actual model-facing tool-output blocks. No compaction occurred, so post-compaction recovery remains untested.
- One ordinary source-status response was clipped by the host (9,241 host-estimated tokens omitted). No source-text or guidance-output clipping was detected in the recorded outputs. Status clipping still means not all status detail was delivered.
- Three calls to original-law extraction failed because the experimental bridge referenced a module absent from the extracted VSIX. Structured provision lookup worked, and the writer read the indexed canonical regulation text. A separate read-only diagnostic through the real authenticated EditorLM bridge succeeded; it did not intervene in the writer. This is a test-harness limitation, not evidence that production regulation lookup is broken.
- The fourth failed call was automatic document opening in the headless bridge. The file exists; automatic opening is not claimed. No schema/argument rejection was observed.
- Codex exited 0. The wrapper exited 1 because the global configuration hash changed during the run; writer unknown. Launch used --ignore-user-config and explicit model/effort/multi-agent-disabled flags, and actual Astra/low single-session execution is verified. This is not a clean harness acceptance pass.
- Eleven claim pages and fourteen medical-file pages still require OCR review. The letter discloses this, and no source completion is claimed. Technical reference validity does not verify the clinical or legal correctness of every claim, applicability of each provision, legislative currency, or completeness of recall.

## Interpretation

The experiment demonstrates that this agent can produce the requested type of letter using real retrieval and original-source inspection without first writing summaries or classification artifacts. It does not establish equivalent quality or coverage to the earlier workflow. Osmo 16 spent 13.68 million model tokens and 41.28 minutes on different outputs (classification, medical summary and a plan); the current letter used 13.55 million and 20.08 writing minutes, plus preparation. These are observed totals with different output scope, review effort, instructions and runtime; they are not a controlled savings percentage. The next useful assessment is a source-grounded review of omissions, unsupported claims and provision matching in the letter.

The writer actually loaded the committee-argument core but not medical.topic-summary. The five regulation-scoped searches therefore confirm the explicit experiment instruction worked; they do not establish that the existing direct-writing skill independently teaches this behavior. The permanent-guidance gap remains recorded above.

Final numerical evidence: `.test-runtime/08-direct-rag-audit/final.json`, `completion-audit.json`, `audit_completion.py`, `retrieval-scopes.json`, `native-law-diagnostic.json`; product query usage `.editorlm/query-usage.jsonl`; model result `.editorlm/tmp/codex-directrag-result.json`. All raw/private artifacts remain outside Git.

## Retrospective quality, time and cost comparison — 2026-09-23

Actual preparation letters from Osmo 14 and 15 were read alongside the direct letter. Osmo 16 and the latest parallel run produced different artifacts, so neither is a matched final-letter control. Private detailed findings and arithmetic are in `.test-runtime/08-direct-rag-audit/quality-comparison-he.md` and `comparison-metrics.json`; patient-specific findings remain outside Git.

| Run | Observed output scope | Minutes | Model tokens, millions | Agent-use equivalent USD |
| --- | --- | ---: | ---: | ---: |
| Direct Astra Low | Letter only after fresh preparation | 20.08 writing / 27.24 with active preparation | 13.549 | 17.01 |
| Osmo 16 Low | Classification, medical summary, plan; no letter | 41.28 | 13.683 | 25.07 |
| Osmo 15 High | Classification, medical summary, short letter | 50.40 | 17.586 | 34.44 |
| Osmo 14 High | Classification, medical summary, detailed letter | 57.73 | 14.821 | 29.95 |
| Clean experiment 06 Medium | Processing, classification, medical summary, review | 66.24 | 14.278 | 26.46 |
| Latest 08B parallel, 13 sources | Source summaries, classification, medical summary | 46.83 | 28.167 | 55.99 |

Costs use the same historical comparison rates for all Astra rows: USD 10 / 1 / 50 per million uncached-input / cached-input / output tokens. Reasoning is already included in output. These are use-value estimates, not current prices, subscription charges or observed bills. OCR, embedding, operator setup and this subsequent audit are excluded from monetary totals. Direct embedding has 598,226 independently measured provider tokens including queries, without a cash-price claim here. Osmo 15/16 completed the 25 required visual reviews but left embedding pending; the direct experiment embedded and left those reviews pending. Different effort, instructions, outputs and source splitting also confound causal savings claims.

Against Osmo 16, total model tokens fell only 0.98%, but uncached input fell from 800,392 to 278,971 and output from 85,357 to 19,345; historical-rate use value therefore fell 32.2%. Against Osmo 15 it fell 50.6%. These are observed unmatched differences, not guaranteed savings from removing summaries.

Qualitative assessment: the direct letter is independently useful, detailed and careful about uncertainty. It has 4,477 visible words versus 3,306 in Osmo 14 and 1,192 in Osmo 15, with substantial additional regulatory tables. It explains conditions and evidence gaps more fully than the short Osmo 15 letter. However, Osmo 14 covers additional secondary domains and offers stronger chronological navigation. A concrete supportive finding in an original source image appears in both older letters but is absent from the direct letter; fresh OCR also loses part of that passage. An existing administrative confirmation is less directly used. These findings demonstrate coverage gaps, not a proven pure retrieval failure. The direct sleep-related regulatory route remains explicitly unresolved, whereas older runs used external material; the new run prohibited external research, so this is another scope difference. Technical reference validity is not semantic or legal verification, and no comprehensive clinical/legal audit is claimed.

The evidence supports direct RAG drafting as a useful faster route, followed by focused coverage and OCR review. It does not support eliminating coverage checks or declaring equivalent completeness. Recommended follow-up: correct identified gaps without automatically creating full intermediate summaries, and measure the additional effort. No experiment output was edited during this comparison.

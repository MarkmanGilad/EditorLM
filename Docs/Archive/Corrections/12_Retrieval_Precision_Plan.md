> Archived on 2026-09-24. Historical plan/evidence; current behavior is described in the [Project Book](../../Project_Book/00_README.md). Remaining work is tracked in the active planning documents; this archive does not claim unresolved acceptance passed.

# Correction 12 — Retrieval precision: smaller chunks, full result text, union hybrid search, paging, deterministic stale marking

Date: 23 September 2026 (revised the same day after the [retrieval preflight experiment](Retrieval_Preflight_Experiment.md)).
Status: Stage 0 completed on 24 September 2026, including three English academic papers and a separate regulation-search experiment. The implementation scope below is narrowed by the predeclared decision rules. No production code, tools or guidance has been changed by this experiment.

Implementation status: applied locally for client 2.5.19. The complete tool description now explicitly states target 1,500 / maximum 1,800 characters, default 12 / request ceiling 50, and a 9,500-token complete-response cap; continuation remains the agent’s decision. No managed skill body needs a duplicate parameter contract. Verification and release evidence are tracked in [12 implementation verification](12_Implementation_Verification.md).

## Current approved decision — 24 September 2026

Following the equal-character experiments, the frozen follow-up questions and the 2,000-character comparison, the user approved one size: **target 1,500 characters, maximum 1,800, overlap 200, within each PDF page, without cross-page carry-over**. This replaces the historical 3,000/3,500 decision below. Full passage text, vector-only ranking, deterministic fingerprint marking and paging remain; FTS and dual-size indexing remain deferred. The experiments support this choice on the tested corpus, not a universal accuracy claim.

The user also approved increasing returned results and retaining agent discretion. Set **default `limit` to 12 instead of 8, valid range 1–50 instead of 1–20**, with at most 50 ranked candidates reachable through paging. Twelve was approved after the 12-versus-16 comparison and the 1,500-versus-3,000 paging experiment. It is a first-call default, not a final retrieval ceiling or a proven optimum for every corpus. The agent may request fewer results for a narrow question, more for broader evidence collection, or continue with `nextOffset` when the current results do not suffice; no new user approval is required. It may also narrow the scope or reformulate the query. `limit` is a ceiling, not a guaranteed count.

Keep the shared **9,500-token serialized MCP response cap** per call and complete passages only. A budget-limited response explicitly exposes `hasMore`, `nextOffset` and `truncatedByBudget`. The 24,000-character experiment cap is not equivalent to this token cap: Hebrew results can require multiple calls. Do not claim the new default reproduces the experiment until measured through the actual MCP serialization. Reuse the query-vector cache for unchanged-query continuation. Agent guidance must expose this choice without requiring an automatic second search or a fixed number of pages.

Before declaring implementation complete, test default 12 and explicit limits 1/8/12/20/50, invalid bounds, whole-result budgeting and contiguous continuation to depth 50. Re-run the frozen evaluations with actual serialized responses, separately reporting first-call retrieval and cumulative retrieval through a 24,000-character text cap, returned counts, text tokens, envelope tokens and extra calls. Keep the two question sets separate and report gained/lost targets. Passing the response cap is not proof of retrieval quality. No production implementation is claimed by this plan update.


Final user decision: target 1,500 characters, default 12 passages, with paging. The 9,500-token cap applies separately to each response; no new cumulative product cap is introduced. The 19,000 and 28,500 caps were experimental comparison budgets only. Acceptance must also reproduce that comparison using actual tool envelopes and verify that the agent can continue without repeating previously returned results.

This decision governs C.1, C.2, C.6, C.7 and corresponding acceptance tests; the original experiment protocol and historical decisions below remain an audit record.

## Stage 0 decision — 24 September 2026

The final tables and limits are in [the experiment report](Retrieval_Preflight_Experiment.md). These decisions supersede the provisional implementation details in C and their corresponding tests:

- **One chunk size: target 3,000, maximum 3,500 characters, overlap 200.** In the Osmo union run this reached 14/18 versus 12/18 for 1,500, satisfying the predeclared two-question size rule. Vector-only scores were 10/18 for both sizes in Osmo, and 15/18 versus 12/18 in English. This is not a universal accuracy claim: the existing large English chunks scored 16/18 with vector search.
- **No cross-page carry-over in this implementation.** At 1,500 it lowered Osmo vector semantic recall from 5/6 to 4/6. It helped English, but did not satisfy the no-category-regression requirement for the retained vector-only route. Carry-over at 3,000 was not tested.
- **C.5 is deferred under the original failure rule.** Both interleaving and 5+3 at 1,500 scored 8/10 exact and 4/6 semantic in Osmo, below the required 9/10 and 5/6. Do not add FTS rows, keyword maintenance, `matchedBy`, or union-specific production tests in this implementation. C.5 and the union tests below remain the evaluated proposal, not accepted implementation scope.
- **No dual-size index.** Neither combination improved the best single-size union by two questions; embedding tokens rose approximately 94–100%. Keep the 20% embedding-token acceptance cap.
- **Full result text and paging remain.** Replace the provisional 1,800-character result bound with 3,500. C.6 pages the retained vector ranking, with at most 50 candidates rather than a union of 100. The 9,500-token serialized-response budget and whole-result continuation remain mandatory; the reported top-eight measurements did not apply that budget.
- **Regulation findings are reported separately.** All regulation chunks were embedded at 1,000, 1,500 and 3,000. Twelve new queries, each in a regulation-only and mixed-corpus scope, showed 11/12 for focused 1,500 union versus 9/12 in the mixed scope. This motivates considering a separate lexical-search route, but does not override the predeclared general-search gate or authorize a new route in this implementation.

C.3 deterministic fingerprint marking, the existing-index publication contract, and the remaining scope continue as previously specified, with no keyword-specific work. Stage 0 is complete; product implementation, live pagination/budget tests, and read-after-search measurement remain outstanding. The original E.1 protocol is retained below as the preregistered protocol, not work still waiting to run.

Follow-up diagnosis: fourteen combination/query/scope cases succeeded at a constituent single size but failed in the dual top eight. All targets remained in the candidate pool and were recovered by depth 9–14; containment removal caused none of these losses. Per-size hybrid lists followed by interleaving recovered some, but did not pass the original two-question gain gate. Thus the rejection applies to the tested ranking and budget, not to an absence of complementary evidence across sizes. A future comparison should hold the returned-token budget constant and use new questions; this diagnosis does not authorize or implement a replacement design.

**Authority:** this English document is the source of truth; the [Hebrew copy](12_Retrieval_Precision_Plan_HE.md) mirrors it. It is independent of [10](10_Optional_Summaries_Workflow_Plan.md) and [11](../../Corrections/11_Tool_Result_Aggregation_Plan.md), and strengthens the direct-retrieval route approved after [08C](08C_Osmo_Direct_RAG_Experiment.md).

## A. Problem and evidence

Code inspected on 23 September 2026 at client 2.5.17 (`src/embedding/`).

1. **Chunks are too large.** `chunker.ts` targets 6,000 characters (maximum 8,000, overlap 500). All 72 PDF chunks in the Osmo index cross a page boundary. In 08C, 126 chunks consumed 597,622 embedding tokens: about 4,700 tokens per chunk, roughly three to four source pages.
2. **The returned excerpt hides the match.** `semanticSearch` returns only the first 597 characters of a chunk. In the preflight, none of the 18 questions had all their target texts visible in the excerpts, although in 9 questions the targets were inside the full chunks.
3. **Vector-only ranking misses exact queries.** In the preflight, vector search found all targets for 4 of 10 exact, number or date questions. Keyword search (FTS5 `unicode61`) alone found 14 of 18 questions overall.
4. **The tested fusion regressed semantic questions.** Reciprocal-rank fusion into a single list of 8 raised exact questions to 9–10 of 10, but lowered semantic questions from 5 of 6 to 3 of 6. A fused ranking pushes good semantic hits out of the top 8.
5. **No paging.** The tool accepts only `limit` (1–20). Asking for more repeats the first results, and nothing beyond 20 can be reached.
6. **Staleness handling is heavy and hurts coverage.** Every search re-chunks each candidate source twice, before and after the query call. A source whose canonical text changed after embedding is excluded entirely. The `stale` result field is always `false`.

Preflight summary: same canonical text; 18 frozen questions (10 exact, number or date; 6 semantic; 2 cross-page). Measure: all targets present in the top 8.

| Variant (best method) | All targets in top 8 | Tokens for 8 full results |
| --- | ---: | ---: |
| Current chunks, vector | 9/18 | 21,669 |
| 1,500 within page, vector | 10/18 | 3,850 |
| 1,500 within page, RRF with `unicode61` | 13/18 | — |
| 3,000 within page, RRF with `unicode61` | 14/18 | 5,856 |

Embedding tokens for 1,500 within page were 1.4% lower than current. The sample is small and uses paired phrasings, so one-question differences are noise.

User decisions (23 September 2026):

- Retrieval results are navigation only. The agent always reads the canonical text before relying on a result, so any mismatch is found and handled there. Search keeps only deterministic checks that cost the agent nothing: they never exclude evidence and never add agent work. The index is kept correct at write time (C.3, C.4).
- The agent decides for itself whether to request more results.

## B. Scope

- **Stage 0** — offline complement run on the preflight files (section E.1). Implementation starts only after it.
- **C.1** Smaller page-aware chunks with a short cross-page carry-over.
- **C.2** Full chunk text in every result.
- **C.3** Deterministic stale marking instead of exclusion, with no re-chunking; the index is maintained at write time.
- **C.4** Automatic re-embedding of existing indexes under the new chunker.
- **C.5** Local keyword index and union hybrid ranking.
- **C.6** Paging with `offset`.
- **C.7** Response budget for search results.

Out of scope, by decision or evidence:

- Model-based reranking and model-generated per-chunk context: output cost and external calls.
- Trigram tokenisation: no advantage shown in the preflight.
- Reciprocal-rank fusion into a single list: regressed semantic questions.
- Result diversity and deterministic context headers: revisit after section E.2.

## C. Required changes

### C.1 Chunking (`src/embedding/chunker.ts`)

- Defaults, as tested: target 1,500 characters, maximum 1,800, overlap 200.
- When `locations` carry page numbers, each page is chunked separately, as in the preflight "within page" variant.
- The first chunk of a page starts with a carry-over of up to 200 characters from the end of the previous page, cut at a line boundary. The carry-over counts toward the maximum, and its lines are recorded in `pageSpans`. The preflight tested pages without carry-over (0 of 2 cross-page cases with vector search); Stage 0 decides whether to keep it.
- Keep the existing guarantees unchanged: token limit per input, surrogate-safe splitting, absolute canonical line coordinates, and exact scope selection before chunking (`scopedChunks.ts`). Carry-over and overlap must not pull in unapproved text.
- Batching: raise `maximumEmbeddingChunks` from 8 to 16 in `src/gateway/embeddingInput.ts`. The character and token caps stay unchanged. The constant is shared with the gateway, so deploy the gateway before, or together with, the client.

### C.2 Result text (`embeddingService.ts`, MCP description)

- Return the full chunk text. Keep the field name `excerpt`; the tool description states that it holds the complete indexed passage, at most 1,800 characters.
- Default `limit` is 12; valid range is 1–50. The response budget may return fewer; the agent chooses the limit and whether to continue.

### C.3 Deterministic stale marking (`embeddingService.ts`, `projectCorpus.ts`)

- Checks at search time are deterministic local code only. They make no provider call and add no agent work.
- Compare only `sourceFingerprint`, once per candidate source. It already hashes the canonical text, source SHA-256, location map and revision. Remove `searchableScopeChunks`/`sameSearchChunk` from the search path, and remove the second recheck after the query call.
- A result whose stored fingerprint differs from the current fingerprint is still ranked and returned. It carries `stale: true`. The field is present only when true, so ordinary results cost no extra tokens. `stale_index` and `changed_during_search` stop being exclusion reasons.
- These stay excluded, as today, because no current text remains to verify against: `unregistered`, `missing_file` and `not_ready`.
- `stale` never triggers embedding and never asks the agent to do anything. Re-embedding stays event-driven.
- Coverage reporting stays: sources in scope that have no finished embedding are listed as not indexed, and limited-scope sources as partial. This tells the agent that retrieval is partial.
- The index is kept correct at write time:
  - Re-embedding replaces a source's vectors and keyword rows atomically (`replaceSourceVectors`).
  - Removing or unregistering a source deletes its vectors and keyword rows at that event. Implementation must verify whether this already happens and add it if not.
- Between a canonical text change and the end of re-embedding, results may point to the previous text. By user decision, the agent handles this when it reads the canonical text.
- Tool description: one sentence saying that `stale: true` means the canonical text changed after indexing, so pointers may be shifted, and that the canonical text is authoritative.

### C.4 Existing indexes

- Add `chunker_version` to index metadata. `embeddingIndexSchemaVersion` is not bumped, so existing projects stay usable.
- On a mismatch, keep the existing vectors and keyword rows searchable, and set the source's embedding domain to `pending`. Automatic maintenance re-embeds it under the installation consent, and `replaceSourceVectors` swaps the whole source atomically. There is no window without search.
- If re-embedding stops or fails, the old vectors stay searchable. The embedding domain records `pending` or `failed` with its note, as today, and the next maintenance run or an explicit request retries it.
- Include `chunker_version` in chunk identity, so old vectors are never reused for new chunks.

### C.5 Keyword index and union ranking (`indexStore.ts`, `embeddingService.ts`)

- Add an FTS5 table (`unicode61`) over the chunk text, keyed by chunk id. Write it in the same transaction as `replaceSourceVectors`, and delete it with the vectors. It is local only and makes no provider call. Node 24.20.0 with SQLite 3.53.4 was verified in the preflight; the Extension Host and macOS still need a check.
- Keyword query: words and numbers of at least 2 characters, joined with OR, ranked by BM25. Queries that yield no usable terms use vector ranking only.
- Union ranking: build the vector list and the keyword list, each up to 50 eligible chunks. Interleave them (vector 1, keyword 1, vector 2, keyword 2, …) and skip duplicates. The default page of 8 therefore holds the top 4 of each list. When one list runs out, the other continues.
- Each result gets `matchedBy`: `semantic`, `keyword`, or both.
- The scope and coverage rules of C.3 apply to both lists.

### C.6 Paging (`offset`)

- New optional parameter `offset` (integer ≥ 0, default 0). The response returns the vector-ranked list positions `offset` to `offset + limit`.
- The query vector is already cached locally (`cachedQueryVector`), so a next page makes no provider call.
- The ranking is deterministic for an unchanged index. The index keeps an `indexGeneration` counter, incremented on every publication or removal of vectors. Every response returns it, and a next-page request may pass it back. If the index changed in between, the response sets `indexChanged: true`. The continuation is then not guaranteed: results may repeat or be skipped. The tool description states this.
- Depth limit: 50 vector-ranked positions. The response adds `hasMore` and `nextOffset`.
- The tool description says that the agent may request more results with `nextOffset`. There is no instruction on when to do so; that stays the agent's decision.

### C.7 Response budget (`embeddingService.ts`, MCP handler)

- Full chunk text makes large responses possible: `limit` allows up to 50 results. Apply the existing budget in `src/shared/responseBudget.ts` (`responseFitsBudget`, `FULL_RESPONSE_TOKEN_BUDGET` = 9,500 tokens, measured on the serialized MCP result). Today only `sourceText.ts` uses it.
- Add results in ranked order while the complete response still fits. When the next result would exceed the budget, stop there. The response then sets `hasMore: true` and a `nextOffset` that points to the first omitted result, with `truncatedByBudget: true`. No result is cut in the middle and none is lost; the agent continues with C.6 paging.
- At least one result is always returned: a single chunk of at most 1,800 characters fits the budget with room to spare.
- This is a deterministic local count on the response only. It makes no provider call and adds no agent work.
- It uses the same budget that [Correction 11](../../Corrections/11_Tool_Result_Aggregation_Plan.md) applies to other tools, so both plans share one limit.

## D. Tests

Update `test/embeddingService.test.ts`:

- Replace the stale-exclusion tests (lines 290, 377 and 399) with: after a canonical text change, search still returns the indexed passages with `stale: true`; unchanged results carry no `stale` field; the search path does not re-chunk.

New tests:

- Chunks within a page stay within 1,800 characters, including carry-over.
- Carry-over lines appear in `pageSpans` and never include unapproved lines.
- Every result carries the full chunk text.
- A chunker-version mismatch sets embedding to `pending`, keeps old vectors searchable until the atomic replacement, and never reuses old vectors for new chunks.
- A failed or interrupted re-embedding leaves the old vectors searchable.
- Removing or unregistering a source removes its vectors and keyword rows.
- A batch of 16 chunks stays within the character cap.
- Union ranking: interleaving, duplicate skipping, fill-in when one list is empty, and `matchedBy`.
- Paging: on an unchanged index, pages are contiguous and disjoint; `hasMore`/`nextOffset` are correct; the second page makes no bridge call. After an index change between pages, `indexChanged: true` is returned.
- Keyword rows are removed together with the vectors.
- Response budget: with `limit` 12, 20 and 50 and long chunks, the response fits `responseFitsBudget`, ends on a whole result, sets `truncatedByBudget`, and its `nextOffset` returns exactly the first omitted result.

Keep `scopedChunks.test.ts` and `regulationRetrieval.test.ts` passing, except for expected chunk counts. Check description assertions in `test/mcpStage8.test.ts` and the Codex MCP configuration tests. Before release, check the served guidance catalog for text describing stale exclusion or excerpt length.

## E. Measurement and acceptance

### E.1 Stage 0 — offline complement run (before implementation)

Use the preflight files under `.test-runtime/retrieval-preflight/`, the same frozen 18 questions and the same success measure.

1. **Union ranking** on the existing 1,500-within-page and 3,000-within-page variants. This needs no new embeddings; it only changes `evaluate.cjs`.
2. **Carry-over variant:** 1,500 within page with the 200-character carry-over. This needs one new embedding pass, about 600,000 tokens.
3. **The misses:** classify every question that fails in all variants as an OCR problem, a query-phrasing problem, or a retrieval problem.
4. **Two granularities.** Index the same text at two chunk sizes and always search both. There is no router and no agent choice.
   - Rationale: one vector per chunk averages everything in it. A small chunk keeps a single finding sharp, so it wins on exact, narrow questions. A large chunk keeps context together (a finding with its date, a passage that crosses a page), so it wins on broad or connected questions. The right size is unknown before the query. Searching both costs almost nothing, because vector search is local and fast and embedding is cheap, so both chances are kept instead of guessing.
   - Combinations: 1,000 with 3,000, and 1,500 with 3,000, all within page. The 1,000 variant needs one new embedding pass, about 600,000 tokens. The 1,500 and 3,000 vectors already exist in the preflight files.
   - First, compare which questions each single size answers. Two indexes only make sense if the sizes succeed on different questions.
   - Ranking: interleave three lists (small vector, large vector, keyword). Resolve full containment in both directions among passages from the same source and canonical revision: if a new passage is contained in an already selected larger passage, skip it; if a new larger passage contains one or more already selected smaller passages, replace those passages with the larger one. In either arrival order, the agent receives only the larger passage. Keep it at the earliest position of the passages it replaces. Identical passages appear once; partial overlap alone does not count as full containment.
   - Resolve containment over the candidate list before applying the result limit, paging and response budget, so replacement happens before any result is sent to the agent. Test both arrival orders, a larger passage containing several smaller passages, and passages from different sources or canonical revisions that must not replace one another.
   - Record, for each combination: all-targets-in-top-8 per category, and the tokens of the returned text.
   - Background: multi-size indexing with fusion is reported to improve retrieval by 1–37%, at 2–5 times the chunks ([AI21](https://www.ai21.com/blog/query-dependent-chunking/)). The best size depends on the question type ([Rethinking Chunk Size](https://arxiv.org/html/2505.21700v2)). That work fuses at document level; here the results are passages, which is why containment de-duplication is required.

Decision rules:

- Union is accepted if, on 1,500 within page, it reaches at least 9 of 10 exact questions and at least 5 of 6 semantic questions (no regression against vector search). If not, test a 5+3 split (semantic first). If that also fails, drop C.5 and ship the rest.
- Carry-over is kept if it is not worse than no carry-over on any category.
- Chunk size stays 1,500 unless 3,000 wins by 2 or more questions in the union run.
- Two granularities are adopted only if a combination beats the best single-size union by 2 or more questions, without raising the returned-text tokens. If adopted, C.1, C.4, C.5 and the tests are revised for two chunk sets before implementation. Otherwise one index remains.

Add the Stage 0 results to the preflight report, and update this plan before implementation.

### E.2 After implementation

Repeat the preflight measurement with the product code instead of the experiment scripts. Also run one direct-writing task on the 08C setup and record read-after-search tokens.

Acceptance:

- All automated tests pass.
- Retrieval results match Stage 0 within one question per category.
- Embedding tokens rise by no more than 20%.
- Read-after-search tokens do not rise.

These are navigation measurements; they do not certify clinical or legal completeness.

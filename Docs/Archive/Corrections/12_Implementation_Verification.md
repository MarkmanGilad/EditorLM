> Archived on 2026-09-24. Historical plan/evidence; current behavior is described in the [Project Book](../../Project_Book/00_README.md). Remaining work is tracked in the active planning documents; this archive does not claim unresolved acceptance passed.

# Correction 12 implementation verification — 2.5.19

Date: 24 September 2026. Plan: [English](12_Retrieval_Precision_Plan.md), [Hebrew](12_Retrieval_Precision_Plan_HE.md). Experimental evidence: [retrieval report](Retrieval_Preflight_Experiment.md).

## Scope

One page-bounded size: target 1,500/max 1,800 characters, overlap 200; full indexed text; default 12 requested results (range 1–50); offset continuation through 50 ranked candidates. The shared 9,500-token serialized-response cap limits whole results per call. A persisted index generation detects publications, removals and relocations between pages. Query vectors are reused. Tool description exposes size, default, ceiling, budget and continuation; no duplicate skill contract or FTS/dual-size index was added.

Search uses one current canonical readiness snapshot and fingerprint comparison, without re-chunking. Changed indexed text remains navigable with `stale: true`; no marker is emitted for matching fingerprints. Canonical reading remains authoritative. Registered identity, current text availability and scope restrictions remain enforced. Missing vectors are diagnosed from publication counts, without re-chunking. Registry removal clears indexed occurrences, preserving separately cached paid input vectors for reuse.

The current index schema is unchanged. Chunker identity is versioned in occurrence IDs and publication metadata; maintenance marks a finished source pending when its derived chunker version differs, retaining existing searchable vectors until atomic replacement. Exact unchanged provider text may reuse cached vectors while current occurrence identity and coordinates are republished. No legacy schema migration or database migration was added or run.

## Verification

- Full repository run: 921 tests, 917 passed, zero failed, four existing conditional skips (`.test-all2.log`). Initial isolated Windows checkout CRLF conversion broke hash-bound fixtures; restoring repository LF bytes fixed those failures. The existing local Supabase test mirror was recreated from source without running migrations.
- Regression coverage includes exact page provenance, bounded scope, Unicode/text preservation, default 12, cached continuation through depth 50, disjoint pages, budget stop/resume, index-change indication, stale marking, missing-vector coverage and chunker maintenance retaining searchable vectors.
- Compiled product evaluation: all 761 frozen 1,500-character passages match prior text and coordinates; all 92 scope evaluations match frozen first-50 rankings, with every generated response within the production budget. It runs the real compiled chunker and search method with frozen corpus/index reads and cached query vectors; it is not a live installed MCP or agent stopping-behavior test. No provider calls were made.
- Gateway shared contract and generated artifacts allow 16 inputs per batch; input/request token and character caps stay unchanged. Deployed `embedding-gateway` to project `kggaqypblwbpttlovtns` before releasing the client.

## Release status

Matched Windows EXE, macOS ZIP and VSIX 2.5.19 were built by `npm run package:release`; its repeated full suite also passed 917/921 with four existing conditional skips. The installed VSIX passed native isolated Windows activation, command registration and packaged chunker checks. The actual packaged MCP stdio server passed discovery/schema checks and returned 50 unique results across pages of 12, 12, 12, 12 and 2, each within the serialized-response budget, using a synthetic local fixture and cached vectors.

Authenticated live acceptance passed on 24 September (local time): 16 inputs / 24,000 characters returned 16 finite 3,072-dimensional vectors; measured and charged usage was 3,826 tokens. The initial `invalid_request` came from the test window still loading 2.5.17 in its active VS Code profile. Installing the verified VSIX into that exact profile and executing Developer: Reload Window resolved it. No product change or rebuild was needed.

`npm run publish:installers -- --project <live-test-project>` verified VSIX loading/tokenizer execution, EXE version, macOS archive integrity and shared VSIX identity, live catalog 165/dataset 1.0.1 and authenticated signed capability declarations. It promoted and uploaded the receipt-bound set to the private [2.5.19 release](https://github.com/MarkmanGilad/EditorLM-Downloads/releases/tag/v2.5.19). Source implementation commit `0dd96667bb99c52e7272b30c45e7764a3e1f7332` is on origin/main.

Native macOS execution and a fresh Windows installer run were not performed. Historical corpus quality limitations remain; this is not proof that 12 results always suffice or that an agent always chooses to continue.

| Artifact | Bytes | SHA-256 |
| --- | ---: | --- |
| editorlm-2.5.19.vsix | 19914797 | ea85c6a907df9155841653c444032b68f73dc888da50c86c732522a8ede8ab1d |
| EditorLM-Setup-2.5.19.exe | 31545827 | 82b5abcd51af99f94ca7025652de179d68c0a8b705ff14580444c5b283dddcb7 |
| EditorLM-Setup-2.5.19-macOS.zip | 31745158 | ae14da3bb92baac2a7803759f06dd7b30a427c0f386514648ca54b9f6b889647 |

Private receipts and logs: `.test-runtime/retrieval-2000/product-eval.json`, `paging-results.json`, `live-batch-receipt.json`, `packaged-mcp-receipt.json`, `native-smoke/receipt.json`, `release/verified-2.5.19.json`, and isolated worktree `.test-runtime/retrieval-release`. Generated installers and private corpus files are not committed.

## Post-publication real-corpus MCP trial — 24 September 2026

At the user's request, the installed 2.5.19 MCP stdio server was exercised against an isolated copy of the actual Osmo registry, canonical artifacts, originals and regulations: three sources, 606 current chunks, 66 frozen queries. This run used real SQLite publication, production source loading and installed MCP response serialization without mocking those paths. Exact previously paid source/query vectors were reused locally; zero provider calls were made. The canonical text was checked byte-for-byte against the frozen corpus. The three academic papers were not included in this additional run.

All 66 first-50 rankings matched the frozen experiment, including coordinates and order. Every page fit the 9,500-token serialized-response budget (maximum 9,498); 41 queries had at least one budget-shortened page. Twelve is a requested maximum per page, so the budget may return fewer. Continuation recovered the remaining ranked results without gaps. Coverage below means the predefined complete evidence target was reached, not that an agent wrote a correct answer.

| Scope | Queries | First response | Through rank 50 |
| --- | ---: | ---: | ---: |
| Osmo medical | 26 | 12 | 21 |
| Regulations only | 20 | 14 | 20 |
| Regulations with medical sources | 20 | 13 | 20 |

Paging added medical targets including the dated EMG result (rank 45), Lyrica dose (41), HbA1c (23), sleep context (14), creatinine (19), elastography (21) and vaccination (30). It also recovered regulation targets for occupation/age adjustment, temporary recognition, document-only determination and rounding. The initial scorer reported seven incomplete medical query targets; the audit below supersedes that count (two were false negatives): `ozempic_exact`, `ozempic_semantic`, `emg_code`, `lyrica_boundary`, `hold_lumbar_ct_exact`, `hold_lumbar_ct_semantic`, `hold_vaccine_exact`. This confirms functioning retrieval and useful continuation, but not exhaustive recall or autonomous agent paging decisions.

Private reproducible runner and receipt: `.test-runtime/retrieval-2000/real-mcp-trial.cjs` and `real-mcp-trial.json`. No product code changed and no rebuild was required. For an existing working installation, this retrieval update requires the 2.5.19 VSIX in the active VS Code profile followed by Reload Window; the full platform installer is not required for this trial.
## Miss diagnosis and scoring correction — 24 September 2026

The previous claim of seven retrieval failures was too broad. The original checker required each complete gold line to occur inside one chunk unless the target already carried normalized character coordinates. Two Ozempic queries falsely failed even over all candidates: the short medication row was split between adjacent chunks, and both fragments were retrieved (ranks 5+16 for the exact query; 19+24 for the semantic query). Re-evaluating all 26 Osmo queries using unions of canonical character intervals changes complete target coverage through rank 50 from 19/26 to 21/26, with first-response coverage unchanged at 12/26. Queries, text, vectors and rankings were unchanged; the original receipt is retained for audit.

The five remaining strict query-target misses concern four topics:

- `emg_code`: literal `18749-2`, medical page 116, line 7278, ranked 259. The exact code occurs once in canonical text and local literal search finds it. A short numerical identifier has poor semantic discrimination; no missing text or vector was found.
- `lyrica_boundary`: the treatment continuation on claim page 93 ranks 12, but the preceding clinical history on page 92 ranks 293. The target requires both. The first page is dominated by letterhead, administrative text and diagnoses; the second is medically focused. The query does not identify a date or physician. The result itself says it is a continuation, so reading the preceding original/canonical page is a justified next step. No text was lost; page-bounded retrieval does not automatically return adjacent context.
- `hold_lumbar_ct_exact` and `hold_lumbar_ct_semantic`: the CT recommendation on medical page 59, line 3830, ranks 196 and 186 respectively. The short recommendation and new visit heading share a chunk with a long medication table from the preceding visit. This is a plausible explanation for semantic dilution, supported by inspecting the actual chunk; a controlled re-embedding ablation was not performed. Literal search for the query's date `01/10/2021` finds three lines on pages 59–60, including the visit heading directly above the recommendation.
- `hold_vaccine_exact`: the designated nursing entry on medical page 140 ranks 62. However, result 4 (page 85, lines 5172–5228) already contains a parallel vaccination record with the same date 22/01/2020, INFLUENZA A+B, dose 1 and performed=yes. Thus the exact nursing-location target is missed, but the requested vaccination facts are retrieved. Do not count this as absence of an answer. The broad semantic vaccination query reaches the designated nursing entry at rank 30.

The chunker code explains the Ozempic fragmentation: `splitLongUnit` splits a long paragraph at the maximum character boundary without preferring an existing newline; even a short table row may be cut. `overlapUnits` only retains complete units that fit 200 characters, so large split units get no overlap. A page without blank lines can therefore combine distinct visits and split a short row. These are product improvement candidates, not changes implemented by this audit.

Recommended next experiment: keep 1,500/12 fixed; measure retrieval plus existing local literal search for codes/dates and focused adjacent-page reading for continuation results. Separately evaluate newline-aware splitting before changing the production chunker or re-embedding. An integrated lexical index is not required to establish whether the agent's existing file-search tools solve these examples. No new provider calls, production changes or package rebuild occurred.

Evidence: `.test-runtime/retrieval-2000/miss-diagnosis.json`, `audit-misses.cjs`, `miss-audit.json`; production `src/embedding/chunker.ts`, especially `splitLongUnit` and `overlapUnits`. The audit verifies canonical text and retrieval mechanics, not a new visual review of original PDF pages.
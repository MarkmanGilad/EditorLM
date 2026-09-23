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

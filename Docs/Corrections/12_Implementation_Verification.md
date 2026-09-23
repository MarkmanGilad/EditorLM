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

Matched Windows EXE, macOS ZIP and VSIX 2.5.19 were built by `npm run package:release`; its repeated full suite also passed 917/921 with four existing conditional skips. The VSIX is installed locally and passed native isolated Windows activation, command registration and packaged chunker checks. The authenticated 16-input batch acceptance is still pending: already-running test hosts returned `invalid_request`; a test-window reload was requested. Private installer promotion/upload and final release-record commit remain pending. Native macOS execution is not claimed by a Windows archive/build check. Historical corpus quality limitations remain; this is not a proof that 12 results always suffice or that an agent always chooses to continue.

Private receipts and logs: `.test-runtime/retrieval-2000/product-eval.json`, `paging-results.json`, and isolated worktree `.test-runtime/retrieval-release`. Generated installers and private corpus files are not committed.

---
name: embedding
description: Cloud-managed workflow for embedding selected current canonical text, checking index readiness, and using local semantic retrieval. Use when the user asks to embed sources, check retrieval readiness, or search processed sources.
---

# Embedding and Semantic Retrieval

## 1. Prepare

1. Embed completed sources automatically under installation consent.
2. Use MCP tools only.
3. Load `editorlm-corpus` before using completion records.
4. Embedding requires current usable canonical text and valid original locations. A pending summary, mandatory visual review or other coverage gap does not block that text in an explicit source scope. Read `canonicalText.usable` and its review state; do not equate eligibility with verification or source completion. Corpus Map's Summary policy governs summaries and source completion, not this text-eligibility check.

## 2. Embed

1. Call `editorlm_project_status` and use exact selected source paths with usable canonical text. For an incomplete corpus, never omit the scope or add other sources just because their text is available. Offer a specific scope if none was selected; retain an already approved scope without repeated approval.
2. Call `editorlm_quote_embedding` with `mode: "quote"`, then immediately call `editorlm_embed_sources`.
3. Refresh a stale quote internally; never expose IDs or expiry details.
4. Describe retrieval as partial while useful sources remain unprocessed.
5. If allowance is insufficient: leave embedding pending and report only supplied allowance details.
6. After a canonical correction, refresh the selected affected sources through the same quote/execution route. The tool reuses vectors only for identical text and model, updates current locations and version metadata, and recomputes changed chunks including affected overlaps. Review or inventory changes alone do not require a provider call for identical input.

## 3. Retrieve

1. Use `semantic_search_sources` with the smallest useful scope.
2. Read `results`, their `reviewState`/`reviewSuggestions`, and `excludedSources`; `no_eligible_candidates` means no eligible indexed evidence in that scope. Assess exclusions under the shared Valid portions of sources policy; do not treat stale vectors as usable or expand scope automatically. Explain relevant pending reviews without implying that indexing checked their contents.
3. Treat results as navigation only; verify against originals.

## 4. Hand off

- If called by another skill, return to it before replying. Do not stop at an internal substep.
- For direct embedding requests, report readiness. Recommend Evidence Review when the relevant scope is ready.
- If useful sources remain unprocessed, ask approval to process one exact source path.
- If blocked, leave embedding pending. Give the account or recovery action supported by the result.
- Never imply that a purchase is approved.
- For retrieval questions, answer first. Choose the next action from remaining evidence needs or current document work.

- Verified renames and restores preserve indexed source identity and update current paths without recomputing unchanged vectors. A distinct copy has its own identity and needs its own authorized embedding publication, even when exact vector inputs can be reused. Search results include `sourceRevision`; use their current source paths for canonical reading and never treat matching text as permission or identity.

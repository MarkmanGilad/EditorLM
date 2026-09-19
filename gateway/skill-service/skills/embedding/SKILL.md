---
name: embedding
description: Cloud-managed workflow for embedding selected current canonical text, checking index readiness, and using local semantic retrieval. Use when the user asks to embed sources, check retrieval readiness, or search processed sources.
---

# Embedding and Semantic Retrieval

## 1. Prepare

1. Follow the workflow's Embedding scope rule; source completion or installation consent alone does not select a source for embedding.
2. Use MCP tools only.
3. Load `editorlm-corpus` before using completion records.
4. Embedding requires current usable canonical text and valid original locations. A pending summary, mandatory visual review or other coverage gap does not block that text in an explicit source scope. Read `canonicalText.usable` and its review state; do not equate eligibility with verification or source completion. Corpus Map's Summary policy governs summaries and source completion, not this text-eligibility check.

## 2. Embed

1. Call `editorlm_project_status` and use exact selected source paths with usable canonical text. For an incomplete corpus, never omit the scope or add other sources just because their text is available. Offer a specific scope if none was selected; retain an already approved scope without repeated approval.
2. Before first execution, record the selected embedding scope as a continuing approval using Corpus Map's Update one source procedure. Source selection includes refresh of that scope and its recurring usage unless the user explicitly limits the request to one execution. Reuse an existing matching approval; do not ask again merely to record it or infer one from completed artifacts.
3. For a recorded continuing approval, local maintenance owns execution and refresh. Read processing status and embedding status; do not create a competing request while it is pending or running. Check again with a bounded wait, then report the returned state if unchanged. A changed-version bounded approval requires precise scope mapping and approval, not whole-source embedding. For an explicitly one-time source scope outside maintenance, call `editorlm_quote_embedding` with `mode: "quote"`, then `editorlm_embed_sources`. For selected locations, pass `source_scopes` as specified in the tool guide; never broaden a location-limited request to use a whole-source tool call.
4. Refresh a stale quote internally for that one-time execution; never expose IDs or expiry details.
5. Describe retrieval as partial when selected locations, missing current indexed text or relevant excluded sources limit coverage. Pending reviews or summaries are separate limitations; they do not mean current indexed text is absent.
6. If allowance is insufficient: leave embedding pending and report only supplied allowance details. Continuing maintenance resumes when account budget returns under its existing approval. Do not recommend purchasing or adding allowance, renewed approval, or asking the agent to restart or check again unless the user requests account or recovery options. For this waiting state, the next action is to wait for the automatic retry when allowance returns; it requires no new user request.
7. The tool reuses vectors only for identical text and model, updates current locations and version metadata, and recomputes changed chunks including affected overlaps. Review or inventory changes alone do not require a provider call for identical input.

## 3. Retrieve

1. Use `semantic_search_sources` with the smallest useful scope.
2. Read `results`, their `reviewState`/`reviewSuggestions`, `partialSources`, and `excludedSources`; `no_eligible_candidates` means no eligible indexed evidence in that scope. Assess exclusions under the shared Valid portions of sources policy; do not treat stale vectors as usable or expand scope automatically. Explain relevant pending reviews without implying that indexing checked their contents.
3. `partialSources` with `approved_locations_only` means only the selected source locations were indexed. Do not describe it as a full-source search or broaden scope to remove the limitation. Treat results as navigation only; verify against originals.

## 4. Hand off

- If called by another skill, return to it before replying. Do not stop at an internal substep.
- For direct embedding requests, report readiness. Recommend Evidence Review when the relevant scope is ready.
- If useful sources remain unprocessed, ask approval to process one exact source path.
- If blocked, leave embedding pending. For insufficient allowance follow the waiting rule above; for other failures give only the recovery action supported by the result.
- Never imply that a purchase is approved.
- For retrieval questions, answer first. Choose the next action from remaining evidence needs or current document work.

- Verified renames and restores preserve indexed source identity and update current paths without recomputing unchanged vectors. A distinct copy has its own identity and needs its own authorized embedding publication, even when exact vector inputs can be reused. Search results include `sourceRevision`; use their current source paths for canonical reading and never treat matching text as permission or identity.

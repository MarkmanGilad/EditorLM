---
name: embedding
description: Cloud-managed workflow for embedding completed sources, checking index readiness, and using local semantic retrieval. Use when the user asks to embed sources, check retrieval readiness, or search processed sources.
---

# Embedding and Semantic Retrieval

## 1. Prepare

1. Embed completed sources automatically under installation consent.
2. Use MCP tools only.
3. Load `editorlm-corpus` before using completion records.
4. Embed only sources ready under Corpus Map's Summary policy: a valid waiver removes summaries only; current canonical text, locations and description remain required. Embedding reads canonical text; changing policy alone does not change vectors.

## 2. Embed

1. Call `editorlm_project_status` and use exact ready paths.
2. Call `editorlm_quote_embedding`, then immediately call `editorlm_embed_sources`.
3. Refresh a stale quote internally; never expose IDs or expiry details.
4. Describe retrieval as partial while useful sources remain unprocessed.
5. If allowance is insufficient: leave embedding pending and report only supplied allowance details.

## 3. Retrieve

1. Use `semantic_search_sources` with the smallest useful scope.
2. Treat results as navigation only; verify against originals.
3. Use workspace search for exact wording and citations.

## 4. Hand off

- If called by another skill, return to it before replying. Do not stop at an internal substep.
- For direct embedding requests, report readiness. Recommend Evidence Review when the relevant scope is ready.
- If useful sources remain unprocessed, ask approval to process one exact source path.
- If blocked, leave embedding pending. Give the account or recovery action supported by the result.
- Never imply that a purchase is approved.
- For retrieval questions, answer first. Choose the next action from remaining evidence needs or current document work.

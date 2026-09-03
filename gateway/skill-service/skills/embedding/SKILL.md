---
name: embedding
description: Cloud-managed workflow for embedding completed sources, checking index readiness, and using local semantic retrieval. Use when the user asks to embed sources, check retrieval readiness, or search processed sources.
---

# Embedding and Semantic Retrieval

## 1. Prepare

1. Embed completed sources automatically under installation consent.
2. Use MCP tools only.
3. Load `editorlm-corpus` before using completion records.
4. Embed only sources with complete records and knowledge artifacts.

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

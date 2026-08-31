---
name: embedding
description: Embed completed sources and use local semantic retrieval through EditorLM tools.
---

# Embedding and Semantic Retrieval

Read and follow the shared language, brevity, approval, evidence, writing, and next-action rules in project `AGENTS.md`.

Use only the EditorLM MCP tools. Embed only sources with complete Source Processing artifacts. If the tools are unavailable, tell the user to run **EditorLM: Enable Tools in Codex** and open a new Codex task; do not edit Codex configuration.

## Automatic embedding

1. Confirm the requested sources have their exact processed-source records and knowledge artifacts; corpus-wide completion is not required.
2. Refresh `editorlm_project_status`. Treat `embeddableSources` as the locally ready count; `processedSources` is only a compatibility alias for `corpusMappedSources`.
3. For an incomplete corpus, always pass exact source paths and describe retrieval as partial.
4. Create `editorlm_quote_embedding` internally, then immediately call `editorlm_embed_sources` with its valid `quote_id`. Installation consent covers both operations; ask for no further approval. Refresh an expired or stale quote internally.
5. Report only blocking failures. If allowance is insufficient, stop; keep Source Processing complete and leave embedding pending. Never claim completion. Report available and required allowance only when the tool returns them; never estimate costs. State that semantic retrieval is incomplete and original sources remain usable. Retry only after allowance is restored. The extension supplies the 75% warning. Do not expose quote IDs or expiry details.

## Retrieval

Use `semantic_search_sources` with the smallest useful scope. Results may span adjacent pages; use typed metadata to open every covered original page needed for verification. Results are navigation only. Use workspace search for exact wording and citations. Never improvise gateway calls in the shell.

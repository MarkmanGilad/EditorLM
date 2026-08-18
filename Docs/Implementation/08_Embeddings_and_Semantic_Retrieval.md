# Stage 8 — Embeddings and Semantic Retrieval

**Status:** Planned; detail and approval required before implementation.

## Intended goal

Implement the EditorLM embedding gateway, local SQLite vector storage, and Codex-controlled semantic retrieval. Embedding is never an automatic corpus step: after summaries exist, Codex decides whether it would materially help, recommends the smallest useful processed-source scope, waits for explicit user approval (unless the editable embedding skill waives it), then runs the documented local embedding tool.

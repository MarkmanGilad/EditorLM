---
name: embedding
description: Cloud-managed workflow for embedding completed sources, checking index readiness, and using local semantic retrieval. Use when the user asks to embed sources, check retrieval readiness, or search processed sources.
---

# Embedding and Semantic Retrieval

After Source Processing completes a source, embed it automatically. The installation consent covers EditorLM's quote and embedding operations; do not ask again.

Use only EditorLM MCP tools. Embed a source only when its processed-source record and knowledge artifacts are complete. EditorLM registers and reconnects these tools automatically; never ask the user to run an EditorLM command, edit Codex configuration, or create a replacement task to repair tool access.

## EditorLM tools

- `editorlm_project_status` checks which local sources are ready.
- `editorlm_quote_embedding` creates the current embedding authorization.
- `editorlm_embed_sources` embeds the exact ready source paths.
- `semantic_search_sources` finds potentially relevant passages.

Before embedding, call `editorlm_project_status` and use the exact ready source paths. When useful registered sources remain unprocessed, describe semantic retrieval as partial. Call `editorlm_quote_embedding`, immediately pass it to `editorlm_embed_sources`, and refresh a stale quote internally. Do not expose quote IDs or expiry details.

If allowance is insufficient, leave embedding pending and never claim completion. Report available and required allowance only when the tool supplies them; do not estimate cost. The original sources remain usable. Retry after allowance is restored.

## Retrieval

Use `semantic_search_sources` with the smallest useful scope. Results are navigation aids, not evidence: use their typed locations to open the original pages needed for verification. Use workspace search for exact wording and citations. Never make gateway calls in the shell.

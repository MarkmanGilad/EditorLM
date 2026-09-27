---
name: editorlm-embedding
description: Embed selected current canonical text, check index readiness, and use local semantic retrieval. Use when the user asks to embed sources, check retrieval readiness, or search processed sources.
---

# Embedding and Semantic Retrieval

## 1. Prepare

1. Apply the workflow's shared scope rule: source completion or installation consent alone does not select a source for embedding.
2. Load `editorlm-corpus` before using completion records.

## 2. Embed

1. Before `editorlm_quote_embedding` with `mode: "quote"`, call `editorlm_project_status` to refresh the account snapshot and choose selected source paths. If no scope is selected, offer one specific scope. The quote checks each selected source's current usable canonical text. That publication includes text corrections and visual transcriptions or descriptions published through the source tools; use its current revision.
2. Before first execution, record an embedding approval for each selected source through `editorlm_update_source_record`: continuing unless the user explicitly limits it to one execution. Reuse an existing matching approval; do not ask again merely to record it or infer one from completed artifacts.
3. For a recorded continuing approval, local maintenance owns execution and refresh; do not create a competing request. For an explicitly one-time source scope outside maintenance, call `editorlm_quote_embedding` with `mode: "quote"`, then `editorlm_embed_sources`.
4. Refresh a stale quote internally for that one-time execution; never expose IDs or expiry details.
5. If allowance is insufficient: leave embedding pending and report only supplied allowance details. Continuing maintenance resumes under its existing approval when an account-allowance change is detected, including by a later `editorlm_project_status` call. Do not recommend purchasing or adding allowance, renewed approval, or asking the agent to restart or check again unless the user requests account or recovery options.

## 3. Retrieve

1. Use `semantic_search_sources` with the smallest useful scope.
2. Treat results as navigation only, never as evidence. Support claims from current source passages; if a current, relevant summary exists, use it under Workflow's evidence-use rule. Retain every returned coverage limitation.

3. If the results are insufficient, you may also use your host's own workspace search. Treat anything found that way as navigation only: map it to its registered source and location, re-read it with `editorlm_read_source_text`, and cite the original. Do not use a passage you cannot map.

## 4. Hand off

- If called by another skill, return to it before replying. Do not stop at an internal substep.
- For direct embedding requests, report readiness and continue already selected work. Otherwise use Workflow's ordered choices for the next output.
- If useful sources remain unprocessed, ask approval to process one exact source path.
- If blocked, leave embedding pending. For insufficient allowance follow the waiting rule above; for other failures give only the recovery action supported by the result.
- Never imply that a purchase is approved.
- For retrieval questions, answer first. Choose the next action from remaining evidence needs or current document work.


---
name: editorlm-embedding
description: Check automatic whole-corpus embedding, resolve blocked indexing, and use local semantic retrieval. Use when the user asks to embed sources, check retrieval readiness, or search processed sources.
---

# Embedding and Semantic Retrieval

## 1. Prepare

1. Follow Workflow step 3: EditorLM embeds all current usable canonical text with valid locations, including new and corrected sources. Pending agent checks do not block it.
2. Load `editorlm-corpus` before using completion records.

## 2. Embed

1. Call `editorlm_project_status` to refresh the account snapshot and inspect readiness across all registered sources. Use current canonical text, including published corrections and visual transcriptions or descriptions.
2. Local maintenance owns embedding and refresh automatically. Do not record per-source embedding approvals, select a user-approved scope, or create competing quotes or executions. Use the returned recovery action for a blocked source; pending checks are not an embedding failure.
3. If allowance is insufficient: leave embedding pending and report only supplied allowance details. Maintenance resumes when an account-allowance change is detected, including by a later `editorlm_project_status` call. Do not recommend purchasing or adding allowance, renewed approval, or asking the agent to restart or check again unless the user requests account or recovery options.

## 3. Retrieve

1. Use `semantic_search_sources` with the smallest useful scope.
2. Treat results as navigation only, never as evidence. Support claims from current source passages. Retain every returned coverage limitation.

3. If the results are insufficient, you may also use your host's own workspace search. Treat anything found that way as navigation only: map it to its registered source and location, re-read it with `editorlm_read_source_text`, and cite the original. Do not use a passage you cannot map.

## 4. Hand off

- If called by another skill, return to it before replying. Do not stop at an internal substep.
- For direct embedding requests, report readiness and continue already selected work. Otherwise use Workflow steps 5–6 to choose the next output.
- For sources awaiting conversion, follow Workflow’s Complete approved source processing rule. Use `editorlm-source-processing` for remaining agent checks within their approved scope.
- If blocked, leave embedding pending. For insufficient allowance follow the waiting rule above; for other failures give only the recovery action supported by the result.
- Never imply that a purchase is approved.
- For retrieval questions, answer first. Choose the next action from remaining evidence needs or current document work.


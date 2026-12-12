---
name: editorlm-embedding
description: Check automatic whole-corpus embedding, resolve blocked indexing, and use local semantic retrieval. Use when the user asks to embed sources, check retrieval readiness, or search processed sources.
---

# Embedding and Semantic Retrieval

## Readiness

- Follow Workflow step 3. Load `editorlm-corpus` before using completion records. Call `editorlm_project_status` for current account and whole-corpus readiness.
- Installation consent covers EditorLM embedding and semantic queries. Maintenance indexes current usable text with valid locations automatically, including corrections and visual transcriptions or descriptions. Pending agent checks do not block it. Never select an embedding scope, seek per-source approval or launch competing quotes or executions.
- Leave blocked work pending. Use only the returned recovery action. For insufficient allowance, report only supplied details. Maintenance resumes when a change is detected, including by a later `editorlm_project_status` call. Do not suggest purchase, renewed approval or manual restarts unless asked for options. Never imply a purchase is authorized.

## Retrieve

1. Use `semantic_search_sources` with the smallest useful scope.
2. Treat results as navigation only, never as evidence. Support claims from current source passages. Retain every returned coverage limitation.

3. If the results are insufficient, you may also use your host's own workspace search. Treat anything found that way as navigation only: map it to its registered source and location, re-read it with `editorlm_read_source_text`, and cite the original. Do not use a passage you cannot map.

## Hand off

Return to the calling skill or continue selected work. For pending conversion, follow Workflow’s Complete approved source processing rule. Use `editorlm-source-processing` for approved checks. On a direct request, answer the retrieval question or report embedding readiness first. If no next output is selected, follow Workflow steps 5–6.

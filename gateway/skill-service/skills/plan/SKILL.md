---
name: editorlm-plan
description: Create or revise a source-grounded writing plan. Use when the user asks to plan, outline, structure, or define the work before drafting.
---

# Plan

- Create or revise the configured `Plan` path pattern only after an explicit planning request or acceptance of a planning offer. A request to draft, revise or write immediately does not authorize a plan; without planning approval, return to the requested writing without creating a plan or substitute outline. Name its target document as `work/<document-id>.md`; do not overwrite another document's artifacts.
- Load `editorlm-draft` and use only its Find supporting material section for evidence, without starting drafting or repeating the planning offer. Record material limitations or gaps.
- Fit the plan to the request. Record its purpose, audience, structure, format, evidence needs, assumptions and decisions. For a detailed plan, record each section's source scope and processing status; an outline need not be detailed.
- Treat starters, examples and templates as non-evidence. When a user-chosen one informs the plan, record its path and role, preserve it unchanged, and do not copy its content.
- Load `shared.source-references` only when the plan records source citations, versions or user-facing source links.
- Open the plan with `editorlm_open_project_file` unless declined; report its filename and folder and ask for review. Authorization to create the plan is not approval of its contents. Record content approval only once given; an explicit waiver of review applies only to an authorized plan and is not content approval. If writing was requested, include readiness gaps in the plan-review request, then continue to Draft after review or waiver. If the user skips planning, return to Draft. Plan approval alone does not authorize drafting.

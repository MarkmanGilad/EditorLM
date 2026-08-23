# Stage 11 — Protected Workflow Policy Service

**Status:** Planned. This stage follows the design and testing of the detailed Research, Plan, Draft, Review, and Verify workflows. It protects high-value EditorLM workflow know-how without turning EditorLM into a hosted document service.

## Goal

Move the stable, high-value parts of EditorLM's default workflow policy from downloadable local skill files into an authenticated EditorLM service. Codex receives only the narrow instruction, check, or next action needed for the current situation.

This is an **IP-resistance measure**, not a claim of perfect secrecy. Any instruction returned to an agent can potentially be copied, summarized, or reproduced. The service reduces bulk copying of complete workflow logic and permits controlled updates; it cannot create a cryptographic secret prompt.

## Why this stage exists

EditorLM has three different asset types:

1. **Local product code:** the VSIX TypeScript/JavaScript can be inspected by a determined user. Compilation or obfuscation only raises the cost of copying.
2. **Gateway and billing logic:** server-side code is genuinely protected because the provider key, allowance decisions, and operational policy never leave the server.
3. **Workflow know-how:** the curated method for moving from a large corpus to a reliable document is a principal product asset. It should eventually be served as narrow, authenticated workflow decisions rather than as complete default skill files on every computer.

The semantic index and source corpus remain local. Moving RAG to the server merely to hide code would conflict with EditorLM's local-first privacy promise because source text, embeddings, queries, or retrieval results would need to leave the device.

## Scope

1. Define the proprietary workflow policy that belongs on the service only after the workflows are stable and evaluated locally.
2. Expose that policy through a small authenticated MCP interface or an equivalent Codex-supported tool interface.
3. Return structured, minimal responses: the next user question, permitted action, required approval, completion condition, and a policy version. Do not return entire internal skill documents by default.
4. Authenticate every request with the EditorLM account and enforce entitlement, version compatibility, rate limits, revocation, and audit metadata.
5. Keep source documents, paths, summaries, drafts, vectors, and Codex conversations local by default. Send only the minimum workflow-state metadata needed for the requested decision.
6. Retain local, editable user skills under `.editorlm/skills/user/`. They remain a user feature and are not hidden or controlled by the service.
7. Add an optional non-disclosure instruction to the returned guidance, but never rely on it as a security control.

## Candidate tool boundary

The final tool names and schemas require separate approval. The intended shape is narrow and task-specific, for example:

| Candidate tool | Minimal purpose | Must not receive by default |
| --- | --- | --- |
| `get_next_workflow_step` | Return the next guided action from a coarse project state. | Source text, drafts, full chat history. |
| `assess_processing_policy` | Return the policy checks for a proposed local processing scope. | Original documents or extracted text. |
| `review_evidence_policy` | Return the questions and approval boundary for identified evidence gaps. | Full corpus summaries unless explicitly approved later. |
| `validate_artifact_workflow` | Return workflow checks for a plan, draft, review, or verification stage. | Entire artifact by default. |

The local extension and Codex continue to read local files and perform user-approved work. The service governs **how to proceed**, not the user's document content.

## Explicit boundaries

- Do not build a second chat, planner, agent runtime, or hosted artifact editor.
- Do not claim MCP prevents copying. It only makes complete policy extraction harder and enables account-controlled updates.
- Do not silently install or configure an MCP server in the user's Codex environment. The supported account connection and consent flow must be explicit and tested.
- Do not send source content, source paths, project names, summaries, drafts, vectors, or Codex conversations to the policy service by default.
- Do not remove the local-first source registry, local conversion tools, or local semantic index.
- Do not replace user-created skills with protected service policy.
- Do not rely on "do not disclose" wording to defeat prompt injection or user inspection.

## Delivery order

1. Complete and evaluate the detailed local Research, Plan, Draft, Review, and Verify workflows.
2. Identify the small, stable policy rules that are commercially valuable and safe to centralize.
3. Verify the current Codex MCP integration and authentication model before committing to an MCP implementation.
4. Design minimum-data request/response schemas and a privacy review.
5. Build account-scoped authorization, entitlement checks, versioning, rate limits, revocation, and redacted operational logging.
6. Build the service and a local adapter, with a safe local fallback if the policy service is unavailable.
7. Test refusal to disclose full policy, prompt-injection resilience, authorization boundaries, no-content logging, compatibility, and user-visible failure behavior.
8. Run a controlled beta before moving any default workflow logic out of local skills.

## Acceptance criteria

- A non-entitled or revoked account cannot obtain protected workflow decisions.
- The service returns a narrow structured decision rather than a complete workflow/skill document.
- Requests and logs contain no source text, source paths, drafts, summaries, vectors, or Codex conversations unless a separately approved future feature changes that boundary.
- A user can continue basic local project work when the policy service is unavailable; the UI explains the limitation honestly.
- User skills remain local and editable, and source data remains local.
- The local extension does not contain the protected policy rules in readable default skill files after migration.
- Security and workflow evaluations show that the central policy improves update control and copying resistance without degrading required user guidance.

## Deferred decisions

- Whether the service uses remote MCP, a Codex plugin, or another Codex-supported authenticated tool mechanism.
- Exact state fields sent to the service and whether any aggregate/non-content telemetry is justified.
- Subscription/entitlement rules for protected workflow policy access.
- Whether some low-value default skills remain local for offline use.
- How policy versions are rolled out, evaluated, rolled back, and explained to users.

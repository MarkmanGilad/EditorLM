# Stage 7 — EditorLM Account and Embedding Gateway

**Status:** Implemented for the invite-only beta. This is EditorLM's own small hosted-service stage; it is not a Codex integration stage. The initial beta is free, but its account and allowance design is billing-ready. The Supabase schema, deployed narrow embedding gateway, server-side OpenAI secret, extension sign-in screen, and an approved end-to-end embedding request have been verified.

## Goal

Build the narrow server boundary that lets EditorLM provide embedding services without placing the provider key in the local extension or user project. The server supports EditorLM accounts, access control, usage measurement, and embedding requests. It does not control Codex. The free beta must be able to switch later to paid EditorLM access without changing this contract.

EditorLM account creation/sign-in is the first user-facing EditorLM step. It comes before local project initialization, language selection, managed skill creation, and any source-processing workflow. A valid active EditorLM account is therefore required to enable **Set Up EditorLM Project**.

## Current implementation slice

The repository now contains a tested, provider-neutral request/allowance contract at `src/gateway/embeddingContract.ts`. It accepts only a retry ID, the fixed `text-embedding-3-large` model, and normalized text chunks; it rejects source paths, source identifiers, arbitrary models, empty batches, and oversized batches. It uses a conservative temporary allowance reservation and exposes no generic provider operation.

The initial Supabase migration is at `gateway/supabase/migrations/202608180001_editorlm_gateway.sql`. It defines account status, free-beta allowances, aggregate request/usage records, billing-ready entitlement fields, and atomic reserve/complete/release functions. It deliberately has no source-content, filename/path, summary, vector, or Codex-data columns.

The migrations have been applied to the EditorLM Supabase project. The invite-only beta migration and deployed Edge Function validate chunk-only requests before the function calls OpenAI with a server-side secret. The extension now has a tested `EditorLmEmbeddingGatewayClient` that validates the same narrow request shape and accepts only a validated response. It is not called automatically or exposed through a panel control. An active invited account completed one explicitly confirmed test request and received a valid vector response and token usage.

## Responsibilities

The hosted gateway:

1. Authenticates an EditorLM account.
2. Receives approved normalized text chunks from the local extension.
3. Calls the embedding provider using EditorLM's server-side API key.
4. Returns vectors and billable usage to the local extension.
5. Enforces free-beta allowances and rate limits, with billing-ready account entitlements for later subscriptions or prepaid usage.

The local extension retains the project files, source text, summaries, vectors, and retrieval index. Codex retains the user's ChatGPT account, conversations, model selection, and agent work.

## Explicit boundaries

- No Codex chat, thread, event, skill, approval, or prompt integration.
- No user ChatGPT password, token, or account data.
- No hosted project folders, source-file uploads, source paths, summaries, drafts, vectors, or semantic index.
- No generic OpenAI proxy or chat-completions endpoint.
- No embedding request before Codex recommends it and the user approves it.

## MVP delivery order

1. Use Supabase for hosted authentication, PostgreSQL metadata, Edge Functions, and server-side secrets; create the EditorLM Supabase project when the owner is ready.
2. Implement the initial EditorLM account screen: passwordless sign-in, invitation/allowance status, secure local credential storage, and an unavailable/blocked state that prevents project initialization.
3. Implement the authenticated `embed(chunks) -> vectors, usage` endpoint with redacted logs, request limits, and rate limits.
4. Store billing-ready account/entitlement fields while assigning free beta allowances only; do not collect payments yet.
5. Enable **Set Up EditorLM Project** only after the account is active; then initialize the local shell, languages, and managed skills.
6. Run an invite-only allowance-based beta.
7. Connect Stage 8's local embedding/index work to this gateway.

The detailed product and privacy requirements are in [EditorLM Account and Embedding Gateway](../EditorLM_Account_and_Gateway.md).

## Acceptance criteria

- The provider key is only in server-side secret management.
- The gateway accepts only authenticated, approved embedding requests and returns only vectors, model information, and usage/error data.
- The service does not persist source content, vectors, project names, paths, summaries, or Codex data.
- The extension stores only its EditorLM credential in platform secure storage and keeps all project artifacts local.
- Before a user initializes a folder, the extension clearly shows EditorLM sign-in/invitation status; an inactive account cannot create the local project shell or default skills.
- Stage 8 can use the gateway without adding a second agent, editor, chat, or user-managed API key.
- Enabling payment later requires only a verified payment webhook that updates existing entitlement records; it must not require a project-data migration or a change to the embedding request contract.

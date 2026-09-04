# Stage 7 — EditorLM Account and Embedding Gateway

**Status:** **Finished for the invite-only beta.** The Supabase account schema, narrow embedding gateway, server-side provider secret, sign-in screen, allowance behavior, migrations, and end-to-end requests are deployed and live-verified. Full production operations are tracked in the [Accounts and Billing roadmap](../Accounts_and_Billing/01_Overview.md).

## Goal

Build the narrow server boundary that lets EditorLM provide embedding services without placing the provider key in the local extension or user project. The server supports EditorLM accounts, access control, usage measurement, and embedding requests. It does not control Codex. The free beta must be able to switch later to paid EditorLM access without changing this contract.

EditorLM account creation/sign-in is the first user-facing EditorLM step. It comes before local project initialization, language selection, managed skill creation, and any source-processing workflow. A valid active EditorLM account is therefore required to enable **Set Up EditorLM Project**. The setup page explicitly explains the passwordless registration sequence before the user starts: enter an email address, wait for the EditorLM message, open it and click its confirmation link, and allow the browser to return to VS Code. After sending, the page and sidebar retain the destination address, repeat those instructions, advise checking Spam/Junk, and offer a resend action.

## Current implementation slice

The repository now contains a tested, provider-neutral request/allowance contract at `src/gateway/embeddingContract.ts`. It accepts only a retry ID, the fixed `text-embedding-3-large` model, and normalized text chunks; it rejects source paths, source identifiers, arbitrary models, empty batches, and oversized batches. It reserves the complete UTF-8 byte count plus eight tokens of bounded padding per chunk as a conservative multilingual-safe upper bound before provider use and exposes no generic provider operation.

The initial Supabase migration is at `gateway/supabase/migrations/202608180001_editorlm_gateway.sql`. It defines account status, free-beta allowances, aggregate request/usage records, billing-ready entitlement fields, and atomic reserve/complete/release functions. It deliberately has no source-content, filename/path, summary, vector, or Codex-data columns.

The initial 2026-08-18 migrations have been applied to the EditorLM Supabase project. The invite-only beta migration and deployed Edge Function validate chunk-only requests before the function calls OpenAI with a server-side secret. The extension now has a tested `EditorLmEmbeddingGatewayClient` that validates the same narrow request shape and accepts only a validated response. It is not called automatically or exposed through a panel control. An active invited account completed one explicitly confirmed test request and received a valid vector response and token usage.

The forward hardening migration at `gateway/supabase/migrations/202608210001_editorlm_gateway_hardening.sql` makes released request IDs safely reservable again, marks whether a reservation may execute, rejects concurrent or completed duplicates before a provider call, caps settlement at the safe reservation and total entitlement, and adds a fixed beta limit of 30 authenticated embedding attempts per account per minute. It was deployed on 2026-08-22 together with the recovery and service-policy migrations and the matching Edge Function. Post-deployment schema checks confirmed the rate-limit and service-configuration tables, recovery columns, and recovery RPC; the deployed function code exactly matches the repository revision.

The extension no longer fetches full account status before every embedding call. It reads or refreshes the secure session token, lets the gateway authoritatively check active status and allowance, and preserves the existing behavior of refreshing and retrying exactly once after an HTTP `401`.

Database verification has two layers beyond source-text assertions: a pgTAP lifecycle test under `gateway/supabase/tests/` for the real PL/pgSQL functions, and an opt-in authenticated Node integration test that submits two concurrent reservation RPCs and verifies exactly one can execute. The pgTAP suite passed all 23 assertions against the production schema inside a rollback transaction before deployment. A post-deployment full-gateway equivalent then submitted two concurrent authenticated embedding requests with the same request ID: exactly one executed, the other returned `request_in_progress`, only 10 tokens were settled, and no reservation remained. The raw-RPC test file remains available for future disposable-environment runs but was not separately executed during this deployment.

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
- No duplicate provider call for a concurrent or completed request ID; a released request can execute again only after a fresh atomic reservation.

## MVP delivery order

1. Use Supabase for hosted authentication, PostgreSQL metadata, Edge Functions, and server-side secrets; create the EditorLM Supabase project when the owner is ready.
2. Implement the initial EditorLM account screen: passwordless sign-in, invitation/allowance status, secure local credential storage, and an unavailable/blocked state that prevents project initialization.
3. Implement the authenticated `embed(chunks) -> vectors, usage` endpoint with redacted logs, request limits, and rate limits.
4. Store billing-ready account/entitlement fields while assigning free beta allowances only; do not collect payments yet.
5. Enable **Set Up EditorLM Project** only after the account is active; then initialize the local shell, languages, and managed skills.
6. Run an invite-only allowance-based beta.
7. Connect Stage 8's local embedding/index work to this gateway.

The continuing product, gateway and privacy requirements are consolidated in [Accounts, Self-Signup, and Billing Plan](../Accounts_and_Billing/00_Accounts_Signup_and_Billing_Plan.md#existing-account-and-gateway-contract). This stage records the original invite-only implementation; new account/billing work is tracked in the [separate roadmap](../Accounts_and_Billing/01_Overview.md).

## Acceptance criteria

- The provider key is only in server-side secret management.
- The gateway accepts only authenticated, approved embedding requests and returns only vectors, model information, and usage/error data.
- The service does not persist source content, vectors, project names, paths, summaries, or Codex data.
- The extension stores only its EditorLM credential in platform secure storage and keeps all project artifacts local.
- Before a user initializes a folder, the extension clearly shows EditorLM sign-in/invitation status; an inactive account cannot create the local project shell or default skills.
- Stage 8 can use the gateway without adding a second agent, editor, chat, or user-managed API key.
- Enabling payment later requires only a verified payment webhook that updates existing entitlement records; it must not require a project-data migration or a change to the embedding request contract.
- Released request IDs can be atomically reserved and executed again; concurrent or completed duplicates return before provider use.
- Server-side settlement cannot exceed the request's multilingual-safe reservation or the account's allowance.
- The gateway applies the documented beta rate limit before reservation/provider use.
- The embedding client avoids a redundant account-status round trip while retaining refresh-and-retry-once behavior for unauthorized sessions.
- The real-database lifecycle and concurrent-reservation tests pass against the migrated database before deployment approval.
- The hardening migration and revised Edge Function are applied and redeployed together before Stage 8 uses real source chunks.

## Review decision: rate-limit ordering

**Review comment retained:** A duplicate, in-progress, or completed request consumes a rate-limit slot because throttling occurs before the reservation-state check.

**Implementation response:** This ordering is intentional. Every authenticated call consumes gateway and database capacity even when its idempotency key produces `409`, so counting it protects the beta service from retry storms and key probing. Moving the separate throttle after reservation would temporarily reserve allowance for a request that may then be rejected, require a compensating release call, and create a new failure path if that release failed. The documented limit therefore remains 30 authenticated embedding attempts per account per minute, evaluated before reservation and provider use.

## Review of the 2026-08-22 follow-up: padding, database tests, rate-limit decision

Re-read `embeddingContract.ts`, the Edge Function, `gateway/supabase/tests/embedding_gateway_hardening.sql`, `test/gatewayDatabaseIntegration.test.ts`, and `test/gatewayDeployment.test.ts` against the three open items from the prior review.

**Concede the rate-limit-ordering point.** The stated reasoning — that a duplicate/in-progress/completed call still costs gateway and database capacity, and that moving the throttle after reservation would need a compensating release with its own failure path — is correct and outweighs the minor budget cost of a client retrying a stale idempotency key. Withdrawing that suggestion; current ordering (throttle, then reserve) is the right tradeoff for a beta-scale service.

**The reservation-padding fix is in and consistent.** `reservationPaddingTokensPerChunk = 8` is defined and applied identically in `embeddingContract.ts` (`estimateEmbeddingReservationTokens`) and the Edge Function's inlined `parseRequest`, both computing `byteCount + chunks.length * 8`. This directly closes the short-chunk edge case flagged previously, where a tiny chunk's actual token count (with OpenAI's per-input overhead) could exceed a bare byte-count reservation.

**The test-coverage gap is substantively closed, with one caveat carried forward.** `gateway/supabase/tests/embedding_gateway_hardening.sql` is a real pgTAP suite — not a string match — that runs inside `begin;...rollback;` against actual `reserve_embedding_request` / `release_embedding_request` / `complete_embedding_request` / `consume_embedding_rate_limit` calls with a real seeded auth user. On manual trace it correctly exercises exactly the scenarios this review previously worried about: a released request can be re-reserved and executed (the original bug); a still-`reserved` duplicate cannot execute a second time; a `completed` duplicate cannot execute again; settlement above the reservation is rejected via `throws_like('%exceeds its safe reservation%')` *and* the test then confirms the request is left `reserved` and recoverable rather than stuck; and the 30-per-minute rate limit accepts exactly 30 attempts and rejects the 31st. `test/gatewayDatabaseIntegration.test.ts` adds what pgTAP's single-connection execution structurally cannot: two real concurrent HTTP RPC calls with the same request ID via `Promise.all`, asserting exactly one gets `should_execute: true`. That is the actual proof of the row-lock fix under a genuine race, and it's the right complement to pgTAP rather than duplicate coverage.

Both suites read as correct, but — as the doc already states plainly — neither has been executed anywhere yet: this workspace has no local Supabase/Postgres runtime, and the Node test is gated on `EDITORLM_TEST_SUPABASE_*` env vars that aren't set here. PL/pgSQL that reads correctly can still fail to run (missing `pgtap` extension, a typo`'d column, an RLS policy blocking the seeded test user) in ways no amount of manual tracing catches. This isn't a new finding so much as confirmation that the acceptance criterion added for this ("real-database lifecycle and concurrent-reservation tests pass against the migrated database before deployment approval") is still the operative gate — recommend actually running both suites once, either via `supabase test db` locally or against the hosted dev project, before this migration and Edge Function revision are deployed, since that's the one step in this whole hardening pass that hasn't yet produced empirical evidence.

# EditorLM Account and Embedding Gateway

## Contents

- [Purpose](#purpose)
- [What the hosted service does](#what-the-hosted-service-does)
- [What stays local](#what-stays-local)
- [User flow](#user-flow)
- [Gateway request boundary](#gateway-request-boundary)
- [Minimal account data](#minimal-account-data)
- [Security and privacy rules](#security-and-privacy-rules)
- [MVP access and cost control](#mvp-access-and-cost-control)
- [Deletion and recovery](#deletion-and-recovery)
- [Out of scope](#out-of-scope)
- [Open decisions](#open-decisions)

## Purpose

EditorLM needs a small hosted service because it pays for OpenAI `text-embedding-3-large` on the user's behalf. The service protects EditorLM's OpenAI key, authenticates the EditorLM account, and prevents uncontrolled use of the paid embedding service.

This is not a cloud workspace, a hosted source repository, or a replacement for the user's local folder. EditorLM remains local-first: project files, normalized text, summaries, vectors, and the semantic index remain on the user's device.

## What the hosted service does

The MVP service has only three responsibilities:

1. Create and authenticate an **EditorLM account**.
2. Accept an authenticated batch of normalized text chunks and obtain vectors from OpenAI `text-embedding-3-large` with EditorLM's server-side key.
3. Enforce access and rate limits, and retain minimal usage data needed to operate the service and prepare future paid plans.

The service returns the vectors and provider usage information to the local extension. The extension writes the vectors into `.editorlm/` and continues all local retrieval work.

## What stays local

| Local in the EditorLM project | Not stored by the EditorLM service |
| --- | --- |
| Original source files | Original source files |
| Extracted and normalized text | Complete source corpus or folder structure |
| Corpus map and summaries | Corpus map, summaries, drafts, or skills |
| Chunks, vectors, and semantic index | Vectors, semantic index, or retrieval results |
| Codex threads and project instructions | Codex conversations, prompts, or project instructions |

The gateway necessarily receives the submitted chunk text temporarily to request embeddings. It must forward that text to OpenAI and must not intentionally persist it in the EditorLM service database, application logs, analytics events, error reports, or support tools.

## User flow

1. The user installs EditorLM and creates or signs in to their EditorLM account before project setup. During the free beta, EditorLM validates the invitation and assigns an allowance; later, the same account step may offer payment.
2. The extension stores only its EditorLM session credential through the platform's secure secret storage—not in the project folder.
3. Only an active EditorLM account unlocks local project initialization, language selection, and managed skill creation. The resulting project remains fully local.
4. The user signs in to Codex separately in Codex's own VS Code panel.
5. Installation or VSIX first run requires separate acknowledgements for ChatGPT-account usage and EditorLM token costs.
6. After Source Processing completes a source, Codex embeds it automatically. The extension sends normalized text chunks through the gateway without another approval prompt.
7. The gateway returns vectors and usage information. The extension stores the vectors locally and shows processing status.

The account sign-in does not replace, reuse, or expose the user's ChatGPT/Codex account.

## Gateway request boundary

The gateway must expose one narrow operation:

```text
embed(chunks, model = "text-embedding-3-large") -> vectors, usage
```

The extension sends only:

- its short-lived EditorLM account credential;
- a batch of normalized text chunks;
- a local request ID for retry-safe processing; and
- the model identifier fixed by EditorLM policy.

It does not send source filenames or paths, project names, corpus maps, summaries, draft content, Codex messages, local vectors, or user-managed API keys.

The gateway checks authentication, a fixed per-account beta request rate, and a multilingual-safe allowance reservation before calling OpenAI. A concurrent or completed duplicate request ID is rejected before provider use; a released request ID must obtain a new atomic reservation before it can execute again. Actual provider usage may settle only within the reserved and total account allowance. One linked lost-response recovery may be funded by EditorLM without a second user-allowance charge; it is keyed only by request UUIDs and aggregate usage. The gateway returns only vectors, model information, and usage/error data needed for the local process. It must not offer generic OpenAI proxying, chat completion, source storage, vector storage, or file upload endpoints.

## Minimal account data

The MVP account database should retain only:

- a stable account ID;
- verified sign-in identifier;
- account status: invited, active, suspended, or deleted;
- credential/session metadata required to authenticate and revoke access;
- aggregate usage needed for limits and future billing, such as request count, embedded token total, and timestamp; and
- security/audit events without source text, such as sign-in, token revocation, and limit rejection.

The account and allowance schema must also reserve optional external billing identifiers and entitlement fields (for example, a payment-customer ID, plan ID, allowance period, and payment status). They remain empty during the free beta; their purpose is to let a later payment integration activate paid access without migrating users or changing the embedding gateway contract.

It should not contain project names, source paths, source content, chunk text, vectors, summaries, or Codex data.

## Security and privacy rules

- EditorLM's OpenAI key exists only in server-side secret management; never in the extension, repository, generated files, logs, or support messages.
- The extension communicates only over encrypted transport and sends its EditorLM credential only to the EditorLM account/gateway endpoints.
- Gateway logs must redact request bodies and authorization headers.
- The gateway must apply request-size limits, authentication checks, rate limits, and abuse controls before making an OpenAI request.
- A clear privacy notice appears before the first processing run and links to the current service privacy policy.
- User-visible processing records are local. The service records only the aggregate data listed above.

## MVP access and cost control

Because EditorLM pays for embeddings during validation, the MVP release is an **invite-only beta** with a per-account processing allowance and a fixed initial limit of 30 authenticated embedding attempts per minute. The allowance should be generous enough for realistic academic or legal evaluation corpora, but must be configured server-side and changed without an extension release.

The MVP does not need payment collection or a detailed user dashboard. It does need:

- account invitation and activation;
- suspension or revocation for abuse or lost access;
- an understandable message when the user reaches a temporary allowance or rate limit; and
- aggregate internal usage monitoring so EditorLM can design pricing later.

The MVP EditorLM account uses **passwordless email sign-in** through a one-time code or magic link. It does not add an EditorLM password system or social-login requirement.

### Billing-ready, free beta

The sequenced plan for opening self-signup, introducing a credit ledger, and adding
Stripe payment is [Accounts, Self-Signup, and Billing Plan](Accounts_Signup_and_Billing_Plan.md).
This section states the boundary; that document states the delivery order.

The first invite-only beta does **not** collect payment. EditorLM assigns free server-side allowances manually or through invitations. The gateway records aggregate embedding usage against those allowances from day one.

When pricing is approved, Stripe is the intended payment processor. A verified Stripe webhook will update the existing account entitlement/allowance record; the embedding endpoint will continue to enforce that record rather than communicating with Stripe on every request. Stripe's hosted checkout and customer portal should handle payment methods, invoices, subscription changes, and cancellation. EditorLM does not build or store card data.

## Deletion and recovery

The user can delete any generated local knowledge or the entire local project without contacting EditorLM; this does not require gateway deletion because the gateway has no stored project data.

When a user requests EditorLM account deletion, the service must revoke active credentials and delete account data and aggregate usage records except for the minimum records that must be retained for legal, security, or financial obligations. The exact retention periods must be defined in the service privacy policy before public release.

Account recovery must not require access to a local project. Losing a local project does not prevent account recovery, but it also cannot restore the project because EditorLM does not host it.

## Out of scope

- Hosted project folders, source uploads, document backups, or cloud synchronization.
- Hosted vector database or retrieval service.
- Chat, agent, or generic OpenAI API proxy endpoints.
- Active payment collection, subscriptions, invoices, or a user-facing usage dashboard during the free beta.
- Sharing projects or organization/team workspaces.
- Any connection between EditorLM account credentials and ChatGPT/Codex credentials.

## Open decisions

1. Define the allowance only after measuring a representative evaluation corpus and expected beta cohort.
2. Choose the hosted authentication/database/secret-management services during implementation planning, based on security, data-region, cost, and operational needs.
3. Define the public privacy policy, terms, retention periods, and support process before opening the beta.
4. Approve pricing, allowance units, Stripe availability for the target countries, tax handling, and the customer-facing billing experience before enabling payments.

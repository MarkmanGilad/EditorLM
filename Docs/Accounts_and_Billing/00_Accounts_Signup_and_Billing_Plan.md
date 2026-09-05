# Accounts, Self-Signup, and Billing Plan

## Purpose and status

- Replace invite-only access with free self-signup, then add subscriptions and fixed credit packs.
- Preserve the embedding request contract, local project storage and existing installation consent.
- This is an implementation plan, **not a statement that these features are deployed**.
- Implementation review began on 2026-09-05; current findings and deployment boundaries are recorded in [Execution Evidence](04_Execution_Evidence.md). The older repository inventory below is historical unless confirmed there.
- This document consolidates account/gateway boundaries and signup/billing policy. It replaces the former standalone `Docs/EditorLM_Account_and_Gateway.md`; its continuing requirements are preserved below, while obsolete beta-only exclusions and resolved decisions are not carried forward.
- Historical implementation evidence remains in [Stage 7 — Account and Gateway](../Implementation/07_EditorLM_Account_and_Gateway.md). See also [deployment and operations](14_Production_Deployment_and_Operations.md) and [remaining work](../Archive/15_Remaining_Implementation_and_Release_Work.md). Historical completion is not proof of current production configuration.
- Execution stages and their status are maintained separately in [Accounts and Billing — Implementation Roadmap](01_Overview.md). This document remains the policy source of truth.

### Current release scope — owner confirmation, 2026-09-05

- This release is a **free Windows beta** for the owner's friends and company testers.
- Users pay for their Codex and/or Claude subscriptions directly to those providers. EditorLM does not collect those payments or provide agent subscriptions.
- Each eligible verified signup receives **2,000,000 embedding tokens**. If a tester runs out, the owner adds tokens manually through the protected administration page.
- **No daily or weekly usage/spend cap in this beta** (owner decision, 2026-09-05). The token balance is the usage allowance; it does not reset daily or weekly. Keep optional server-side spend caps disabled (`NULL`). This supersedes the earlier 5 USD rolling-week backstop. Anomaly alerts and the operator's manual pause remain available; alerts do not impose another quota.
- Complete Track A, its operational checks, server deployment and coordinated Windows installation files for this beta. **Defer Track B implementation and charging to a later release.** Checkout remains disabled and there are no payment/subscription controls in the beta UI.
- Pricing, merchant/provider selection and refund decisions are future payment gates, not blockers for this free beta. Display exact embedding tokens; no conversion into a priced credit unit is required for this release.

## Current scale — recorded 2026-09-04

Pre-distribution. One account exists, the owner's. Nothing has been distributed, no client is installed elsewhere, and the owner tests everything himself. **The database is disposable: it can be dropped and rebuilt.**

This removes a whole class of work from the plan rather than reducing it:

- **No migration problem exists.** There is no data to preserve, so there is no opening backfill, no maintenance-window cutover, no before/after balance fixtures and no rollback rehearsal against real balances.
- **No compatibility problem exists.** Nothing is installed in the field, so there is no compatibility window, no minimum-supported-version policy and no deprecation path. The token-bearing callback is deleted, not deprecated.
- **The accumulated migration chain is consolidated, not patched.** The existing migrations carry defects that a fresh schema removes at once: an allowance migration that assigns one million unconditionally, a signup trigger that never learned to create skill entitlements, a recovery function without the account-status and period checks its sibling has, and table grants revoked in the newest migration but not the older ones. A1 defines one clean baseline schema with the ledger in it from the start.
- **Obligations begin at the first distributed installer.** From that point there are real balances and installed clients, and schema and wire changes need migration and compatibility discipline. Nothing before that point needs to anticipate it, and this plan does not ask it to. Verify that no other account exists before relying on any of the above.

Two coordination points, because the environment is not entirely empty:

- The deployed Edge Function and managed-skill service call specific RPC names. A rebuilt schema keeps those names or is deployed together with the code that calls them.
- Stage 21 owns its own capability migrations, already applied and tested in an isolated project. A rebuilt baseline must include them; coordinate with that stage before dropping anything.

## Decisions taken

Business decisions from 2026-09-03 remain unchanged. The requirements below make their implementation precise.

| Decision | Required behaviour |
| --- | --- |
| Free grant | 2,000,000 tokens per eligible verified signup; amount controlled by the server. |
| Pricing | Free beta now. Future Track B: monthly subscription and fixed additional packs, subject to approved commercial terms. |
| Balance | Visible in the signed-in panel and account page; distinguish available, reserved and spent amounts. |
| Rollover | All unused credits carry forward without expiry. |
| Explicit account deletion | Approved: cancel remaining credit only after a clear warning and separate user confirmation. Subscription cancellation, suspension and inactivity do not cancel credit. |
| Manual grants | Admin page on `app.editorlm.com`, separate from the managed-skill service. |
| Failed payment | Preserve accrued credit and skill access; withhold only the unpaid grant. |
| Sessions | No product-imposed time limit or inactivity timeout. Reuse credentials where available; reauthentication cannot be ruled out in every circumstance. |
| Skills | Complete managed skills for active accounts, including free accounts. A future paid tier needs a separate product decision and authorization implementation. |
| Signup | Initiated in the extension. No web signup form. |
| Skill exposure | Free registrants can retrieve complete skill bodies. This is accepted exposure, not something agent instructions prevent. |
| Grant-redemption retention | Approved on 2026-09-04, implementation deferred for the beta. The policy stands: if a repeat-grant identifier is stored it is minimal, protected, used only to prevent another signup grant, and deleted one year after account deletion. The mechanism is not built while distribution is to individually chosen recipients — see [Operations at Scale](../Future_Plans/Accounts_Operations_At_Scale.md). |
| Missing provider usage | Approved on 2026-09-04: a settlement whose provider response carried no `usage` is never charged to the customer. Record it as `unknown` basis, absorb the provider cost and alert. Retain estimated exposure for reporting and any explicitly enabled future spend cap; beta caps are disabled. |
| Revenue recognition | Approved on 2026-09-04: revenue is recognized when the money is received, not as credit is consumed. Unused rollover credit therefore carries no accounting deadline; refunds are adjustments in a later period. |
| Paid-record retention | Approved on 2026-09-04: financial records and paid-account records are retained **seven years**, matching the limitation period, with an explicit mechanism to extend an individual account's records while a legal proceeding is open. |
| Customer identity for invoices | Approved on 2026-09-04: identifying customer details required for tax invoices are held in the invoicing system only. EditorLM's database keeps no name, address or business number for invoicing purposes, and its deletion rules stand unchanged — a pseudonymous reference links a ledger entry to its invoice. |

## Verified repository baseline

| Area | Evidence and limitation |
| --- | --- |
| Authentication | `src/gateway/accountService.ts` sends `/auth/v1/otp` with `create_user: true` and a direct `vscode://editorlm.editorlm/auth-callback` redirect. The web-completion flow is not implemented there. |
| Session storage | `editorlm.accountSession` in VS Code `SecretStorage`; reusable across folders in the same host/profile, not guaranteed across devices or profiles. |
| Accounts | `editorlm_accounts`: invited, active, suspended, deleted; billing identifier/status columns already exist. |
| Entitlements | `embedding_entitlements`: cumulative allowance, used tokens, reserved tokens and optional period bounds. No grant/adjustment history. |
| Requests | `embedding_requests`: reserve/complete/release, `charged_to_account` and bounded lost-response recovery. Recovery can cost EditorLM without charging the customer again. |
| Signup trigger | `202608180002_editorlm_beta_accounts.sql` creates account and embedding entitlement on Auth-user insertion. A valid invite determines activation; this is not verified self-signup. |
| Two-million default | `202609030002_editorlm_free_grant_allowance.sql` exists in the working tree. It raises invite defaults and allowance rows below 2M; it does not reset usage or provide a fresh 2M remaining balance. Deployment is unverified. |
| Skill entitlement gap | The original skill migration only backfilled rows. Capability migration `202609040001` subsequently added activation-time skill provisioning and preserves disabled rows. A2 adds verified-signup provisioning in the fresh baseline. |
| Rate limits | Embedding: 30 attempts/minute/account; managed skills: 60 requests/minute/account. Preserve these limits. |
| Pricing | `embedding_service_config` holds model, pricing version and micro-USD per million tokens. It is current configuration, not a historical per-request price snapshot. |
| Hosting | `gateway/skill-service` serves managed content. Separate account/admin pages, ledger and Stripe flows are planned additions. |
| Telemetry | Completed request usage exists. Durable rejection and daily skill histories do not; writes made before a raised SQL exception roll back. |

### Additional risks found

- `reserve_embedding_recovery` lacks the normal path's active-account and period checks. It requires a completed charged original and is bounded by linked-recovery uniqueness and the Edge Function's rate limit, but those controls do not replace account authorization. Test invited/suspended/deleted accounts directly on both paths; remove legacy period expiry only under the no-expiry migration.
- `202608220003_editorlm_beta_allowance.sql` unconditionally assigns one million tokens and can lower higher allowances or violate existing used/hold constraints. Do not replay it against current accounts; inventory it separately from the later upward-only 2M migration.
- The current desktop callback consumes access/refresh tokens from a URI fragment. A3 removes it and replaces it with the code-exchange flow; nothing is installed elsewhere, so there is no compatibility window to honour.
- The client counts with `cl100k_base` plus padding, while the Edge Function uses UTF-8 bytes plus padding. A1 removes both padding rules and estimator divergence using shared normalized exact counts. Client preflight remains advisory: a concurrent request can change available credit before the transactional server reservation.
- End-user execution of reserve, completion and release RPCs is not a safe accounting boundary. A1 revokes these permissions; the authenticated Edge Function uses server-only authority and the verified account UUID. A per-attempt identifier fences retries, and a server-HMAC input fingerprint binds duplicate/recovery requests without retaining text or a public text hash.
- The Edge Function currently substitutes its reservation estimate when provider usage is absent. That is estimated billing, not measured usage; A1 must make the distinction explicit and resolve its charging policy before acceptance.
- The 2M migration raises **all** lower allowances, including zero rows. It is not a verified-signup grant. Before deployment, report affected pending, suspended and exhausted accounts and confirm that the broad beta uplift is intended.
- A checked-in migration does not prove production behaviour. Verify deployed migrations and affected rows before declaring a live incident.

## Existing account and gateway contract

This section preserves the implemented beta's product/technical boundary. It is not a second future-work plan; the baseline above records known gaps and the roadmap defines new work.

### User identity and local workflow

- The EditorLM account authenticates access to EditorLM services and project initialization. ChatGPT/Codex authentication is separate; never reuse or expose its credentials through EditorLM.
- In the invite-only baseline, an active account unlocks project initialization, language selection and managed-skill setup. Verified self-signup replaces the invitation gate; it does not introduce a second chat or editor.
- Store the EditorLM session outside the project in secure platform storage. Do not require users to supply an OpenAI API key.
- Preserve the separate setup acknowledgements for ChatGPT usage and EditorLM token costs. Completed approved sources are embedded automatically under that consent, without an extra per-source approval.
- Disclose transient embedding transmission and link the current privacy policy before the first provider-backed processing run.

### Narrow embedding interface

```text
embed(chunks, model = "text-embedding-3-large") -> vectors, usage
```

- Requests carry the short-lived EditorLM credential, normalized text chunks, fixed permitted model and retry-safe request ID, plus bounded reservation/recovery metadata required by the existing wire contract.
- Do not attach source filenames/paths, project names, corpus maps, drafts, summaries, Codex conversations, existing local vectors or user-managed provider keys as metadata.
- Authenticate and enforce request-size/rate/account/reservation checks before provider dispatch. A concurrent or completed duplicate cannot execute again; a released request needs a new atomic reservation.
- Settle actual provider usage within the safe reservation. One linked lost-response recovery can be funded by EditorLM without a second customer charge; identify it using request IDs and aggregate usage, not source content.
- Return vectors and the model/usage/error information needed by the local operation. The local index remains `.editorlm/index.sqlite`; no hosted vector index or retrieval-result storage is introduced.
- The conceptual interface stays stable; preserve the deployed request/response fields and retry semantics, or explicitly version compatible additions. No generic OpenAI proxy, chat, upload or hosted-source endpoint.
- The new coordinated release keeps the narrow JSON input `requestId`, optional `recoveryOfRequestId`, `model` and `chunks`. `inputTokens` is computed independently at each endpoint and is never accepted from the caller. Results explicitly carry `usage.totalTokens` (nullable), `usage.basis` and `usage.chargedTokens`. Update client, gateway and database together; no old-client compatibility layer is required before first distribution.

### Privacy, deletion and recovery boundaries

- Original sources, full extracted corpus, corpus maps, summaries, drafts, vectors and Codex history remain local. Submitted chunks pass transiently through the embedding gateway to the provider; do not persist bodies or authorization headers in service logs or support tooling.
- Managed product skill bodies are intentionally server-hosted. They are not user project artifacts; the former document's blanket statement that skills are never hosted does not apply to them.
- User deletion of local knowledge or a project does not require a gateway deletion request. Conversely, server account recovery cannot restore local project files.
- Account recovery must work without the original project folder. Server account deletion follows the approved closure/retention policy below, not the historical generic deletion paragraph.
- Hosted document backup, cloud synchronization, team workspaces and any linkage to ChatGPT credentials remain outside this work.
- The original beta excluded payment/account dashboards. That historical scope does not prohibit the explicitly planned account/admin surfaces and later payments in this document.

## Service boundaries

| Component | Responsibility | Credential boundary |
| --- | --- | --- |
| Extension | Signup initiation, session, balance, account/billing links. No payment form or workflow dashboard. | User session in secure storage; publishable configuration only. |
| `app.editorlm.com` | Separate Render FastAPI service, server-rendered completion/account/admin pages; later Checkout and webhooks. | Server-only session/payment secrets and narrow database authority. |
| Managed-skill service | Existing authenticated skill and schedule delivery. | Publishable Supabase key and caller token; no service-role key. |
| Supabase | Auth, credit records, transactional reserve/settle, existing embedding Edge Function. | Provider key remains server-side in the embedding gateway. |
| Stripe, Phase B | Hosted payment collection and supported customer-portal functions. | No card data in EditorLM; confirm merchant eligibility and required invoice/tax support first. |

- Use one EditorLM layout and sender identity where supported. Label hosted-payment transitions; do not promise that every external screen or URL hides its provider.
- No cloud projects, vectors, source storage or generic provider proxy.
- Text still passes transiently through the existing embedding gateway. Never persist it in billing, logs, analytics or alerts.
- Billing introduces payment identifiers, ledger/audit records and usage aggregates. Document their privacy and retention requirements rather than claiming no new data category exists.

## Credit accounting

### Units and invariants

- Store integer tokens. Proposed display ratio: **1 credit = 1,000 tokens**, so the free grant is **2,000 credits**.
- Serve the ratio from configuration. Preserve fractional precision or provide exact token detail; display rounding must not change accounting or hide the last spendable tokens.
- Provider-price changes must not silently devalue existing credit. A change to the ratio or what credit buys requires an explicit product decision and migration policy.
- Provider cost metadata is separate from the customer credit ratio. A rate-only update changes cost estimates, labelled by pricing version/time, not token balances or credit value. Audit configuration changes and snapshot rates per dispatch; no VSIX release is inherently required. Commercial repricing needs B0 terms/notice approval, not an automatic ratio change.
- Keep existing entitlement columns and the request contract. The ledger is authoritative for posted credit; entitlements are its transactionally maintained cache.

```text
posted_balance   = SUM(credit_ledger.delta_tokens)
                 = allowance_tokens - used_tokens
available_tokens = posted_balance - reserved_tokens
reserved_tokens  = SUM(holds on reserved, charged-to-account requests)
```

These equations are enforced reconciliation invariants from the baseline schema onward, because that schema provides no way to change a balance without a ledger entry.

| Field | Meaning |
| --- | --- |
| `allowance_tokens` | Cumulative grants plus signed credit adjustments; not remaining balance. |
| `used_tokens` | Cumulative settled customer charges; not estimated usage or all provider usage. |
| `reserved_tokens` | Temporarily held credit, not spent credit. Never subtract it twice. |

- Release removes a hold without a ledger debit. Settlement debits actual usage once and releases the entire hold.
- `charged_to_account = false` recovery creates no customer debit/hold. Record its provider usage separately.
- Preserve nonnegative used/reserved amounts and `used_tokens + reserved_tokens <= allowance_tokens`.
- Reject credit removal that would consume existing holds or make available credit negative. Debt/refund handling needs a separate approved policy.
- A partial admin removal may proceed while holds exist if it fits available credit; otherwise return `insufficient_available_credit`. Full closure requires all work reconciled and zero holds before lowering allowance to used tokens, as required by the existing database CHECK.
- If provider actual usage exceeds its reservation, reject normal settlement without a customer debit; do not silently clamp reported usage or invent a partial charge. Record the full provider-paid usage and terminal `usage_exceeds_reservation` anomaly durably, release the hold once and alert. Prevent replay from redispatching that anomalous request. This preserves the current no-debit failure outcome while making cost visible.
- An uncertain settlement response is different from a confirmed rejection: reconcile persisted request/ledger state before releasing or retrying. Never treat a timeout as proof that no debit committed.
- **The reservation is an exact token count, not an estimate.** Both runtimes use `cl100k_base` ordinary-text encoding through the shared contract and `countEmbeddingInputTokens`; no calibrated margin, percentage or language multiplier is added. Provider-reported settlement remains authoritative and anomalies never silently charge the estimate. Actual provider comparison remains a release gate.
- The server must compute the count itself and must not accept it from the client: an understated value would buy free embeddings. Both sides must apply one shared normalization rule, since the counts agree only if the string counted is the string sent. Validate that the packaged tokenizer runs in the Edge Function's runtime during A1 rather than assuming it does.
- Whether any fixed per-request floor is needed is a measurement, not a calibration: compare `total_tokens` from a real `text-embedding-3-large` response against the local count. If they agree, no margin is added. If they differ, add a small fixed per-request floor and record why. Test near-exhausted balances and concurrent holds either way.
- `estimatedTokens` on the wire and in `embeddingContract.ts` should be renamed to reflect an exact count; `p_estimated_tokens` is a published function signature, so either rename it as a migration or document it as exact. Correct the stale comment above `estimatedTokens`, which still describes the byte behaviour the tokenizer replaced.
- Missing provider usage must never silently become measured usage. Record `usage_basis` (measured/estimated/unknown), reservation policy and price version; separate metrics and show the basis in account history. **Approved rule, 2026-09-04: a response without provider `usage` produces no customer debit.** Release the hold once, record unknown usage with explicitly estimated provider-cost exposure, and alert. Count that exposure against a spend cap only if the owner enables one; both caps are disabled for this beta. Never bill a number the provider did not report.

### Ledger schema contract

This is a required contract, not executable migration SQL.

| Field | Type / rule | Meaning |
| --- | --- | --- |
| `id` | Generated primary key | Stable history entry. |
| `account_id` | Required UUID | Owner; choose retention-safe foreign keys before implementation. |
| `kind` | Required enum | `signup_free_grant`, `admin_manual_grant`, `monthly_subscription_grant`, `paid_topup`, `embedding_usage`, `adjustment`. |
| `delta_tokens` | Nonzero bigint | Positive for grants; negative for usage; adjustment may have either sign. |
| `operation_key` | Required globally unique namespaced text | Business-operation identity, not a fresh ID on each retry. |
| `reason` | Bounded text | Required for manual grants/adjustments. No project/medical content; distinguish user-visible reason from private admin notes. |
| `actor_id` | Nullable UUID | Administrator for manual actions; trusted system origin otherwise. Deletion must not destroy the audit. |
| `related_entry_id` | Nullable ledger reference | Entry being corrected; never overwrite it. |
| `created_at` | Server timestamp | Posting time, not client-controlled. |

- No expiry kind, expiry date, expiry job or period reset: the approved policy is no expiry.
- Index `(account_id, created_at, id)` for stable paginated history.
- Add a partial unique constraint allowing one signup grant per account. This does **not** prevent deletion/re-registration with the same email.
- Operation-key examples: `signup:<account-id>`, `usage:<account-id>:<request-id>`, `admin:<action-id>`, `subscription:<invoice-id>:<eligible-line-id>`, `topup:<payment-id>:<eligible-item-id>`.
- A duplicate operation is successful only if account, kind and amount match. Conflicting reuse fails and alerts.
- Corrections append adjustments. Runtime callers cannot update/delete ledger rows; approved retention cleanup is a separate procedure.

### Atomicity and authorization

1. Lock the entitlement row, then request/operation rows in a consistent order.
2. Validate caller, account state, operation identity, amount and available credit.
3. Insert the ledger entry and update entitlement/request in **one transaction**.
4. Preserve retry/recovery semantics; repeated completion cannot debit twice.
5. Route every balance writer through this path: signup, invitations, webhooks and admins. No application role has direct balance-edit access. The database owner remains privileged for reviewed baseline/retention operations; do not claim SQL can constrain its own superuser.
6. Reconcile ledger/cache/holds from one consistent database snapshot. Alert on drift; do not silently repair.

- Enable RLS; revoke unnecessary direct table access from anonymous/authenticated clients.
- Apply explicit revokes to existing `editorlm_accounts`, `embedding_entitlements`, `embedding_requests`, `editorlm_invites` and `embedding_service_config` as well as the new tables. Verify effective privileges; RLS without permissive policies is already a boundary, but does not replace a least-privilege grant audit.
- Security-definer functions need fixed trusted search paths, schema-qualified objects and explicit EXECUTE grants. Revoke default PUBLIC execution.
- Scope user reads to `auth.uid()`; never authorize from a caller-supplied account ID alone.
- Admin functions check the authenticated active administrator in protected database records, not user-editable metadata.
- Webhooks have no user session: provide a dedicated server-only least-privileged posting interface, never a public grant RPC.

## Phase A — free self-signup

### Provisioning

1. Keep self-signup behind a disabled flag until Phase A gates pass.
2. On Auth-user creation, create a pending account, zero embedding entitlement and skill-entitlement row atomically. Deny access until verification/activation.
3. Handle both already-confirmed inserts and first email-confirmation transitions. An insert-only trigger is insufficient.
4. Activate an eligible verified account and post its grant atomically. A valid invitation supplies the larger eligible amount, not a second free grant. Retries are harmless.
5. Verified blocked-domain accounts may be active with zero credit and a clear request-credits action. Unverified users cannot embed or retrieve skills.
6. The baseline schema provisions the skill row with the account, so no backfill is needed after it. Until then, the A0H interim fix adds the row to the owner's account.
7. Remove balance-expiry behaviour for the approved rollout, including existing period bounds. Audit affected rows first; preserve balances and holds.

### Abuse controls

- Enforce grant eligibility in the database; the extension is untrusted.
- **Repeat-grant prevention is deferred for the beta.** The ledger's partial unique constraint already allows one signup grant per account, so no account can be granted twice. What is not built is the cross-account check that would stop the same person deleting an account and registering again for another grant. With installers sent to individually chosen recipients, a re-registration is visible in the account list. The mechanism and its retention rules are specified in [Operations at Scale](../Future_Plans/Accounts_Operations_At_Scale.md) and implemented when distribution widens.
- Do not strip dots/plus-addressing across all providers. Email verification and domain lists do not prove one person per account.
- Maintain a configurable disposable-domain list and manual credit-review path.
- Record/test actual Auth throttling and email settings. A proxy alone does not protect a directly callable Auth endpoint. CAPTCHA is a possible supported integration, not inherently impossible in an extension flow.
- Configure spend/signup/skill-volume alerts and a grant kill switch. Stopping new grants does not stop spending existing credit.
- Define a separate emergency provider-spend circuit breaker and recovery procedure; pause remote work without deleting balances/local data.
- Zero-credit accounts still incur Auth, email, database and skill-service load.

## Authentication and account surfaces

### Completion and browser handoff

- Signup remains in the extension. Add a branded completion page with **Open EditorLM** and clear retry/recovery guidance.
- The direct callback does not automatically pass through `app.editorlm.com`. Update/test redirect allowlists, email templates and the extension callback together.
- Use a supported code-exchange/PKCE flow with state and proof of possession bound to the initiating client. Validate provider support in an integration test before replacing the current callback; never invent an unsupported Auth exchange or fall back to bearer tokens in URLs.
- Never put long-lived access/refresh tokens in account-page URLs, logs or analytics. Handoff codes must be opaque, single-use, short-lived, purpose-bound and redeemable only by the intended recipient.
- Reuse authentication when opening the account page from the extension; do not routinely request a second email. Expired/unavailable credentials may require sign-in.
- Use secure HttpOnly cookies, appropriate SameSite policy, CSRF protection, exact redirect allowlists and no third-party scripts on completion pages. Redact sensitive URL parameters and suppress referrer leakage.
- Browser and extension sessions have separate secure storage. Do not share one rotating refresh token across independent clients.

### Authentication implementation contract

1. The extension creates a cryptographically random state and PKCE verifier, stores them outside the project, and starts email sign-in. Keep the verifier off URLs and server logs.
2. The approved HTTPS completion route validates the Auth result and preserves the initiating-client binding. Display success only after verification; provide **Open EditorLM**, expired-link and retry states.
3. The desktop callback receives only state and a short-lived exchange code. Exchange requires the original verifier; consume the code atomically. Wrong-client, expired and replayed codes fail without changing an existing session.
4. Store the resulting desktop session in `SecretStorage`; discard pending flow secrets on success, expiry or cancellation. Opening the link in a different browser must not bypass the initiating desktop binding.
5. Account-page handoff uses a distinct purpose-bound flow and server-side browser session. Bind redemption to that browser session; exchange only after confirming the initiating extension. Do not reuse the desktop refresh token or allow handoff to bypass administrator MFA.

- Initial implementation defaults: application-issued handoff codes expire after 60 seconds; pending desktop sign-in state after 15 minutes. Supabase's one-use PKCE auth code has its own five-minute lifetime; do not confuse it with the application handoff. Align Auth-email expiry with the flow and verify supported provider settings before release.
- Use explicit production callback/return URLs, not wildcard or client-selected destinations. Development redirects stay in isolated test configuration.
- Prevent account enumeration in sign-in responses. Apply server-enforced resend limits; a UI countdown alone is insufficient.
- Test Windows, the EditorLM profile, another default VS Code profile, a closed application and concurrent sign-ins. macOS is deferred by the owner. If the correct profile cannot be targeted automatically, give one clear recovery action; never deliver credentials to a different profile silently.
- No client is installed anywhere but the owner's machine, so the first release has no compatibility window to honour and the legacy callback is removed outright. From the first distributed installer onward this rule applies in full: keep old supported clients working through an explicit compatibility window, and do not remove their callback until the minimum supported version and upgrade path are published.

Local Auth feasibility is now proven using upstream GoTrue, not an invented token
exchange. The account-web adapter uses the provider's OAuth server and one fixed
confidential client for independent browser sessions. Register/configure that
client through the provider operator surface; the running account service uses no
Auth-admin key. A browser-bound handoff must authorize calling this adapter. Local
proof does not replace the production settings, email and Windows gates recorded
in [Execution Evidence](04_Execution_Evidence.md).

### Transactional email

- **Owner selected Resend Free on 2026-09-05** for sign-in mail and administrator alerts. The account is created and `notify.editorlm.com` is verified after the three approved DNS additions. With approval, the Supabase SMTP form was prepared for **EditorLM** / `signin@notify.editorlm.com`, but not saved: the owner must enter the server-only API key directly. Alert credentials and real delivery checks remain pending; domain verification is not proof of working mail delivery. Do not purchase an upgrade or change further DNS records without the required approval.
- Send as **EditorLM** from a verified domain mailbox, with a monitored support reply address. Keep credentials in the appropriate server secret stores, never in repository/client configuration.
- Separate authentication mail from administrative digests/alerts so an alert burst cannot exhaust sign-in capacity. Configure provider quotas and monitor remaining capacity.
- Templates: sign-in, invalid/expired-link guidance, credit-request acknowledgement, weekly admin digest and incident alert. Use the selected supported language, no document information, tracking pixels or marketing content.
- Verify SPF/DKIM and domain alignment; configure DMARC after reviewing legitimate senders. Check bounce/rejection handling and representative inbox delivery before opening signup.
- Do not reuse an expired sign-in message or issue repeated automatic OTPs after an uncertain send. Show a safe resend action; notification retries use stable message identities and the outbox.
- Record only template ID, delivery status, timestamps and sanitized error codes. Restrict recipient data to delivery needs and apply the retention/deletion rules; no OTPs or login URLs in logs.

### Persistence and revocation

- Preserve `SecretStorage` across folders in the same profile. Coordinate refreshes across windows; transient network failures must not erase valid credentials.
- A3 owns the change in `src/gateway/accountService.ts`: shared cross-window refresh ownership, credential re-read and stale-failure protection. Refreshing a token does not count as new MFA verification.
- Configure/verify no product session time-box or inactivity timeout; retain refresh-token rotation. Access tokens still expire and refresh.
- Signout, revocation, profile deletion, OS credential loss or security events can require sign-in. Ordinary upgrades/reinstalls must not intentionally clear credentials.
- Suspension blocks new remote work through server account-status checks, including recovery. Existing JWTs may remain cryptographically valid until expiry.
- Use supported Auth administration for refresh-session revocation. **Do not mutate provider-owned `auth.sessions` or refresh-token tables directly.**
- The earlier blanket no-service-role proposal does not supply an Auth-admin mechanism. Keep the ban in the extension and skill service; approve a supported isolated Auth-admin integration and credential boundary before automated revocation/deletion. Until then, use an explicit provider-dashboard operator step.
- Define in-flight handling: settle already-dispatched completed work once; prohibit new dispatch after suspension. Revocation does not replace account authorization.

### User and administrator pages

- Account page: available/reserved/spent credit, paginated history, plan/payment status and request-more-credits action. Mark stale/offline panel snapshots; the server decides spendability.
- Show exact tokens on history rows. Evolve `get_current_editorlm_account` without dropping its current seven result fields, including model/pricing metadata. Use a compatible versioned RPC or transactional replacement with explicit grants; distinguish an absent account, pending verification and a missing-entitlement/configuration fault instead of returning a misleading zero balance.
- Admin page: look up a known email/account ID; grant/remove credit, suspend/reactivate, disable skills, manage admin roles and request deletion. No unnecessary browsable user directory.
- Require reason/stable action ID for credit changes, additional confirmation above a configured ceiling and typed deletion confirmation.
- Audit actor, target, action, result and time; successful changes and audits commit together. Apply the administrator policy below.
- Bootstrap the first administrator through an audited operator action. Prevent self-service escalation and accidental removal of the last administrator.
- Suspension/skill disablement does not confiscate credit. Reactivation preserves it.
- Exhausted credit does not disable skills. A future paid subset needs per-skill authorization, not merely a different `plan` string.
- Skill retrieval without embeddings may suggest harvesting but proves nothing about local source processing, which the server cannot observe.

### Administrator policy

- Start with one administrator: the owner's existing verified account, explicitly assigned by an audited operator action. No separate shared login and no automatic admin role based on email/domain.
- Require MFA for every admin session, including read access. A magic link or extension-to-browser handoff alone does not grant administrative access. Ordinary users retain the normal sign-in flow.
- Verify the active account, current protected admin role and verified MFA assurance on every server/RPC request. Hiding controls in the UI is not authorization; removing a role takes effect on the next request.
- **Beta scope:** MFA is enforced on the administrator session and checked on every request; per-action step-up is deferred while one administrator exists. When step-up is built, require fresh MFA verification within five minutes for credit changes, suspension/reactivation, skill disablement, role changes and deletion, using a trusted authentication timestamp rather than a token-refresh timestamp or client claim. The step-up does not end the ordinary user session.
- Require a reason for every administrative change, and a stable operation ID for credit changes. Deletion requires typing the target identifier. Amount ceilings with a second confirmation are deferred with the other single-administrator reductions. Confirmation does not replace MFA.
- No in-product role management ships in the beta, so there is no path to remove the only administrator and no last-administrator protection to enforce. When role management is added: enforce last-administrator protection transactionally, including concurrent role removal, suspension and deletion, and require a new administrator to enroll in MFA before using admin access.
- Restrict the admin surface to account status, credit, usage aggregates and authorized account actions. No project content, provider secrets, arbitrary SQL or generic proxy actions.
- Keep user-scoped database access for ordinary admin operations; grant only specific protected RPCs. Auth revocation/deletion uses a separate server-only adapter exposing those exact operations. No privileged credential in the browser, extension, managed-skill service or logs.
- The exact supported Auth-admin credential remains a launch prerequisite. Do not introduce a broad service-role key silently. Until that integration is approved, require an explicit provider-dashboard operator step and report incomplete revocation/deletion truthfully.
- Record successful mutations atomically with their audit entry; record denied/failed attempts separately without tokens or secrets. Alert on admin-role changes and account deletion. Audit failure blocks a mutation rather than allowing an unlogged change.
- Recover lost admin MFA through a verified, audited provider/operator recovery procedure. Do not add an email-only MFA bypass or a shared recovery account in EditorLM.

## Phase B — subscriptions and fixed packs

### Future business accounts — approved for the plan, 2026-09-05

- Support one company paying for several users, alongside individual accounts.
- Each person keeps a separate login. A company administrator manages membership and the company's billing; this is not EditorLM platform-administrator access.
- Company billing does not grant access to members' local projects or documents. Codex/Claude subscriptions remain outside EditorLM billing.
- Decide before implementation whether embedding tokens form a shared company pool or are allocated per member, and define what happens when a member leaves. Neither option is silently selected now.
- This is **future Track B work**, not implemented and not a requirement for the current free beta. For the beta, each verified user still receives their own 2M embedding tokens and the owner replenishes accounts manually.
- Implementation dependencies and acceptance cases are maintained in [Track B — company accounts](03_Payments.md#company-accounts--future-paid-release).

### Payment flow

1. Create Checkout server-side for the authenticated account using allowed prices/products and server-controlled grant amounts. Never trust client amounts or arbitrary customer IDs.
2. Verify signatures over the raw webhook body. Keep a bounded durable event inbox with unique event ID, processing state and retry/error metadata; avoid unnecessary full payload retention.
3. Resolve trusted customer/account mapping and validate payment state, product, currency and entitlement rule.
4. Grant monthly credit only for qualifying paid invoice lines. Checkout completion and invoice-paid must not each grant the initial subscription credit.
5. Grant fixed-pack credit only after confirmed successful payment, including delayed-payment handling. Checkout completion alone is not proof of payment.
6. Deduplicate event delivery by event ID **and** credit posting by stable invoice/payment business key. Different events for one payment still yield one grant.
7. Commit posting and event-processing state atomically where possible; durable retries/reconciliation cover external boundaries. Acknowledge only durably accepted work; asynchronous processing requires a retrying worker.
8. Reconcile reordered events against authoritative payment state. Stale events must not overwrite newer state. Alert on unmatched payments.
9. Use the hosted portal for supported billing actions. No Stripe call occurs on the embedding hot path.

### Commercial rules

- Show plan/pack price, currency and included credit clearly. A pack presentation does not remove the customer's ability to calculate an effective rate.
- Roll over unused credit; no calendar/invoice balance reset.
- Failed renewal withholds only its unpaid grant. Do not suspend the account or remove previous credit/skills because the subscription lapses.
- Decide before charging: monthly grant, packs, upgrades/downgrades, proration, trials, discounts, duplicate subscriptions, cancellation, refunds and chargebacks.
- Refunds/chargebacks differ from failed renewal. Approve consumed/reserved-credit handling before automating negative adjustments.
- Confirm merchant eligibility, markets, currencies, tax/invoices, terms and retention with appropriate business/accounting advice. This plan does not establish legal compliance.

## Operations, cost and notifications

### Minimal metrics

- Keep one UTC daily aggregate per account: successful provider tokens, customer-charged tokens, requests, allowance/rate rejections, skill requests and schedule lookups. Use nonnegative bigint counters.
- Separate charged/uncharged recovery usage. Customer debits alone understate provider cost.
- Snapshot model, pricing version and rate for provider usage; aggregate by version when needed. Do not reprice historical usage using today's rate.
- Capture this data from the A1 baseline, before A6 aggregation and dashboards. Include absorbed above-reservation failures and uncharged recovery; label unavailable pre-cutover price history unknown.
- Skill rate-limit counters count attempts, including rejected calls, not successful deliveries. Keep attempted/allowed/rejected metrics separate; no priced skill entitlement is introduced by this counter.
- Persist rejection counters outside transactions that raise exceptions, or return structured denials from a committing transaction. Arbitrary client-submitted counters are not trustworthy.
- Deduplicate metric retries by operation identity. Financial reconciliation must not rely on best-effort telemetry.
- Daily account aggregates reveal activity dates. Restrict access and apply the retention policy below; they are not anonymous. Dashboard queries must label their retained reporting window rather than presenting a one-year count as lifetime activity.
- No document text, names, paths, summaries, queries or vectors in metrics.

### Cost units

```text
estimated_cost_microusd = provider_tokens * rate_microusd_per_million / 1,000,000
estimated_cost_usd      = provider_tokens * rate_microusd_per_million / 1,000,000,000,000
```

- The checked-in seed rate is 130,000 micro-USD/million tokens. At that illustrative rate, 2M tokens cost $0.26; 1,000 fully used free grants cost $260. This is not current-price verification or total operating cost.
- Use precise arithmetic and round only for display. Include provider-paid recovery; flag unsettled/unknown provider usage instead of assuming zero.
- Reconcile estimates with provider billing. Auth/email/hosting/payment fees are separate costs.
- Unspent service credit can grow with grants and shrink with use. Its provider-cost estimate is not automatically its financial-accounting valuation.
- Keep estimated future redemption cost at current rates separate from historical spend. Do not assert a yearly subscription-cost bound before deciding its grant size.

### Dashboard and alerts

- Show signups, embedding-active accounts, activation, cost estimates, outstanding credit, quota friction, high consumers by account ID and reconciliation/webhook health.
- No embeddings does not mean no local work. Label metrics accordingly.
- Send a weekly digest even with zero activity; include accounts needing credit and unresolved incidents.
- Alert on configured spend/signup/skill thresholds, missing entitlements, drift and webhook failures. Invalid signatures do not prove money moved.
- Prefer database scheduling where available; verify `pg_cron`/`pg_net` support and permissions. Email invocation still needs authentication and secrets.
- Reuse the production sender identity through a supported delivery path, not an assumed Auth mail API.
- Use a pending/sent/failed outbox, retry/backoff and stable deduplication keys. Distinguish provider acceptance from confirmed delivery.
- Define evaluation frequency and alert latency; polling is not instantaneous. Deduplicate repeats while allowing escalation/recovery notices.
- Monitor scheduler freshness independently: a dead scheduler cannot reliably alert on its own failure.

### Initial operational settings

These are implementation defaults, not claims about deployed settings. Keep them server-configurable and record changes in the admin audit.

| Setting | Initial value / behaviour |
| --- | --- |
| Incident owner | Bootstrap owner administrator; verify the notification address before rollout. No broadcast to all users. |
| Weekly digest | Sunday 09:00, `Asia/Jerusalem`; report the preceding complete UTC days and label the reporting interval. Handle daylight-saving changes without duplicate sends. |
| Threshold evaluation | Every 5 minutes; alerts are not instantaneous. |
| Ledger/hold reconciliation | Hourly, plus after the baseline build and manual incident recovery. |
| Independent health checks | Every 5 minutes; alert after two consecutive failures. Check both service health and last successful scheduler runs. |
| Missed scheduler runs | Alert when a 5-minute job is over 15 minutes stale or reconciliation is over 2 hours stale; allow an explicit bounded maintenance window. |
| Retention cleanup | Daily; alert if the last successful cleanup is over 26 hours old. Enforce eligibility expiry even before physical purge. |
| Notification retry | Backoff at 1, 5, 15 and 60 minutes, then hourly up to 24 hours. Leave a visible failed item and escalate through independent monitoring. |
| Alert deduplication | One initial notification per condition/account/UTC day; send recovery and severity-escalation notices separately. Never suppress the underlying dashboard incident. |

- Keep anomaly thresholds and optional spend caps in server configuration. The owner's approved beta setting is **no daily or weekly cap**; opening signup does not require a numeric spending budget. Do not infer one from the 2M free grant.
- Anomaly threshold crossing raises an alert, not account suspension, credit removal or a usage pause. Manual emergency pause remains available with a clear paused-service message and explicit resume action. Future automatic spend pauses require the owner to enable a cap explicitly.

**Anomaly alerts and optional spend caps — updated by the owner, 2026-09-05.** Absorbed cost is provider usage EditorLM pays for and never charges the customer: uncharged lost-response recovery, above-reservation settlement, and responses without provider `usage`. Alerts detect faults; they do not limit a tester's valid token balance. Keep the optional cap machinery for future use, disabled in the beta.

| Class | Beta setting | Behaviour |
| --- | --- | --- |
| Uncharged recovery | Alert above 2% of charged tokens per UTC day, in aggregate and per account | Alert only. Label unknown-usage recovery as estimated; positive recovery with zero charged tokens also alerts. No usage pause or extra debit. |
| Above-reservation settlement | Zero events once A1 counts exactly on both sides | Alert on the first occurrence. With exact counting a single event is a defect signal, never expected noise. |
| Rolling-week absorbed-cost cap | Disabled (`absorbed_weekly_limit_microusd = NULL`) | No weekly cap. Only an explicit future numeric setting enables automatic pause. |
| Daily provider-spend cap | Disabled (`provider_daily_limit_microusd = NULL`) | No daily cap. Only an explicit future numeric setting enables automatic pause. |

- If enabled in the future, an absolute spend cap includes uncertain in-flight exposure, pauses new dispatch, and still permits settlement of already-dispatched work. Disabling a cap does not silently resume a manually or automatically paused service; resume is a separate audited action. Manual grants remain the way to replenish an exhausted user's allowance.
- Configure signup and skill-volume thresholds before the pilot; compare them with the pilot baseline before public launch. These signals are not proof of abuse.
- A zero-activity digest must arrive. Test SMTP failure with a functioning independent dashboard/monitor; email cannot be the only evidence that email is broken.

## Account deletion and retention

- Approve retention by category: identity, redemption, ledger, payment reference, admin audit, daily aggregates and provider records.
- The minimal grant-redemption identifier is an approved exception to account deletion, solely for repeat-grant prevention. Keep it independent of account cascades, disclose it to users, and delete it automatically one year after account deletion. Other retained records need their own policy.
- Free accounts still raise anti-abuse/audit questions. Absence of payment does not mean nothing needs retaining.
- Block new service work, revoke sessions through the approved mechanism, resolve in-flight holds, then delete/anonymize according to policy.
- For paid accounts, address active subscriptions and pending payments/webhooks; prevent future charges and recreation from late events.
- Do not cascade financial history by default. Stripe invoice retention alone does not establish EditorLM's own retention/reconciliation obligations.
- Specify pseudonymous billing references and retention-safe foreign keys before the migration. Exceptional cleanup requires authorization/audit.
- Account deletion never deletes local files or vectors. Explain the separate local cleanup action.

### Retention schedule

The one-year durations below are approved product policy, not legal retention determinations. Each period starts at the event specified in its row.

| Record | Duration / starting point | Deletion behaviour |
| --- | --- | --- |
| Daily account usage aggregates | One calendar year after the end of the UTC activity day. | Purge automatically; delete earlier on account deletion. No copies in another analytics store. |
| Administrator/security audit | One calendar year from the action. | Purge automatically; on account deletion remove email/display name and retain only the minimal pseudonymous actor/target reference needed for the remaining audit period. |
| Closed notification-delivery records | One calendar year from completion. | Retain status/error code, not email bodies; purge automatically. Open failures stay in the operational queue until resolved, with age alerts. |
| Free-grant redemption identifier | Not stored in the beta; the policy applies if the mechanism is built. One calendar year from account deletion. | Delete automatically at expiry; no extension by lookup or retry. |
| Active-account ledger and settlement/idempotency records | Retain the history needed to explain the current balance and prevent duplicate charges/grants while the account exists. | Excluded from annual telemetry cleanup; old grants do not expire or disappear from the balance. |
| Deleted free-account ledger and settled request records | Approved: one calendar year from account deletion. | Retain minimal pseudonymous reconciliation records, then purge automatically, subject to the closure requirements below. |
| Paid-account ledger, payment references and related financial records | Approved: seven calendar years. | No one-year purge. An account that has ever had a paid transaction moves permanently onto this schedule, including the records created while it was free. Purge automatically at expiry unless a legal hold is set. |
| Legal hold | Set explicitly by the owner; released explicitly. | Suspends automatic purge for the named account's records while a proceeding is open. Requires a recorded reason, the setter, the date and a review date; an audit entry is written for both setting and release. A hold without a review date is a defect, not a longer retention period. |

- Restrict audit access to administrators and retention jobs. Pseudonymous IDs are still sensitive; do not label the retained audit anonymous.
- A scheduled cleanup uses original timestamps, never last-read/update time. Test expiry boundaries and alert on overdue cleanup; normal requests cannot reset retention.
- Never delete unresolved reservations or payment/operation deduplication keys as part of log cleanup. Their lifecycle belongs to accounting/recovery, not telemetry.
- Apply the same policy to exports, email recipients, provider logs and backups. Before launch, document actual backup expiry and ensure restore procedures reapply deletions before restoring service; do not claim immediate erasure from immutable backups.

### Closing account records

1. Distinguish account deletion from subscription cancellation. Cancellation preserves the account and its balance. Before deletion, display the remaining balance and warn that deletion permanently cancels it and re-registration will not restore it; require separate explicit confirmation of this consequence. An administrator's typed confirmation does not replace the user's approval.
2. Stop new dispatch and reconcile in-flight requests before completing deletion. Never release a hold merely because deletion was requested if provider work may already have completed.
3. Preserve only entry kind, token amount, timestamps, stable operation/reconciliation references and a pseudonymous account reference for the applicable retention period. Remove email, display name, unnecessary free-text reasons and session credentials. Identifying details needed for a tax invoice are not an exception to this: they live in the invoicing system, and EditorLM stores only the reference that links a ledger entry to its invoice. Preserve historical pricing metadata where needed to explain recorded cost.
4. If the redemption identifier is built, keep the deleted-account accounting reference separate from it. Use neither for marketing or analytics; retained accounting records must not silently extend the approved one-year repeat-grant restriction.
   Purge ledger/request/closure entries through their retention-safe accounting reference; expire redemption records through their own HMAC/key-version/expiry fields. Do not give both datasets a shared identity solely to simplify cleanup.
5. Late callbacks must not recreate a deleted account or issue another grant. Reconcile legitimate pending outcomes through the closed-account procedure; reject unrelated stale operations.
6. At expiry, purge related closed ledger/request records consistently. An unresolved accounting exception needs a recorded reason, owner and review deadline; it must not silently become indefinite retention. Keep the original deletion/expiry timestamps.

- One-year retention of minimal deleted free-account records is approved, in addition to the minimal redemption identifier. Disclose both exceptions separately. Retained history is an audit record, not recoverable credit.
- After user confirmation, stop new operations, settle in-flight work and cancel the final unused balance atomically with account closure. Post a negative `adjustment` with a stable `account-closure:<account-id>` operation key and explicit closure reason; preserve the original ledger entries. Skip a zero adjustment. Retries cannot cancel twice or leave a spendable closed account.
- Require zero reserved tokens and all pending work reconciled before that adjustment. Until then, return `account_closure_pending_requests` with a clear status/retry action; never force-release uncertain provider work to satisfy the CHECK constraint.
- Zero entitlement holds alone is insufficient: also require no outstanding reserved/reconciliation-pending request, including uncharged recovery. Those requests consume no customer hold but may still be running at the provider.
- Record the warning version and confirmation time. If deletion fails before closure, do not report success or silently discard credit. Reconcile and report the actual closure state after partial external failures.
- This approved cancellation applies only to explicit account deletion, not subscription cancellation, suspension or inactivity. Paid-account refund obligations and published terms remain pre-payment gates; this product decision does not settle them.
- Classify the account at closure: one that has ever had a paid transaction follows the seven-year financial schedule, not the one-year free schedule, and the classification is recorded with the closure. Deleting the Auth user or relying on invoices held at the payment provider does not satisfy this retention.

## Migration and rollout order

1. **Confirm the ground:** verify that the owner's is the only account and that nothing is distributed. Coordinate with Stage 21 on its capability migrations. Resolve Phase A prerequisites below.
2. **Baseline schema:** define one consolidated schema containing accounts, entitlements, requests, skill entitlements and the ledger, with the known defects of the existing chain corrected rather than carried forward. Rebuild the database from it and post the owner's allowance as an ordinary ledger grant.
3. **One writer:** every balance change goes through the ledger and no direct-write path exists in the schema at all. Capture provider usage, model and rate from the first dispatch, including uncharged recovery and settlement anomalies.
4. **Verification:** write the SQL suite against the baseline schema, reusing what applies from the existing 23 assertions. Cover multi-account access, suspension, skill authorization, RLS, real concurrency, ledger reconciliation and anomalous or uncertain settlement.
5. **Provisioning:** fix future skill rows, verification and invitation handling; keep signup disabled. Audit/remove legacy period-expiry checks without changing allowance, usage or holds. Preserve suspended/deleted/disabled states.
6. **Surfaces:** deploy separate web service, sender/domain configuration, secure handoff, admin operations and extension balance/links. Complete supported Auth administration before exposing automatic revocation/deletion.
7. **Operations:** deploy metrics, reconciliation, alerts, external freshness monitoring and abuse controls; test failures and kill switches.
8. **Pilot:** test signup, cross-folder sessions, grants, embedding/recovery, exhaustion and support. Enable self-signup only after Phase A acceptance.
9. **Paid launch:** resolve Phase B gates and test payments/refunds/reconciliation in the provider test environment. Enable Checkout separately.

- Flags stop new signup/grants/checkout without deleting balances.
- Additive SQL alone does not make rollback safe. Never restore an old writer that bypasses the ledger; use a compatible rollback build or roll forward.
- Do not roll back by deleting posted records. Backups, restore rehearsal and documented recovery ownership are required from the first distributed installer; before that the database is rebuilt from the baseline schema.

## Acceptance criteria

### Phase A

- Verified uninvited signup receives one eligible grant and skill access. Unverified users receive no usable credit or skills.
- Confirmed insert, later confirmation, retry, invite override, blocked domain and recreation follow the eligibility policy.
- Fresh-baseline fixtures cover higher grants, spent credit, holds, suspension and disabled skills. No legacy-account balance migration is required before first distribution.
- Ledger equals posted balance; available balance subtracts customer holds. Concurrent grant/settlement/release/removal preserve invariants.
- Duplicate operations do not double-post; conflicting keys fail. Uncharged recovery never debits the customer.
- Cross-account reads/writes, forged admin roles, direct grants and public webhook/metric posting fail authorization.
- Admin tests reject absent MFA assurance, disabled roles and direct RPC bypasses; audit failure prevents mutation. Per-action freshness and role-management/last-admin tests apply only when those explicitly deferred features are built.
- Same-profile folders reuse sessions. Test expiry, parallel refresh, network failure, replay and wrong-recipient handoff on Windows. Mac parity remains deferred.
- Verify the completion page, closed-app/profile routing, 60-second handoff expiry, sign-in-state expiry and safe resend. No access/refresh token, verifier or login link appears in logs.
- Suspension blocks new normal/recovery/skill requests. Supported session revocation works; reactivation preserves credit.
- Panel/account pages distinguish available, reserved and stale balances; credit requests/manual grants work.
- Historical cost does not change with today's price; provider-paid recovery is counted.
- Injected drift, missed scheduler heartbeat, rejected requests and mail failures produce observable, deduplicated alerts and recoverable retries.
- Verify sender authentication and delivery across representative providers; do not promise universal non-spam delivery.
- Digest, scheduling, notification-outbox and automated-cleanup tests accompany their explicitly deferred implementations. Current beta acceptance still requires incident delivery, the spend breaker and an executable manual retention procedure.
- Deletion follows approved retention/redemption policy and handles in-flight work. No source content enters records or alerts.
- No cross-account redemption identifier is stored in the beta. Its repeat-grant/expiry tests apply when that deferred mechanism is built; per-account signup-grant uniqueness remains mandatory now.
- Test approved telemetry/audit expiry, early usage deletion on account removal, audit identity minimization and post-restore deletion replay. Cleanup must leave credit balances, reservations and accounting idempotency intact.
- Test closed-account reconciliation, late callbacks and coordinated free-record expiry. Deleting accounting history must not recreate an account, double-charge work, change another account's balance or extend redemption eligibility restrictions.
- Test that deletion without separate credit-cancellation confirmation is blocked; confirmed closure settles holds and posts the final balance adjustment once. Zero-balance closure posts no zero entry. Cancellation/suspension preserve credit; re-registration does not restore cancelled credit.

### Phase B

- Duplicate deliveries and different events for one invoice/payment produce one grant.
- Initial checkout plus invoice-paid, delayed payment, failure and reordered events yield correct state.
- Paid credit survives period boundaries; failed renewal preserves prior credit and skills.
- Refund, chargeback, plan change and deletion with pending webhooks follow approved rules; no silent debt policy.
- Reconciliation finds paid-but-uncredited operations and safely replays them.
- No Stripe call occurs on the embedding hot path; local project/retrieval behaviour is unchanged.

## Open decisions and launch prerequisites

| Item | Gate |
| --- | --- |
| Subscription price, monthly grant and pack sizes/prices | Phase B. |
| Reservation floor confirmation | A1 acceptance. Reservation policy, disabled beta spend caps and missing-usage charging are settled above. The only remaining check is mechanical: compare `total_tokens` from one real `text-embedding-3-large` response against the local count and record whether a fixed per-request floor is needed. |
| Merchant eligibility, markets, currency, tax/invoices, terms and refunds | Phase B; validate provider fit before investing in its integration. |
| Plan changes, proration, cancellation and consumed-credit refunds/chargebacks | Phase B. |
| Backup expiry and retention disclosure | Before A5 acceptance. Approved one-year periods for free accounts and the seven-year period for paid records remain unchanged. |
| Automated Auth administration (the beta uses the operator step) | Phase A admin launch. MFA and five-minute step-up rules are specified above; the exact privileged Auth credential/integration still requires approval. No privileged keys in extension/skill service. |
| SMTP/Auth integration verification and alert routing | Phase A readiness. Verify provider capabilities and real delivery to the incident owner. Daily and weekly spend caps are already decided: disabled for this beta. Scheduling defaults apply only to deferred automation. |
| Scope/deployment status of the broad 2M allowance uplift | Verify before migration; do not infer production state from this plan. |

Pricing does not block free-signup development. Security, retention and operational readiness **do** block public launch. These prerequisites do not change the settled grant, rollover or failed-payment policy.

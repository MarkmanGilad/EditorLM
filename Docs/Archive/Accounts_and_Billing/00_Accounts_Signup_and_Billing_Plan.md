> **Archived 2026-09-19.** Historical record only; superseded by the Project Book (`Docs/Project_Book/`, Hebrew edition in `Docs/Project_Book_Hebrew/`). Do not implement, plan or cite current behaviour from this document.
> **הועבר לארכיב ב־19.09.2026.** מסמך היסטורי בלבד; ספר הפרויקט (`Docs/Project_Book/`, ובעברית `Docs/Project_Book_Hebrew/`) מחליף אותו. אין לממש, לתכנן או לצטט ממנו התנהגות נוכחית.

# Accounts, Signup and Billing — Policy and Contracts

This is the authoritative policy for EditorLM accounts, free signup, credit accounting, authentication, administration, retention and privacy. It states what the deployed free beta does and the rules every later change must keep. Implementation detail is in [Free Signup and Credit Management](02_Free_Signup_and_Credits.md); operator procedures are in [Beta Operating Controls](06_Beta_Operations.md) and [Manual Retention](05_Manual_Retention.md). Payment, subscription and company-account policy that is not in force is in [Future Plans](Future_Plans.md).

Active implementation planning: [Single Active Computer per Account](Single_Active_Computer_Per_Account.md) defines exclusive access to new protected server requests, with a 20-minute idle window. Local work remains unrestricted. This plan is not implemented and does not describe deployed enforcement.

## Release scope

- Free Windows beta for testers chosen by the owner. Users pay Codex and/or Claude directly; EditorLM collects no payment and shows no payment or subscription controls.
- Each eligible verified signup receives **2,000,000 embedding tokens**. The amount is server configuration (`signup_grant_tokens`), never a client value.
- **No daily or weekly usage or spend cap.** The token balance is the allowance; it does not reset. The optional server-side caps exist and are disabled (`NULL`). Anomaly alerts detect faults; they never limit a valid balance.
- Exhausted users request more tokens from My Account; the owner grants tokens manually in the administrator page.
- Exact token amounts are displayed; no priced credit unit or conversion ratio is used.

## Decisions in force

| Decision | Behaviour |
| --- | --- |
| Free grant | 2,000,000 tokens per eligible verified signup, posted once per account by the verified-e-mail trigger. A valid invitation supplies a larger eligible amount instead of a second grant. |
| Rollover | Unused credit carries forward without expiry. No expiry kind, expiry date, expiry job or period reset exists. |
| Balance | Available, reserved and used amounts are shown in the client panel and on the account page; the server decides spendability. |
| Manual grants | Made only by an active, verified EditorLM administrator through the protected administration page on `app.editorlm.com`, with a reason and a stable action ID. |
| Account closure | Only the account holder can close an account, after seeing the remaining balance and separately confirming that it is cancelled irreversibly. Suspension, cancellation and inactivity never cancel credit. |
| Sessions | No product-imposed time limit or inactivity timeout. Credentials are reused where available. |
| Skills | Active accounts, including free ones, receive the complete managed skills and are eligible for every active catalog capability. Exhausted credit does not disable skills. |
| Signup | Initiated inside the extension only; there is no web signup form. Opening the account website does not send mail. |
| Skill exposure | A free registrant can retrieve complete skill bodies. This is accepted exposure. |
| Missing provider usage | A settlement whose provider response carries no `usage` is never charged to the customer: the hold is released once, usage is recorded as `unknown` with an explicitly estimated cost exposure, and an alert is raised. |
| Repeat-grant prevention | Not built for the beta. The ledger allows one signup grant per account; re-registration after deletion is visible in the account list. The cross-account mechanism is specified in [Operations at Scale](../Future_Plans/Accounts_Operations_At_Scale.md). |
| Revenue recognition, paid-record retention, invoice identity | Decided for the future paid release: revenue on receipt, seven-year retention of financial records with legal hold, customer identity for invoices held only in the invoicing system. See [Future Plans](Future_Plans.md). |

## Account and gateway contract

### Identity and local workflow

- The EditorLM account authenticates access to EditorLM services and project initialization. ChatGPT/Codex and Claude authentication are separate; EditorLM never reuses or exposes their credentials.
- The session is stored outside the project in VS Code `SecretStorage`. Users never supply an OpenAI API key.
- The two installation acknowledgements (agent usage under the user's own plan; EditorLM token costs) are the standing consent for EditorLM embedding and semantic-query calls. Completed approved sources are embedded automatically under that consent.

### Embedding interface

```text
embed(chunks, model = "text-embedding-3-large") -> vectors, usage
```

- A request carries the short-lived EditorLM credential, normalized text chunks, the fixed model, a retry-safe `requestId` and optional `recoveryOfRequestId`. `inputTokens` is computed independently at each endpoint and is never accepted from the caller.
- No filenames, paths, project names, corpus maps, drafts, summaries, conversations, local vectors or user-managed keys are attached.
- The gateway authenticates and enforces request-size, rate, account and reservation checks before provider dispatch. A concurrent or completed duplicate cannot execute again; a released request needs a new atomic reservation.
- Results carry `usage.totalTokens` (nullable), `usage.basis` (`measured`, `estimated`, `unknown`) and `usage.chargedTokens`. Unknown usage stays null through the bridge and the local index.
- One linked lost-response recovery per request may be funded by EditorLM without a second customer charge; it is identified by request IDs and a server-side HMAC of the normalized input, never by stored text.
- Limits: 30 embedding attempts per minute per account; 60 managed-skill requests per minute per account. Automatic transfers contain at most 8 chunks, 8,000 UTF-16 code units per chunk and 24,000 per request; the provider's 8,192-token input limit is enforced.

### Privacy boundaries

- Sources, extracted text, corpus maps, summaries, drafts, vectors and agent conversations stay local. Chunks pass transiently through the gateway to the provider; bodies and authorization headers are never persisted in logs.
- Managed skill bodies are intentionally server-hosted; they are not user project artifacts.
- The hosted service keeps only account, allowance, security, ledger and aggregate-usage records. There is no hosted vector index, document backup, cloud synchronization or linkage to agent credentials.
- Account deletion never deletes local files or vectors; local deletion never requires a gateway request.

## Service boundaries

| Component | Responsibility | Credential boundary |
| --- | --- | --- |
| Extension | Signup initiation, session, balance display, links to the account website. No payment form, no workflow dashboard. | User session in `SecretStorage`; publishable configuration only. |
| `app.editorlm.com` | Separate Render FastAPI service: completion page, browser handoff, account, usage, credit request, administrator/MFA and closure pages. | Server-only session and OAuth secrets; a restricted database login with no balance-write or Auth authority. |
| Managed-skill service | Authenticated skill, workflow, tool-guide, capability and schedule delivery. | Publishable Supabase key and the caller's token; no service-role key. |
| Supabase | Auth, accounts, ledger, entitlements, transactional reserve/settle, the embedding Edge Function. | Provider key and HMAC keyring only in Edge secrets. |

Text passes transiently through the embedding gateway only; it is never persisted in billing, logs, analytics or alerts.

## Credit accounting

### Units and invariants

Integer tokens are stored and displayed. The ledger is authoritative for posted credit; the entitlement row is its transactionally maintained cache.

```text
posted_balance   = SUM(credit_ledger.delta_tokens) = allowance_tokens - used_tokens
available_tokens = posted_balance - reserved_tokens
reserved_tokens  = SUM(holds on reserved, charged-to-account requests)
```

- `allowance_tokens` is cumulative grants plus signed adjustments, `used_tokens` cumulative settled customer charges, `reserved_tokens` temporarily held credit. `used + reserved <= allowance` and all three are non-negative.
- Release removes a hold without a debit. Settlement debits actual usage once and releases the whole hold. Uncharged recovery creates no debit or hold; its provider usage is recorded separately.
- Credit removal that would consume existing holds or make available credit negative is rejected (`insufficient_available_credit`). Debt is not permitted.
- Provider usage above its reservation is not silently clamped: no customer debit, the full provider-paid usage and a terminal `usage_exceeds_reservation` anomaly are recorded, the hold is released once and an alert is raised.
- An uncertain settlement response is reconciled from persisted state before any release or retry; a timeout is never proof that no debit committed.
- The reservation is an **exact** `cl100k_base` count made independently by client and server over one shared normalization rule; no padding, margin or language multiplier. Client preflight is advisory; the transactional server reservation is final.
- Provider cost metadata (model, pricing version, micro-USD per million tokens) is snapshotted per dispatch and never re-priced. A rate change alters cost estimates, not balances.

### Ledger

| Field | Rule |
| --- | --- |
| `kind` | `signup_free_grant`, `admin_manual_grant`, `monthly_subscription_grant`, `paid_topup`, `embedding_usage`, `adjustment`. Only the first, second, fifth and sixth are posted in the beta. |
| `delta_tokens` | Non-zero; positive for grants, negative for usage, either sign for adjustments. |
| `operation_key` | Globally unique business-operation identity (`signup:<account>`, `usage:<account>:<request>`, `admin:<action-id>`, `account-closure:<account>`); a retry with a matching account, kind and amount succeeds, a conflicting reuse fails and alerts. |
| `reason`, `actor_id`, `related_entry_id`, `created_at` | Required reason for manual actions; administrator or trusted system actor; corrections append entries and never overwrite. Server timestamp. |

One signup grant per account is enforced by a partial unique constraint. Runtime callers cannot update or delete ledger rows; approved retention cleanup is a separate operator procedure.

### Atomicity and authorization

- Entitlement row first, then request/operation rows, in one transaction with the ledger entry.
- Every balance writer — verified signup, manual grant, settlement, closure — goes through the restricted posting path. No application role has direct balance-edit access; end users cannot execute reserve, complete or release functions.
- RLS is enabled; direct table access is revoked from anonymous and authenticated clients; security-definer functions use pinned search paths with explicit grants.
- User reads are scoped to `auth.uid()`. Administrator functions check the protected role and MFA assurance on every request.

## Authentication

- Signup and sign-in are passwordless e-mail with PKCE. The extension creates state and verifier, stores them in `SecretStorage`, and asks the account service to send the mail. The e-mail link lands on the account website's `/auth/complete` page, which completes the provider exchange and then returns a one-time state and short-lived opaque code to the originating VS Code window (`vscode://editorlm.editorlm/auth-callback?windowId=<n>`). Access and refresh tokens never appear in URLs.
- Application handoff codes expire after 60 seconds; pending desktop sign-in state after 15 minutes; Supabase's own PKCE code has its separate five-minute lifetime.
- The browser account session is independent of the desktop session: the account website obtains its own session through the operator-registered confidential OAuth client (`client_secret_basic`, scope `email profile`, redirect `/auth/browser-complete`). A new browser is bound by a matching six-digit number approved in EditorLM; an existing same-user browser session is reused.
- Cookies are opaque, HttpOnly, Secure, SameSite=Lax and host-only; forms require same-origin submission and CSRF tokens; the response policy is `strict-origin`, `no-store`, `no-referrer`, frame denial and CSP. Sign-in responses do not enumerate accounts; resend is server-limited to one per minute.
- Token refresh is serialized across VS Code windows through a machine-local lock; a losing window re-reads the rotated session. Credentials are removed only on explicit Auth rejection codes, never on transient failures.
- Suspension blocks new remote work, including recovery, through server account-status checks. Auth session revocation and Auth-user deletion use the supported Auth Admin API or the provider dashboard, never direct writes to provider-owned tables.

## Transactional e-mail

- Sender: **EditorLM** from the verified domain `notify.editorlm.com` through Resend (sign-in over Supabase SMTP; alerts over the Resend HTTPS API from `alerts@notify.editorlm.com`). Credentials live only in Supabase settings and Edge secrets.
- Resend Free allows 100 messages per day and 3,000 per month, shared by sign-in and alerts. Embedding alerts are capped at 20 per UTC day to protect sign-in capacity; this cap limits e-mail only.
- Authentication mail carries no tracking pixels, marketing or document information. Logs keep template, status, timestamps and sanitized error codes only.

## Administrator policy

- One administrator: the owner's verified account, assigned by the audited operator action `bootstrap_editorlm_admin`. No shared login and no automatic role from an e-mail address or domain.
- MFA (TOTP, Auth `aal2`) is required on every administrator request, including reads. A magic link or browser handoff alone grants no administrative access.
- Every administrative change carries a reason and, for credit changes, a stable action ID; the change and its audit entry commit together, and audit failure blocks the change. Deletion-related actions require the typed target identifier.
- The administrator surface is limited to account status, credit, usage aggregates and account actions. No project content, secrets, arbitrary SQL or proxy actions.
- Per-action MFA step-up, amount ceilings, role management and last-administrator protection are deferred while one administrator exists ([Operations at Scale](../Future_Plans/Accounts_Operations_At_Scale.md)).

## Beta operating limits

- Alerts, not quotas: uncharged recovery above 2% of charged tokens per UTC day (per account and in aggregate), positive recovery on a zero-charge day, any above-reservation settlement and any malformed provider result raise incidents. Alerts never pause usage or remove credit.
- The operator may pause new provider dispatch during an incident; already-dispatched work still settles. Resume is a separate audited action.
- Optional numeric daily and rolling-weekly spend caps are implemented and disabled. Enabling one requires an explicit owner decision.

## Retention and closure

The one-year periods are approved product policy. Each starts at the event in its row; timestamps are original, never last-read.

| Record | Retention |
| --- | --- |
| Administrator/security audit | One UTC calendar year from the action; identity fields removed on account deletion, pseudonymous actor/target reference kept; protected by a legal hold on actor or target. |
| Resolved incidents | One UTC calendar year from resolution; unresolved incidents are never swept. |
| Expired e-mail/handoff/browser-flow and MFA-setup records | Removed after their explicit expiry. Remembered browser sessions have no inactivity expiry. |
| Active-account ledger, requests and operation receipts | Kept while the account exists; excluded from annual cleanup. |
| Closed free-account ledger and settled requests | Purged together no earlier than one year after closure. |
| Service configuration and provider-resume receipts | Service lifetime. |
| Paid-account records | Seven years with legal hold — future paid release only. |
| Legal hold | Set and released explicitly with reason, setter, date and mandatory review date; suspends purge for the named account. |

Closing an account: the holder reviews the remaining balance and separately confirms irreversible cancellation; new dispatch stops; all outstanding work, including uncharged recovery, is reconciled and `reserved_tokens` must be zero (`account_closure_pending_requests` otherwise); one negative `adjustment` with key `account-closure:<account-id>` cancels the final balance (no zero entry); e-mail, display name and credentials are removed; the administrator then deletes the Auth identity through the provider and records cleanup with the typed account ID, which SQL accepts only when the identity is actually absent. Late callbacks cannot recreate a deleted account or grant again. The same e-mail may register as a new identity; cancelled credit is never restored.

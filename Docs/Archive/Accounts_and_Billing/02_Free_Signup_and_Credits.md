> **Archived 2026-09-19.** Historical record only; superseded by the Project Book (`Docs/Project_Book/`, Hebrew edition in `Docs/Project_Book_Hebrew/`). Do not implement, plan or cite current behaviour from this document.
> **הועבר לארכיב ב־19.09.2026.** מסמך היסטורי בלבד; ספר הפרויקט (`Docs/Project_Book/`, ובעברית `Docs/Project_Book_Hebrew/`) מחליף אותו. אין לממש, לתכנן או לצטט ממנו התנהגות נוכחית.

# Free Signup and Credit Management

This document describes the implemented account, credit and administration behaviour of the free Windows beta. Policy is in [Accounts, Signup and Billing Policy](00_Accounts_Signup_and_Billing_Plan.md); operator procedures are in [Beta Operating Controls](06_Beta_Operations.md); test coverage and deployed revisions are in the [Verification Record](04_Execution_Evidence.md). Remaining acceptance checks and deferred features are in [Future Plans](Future_Plans.md).

## Where the code lives

| Area | Location |
| --- | --- |
| Database baseline (eight modules) | `gateway/supabase/baseline/001_accounts.sql` … `008_direct_alerts.sql` — accounts and provisioning, worker-only request accounting, administrator actions, managed-capability authorization, the account website's encrypted store, manual retention, operations, direct alerts. |
| Embedding gateway | `gateway/supabase/functions/embedding-gateway/` (Deno); the tokenizer is built from `src/gateway/embeddingInput.ts` by `scripts/build-embedding-edge.cjs` and packaged as JS modules (`@dqbd/tiktoken` lite WASM, `cl100k_base`). `npm run check:embedding-edge` verifies the generated artifacts. |
| Account website | `gateway/account-service/` (FastAPI, Python 3.12; `serve.py` for hosting, `main.py` for local development). |
| Desktop client | `src/gateway/accountService.ts` (sign-in, refresh, browser handoff, account snapshots), `src/gateway/browserLinkState.ts`, `src/gateway/embeddingGatewayClient.ts`, `src/gateway/embeddingContract.ts`, `src/gateway/transportPolicy.ts`; the sidebar and account page under `src/ui/`. |
| Operator tooling | `scripts/prepare-accounts-baseline.cjs`, `scripts/accounts-enable-beta-signup.sql`, `scripts/account-service-setup.cjs` / `Account-Service-Setup.cmd`, `scripts/embedding-key-setup.cjs` / `Embedding-Key-Setup.cmd`, `scripts/reset-owner-test-account.cjs`, the read-only inventory and verification SQL files under `scripts/`. All are excluded from the VSIX. |

## Signup and provisioning

1. The user enters an e-mail address in the labelled form on the welcome page or in the signed-out sidebar. Enter submits; progress, validation and retry messages stay inline; duplicate submissions are blocked in the webview and in the host. The address is memory-only and is cleared on sign-out or successful connection. Registration surfaces are English regardless of a previously chosen interface language.
2. The client first waits up to 90 seconds for the account service's public `/healthz` (the Free host sleeps after 15 idle minutes) and only then creates the PKCE state/verifier and asks the service to send the mail. The request carries the originating window's `env.asExternalUri` callback (`vscode://editorlm.editorlm/auth-callback?windowId=<n>`); the service accepts only that exact shape.
3. Supabase Auth sends the sign-in mail through Resend. The link opens `https://app.editorlm.com/auth/complete`, which exchanges the code with Auth, verifies the user, and shows **Open EditorLM**; a click returns the one-time state and a 60-second opaque code to the originating VS Code window, where the extension exchanges it with the original verifier and stores the desktop session in `SecretStorage`. Wrong-window, expired and replayed codes fail without touching an existing session.
4. On Auth-user creation the database creates a pending account with a zero entitlement and a skill-entitlement row. When the e-mail is verified (insert-time or later confirmation), the account becomes active and the 2,000,000-token `signup_free_grant` is posted exactly once; a valid invitation supplies its larger amount instead. Blocked-domain accounts become active with zero credit and a visible request-credits action. Missing configuration is an error, never a zero balance.
5. Activation also provisions eligibility for every active catalog capability; explicitly disabled rows are preserved across replay.

The **Sign out or change account** action (sidebar, welcome and setup) clears local credentials, pending proofs, entered e-mail and the setup draft; it preserves local projects and does not delete the hosted account or an independently authenticated browser session. A saved session that no longer matches an account directs the user to sign out and sign in again with a fresh e-mail.

## Embedding accounting

- The client counts tokens with the shared `cl100k_base` contract and sends `requestId`, `model` and `chunks` (plus `recoveryOfRequestId` on a recovery). The Edge Function recomputes the count, requires an active verified account, consumes the 30-per-minute rate limit, and reserves the exact count under an attempt UUID.
- Settlement moves the provider-reported usage into `used_tokens` and releases the whole hold. Missing usage, malformed vectors or above-reservation usage produce no customer debit, keep provider-cost evidence and raise incidents. Definite HTTP rejection releases once; HTTP 5xx and network ambiguity keep reconciliation state. Work in flight while the provider is paused or the account is suspended still settles.
- Recovery of a lost response is uncharged, bound to the original account and normalized input by a server HMAC (`EDITORLM_INPUT_HMAC_*` keyring, active key `input-v1`), and allowed once per original request.
- Every completed request stores model, pricing version, rate and decimal cost; unknown usage remains `null`. Token-aware local splitting preserves surrogate pairs and page/line provenance, and every successful batch is checkpointed before the next.
- Local index schema 5 is used for new projects; older pre-release indexes are rejected without changing source files.

## Balance and usage in the client

- The account snapshot parser requires all seven RPC fields with coherent non-negative integers and the approved model; malformed or coercible data never becomes a zero balance. States are distinct: invited, active, suspended, closing, closed, absent and unavailable.
- The sidebar keeps a credential-bound, memory-only display snapshot with an expandable balance. Identical reads do not re-render; routine count and balance updates patch text without replacing the document, so buttons, focus and disclosure state survive. An outage shows the last-updated time and a dated stale warning without polling. The display cache never authorizes work.
- The panel's Account action opens an EditorLM account tab with **My Account** (browser handoff), **Refresh balance** and **Sign out or change account**. The local Account page also shows the signed-in e-mail and the current project's local agent/embedding token usage ([Stage 24](../Implementation/24_Local_Project_Token_Usage.md)); that local usage has no prices and is independent of the hosted balance.
- Managed-read failures (skills, workflow, tool guide, schedule) show the localized outage message from [Stage 14](14_Production_Deployment_and_Operations.md); embedding outcomes keep their own wording and never promise "no charge" after an uncertain settlement.

## Account website

All pages are server-rendered on `app.editorlm.com`, in English and Hebrew (RTL), with dark-theme support, and reachable only through the desktop-issued handoff or a remembered browser session.

- **Browser handoff.** My Account starts a purpose-bound flow: the browser proves possession of its cookie and the desktop proves the original verifier; a new browser requires the matching six-digit number approved in EditorLM; a same-user browser session is reused, and a session whose refresh fails falls back to number matching instead of blocking. The account service obtains its own Auth session through the confidential OAuth client; desktop and browser refresh are independent. Error pages distinguish expiry/reuse, cancellation, authorization, outage and rate limiting with fixed non-secret codes and tell the user to start a new request from My Account.
- **`/account`.** Available, reserved and used tokens, dated paginated credit history, one pending credit request, browser sign-out. Reads go through a fixed publishable-key PostgREST adapter with an RPC allowlist; a missing or inconsistent response is an error, not zero.
- **`/account/usage`.** Per-request history through the read-only `get_editorlm_usage_history` RPC with a `(completed_at, request_id)` cursor: measured and unknown usage, uncharged recovery and anomalies, exact customer charges, and collapsed historical cost details (pricing version, rate, decimal cost) that are never presented as an extra charge. No input text, fingerprints or project metadata.
- **`/admin`.** Requires the protected administrator role on entry and Auth `aal2` (TOTP) for lookup and every mutation. Lookup by e-mail or account ID; token grant and removal; account pause/reactivate; skill pause; recording of confirmed Auth cleanup. Each mutation needs a reason and a stable action ID, commits atomically with its audit entry, and replay returns the original result. A successful grant resolves the current credit request. MFA enrollment uses a separate five-minute encrypted setup record; verification attempts are limited across browser sessions; the rendered QR is bounded and compressed inside the encrypted envelope.
- **`/account/close`.** The holder sees the remaining balance and separately approves irreversible cancellation; a changed balance requires a fresh review; a pending or uncertain closure keeps the approved action and never offers "Keep account" after closure began. Closure follows the policy sequence (reconcile, single `account-closure` adjustment, close, then operator Auth cleanup).
- **Security.** Startup fails closed unless the restricted database login has exactly the expected authority (its own encrypted state tables, no Auth or business-table access, no elevated attributes, session-user match). Cookies are opaque, HttpOnly, Secure, SameSite=Lax; CSRF and exact-origin checks apply to every form; the policy is `strict-origin`, `no-store`, `no-referrer`, frame denial and CSP; docs endpoints are disabled; errors never echo credentials or raw exceptions (`account_service_startup_failed`, `account_service_shutdown_failed`).

## Administrator operations and operator scripts

- The first administrator is assigned by the operator function `editorlm_private.bootstrap_editorlm_admin` on a verified active account; a second first-assignment is rejected (procedure in [Beta Operating Controls](06_Beta_Operations.md)).
- Service configuration, provider pause/resume and the optional caps are operator-only functions in the private schema; runtime roles and unverified UUIDs are rejected. Configuration and resume receipts survive audit cleanup for the service lifetime so an old retry cannot re-enable a cap or undo a newer pause.
- `scripts/reset-owner-test-account.cjs` is the owner-only test reset: preview by default, rehearsal rolls back, apply cancels exactly one unused signup grant through the ledger, closes the account, deletes only the reviewed Auth identity through the supported API and verifies cleanup in SQL. It refuses admins, paid, used or held accounts and any e-mail other than the pinned owner address. Closure and audit history are retained.

## Deployment safety

- The account service is deployed manually on Render from an exact commit; Auto-Deploy and Blueprint Auto Sync are off. Server changes that add request fields ship before the client that sends them (the server stays compatible with older clients).
- Windows packaging (`npm run package:release`) runs the full test gate, VSIX exclusion checks (no server code, `supabase/**`, `render*.yaml` or operator scripts), isolated module/tokenizer/WASM loading and Inno Setup compilation. The installer is unsigned.
- The managed-service publisher and the disabled-by-default deployment controller are described in [Managed Service Deployment](../Operations/Managed_Service_Deployment.md).

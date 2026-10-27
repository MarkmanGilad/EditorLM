# 7. Hosted Services, Authentication, and Data

The Office branch adds an opt-in Microsoft connection broker (not deployed). It stores an encrypted MSAL cache and opaque copy metadata in a new, separately provisioned Office-only store; account and skill services do not carry document bytes. On explicit copy consent the private Azure extension uploads directly to the user’s OneDrive through a scoped upload URL. Office saves that external copy; returning edits to work/ is manual. Existing account status gates apply, without a new billing dependency. The [canonical plan](../Future_Plans/Office_Web_Personal_Connection_Plan_HE.md) owns setup, privacy, provisioning and live acceptance gates.

The cloud workspace is an additional hosted data boundary: personal project files and index live on the Azure workspace disk, while account/Supabase and managed-skill services retain their separate roles. [Chapter 13](13_Cloud_Edition.md) owns cloud admission, one-use extension connection, control/provisioning, idle stop/wake and storage. The website supports eight-digit email-code sign-in alongside existing links, with CSRF/CAPTCHA, bounded attempts/resend and the same registration/desktop continuation. The common account/admin shell is implemented; Chapter 11 records deployment separately from local changes.

## Contents

- [Service map](#service-map)
- [Identity model](#identity-model)
- [Account website and registration service](#account-website-and-registration-service)
- [Accounts policy](#accounts-policy)
- [Supabase Auth and PostgreSQL](#supabase-auth-and-postgresql)
- [Embedding gateway](#embedding-gateway)
- [Managed skill, capability, and schedule service](#managed-skill-capability-and-schedule-service)
- [Capability packages, signing key, and publication](#capability-packages-signing-key-and-publication)
- [Operator runbook](#operator-runbook)
- [Data retention, legal holds, purge, and closure](#data-retention-legal-holds-purge-and-closure)
- [Privacy boundaries](#privacy-boundaries)
- [Deployment model and rules](#deployment-model-and-rules)
- [Service-file map](#service-file-map)
- [Database-file map](#database-file-map)
- [Maintenance guidance](#maintenance-guidance)

## Service map

EditorLM uses four hosted components, not a single general backend. The desktop client pins every origin in `src/gateway/transportPolicy.ts` (`trustedServiceUrl`): production credentials may only leave for `https://kggaqypblwbpttlovtns.supabase.co` (account API), `https://app.editorlm.com` (account website) and `https://skills.editorlm.com` (managed service). Any other origin, non-HTTPS scheme, credential, query, fragment or path throws `editorlm_service_origin_invalid`. The three `package.json` settings `editorlm.supabaseUrl`, `editorlm.supabasePublishableKey` and `editorlm.skillServiceUrl` have `"scope": "machine"` and default to the production values; there is deliberately no staging endpoint, and alternate origins exist only through an injected test transport.

| Component | Host and identifiers | Purpose | Explicitly not stored |
| --- | --- | --- | --- |
| Account website / registration service | Render Free native-Python web service `editorlm-account-service`, Blueprint `editorlm-accounts` (`render-accounts.yaml`, branch `main`), root `gateway/account-service`, build `python -m pip install -r requirements.txt`, start `python serve.py`, health `/healthz`, `.python-version` 3.12; origin `https://app.editorlm.com` | E-mail sign-in completion, browser handoff, My Account, usage and credit views, credit requests, admin/MFA, closure | Project files, source paths/text, vectors, agent credentials, admin/service-role keys |
| Managed service | Render Docker web service `editorlm-managed-service`, service id `srv-dach3sifngtc73dfthc0`, plan `0.5c-512mb`, region Frankfurt, root `gateway/skill-service` (`render.yaml`); origin `https://skills.editorlm.com`; environment holds only `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` | Managed workflow, tool guide and skills; capability catalog, authorization, resolution and asset download; impairment-schedule lookup | User documents, project state, vectors, patient narrative, query logs |
| Auth and database | Supabase project `kggaqypblwbpttlovtns`, PostgreSQL 17, consolidated eight-module baseline `gateway/supabase/baseline/001…008` | User identity, account state, allowance ledger, request accounting, entitlements, capability releases, admin, retention and operations | Corpus, chunks, summaries, plans, agent chats |
| Embedding gateway | Supabase Edge Function `embedding-gateway` (`gateway/supabase/functions/embedding-gateway/`), `verify_jwt=true`; deployed function-only with Supabase CLI 2.116.0 (kept under the ignored `.test-runtime/supabase-cli-2.116.0/`) using `--use-api`, the explicit project ref and work directory `gateway` | Validate and count chunks, reserve usage, call OpenAI embeddings, settle usage, return vectors, raise direct alerts | Persisted source text, filenames, paths, returned vectors |

Supporting providers:

| Provider | Configuration |
| --- | --- |
| Transactional e-mail | Resend Free with verified domain `notify.editorlm.com` (DKIM TXT, `send.notify` SPF TXT and bounce MX in Cloudflare; region `ap-northeast-1`). Sign-in mail is sent by Supabase Auth as **EditorLM** `<signin@notify.editorlm.com>` over Supabase custom SMTP (`smtp.resend.com`, port 465, user `resend`, 60-second per-user interval). Incident alerts are sent by the Edge Function from `alerts@notify.editorlm.com` over the Resend HTTPS API. Resend Free allows 100 messages per day and 3,000 per month, shared between sign-in and alerts. |
| DNS | Cloudflare CNAME `app` → `editorlm-account-service.onrender.com` (DNS only, Auto TTL); `skills.editorlm.com` CNAME to the managed service; root MX and DMARC unchanged. |
| Client distribution | `release/EditorLM-Setup-<version>.exe` (Windows x64, unsigned) plus `release/editorlm-<version>.vsix`; the owner sends the installer link; no store listing, public download page or invitation code ([Chapter 8](08_Testing_Build_Installation_and_Operations.md)). |

Render Free behaviour matters for the account service: the host sleeps after 15 idle minutes and takes about one minute to wake; Free services share 750 running hours per workspace per month; background checks never wake the host and there is no keep-alive. The managed service runs on a paid instance and does not sleep.

## Identity model

### Agent identity

Codex/ChatGPT and Claude authentication belong to their respective extensions. EditorLM never sees those credentials, and users pay those providers directly.

### EditorLM identity

The browser-host connection adds `/api/workspace/start` and `/api/workspace/poll` alongside the native desktop routes. It reuses the existing short-lived encrypted `desktop_signin` records, browser cookie binding, CSRF confirmation, account/trial policy and independent OAuth session issuance. It accepts no redirect URL: after approval the browser sees a fixed `/auth/workspace/complete` page, while only the initiating workspace's PKCE verifier can collect credentials. Desktop and workspace redemption are disjoint; approval is redeemed once, including uncertain provider failures. A short flow identifier appears in the editor notice and website confirmation. Requests remain pinned to the account origin. No schema migration or provider-credential sharing is introduced. These endpoints require deployment before the browser-host client can authenticate; existing production desktop routing is retained.

EditorLM uses Supabase Auth with passwordless e-mail and PKCE. The desktop starts a flow with a one-time state and challenge (`src/gateway/signInState.ts`: 256-bit state, 48-byte verifier, 15-minute expiry stored in `SecretStorage`), asks the account service to send the e-mail, and receives an authorization code back through the account website. The desktop redeems the code with the verifier and stores refresh/access tokens in VS Code `SecretStorage`. Signup is initiated inside the extension only: there is no web signup form, and opening the account website sends no mail.

Browser My Account/admin access is a separate purpose-bound handoff (`src/gateway/browserLinkState.ts`, `gateway/account-service/browser_handoff.py`). The browser proves its cookie and the desktop proves the original verifier; a new browser requires the six-digit number approved in EditorLM; a remembered same-user browser session is reused; a session whose refresh fails falls back to number matching. The website obtains its own Auth session through a confidential OAuth client (`client_secret_basic`, scope `email profile`, redirect `/auth/browser-complete`), so desktop and browser refresh are independent and the desktop refresh token never reaches the browser. Error pages use fixed non-secret codes.

### Cloud account binding and editor host identification

Locally corrected on 2026-10-07; not deployed. The code-server Node extension host can report `UIKind.Desktop` even while the user is in a browser. Managed cloud sign-in, explicit sign-in, session-owner validation and sign-out therefore use the existing protected `/etc/editorlm/account-bridge.json` binding instead of assuming `UIKind.Web`. The binding reader remains Linux-only and validates operator ownership, mode and size; its key is never logged. Ordinary installations without a binding retain their existing sign-in route. An explicit sign-out still prevents automatic reconnection.

The regression run also exposed a disappearing recovery-lock file between existence checking and `stat`. Both account mutation and refresh now treat this exact missing-lock case as bounded contention, reacquire ownership and re-read the session before doing work. This does not retry a provider request without the lock. TypeScript compilation and 32 focused cloud/native account tests passed, including Desktop-reported cloud sign-in, owner mismatch, sign-out/re-entry and exactly-once refresh under contention. A broader `accountDisplay` UI assertion still fails against the unchanged welcome guide's disabled settings action; it is outside this connection fix.

A browser user's Mac/Windows device is distinct from the Linux workspace host. Inspecting the hosted workspace does not establish what exists in a native VS Code project on the user's computer. Absence of EditorLM project metadata demonstrates missing setup at that inspected path, not absence of a project in the product's folder picker. The account-binding correction alone does not verify completion of a particular user's project setup.

### Last authenticated request

Implemented locally on 2026-10-07; production schema/service deployment is still pending. `editorlm_accounts.last_request_at` records server time for the authenticated caller through the existing account, skill and capability authorization RPCs, including the account check before embedding. The private recorder accepts no account ID or client timestamp, excludes worker/anonymous identities and deleted accounts, and preserves the latest timestamp under concurrent requests. No payload, endpoint log or token charge is recorded. Because recording is transactional, a rolled-back request does not advance the timestamp. RPCs that record activity, including outer billing/overview calls, are `VOLATILE` so PostgREST uses writable POST transactions.

The admin dashboard's Last used value and used/active/never-used/inactive filters use this timestamp, falling back to known completed-embedding timestamps only when no request has been recorded; historical skill activity is not invented or backfilled. Viewing another account does not record activity for that account. Last used displays date and time in UTC in both interface languages. Token and provider-cost totals still cover embedding only, not agent subscriptions, cloud VM/storage costs or a per-user share of common services. An embedding total of zero is not a total-cost claim.

Verification: `node scripts/test-request-activity.cjs` runs the dashboard/activity fixtures against a disposable localhost PostgreSQL database, independently of capability-release inventory; Python `test_user_admin_web` and `test_admin_web` cover the account website. The complete billing suite is currently blocked by unrelated unpublished capability-release inventory (`baseline_release_inventory_changed`). No production request timestamp or historical usage has been changed by this local work.

### Client account state and display

The desktop reads the account through the RPC `get_current_editorlm_account` (the account website uses `get_editorlm_account_overview`) and parses the snapshot in `src/gateway/accountSnapshot.ts`: exactly one row with `status` (`invited`, `active`, `suspended`, `closing`, `deleted`), non-negative safe integers `allowance_tokens`, `used_tokens`, `reserved_tokens` and `input_microusd_per_million_tokens`, `model` equal to `text-embedding-3-large` and a bounded `pricing_version`; `reserved > allowance` or `used > allowance - reserved` is an error, never a zero. Display states add `unconfigured`, `signed-out`, `missing` and `unavailable`. The sidebar keeps a credential-bound memory-only display snapshot (five-minute expiry); identical reads do not re-render; an outage shows the last-updated time and a stale warning without polling; the cache never authorizes work. The panel's Account action opens an account tab with **My Account** (browser handoff), **Refresh balance**, **Sign out or change account**, the signed-in e-mail and the current project's local agent/embedding token usage ([Chapter 5](05_VS_Code_Extension.md)).

**Sign out or change account** (sidebar, welcome page, setup) clears local credentials, pending proofs, the entered e-mail and the setup draft; it preserves local projects and does not delete the hosted account or an independent browser session.

## Account website and registration service

The account service (`gateway/account-service/`) is a Python 3.12 FastAPI application with server-rendered English/Hebrew (RTL) dark-theme pages, reachable only through a desktop-issued handoff or a remembered browser session. It has no public password or signup form.

### Signup and provisioning flow

1. The user enters an e-mail in the labelled form on the welcome page or the signed-out sidebar; Enter submits; inline progress and validation are shown; duplicate submissions are blocked in the webview and the host; the address is memory-only and cleared on sign-out or success; registration surfaces are English regardless of interface language.
2. The client waits up to 90 seconds for the account service's `/healthz` (`src/gateway/accountService.ts`, because the Free host may be asleep), creates the PKCE state/verifier, and calls `POST /api/sign-in/start` with the e-mail and the `env.asExternalUri` callback `vscode://editorlm.editorlm/auth-callback?windowId=<n>`. `email_signin.py` accepts only that exact shape (`windowId` one to ten digits) and applies two rate windows: one mail per address per 60 seconds and 100 mails per 60 seconds globally (`429` with `Retry-After: 60`).
3. Supabase Auth sends the mail through Resend. The link opens `https://app.editorlm.com/auth/complete`, which exchanges the code, verifies the user and shows **Open EditorLM** (`/auth/complete/view`); the click (`/auth/complete/open`) returns the one-time state and a 60-second opaque handoff code to the originating window through the callback URI. The extension redeems it (`POST /api/sign-in/redeem`) with the verifier and stores the session in `SecretStorage`. Wrong-window, expired and replayed codes fail without touching an existing session; a failed or uncertain exchange returns `sign_in_restart_required` (410).
4. On Auth-user creation the database creates a pending account with zero entitlement and a skill-entitlement row; e-mail verification activates it and posts the 2,000,000-token `signup_free_grant` exactly once.
5. Activation provisions eligibility for every active catalog capability; explicitly disabled rows are preserved across replay.

Timeouts: the sign-in flow record lives 15 minutes (`expires = now + 900`); the code phase is bounded to five minutes (`min(expires, now + 300)`, matching Supabase's own PKCE code lifetime); the desktop handoff code lives 60 seconds; the pending desktop sign-in state expires after 15 minutes; browser-handoff candidates and proofs live 60 seconds, with ten browser starts per user per minute.

Token refresh is serialized across VS Code windows through the machine-local lock `account-refresh.lock` (`acquireOwnedFileLock`); the losing window re-reads the rotated session and reuses it when the refresh token already changed. Lock contention has a 15-second wait budget and the refresh request itself 12 seconds; account-service calls use 15-second transports (60 seconds for a browser confirm); a `401` triggers exactly one refresh-and-retry; the general service timeout is 120 seconds (`transportOptions`); credentials are removed only on explicit Auth rejection codes, never on transport failure.

### Routes

| Group | Routes (`web_app.py`, `browser_routes.py`, `account_routes.py`, `admin_routes.py`, `closure_routes.py`) |
| --- | --- |
| `GET /healthz` | none | Rebuilds and validates the closed core/reference/workflow catalog and schedule; returns status and catalog/dataset versions; no Supabase call |
| Desktop sign-in | `POST /api/sign-in/start`, `POST /api/sign-in/redeem`; `GET /auth/complete`, `GET /auth/complete/view`, `POST /auth/complete/open` |
| Browser handoff | `POST /api/browser/start`, `/api/browser/inspect`, `/api/browser/confirm`; `GET /auth/browser`, `/auth/browser/view`, `/auth/browser/status`; `POST /auth/browser/finish` |
| My Account | `GET /account`; `GET /account/usage`; `POST /account/request-credit`; `POST /account/sign-out`; `GET`/`POST /account/close` |
| Administration | `GET /admin`, `GET /admin/mfa`; `POST /admin/mfa/enroll`, `/admin/mfa/verify`, `/admin/lookup`, `/admin/action` |

- `/account` shows available, reserved and used tokens, a paginated credit history (`get_editorlm_credit_history`, 25 rows per page), one pending credit request and browser sign-out. Reads go through `account_gateway.py`, a fixed publishable-key PostgREST adapter with an RPC allowlist; the overview must satisfy `available = allowance - used - reserved`, and an inconsistent response is an error, not zero.
- `/account/usage` calls `get_editorlm_usage_history` with a `(completed_at, request_id)` cursor and shows measured/unknown usage, uncharged recovery, anomalies, exact charges and collapsed historical cost details; it never shows input text, fingerprints or project metadata.
- `/account/request-credit` calls `request_editorlm_credit` with a client action ID; one pending request per account.
- `/admin` requires the protected role on entry and Auth `aal2` (TOTP) for lookup and every mutation. Lookup is by e-mail or account ID. Actions in `/admin/action` are `add_credit` and `remove_credit` (`admin_adjust_editorlm_credit`), `suspend` (Pause account), `reactivate`, `disable_skills` and `enable_skills` (`admin_set_editorlm_account_access`), and `record_auth_cleanup` (`admin_record_editorlm_auth_cleanup`, only offered for a `deleted` account with cleanup outstanding). Every mutation carries a reason and a stable action ID, commits atomically with its audit row, and a replay returns the original result; a successful grant resolves the current credit request. MFA enrollment uses a five-minute encrypted setup record; verification attempts are limited across sessions (`mfa_try_later`: "Wait five minutes before trying another code."); the QR image is bounded and compressed inside the encrypted envelope (`totp_qr.py`).
- `/account/close` shows a balance review, then a separate irreversible confirmation; a changed balance forces a fresh review; there is no "Keep account" after closure has begun (`request_editorlm_account_closure`).

### Security posture

- Startup fails closed unless the restricted login has exactly the expected authority (`flow_store.py` `verify_authority`): `current_user = session_user`, membership of `editorlm_account_web` only, no `CREATE` on the database or on `public`/`auth`/`editorlm_private`/`editorlm_web`, no superuser/createrole/createdb/bypassrls/replication attributes, no `USAGE` on `editorlm_private`, no privilege on any non-extension table in `auth` or `public`, no `EXECUTE` on any non-extension `public` function, and full DML on `editorlm_web.records` and `editorlm_web.rate_limits`. Failure raises `account_service_startup_failed`; a failed client close after normal exit raises `account_service_shutdown_failed`; neither echoes credentials.
- Cookies are opaque, `HttpOnly`, `Secure`, `SameSite=Lax`, host-only. Every form requires CSRF plus exact-origin validation; upstream calls never follow redirects; request bodies are bounded.
- Response headers (`web_app.py`): `Cache-Control: no-store`, `Pragma: no-cache`, `Referrer-Policy: strict-origin`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, and CSP `default-src 'none'; style-src 'self'; script-src 'self'; connect-src 'self'; img-src data:; form-action 'self' vscode:; base-uri 'none'; frame-ancestors 'none'`. API docs are disabled. Validation errors return `sign_in_request_invalid` without echoing submitted values.
- `serve.py` reads Render `PORT` (default `10000`, validated), runs Uvicorn with `access_log: False`, `proxy_headers: False` and no server header; URLs and secure cookies use the configured canonical origin, never a forwarded header.
- Website and desktop-start source rate limits share `website_routes.py:source_address`. `EDITORLM_ACCOUNT_CLIENT_IP_MODE` defaults to `proxy-chain`, which trusts forwarded addresses only through explicitly configured `EDITORLM_ACCOUNT_TRUSTED_PROXIES`. The deployed public Render service opts into `render-edge`: it uses a single valid public `CF-Connecting-IP`, ignores caller XFF, and normalizes IPv4-mapped IPv6. Missing, duplicate or invalid source headers fail closed. This mode requires Render web-service markers and an empty trusted-proxy list. Its trust boundary includes operator-controlled private workloads in the same workspace/region; the markers do not authenticate individual requests. It must not be used for a directly exposed non-Render origin or with untrusted private workloads. This local source limit does not change Supabase Auth source-IP accounting.
- Database connections require TLS (`sslmode` `require` or `verify-full`; otherwise `database_tls_required`), `connect_timeout=5`, `statement_timeout=15000`, `lock_timeout=5000`.
- The host holds no admin, service-role, `postgres` or Auth-admin credential and sends no SMTP.

### Environment variables (`main.py`)

| Variable | Role |
| --- | --- |
| `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` | Auth (`/auth/v1`) and PostgREST (`/rest/v1`) endpoints used with the user's bearer token |
| `EDITORLM_ACCOUNT_DATABASE_URL` | Restricted login `editorlm_account_web_login.<project-ref>` through the Session pooler `aws-1-eu-west-3.pooler.supabase.com:5432` with `sslmode=require`; the transaction pooler (6543) is rejected by the setup helper because prepared statements need session mode |
| `EDITORLM_ACCOUNT_ACTIVE_KEY`, `EDITORLM_ACCOUNT_ENCRYPTION_KEYS` | Active key id and base64 keyring for encrypted short-lived web records (`secret_records.py`) |
| `EDITORLM_ACCOUNT_RATE_KEY` | Base64 key for hashed rate-limit identifiers |
| `EDITORLM_ACCOUNT_OAUTH_CLIENT_ID`, `EDITORLM_ACCOUNT_OAUTH_CLIENT_SECRET` | The confidential OAuth client **EditorLM Account** |

Any configuration fault raises `account_service_configuration_invalid` without detail.

## Accounts policy

- The beta is free for the owner's chosen users. Users pay Codex/Claude directly; EditorLM collects no payment and shows no payment or subscription controls. Checkout is disabled and `checkout_enabled:true` is rejected until a paid lifecycle exists.
- **Signup grant: 2,000,000 embedding tokens per eligible verified signup**, taken from the server configuration `signup_grant_tokens`, never from a client value, and posted once per account by the verified-e-mail trigger. A valid invitation supplies a larger eligible amount instead of a second grant. Blocked-domain accounts become active with zero credit and a visible request-credits action. Missing configuration is an error, never a zero balance.
- Rollover: unused credit carries forward without expiry; there is no expiry kind, date, job or period reset.
- **No daily or weekly cap.** The optional server-side caps `provider_daily_limit_microusd` and `absorbed_weekly_limit_microusd` exist and are disabled (`NULL`). Anomaly alerts detect faults and never limit a valid balance.
- Exhausted users request more credit from My Account; the owner grants manually in `/admin` with a reason and a stable action ID. Exact integer tokens are displayed everywhere; there is no priced credit unit.
- Sessions have no product-imposed time limit. Active accounts (including free ones) receive the complete managed skills and are eligible for every active catalog capability; exhausted credit does not disable skills.
- Skill exposure under free self-signup is accepted: any verified e-mail can retrieve complete skill bodies; the compensating control is the 60-per-minute managed-skill rate limit.
- Repeat-grant prevention across accounts is not built; the ledger allows one signup grant per account (partial unique constraint), and re-registration after deletion is visible in the account list.
- Only the holder can close an account; suspension, cancellation and inactivity never cancel credit.
- Missing provider usage is never charged: the hold is released once, usage is recorded `unknown` with explicit estimated cost exposure, and an alert is raised.
- The initial administrator is the owner's verified account, assigned by the audited operator action `bootstrap_editorlm_admin`; no shared login or automatic role from an email address/domain. On 2026-10-27 the owner explicitly approved an additional administrator, `gilad@markman.co.il`, in NEW only while preserving the Gmail administrator. The narrowly pinned operator helper `scripts/add-new-credit-administrator.py` requires a new, verified, unused invited identity, the expected existing administrator, the reviewed credit baseline and the NEW sandbox binding. Activation, role addition and a durable audit receipt are atomic; replay cannot reactivate a suspended account or disabled role. It grants no credits or plan and changes no registration or MFA settings. This is a new account operation, not a migration or a general role-management interface. MFA (TOTP, `aal2`) remains required on every privileged administrator request including reads; a magic link or handoff alone grants nothing. Every change carries a reason and, for credit, a stable action ID; audit failure blocks the change; deletion-related actions require the typed target identifier. The admin surface is limited to status, credit, usage aggregates and account actions — no project content, secrets, SQL or proxy actions. General role management and last-administrator protection remain future work ([Chapter 9](09_Future_Planning_and_Known_Gaps.md)).

### Credit accounting invariants

```text
posted_balance   = SUM(credit_ledger.delta_tokens) = allowance_tokens - used_tokens
available_tokens = posted_balance - reserved_tokens
reserved_tokens  = SUM(holds on reserved, charged-to-account requests)
```

- `allowance_tokens` is cumulative grants plus signed adjustments; `used_tokens` is cumulative settled customer charges; `used + reserved <= allowance`; all values are non-negative.
- Release removes a hold without a debit; settlement debits actual usage once and releases the whole hold; an uncharged recovery creates no debit or hold and records provider usage separately.
- Credit removal that would consume holds or make available credit negative is rejected (`insufficient_available_credit`); debt is not permitted.
- Above-reservation usage is not clamped: no customer debit, full provider-paid usage recorded, terminal `usage_exceeds_reservation` anomaly, hold released once, alert raised.
- Reservation is an exact `cl100k_base` count made independently by client and server over one normalization rule; the client preflight is advisory; the transactional server reservation is final.
- Ledger `kind` values: `signup_free_grant`, `admin_manual_grant`, `monthly_subscription_grant`, `paid_topup`, `embedding_usage`, `adjustment` (only `signup_free_grant`, `admin_manual_grant`, `embedding_usage` and `adjustment` are posted in the beta). `delta_tokens` is non-zero. `operation_key` is globally unique (`signup:<account>`, `usage:<account>:<request>`, `admin:<action-id>`, `account-closure:<account>`): a retry with matching account, kind and amount succeeds, a conflicting reuse fails and alerts. Other fields: `reason`, `actor_id`, `related_entry_id`, `created_at`; corrections append, never overwrite.
- Atomicity: the entitlement row is written first, then request/operation rows, in one transaction with the ledger entry. Every balance writer (verified signup, manual grant, settlement, closure) uses the restricted posting path; end users cannot execute reserve/complete/release; RLS is on, direct table access is revoked, functions are security-definer with a pinned `search_path`; user reads are scoped to `auth.uid()`; admin functions check role and MFA assurance on every request.

## Supabase Auth and PostgreSQL

The database is the consolidated eight-module baseline under `gateway/supabase/baseline/`, installed once as production state. Installation checks require zero accounts, administrators and ledger entries; a 2,000,000-token grant setting; signup, grants and checkout disabled at install; caps `NULL`; no administrator. The private receipt `editorlm_private.baseline_installation` records the source fingerprint and installation time. Historical files under `gateway/supabase/migrations/` are development history and test inputs for the replacement rehearsal only; the old unconditional one-million allowance must never run against the installed database.

### Main public/account state

- `editorlm_accounts`: account status (`invited`, `active`, `suspended`, `closing`, `deleted`), `ever_paid`/billing columns (unused in the beta), Auth-cleanup tracking, linked to the Auth UID.
- `embedding_entitlements`: cached `allowance_tokens`, `used_tokens`, `reserved_tokens`, model, pricing version and rate.
- `credit_ledger`: append-only grants, debits, adjustments and closure entries (fields above).
- `embedding_service_config` (singleton): `signup_enabled`, `grants_enabled`, `checkout_enabled`, `provider_paused`, `pause_reason`, `signup_grant_tokens`, `provider_daily_limit_microusd`, `absorbed_weekly_limit_microusd`, `recovery_alert_basis_points`.
- `editorlm_invites` and blocked-grant domains: signup and grant eligibility.
- `skill_entitlements`, `capability_catalog`, `capability_releases`, `account_capability_entitlements`: managed-content and immutable release authorization.
- `editorlm_admins`, `editorlm_admin_audit`, operation receipts: administrator authority and idempotent operations.

### Embedding request state

- `embedding_requests`: reservation, dispatch, settlement, recovery, usage basis, fingerprints, cost snapshot (model, pricing version, rate, decimal cost) and anomaly state.
- `editorlm_rate_limits`: bounded request rate independent of allowance (30 embedding attempts per minute per account; 60 managed-skill requests per minute per account).
- `editorlm_incidents` and the alert mail counter: anomaly records and bounded direct alert delivery.

### Account lifecycle and operations

- Credit requests, account closures, legal holds.
- Retention preview, eligible purge, expired operational-record cleanup and Auth-cleanup tracking (`006_manual_retention.sql`).
- Spend exposure/limits, recovery thresholds, first-admin bootstrap, operational configuration and provider resume (`007_operations.sql`).
- Alert claim/completion and the daily mail counter for the Edge Function (`008_direct_alerts.sql`).

Row-level security is enabled and table access is revoked by default. User-facing operations are functions that derive the account from `auth.uid()`. Worker-only accounting functions require the private worker/service authority. Ledger and cached totals are checked together; direct balance changes are prohibited. Runtime roles cannot execute `editorlm_private` functions; operator procedures need an authorized database-operator connection.

### Restricted web login

`editorlm_account_web_login` inherits `editorlm_account_web` and owns only the encrypted `editorlm_web.records` and `editorlm_web.rate_limits` tables (`005_account_web.sql`). It is created once by the operator SQL generated by `scripts/account-service-setup.cjs` (menu 1; the fixed template is `scripts/account-service-login.sql`, which carries a SCRAM-SHA-256 verifier, not the password). The service verifies its exact authority at startup. Never recreate the role or reset its password to repair a deployment.

### Consolidated baseline assembly

```powershell
npm.cmd run prepare:accounts-baseline -- .test-runtime/accounts-deployment-<date>
node scripts/prepare-accounts-baseline.cjs --check .test-runtime/accounts-deployment-<date>
```

The first command writes `accounts-baseline.sql` and `accounts-baseline.manifest.json` into a **new** directory (usage: `prepare-accounts-baseline.cjs [--check] DIRECTORY`): the eight modules, the signed capability releases and fresh-install guards in one transaction. The second recomputes signatures, asset hashes, source fingerprints and SQL bytes. Neither connects to a database. The assembler refuses omitted or new modules, unreviewed package versions and identity mismatches, and never re-signs. The assembled transaction serializes concurrent installs, refuses any existing Auth user or EditorLM schema, and rolls back on error; a second run refuses the installed schema. `scripts/prepare-accounts-beta-reset.cjs` (`npm run prepare:accounts-reset`, usage `[--check] NEW_DIRECTORY`) is the historical replacement wrapper, kept rehearsed by `npm run test:accounts-reset` and refused by the installed schema. Read-only inspection scripts for the Supabase SQL Editor: `scripts/accounts-deployment-inventory.sql` (counts and schema identifiers), `scripts/accounts-reset-state-check.sql`, `scripts/accounts-reset-verification.sql`, `scripts/accounts-legacy-data-check.sql`, `scripts/accounts-restore-fingerprint.sql` (restore comparison).

### Supabase Auth and OAuth configuration

| Setting | Value |
| --- | --- |
| Site URL | `https://app.editorlm.com` |
| Redirect URLs | exactly `https://app.editorlm.com/auth/complete`; no `vscode://` redirect and no wildcards |
| OAuth Server | enabled; authorization path `/oauth/consent`; dynamic client registration off |
| OAuth client | one confidential client **EditorLM Account**: Public Client off, redirect `https://app.editorlm.com/auth/browser-complete`, `client_secret_basic`, scope `email profile`; ID and secret only in Render `EDITORLM_ACCOUNT_OAUTH_CLIENT_ID`/`_SECRET`; never create a second client |
| Custom SMTP | `smtp.resend.com`, port 465, user `resend`, sender **EditorLM** `<signin@notify.editorlm.com>`, 60-second per-user interval |

Backups: the Supabase Free plan has no scheduled backups or point-in-time recovery; balances cannot be restored from a hosted backup, and the signing-key backup is not a database backup. If a restore is ever used: keep serving disabled, inspect closure and purge evidence, reapply deletions, reconcile balances, then reopen; deleted users or cancelled credit must never reappear. Restore mechanics are rehearsed by `npm run test:accounts-db` (`pg_dump` custom format, restore into a separately named database, fingerprint comparison with `scripts/accounts-restore-fingerprint.sql`).

## Embedding gateway

### Contract and limits

`embed(chunks, model = "text-embedding-3-large") -> vectors, usage` (`src/gateway/embeddingContract.ts`, `embeddingGatewayClient.ts`, `embeddingInput.ts`). A request carries the short-lived credential, normalized chunks, the fixed model, a retry-safe `requestId` and an optional `recoveryOfRequestId`; `inputTokens` is computed independently at each endpoint and never accepted from the caller. Paths, source IDs and arbitrary models are rejected. The response returns vectors plus `usage.totalTokens` (nullable), `usage.basis` (`measured` or `unknown` as accepted by the desktop parser; the database additionally exposes estimated cost for unknown usage) and `usage.chargedTokens`; unknown usage stays `null` through the bridge and the local index.

Limits: at most 16 chunks per request, 8,000 UTF-16 code units per chunk and 24,000 per request (`maximumEmbeddingChunks`, `maximumEmbeddingChunkCharacters`, `maximumEmbeddingRequestCharacters`); the provider's 8,192-token input limit is enforced (`maximumEmbeddingInputTokens`); 30 embedding attempts per minute per account, evaluated before the reservation-state check, so duplicates still consume a slot. The local index schema is 8 (`src/embedding/models.ts`); older pre-release indexes are rejected without touching source files. Every successful batch is checkpointed before the next. One linked lost-response recovery per request is EditorLM-funded, matched by an account-scoped HMAC of the normalized input, never by stored text. Provider cost metadata (model, pricing version, micro-USD per million tokens) is snapshotted per dispatch and never re-priced.

Desktop automatic maintenance treats the explicit gateway `rate_limit_exceeded` rejection as pending, with its code retained in the source note. It releases the source operation and schedules one retry after 65 seconds, pausing other automatic embedding requests in that project during the cooldown. Repeated rejections double the delay up to five minutes; successful source indexing resets it. Registry/account events cannot bypass the cooldown. The retry rechecks consent, workspace eligibility and the current source revision, reuses durable vectors and the existing request ID for unchanged rejected inputs, and is cancelled on disposal. A reopened project resumes eligible pending work through normal maintenance. Other failures are not retried by this timer; bounded error codes are retained without copying raw error messages or source text. This is a desktop change and does not raise the server's account-wide limit.

### Handler sequence (`handler.ts`)

1. Validates the bearer token through Supabase Auth and requires a confirmed e-mail.
2. Reads the current active EditorLM account through a user RPC.
3. Parses input and counts exact tokens with the bundled pinned tokenizer (`generated/tokenizer.js`, mirrored from the desktop).
4. Computes the account-scoped HMAC fingerprint of model and chunks (keyring `EDITORLM_INPUT_HMAC_KEYS`, active key `EDITORLM_INPUT_HMAC_ACTIVE_KEY` = `input-v1`) for idempotency and recovery without storing text.
5. Reserves exact input tokens and the rate-limit slot through worker-only RPCs.
6. Marks dispatch before calling `https://api.openai.com/v1/embeddings`.
7. Validates model, vector count and order, 3,072 finite dimensions and provider usage.
8. Settles the ledger with measured usage or explicit unknown/anomaly handling, storing model, pricing version, rate and decimal cost.
9. Returns vectors and bounded usage to the desktop.
10. Releases pre-provider failures once, marks uncertain post-dispatch failures for reconciliation, and sends bounded incident notification when required.

A definite HTTP rejection releases once; HTTP 5xx and network ambiguity keep reconciliation state; work in flight while the provider is paused or the account suspended still settles. The gateway never trusts client token counts and never invents a zero charge when provider usage is missing. A timeout after settlement is resolved by reading the same attempt; the function never blindly repeats a possibly billed provider call.

### Edge secrets (names only)

| Secret | Purpose |
| --- | --- |
| `OPENAI_API_KEY` | Server-side embedding provider key |
| `EDITORLM_INPUT_HMAC_ACTIVE_KEY` | Active fingerprint key id (`input-v1`) |
| `EDITORLM_INPUT_HMAC_KEYS` | JSON map id → independent 32-byte key as 64 hex characters; keep previous entries for retry/recovery; never reuse account-session keys |
| `EDITORLM_ALERT_RESEND_KEY` | Sending-only Resend key restricted to `notify.editorlm.com` |
| `EDITORLM_ALERT_FROM` | `alerts@notify.editorlm.com` |
| `EDITORLM_ALERT_RECIPIENT`, `EDITORLM_ALERT_REPLY_TO` | The owner's administrator address |

The hosted Edge runtime supplies the Supabase URL and its public/service credentials; the handler verifies the caller with the public credential before using its Edge-only worker authority. None of these values ever appear in the extension, the account service, the repository or chat. `SUPABASE_SERVICE_ROLE_KEY` is never copied to either Render service or the extension.

### Direct incident alerts (`incidentMail.ts`)

After accounting commits, the function claims the incidents linked to the request and sends one bounded Resend message via `EdgeRuntime.waitUntil`: allowlisted codes, UUIDs, timestamps and metrics only — no text, prompts, vectors, fingerprints, exception text or caller-chosen recipient. There is no queue and no automatic retry; the Resend idempotency key is stable; outcomes are recorded in `mail_status`/`mail_error_code` (`attempting` may remain after a killed background process); `accepted` means provider acceptance only, and `notified_at` stays unset without delivery evidence. A private UTC counter allows at most 20 embedding-alert e-mails per day.

## Managed skill, capability, and schedule service

The managed service (`gateway/skill-service/`) is a rootless Dockerized Python 3.12 FastAPI application (`python:3.12-slim`; `Path.relative_to(..., walk_up=True)` requires 3.12) with Uvicorn access logs off and API docs disabled. It calls permission-checked Supabase RPCs (`authorize_skill_request`, `authorize_capability_transport_request`, `authorize_capability_request`, `list_capability_releases`) with the user's bearer token and the publishable key, never a service-role key; the RPC transport has a 10-second timeout and a 16 MiB response bound.

### Routes (`app.py`, `capability_routes.py`)

| Route | Request | Notes |
| --- | --- | --- |
| `GET /healthz` | none | Rebuilds and validates the closed core/reference/workflow catalog and schedule; returns status and catalog/dataset versions; no Supabase call |
| `POST /v1/skills/get` | `{name}` | Exact complete UTF-8 core only; no wrappers or automatic references; authorize owning capability |
| `POST /v1/project-workflow/get` | `{host: codex\|claude-code, capabilities: [{id, version}]}` | Complete managed workflow assembled for the host and authorized capabilities |
| `POST /v1/skills/references/get` | `{name, version, reference_ids, capabilities}` | Internal transport version must match the loaded core; authorize both core and each declared reference; whole files in request order with remaining IDs |
| `POST /v1/impairment-schedule/lookup` | `{action: lookup\|list_chapters\|list_sections, query?, chapter?, provision_id?, cursor?, limit 1–20, view: structured\|source\|both}` | Requires the exact installed `medical.il-disability` release |
| `POST /v1/capabilities/resolve` | `{releases: [{id, version?}], os: win32\|darwin, arch: x64\|arm64}` | Exact dependency-ordered signed envelopes and declared asset URLs; `409` for resolution conflicts |
| `GET /v1/capabilities/catalog` | filters `category` (`core`, `provider`, `expertise`, `ocr-language`), `os`, `arch`, `locale` | Signed envelopes with all translations; the client selects the locale |
| `POST /v1/capabilities/authorize` | `{releases: [{id, version}]}` (1–100, no duplicates) | Per-release authorization decision; never project content or activation state |
| `GET /v1/capabilities/assets/{id}/{version}/{path}` | — | Rechecks eligibility, then streams only a declared asset whose size and hash match the signed envelope beneath `EDITORLM_CAPABILITY_ASSET_ROOT/<id>/<version>/` |

Every protected request needs `Authorization: Bearer …`, `X-EditorLM-Client-Version`, `X-Client-Request-Id`, base entitlement and the applicable manifest/client minimums. Medical cores, medical references and schedule lookup require current authorization for the exact installed medical capability. Reference delivery checks both the consumer core and each reference; declaration alone never grants access. Workflow requests carry host and enabled capabilities, dropping unauthorized optional context with a typed reason verified by the client. Unknown cores/references, undeclared reference requests, missing or stale core bindings, client incompatibility and managed-content faults are distinct errors; reload the core on a stale binding. Responses retain `Cache-Control: no-store, private`, `Pragma: no-cache`, request identity and bounded freshness.

### Validated content snapshot and delivery

`skill_store.py` reads complete files as UTF-8 without newline normalization. A core response equals its approved `SKILL.md` bytes; references are separate, complete declared files without inserted headings or protection wrappers. The closed manifest validates every core, local/shared reference, consumer declaration and load condition. Token counts (`o200k_base`), hashes and JSON packing costs are cached at startup/reload/health validation, never retokenized on each request. All complete managed results obey the 9,500-token budget; ordered references stop at the first file that cannot fit and return the unmodified remaining IDs. No fragment or opportunistic skip is allowed. A changed shared reference requires version increments for all declaring cores and the catalog.

The single-body MCP representation for Codex avoids technical duplication; Claude retains its host-compatible representation with the same body bytes. Native activation envelopes contain protection/routing instructions, while tool responses contain only the requested bodies and transport metadata. This is controlled delivery, not secrecy from a user who controls the client.

### Client behaviour

Bodies are fetched online and not cached on disk. The client checks request identity, minimum versions, freshness, exact body hashes and reference order/completeness. The MCP process remembers each loaded core version per workspace and supplies it internally for reference requests; a fresh process or stale version requires a core reload. Loading a different core does not invalidate another binding. Current capability authorization is checked again on reference calls. Public MCP arguments expose core name and reference IDs, not transport versions.

### Impairment schedule

Structured schedule data stays server-side under `law/`, rebuilt and validated by `build_schedule_release.py`. `list_chapters` returns ordered chapter IDs and free-text descriptions. `list_sections` returns stable section IDs and readable hierarchy without percentages, retaining heading-only nodes and descendants. Both support bounded, query-bound pagination. Search narrows candidates; full structured provision and original wording remain separate views. Original-source extraction verifies the retained HTML hash and version and returns an exact project-relative `source_link` with its anchor and `parent_section` when applicable. Medical matching verifies candidates against full provisions and original text; existing semantic retrieval over the registered full regulations copy is a fallback navigator, with missing/partial index and different-edition hashes disclosed. No second regulations index is created. Requests contain minimal lookup terms, never patient narratives.

### Container assets

Capability assets are staged into the image by `scripts/stage-capability-assets.cjs INPUTS_JSON TRUST_JSON NEW_OUTPUT_DIRECTORY` and copied by the `Dockerfile` as root-owned read-only storage at `/app/capability-releases` (`EDITORLM_CAPABILITY_ASSET_ROOT`); no persistent disk is used. `scripts/verify-capability-container.py` confirms container assets match the declared releases.

## Capability packages, signing key, and publication

### Package model

| Package | Category | Content |
| --- | --- | --- |
| `editorlm.core` | core | Managed defaults, tools and project shell |
| `provider.codex`, `provider.claude-code` | provider | Agent-host integration |
| `medical.il-disability` | expertise | Two medical skills, the lookup tool, signed law text, `sourceExtractor.js` node handler |
| `ocr.fra` | ocr-language | French traineddata, locale `fr` |
| `ocr.eng`, `ocr.heb` | ocr-language | Catalog entries whose data ships with the Windows installer |

Published release versions are 1.4.0 and 2.1.0 (five packages each) under `gateway/skill-service/capability-releases/<id>/<version>/`. The signed envelope is `{schemaVersion: 1, keyId, payloadBase64, sha256, signatureBase64}` (Ed25519 over the exact UTF-8 payload bytes); the payload declares id, version, category, `minimumClientVersion`, targets (`win32/x64`), exact dependencies, `en`/`he` metadata, typed components with handler versions, and per-asset path, size and SHA-256. Trust comes only from `resources/capability-trust.json` (`src/capabilities/trust.ts`, `signatures.ts`); unknown component types fail before any change. Database tables: `capability_catalog`, `capability_releases` (status `published`/`revoked`/`superseded`/`restricted`; revocation irreversible; `TRUNCATE` guard), `account_capability_entitlements`; every active account is eligible for every active capability, and eligibility is not activation. The client cache is `capabilities/<id>/<version>/`, re-verified on use; `installed.json` is the commit point under the `installation.lock` directory lock (`src/capabilities/manager.ts`); `CapabilityGatewayClient` pins the origin, refuses redirects, uses the 120-second timeout, recomputes resolution locally and streams assets through hash validation ([Chapter 5](05_VS_Code_Extension.md)).

### Signing key

The production key is `editorlm-capabilities-20260904` (Ed25519); its public key is in `resources/capability-trust.json`, and an empty production trust file blocks distribution. The private key exists only as a CurrentUser DPAPI bundle on the owner's machine with a password-encrypted portable backup; key creation, signing, backup and recovery commands are in [Chapter 8](08_Testing_Build_Installation_and_Operations.md#capability-signing-key). Same-user processes can decrypt the key: this is local protection, not a hardware vault.

### Publication tooling

The build, sign, publication-SQL, status-transaction, container-staging and verification commands are listed in [Chapter 8](08_Testing_Build_Installation_and_Operations.md#capability-publication-tooling); all of them are offline and none connects to production. What matters on the hosted side: publication inputs and SQL live under `release/capabilities-<version>/`, independently versioned and preserved; `prepare-capability-publication.cjs` emits idempotent SQL (`on conflict … do nothing`) and `prepare-capability-status.cjs` a guarded one-way revoke/supersede transaction (check core-client compatibility before revoking core); and a locally signed package alone does not update installed-user catalogs — the publication SQL is applied to the database only after the service that serves the assets is live.

## Operator runbook

General rules: use an authorized database-operator connection (runtime roles cannot execute `editorlm_private` functions); `actor_id` must be an active verified EditorLM administrator, distinct from the Supabase organization admin; use a fresh UUID per action, reused only for retries of that exact action; pass values as `psql` variables; never place passwords, keys, documents or identifying reasons in scripts.

### Inspect configuration

```sql
select signup_enabled, grants_enabled, checkout_enabled, provider_paused,
       pause_reason, signup_grant_tokens, provider_daily_limit_microusd,
       absorbed_weekly_limit_microusd, recovery_alert_basis_points
from public.embedding_service_config where singleton;
```

Expected: `signup_enabled` and `grants_enabled` true, `checkout_enabled` false, `provider_paused` false, `signup_grant_tokens` 2000000, both limits `NULL`, `recovery_alert_basis_points` 200.

### First activation and first administrator

**Separate new credit deployment (2026-10-12):** the historical beta activation below must never be used for the new Azure database. The owner-approved first-use helper [`initialize-new-credit-admin.py`](../../scripts/initialize-new-credit-admin.py) pins new Supabase `yjpsfrrhmjhaxqwjakgr`, Sandbox and `test-account.editorlm.com`, validates the reviewed baseline and one verified owner identity, and atomically activates only that initial administrator with no plan, credits, signup or checkout change. It uses the existing bootstrap function and a durable single-use setup receipt. The designated new administrator is `markman.gilad@gmail.com`; successful email verification does not bypass `/admin/mfa`. The helper is not a general account activation/recovery or role-management path. See the [current first-use receipt](../Implementation_Plans/Dedicated_Azure_Separation_2026-10-09.md); the following older beta instructions describe the existing separate installation.

`scripts/accounts-enable-beta-signup.sql` is the one-time activation: it requires an empty account database (`beta_activation_requires_empty_accounts`), pins the baseline and grant size, and records the service-lifetime receipt `beta-first-signup:v1`; any later execution is rejected, and all later changes go through the configuration function.

The designated administrator e-mail is `gilad@markman.co.il`; an address alone never grants the role:

```sql
select editorlm_private.bootstrap_editorlm_admin(:'account_id'::uuid, :'action_id'::uuid, :'reason');
```

It does not create or activate an account; a second first-assignment is rejected; never reuse a deleted test user's UUID. The administrator must enrol TOTP on `/admin` before any action.

### Configure operations, pause and resume

```sql
-- keep caps disabled / change flags
select editorlm_private.configure_editorlm_operations(:'actor_id'::uuid, :'action_id'::uuid,
  '{"provider_daily_limit_microusd":null,"absorbed_weekly_limit_microusd":null}', :'reason');
-- pause the provider
select editorlm_private.configure_editorlm_operations(:'actor_id'::uuid, :'action_id'::uuid,
  '{"provider_paused":true}', :'reason');
-- resume (new action ID)
select editorlm_private.resume_editorlm_provider(:'actor_id'::uuid, :'action_id'::uuid, :'reason');
```

The same function changes `signup_enabled` and `grants_enabled`. Setting `provider_paused` to false through `configure_editorlm_operations` is rejected; resume is a separate function. Positive micro-dollar values enable the caps: the daily cap covers the current UTC day and the absorbed cap a rolling seven days, both including estimated pending dispatch; at or above a limit new dispatch pauses and an incident records the basis. An enabled cap that is still exceeded prevents resume; disabling a cap does not resume; retrying an older resume returns its receipt without undoing a later pause. Configuration and resume receipts survive audit cleanup for the service lifetime.

### Anomalies, not quotas

Uncharged recovery above 2% of charged tokens per UTC day (per account and in aggregate) alerts; exactly 2% does not; positive recovery on a zero-charge day alerts; unknown usage stays unknown and uncharged; above-reservation and malformed results keep separate incidents. Never change a balance to clear an incident. Incidents are resolved by explicit `resolved_at = now()` after investigation.

### E-mail and hosting checks

Sign-in mail comes from Supabase Auth over the Resend SMTP relay; alerts come from the Edge Function over the Resend API with the 20-per-day private counter. Both share the Resend Free allowance (100/day, 3,000/month). The account service on Render Free sleeps when idle; the client tolerates the wake with its 90-second health wait. DNS records are the Cloudflare entries listed in the service map. Render services carry no secrets beyond those listed for each service.

### Private credential helpers (operator source, excluded from the VSIX)

| Helper | Use |
| --- | --- |
| `scripts/account-service-setup.cjs prepare\|menu\|check <dir>` via `scripts/Account-Service-Setup.cmd` | Bundle `%LOCALAPPDATA%\EditorLM\account-service\beta-20260905\account-service.dpapi.json` (CurrentUser DPAPI). Menu 1 copies the restricted-login SQL (SCRAM verifier, not the password) — run the whole script once in the Supabase SQL Editor, never rerun; menus 2–4 copy `EDITORLM_ACCOUNT_ACTIVE_KEY`, `EDITORLM_ACCOUNT_ENCRYPTION_KEYS`, `EDITORLM_ACCOUNT_RATE_KEY` for Render; menu 5 builds `EDITORLM_ACCOUNT_DATABASE_URL` from the Session pooler hostname (`aws-<n>-<region>.pooler.supabase.com`, port 5432, `sslmode=require`). The menu runs only in an interactive Windows console. |
| `scripts/account-setup-clipboard.ps1` | Copies one value with clipboard-history and cloud-sync exclusion, clears on Enter, refuses captured execution, never prints a value. |
| `scripts/embedding-key-setup.cjs prepare\|menu\|check <dir>` via `scripts/Embedding-Key-Setup.cmd` | Bundle `%LOCALAPPDATA%\EditorLM\embedding-security\beta-20260905\embedding-input-keys.dpapi.json`; menu 1 copies `EDITORLM_INPUT_HMAC_ACTIVE_KEY` (`input-v1`), menu 2 the full `EDITORLM_INPUT_HMAC_KEYS` JSON. First-key tool, not rotation. |
| `scripts/account-service-login.sql` | Fixed restricted-role transaction template. |
| `scripts/windows-key-protection.ps1` | DPAPI adapter shared by all helpers. |

The bundles are machine- and user-bound, not portable backups. Do not rotate keys to repair a deployment.

### Edge Function deployment

1. Verify the installed baseline and the activation flags with the configuration query above; do not change schema or balances as part of a function upload.
2. Run `npm run check:embedding-edge` (`scripts/build-embedding-edge.cjs --check`): generated tokenizer modules must match their canonical sources byte for byte.
3. Check Edge configuration names and presence only; preserve existing provider credentials.
4. Deploy function-only with the pinned Supabase CLI (`--use-api`, explicit project ref, work directory `gateway`).
5. The previous version's source is retained under `.test-runtime/` as preservation, not a rollback procedure.

### Owner test-account reset

`scripts/reset-owner-test-account.cjs` is a temporary owner-only tool, never shipped in the VSIX:

```text
node scripts/reset-owner-test-account.cjs                       # preview (default; read-only)
node scripts/reset-owner-test-account.cjs --rehearse --account <uuid> --confirm-email markman.gilad@gmail.com   # rollback-only rehearsal
node scripts/reset-owner-test-account.cjs --apply    --account <uuid> --confirm-email markman.gilad@gmail.com
```

It runs the Supabase CLI under `.test-runtime/supabase-cli-2.116.0/` with `db query --linked --project-ref kggaqypblwbpttlovtns --workdir gateway`. The legacy tool now supports read-only preview only; its mutation path is retired. The guarded cloud reset below is the current test operator route.

## Data retention, legal holds, purge, and closure

Project content is not part of the hosted retention model. Hosted records are account, entitlement, security, request accounting, aggregate usage, incident, administrator and lifecycle data. Retention periods are one year and run from the original timestamp, never the last read.

| Record class | Retention |
| --- | --- |
| Administrator/security audit | One UTC calendar year from the action; identity fields removed on account deletion, pseudonymous references kept; protected by a legal hold on actor or target |
| Resolved incidents | One year from resolution; unresolved incidents are never swept |
| Expired e-mail, handoff, browser-flow and MFA-setup records | Removed after explicit expiry (MFA setup five minutes; remembered browser sessions have no inactivity expiry) |
| Rate counters | Only after their window |
| Active-account ledger, requests and receipts | Kept while the account exists; excluded from annual cleanup |
| Closed free-account ledger and settled requests | Purged together no earlier than one year after closure and the stored deadline |
| Service configuration and provider-resume receipts | Service lifetime (`service_lifetime` marker) |
| Paid-account records | Seven years with legal hold — future only; no payment records exist |

Operational receipts are pseudonymous (operation key, target ID, fingerprint, minimal result, timestamp), survive audit expiry while the target exists, and a purge receipt remains one year after the purge.

### Closure sequence

1. The holder reviews the balance and separately confirms on `/account/close`; new dispatch stops.
2. Outstanding work, including uncharged recovery, is reconciled; `reserved_tokens` must be zero (`account_closure_pending_requests` otherwise).
3. One negative `adjustment` with key `account-closure:<account-id>` cancels the balance (no zero entry); e-mail, display name and credentials are removed.
4. The administrator deletes the Auth identity through the provider dashboard or Auth Admin API (never SQL on Auth tables) and records cleanup with the typed account ID in `/admin`; SQL accepts the record only when the identity is absent, and it also removes encrypted web records and the redeemed invite.
5. Late callbacks cannot recreate a deleted account; the same e-mail may register as a new identity; cancelled credit is never restored.

### Retention procedures (`gateway/supabase/baseline/006_manual_retention.sql`)

```sql
-- inspect a closed free account: eligible, due_at, blockers, row counts
select editorlm_private.account_retention_preview(:'account_id'::uuid);

-- record an unresolved accounting exception (7-day review)
begin;
select editorlm_private.retention_operator(:'actor_id'::uuid);
insert into public.editorlm_incidents (operation_key, account_id, code, review_owner_id, review_reason, review_at)
values ('retention-review:' || :'account_id', :'account_id'::uuid, 'retention_blocked', :'actor_id'::uuid, :'reason', now() + interval '7 days');
commit;

-- set / release a legal hold (review date mandatory; passing it never releases)
select editorlm_private.set_account_legal_hold(:'account_id'::uuid, :'actor_id'::uuid, :'action_id'::uuid, :'reason', :'review_at'::timestamptz);
select editorlm_private.set_account_legal_hold(:'account_id'::uuid, :'actor_id'::uuid, :'action_id'::uuid, :'reason', null, true);

-- purge: dry run, then execute with typed confirmation = target UUID and the same action ID
select editorlm_private.purge_closed_free_account(:'account_id'::uuid, :'actor_id'::uuid, :'action_id'::uuid, '', :'reason');
select editorlm_private.purge_closed_free_account(:'account_id'::uuid, :'actor_id'::uuid, :'action_id'::uuid, :'confirmation', :'reason', true);

-- expired operational records: preview, then execute (limit per category 1–1000, same limit both runs)
select editorlm_private.cleanup_expired_operational_records(:'actor_id'::uuid, :'action_id'::uuid, :'reason');
select editorlm_private.cleanup_expired_operational_records(:'actor_id'::uuid, :'action_id'::uuid, :'reason', true, 1000);
```

Rules: never force a blocked purge; purge rechecks eligibility under a lock shared with hold changes and removes accounting history atomically; an uncertain purge response is retried with the same target, action and reason; cleanup returns the rows actually deleted, skips locked rows, excludes active sessions, current rate counters, holds, active-account receipts, balances and unsettled work, and needs no decryption key.

## Privacy boundaries

- Installers and the extension never collect passwords, API keys, agent credentials or source documents.
- Only normalized chunks or focused query text reach the embedding gateway; managed-service requests carry only the minimum query or provision identifier; schedule lookups carry no patient identifiers.
- Production logs on all three services retain no bodies, authorization headers, URLs containing codes, query text, provider bodies or arbitrary exception messages; Uvicorn access logs are off on both Render services.
- The account/managed-service layer keeps account, allowance, security, ledger and aggregate-usage records, not project files. Cloud project files reside separately on personal Azure workspace storage. Account closure is not yet coordinated cloud-resource/data deletion; see Chapter 13 and the open lifecycle proposal.
- Tester-facing wording: "Local storage does not mean that no text leaves your computer."

## Deployment model and rules

- **Managed service**: deploys automatically through Render's native **After CI Checks Pass** integration linked to `main` (`render.yaml`: `branch: main`, `autoDeployTrigger: checksPass`) after `.github/workflows/skill-service.yml` passes. Verify the exact deployed commit and Live state; never issue a parallel manual deploy.
- **Account service**: deploys automatically from `main` after GitHub CI checks pass (Render **After CI Checks Pass**, `render-accounts.yaml`: `autoDeployTrigger: checksPass`). Verify the exact deployed commit, Live and `/healthz`; do not trigger a duplicate manual deployment. Email-code activation and mail-template changes are separate owner-approved actions.
- Blueprint Auto Sync stays off on both services; the Blueprint's historical `free` plan value must never be synced over the live `0.5c-512mb` managed-service plan.
- **Server before client**: a server change accepting new fields ships first and stays compatible; wire changes are coordinated with the minimum distributed client version.
- **Gated by a person**: database migrations, entitlement decisions, secret placement or rotation, hosting-plan and DNS changes, capability publication.
- The publishable key is configured only in the managed service and the extension defaults; no Render service or client ever holds the service-role key.
- Client releases increment `package.json`, run `npm run package:release`, keep only the latest verified VSIX/EXE pair plus the independently versioned capability packages, and commit source, version and documentation (binaries and operator data are never committed) ([Chapter 8](08_Testing_Build_Installation_and_Operations.md)).
- **Rollback**: a container failing `/healthz` is not promoted; semantic problems use Render **Rollback** followed by a Git correction (a dashboard rollback or specific-commit deploy can disable native auto-deployment — restore the approved setting afterwards); a rollback cannot undo ledger or schema changes; local files and the local index are never affected. Never edit skill files inside a running container: Git plus `manifest.json` are the source of truth.
- **Wording publisher** (`scripts/publish-server-skills.ps1`, VS Code task **EditorLM: publish server skill changes**): the only path for Markdown-only changes under `gateway/skill-service/skills/`, `shared-references/` and `workflow/WORKFLOW.md`; it bumps the changed versions and `skillCatalogRevision`, validates, and pushes one commit to `main`, after which native deployment and the authenticated smoke check follow. It never accepts Python or other service files; shared-reference edits bump every declaring core. Preconditions and steps: [Chapter 8](08_Testing_Build_Installation_and_Operations.md#wording-publisher).
- **Disabled GitHub deployment controller** (`gateway/skill-service/deployment_*.py`): kept tested, never activated; its `deploy` job needs the unset repository variable `EDITORLM_MANAGED_DEPLOY_ENABLED`, and `deployment_render.py` requires `autoDeploy: no`, which conflicts with the native auto-deploy in force, so there is exactly one deployment writer. Gates and activation requirements: [Chapter 8](08_Testing_Build_Installation_and_Operations.md#disabled-deployment-controller).

### Managed-service outage messages

The managed read clients classify transport failures (fetch, deadline or stream failures, HTTP 408 and 5xx) into `ManagedServiceUnavailableError` (`src/gateway/managedServiceTransport.ts`, `managedReadDeadline.ts`). The five non-billable read methods (`get_skill`, `get_project_workflow`, `get_skill_reference`, `lookup_impairment_schedule`, `extract_law_provision`) share a 150-second deadline (`MANAGED_READ_TIMEOUT_MS`; the bridge waits 155 seconds); a lost reply on a connected bridge never retries in another window. The message never exposes hostname, platform, provider or status code, never blames the network, and never resembles an empty balance, suspended account or unverified signup.

Hebrew (guidance):

> טעינת ההנחיות המנוהלות אינה זמינה כרגע.
> הפרויקט, הקבצים והאינדקס המקומי לא השתנו. הבקשה הזו לא ניצלה טוקנים ולא חויבה.
> נסו שוב בעוד מספר דקות.

English (guidance):

> Managed guidance is temporarily unavailable.
> Your project, documents and local index are unchanged. This request used no tokens and incurred no charge.
> Try again in a few minutes.

Schedule failures replace only the first sentence with "Impairment-schedule lookup is temporarily unavailable." / «החיפוש בלוח הליקויים אינו זמין כרגע.»

Approved short status form: «שירותי EditorLM אינם זמינים כרגע. העבודה המקומית נשמרת; לא בוצע חיוב.» / "EditorLM services are temporarily unavailable. Local work is safe; nothing was charged."

Uncertain embedding settlement is never described with a no-charge promise; its approved wording is "This request is still being checked. Your local work is safe. Check the account status again shortly."

## Service-file map

### `gateway/account-service/`

| File | Responsibility and implementation |
| --- | --- |
| `.python-version` | Selects Python 3.12 for the Render native runtime and development runtime managers; libraries stay pinned in `requirements.txt`. |
| `main.py` | Reads the required environment, validates TLS database configuration, constructs the cipher, flow store, Auth provider and account gateway, and creates the production app; any fault raises `account_service_configuration_invalid`. |
| `serve.py` | Hosted Uvicorn entry point: validated `PORT`, access log off, proxy headers off, no server header. |
| `web_app.py` | FastAPI composition, `SafeRequests` middleware and security headers, static assets, desktop sign-in routes, startup authority verification, safe exception mapping and route registration. |
| `auth_provider.py` | Pinned Supabase Auth client, publishable-key validation, PKCE exchange, refresh, user, OAuth (`client_secret_basic`) and TOTP enrolment/verification with bounded transport. |
| `email_signin.py` | One-time e-mail flow lifecycle, per-address and global rate windows, exact callback validation, view/open/redeem semantics and expiry. |
| `flow_store.py` | Restricted PostgreSQL transaction store for encrypted short-lived records and rate state, plus the startup authority check. |
| `secret_records.py` | Opaque tokens, hashed record IDs and record encryption/decryption with the active keyring. |
| `browser_sessions.py` | Creates, validates, refreshes, rotates and invalidates browser account sessions; MFA enrolment and verification state. |
| `browser_handoff.py` | Desktop-to-browser linking with one-time proof, candidate records and number confirmation. |
| `browser_routes.py` | Browser handoff and API routes, cookies, exact-origin form parsing and CSRF controls. |
| `account_gateway.py` | Allowlisted PostgREST RPC client with strict arithmetic/state validation for overview, history, credit, admin and closure operations. |
| `account_routes.py` | My Account, usage and credit history, credit request and browser sign-out. |
| `admin_routes.py` | Admin context, MFA pages, administration overview with navigation cards, account lookup (form or read-only `?account=` link), credit/access/cleanup actions. |
| `site_layout.py` | Shared page shell for account and administration pages: header navigation with the active section, signed-in identity chip with sign-out, and escaped card, pill, stat-tile, entity-header and empty-state helpers. Administration pages render as a wide card dashboard; the plan page shows the account's email and status in an identity header. |
| `closure_routes.py` | User closure review, confirmation and status pages. |
| `totp_qr.py` | Packs and unpacks the bounded QR SVG for MFA display. |
| `account.css`, `desktop-handoff.js`, `browser-handoff.js` | Same-origin page styles, explicit VS Code return script, and number-confirmation script. |
| `live_auth_probe.py` | Operator smoke probe for live Auth identity behaviour without exposing secrets. |
| `requirements.txt` | Pinned Python dependencies. |
| `test_*.py` | Service unit tests (gateway allowlist, admin/MFA, auth flow, browser routes and sessions, lifecycle, server entry, web middleware). |

### `gateway/skill-service/`

| File | Responsibility and implementation |
| --- | --- |
| `app.py` | Routes and authorization for workflow, tool guide, skills, schedule; shared request validation, capability authorization and error mapping. |
| `skill_store.py` | Manifest validation, request-time assembly with protection text and references, capability-section filtering, platform substitution and digests. |
| `schedule_store.py` | Loads the structured schedule, validates manifests and locators, flattens provisions, searches text and ancestor titles, retrieves exact IDs. |
| `build_schedule_release.py` | Rebuilds and validates the server schedule manifest and local-source locator fragments. |
| `capability_routes.py` | Catalog, authorize, resolve and asset routes with user-token RPC authorization. |
| `capability_store.py` | Filters and validates catalog rows for category/platform/locale responses. |
| `capability_resolution.py` | Resolves exact dependency-ordered releases and validates assets and compatibility. |
| `capability_assets.py` | Opens only safe declared assets beneath the immutable release root and revalidates size and hash. |
| `release_skill.py` | Wording-release and catalog-bump helper with Git scope validation. |
| `smoke_service.py` | Authenticated deployed-service smoke client. |
| `deployment_guard.py`, `deployment_snapshot.py`, `deployment_render.py`, `deployment_smoke.py`, `deployment_main.py` | The disabled GitHub deployment controller: state machine, exact Git snapshot, restricted Render adapter, smoke identity and gated entry point. |
| `Dockerfile` | Rootless immutable `python:3.12-slim` image with protected content and capability assets at `/app/capability-releases`. |
| `requirements.txt` | Pinned runtime and test dependencies. |
| `manifest.json`, `workflow/`, `shared-references/`, `skills/` | Managed content catalog and source bodies ([Chapter 4](04_Managed_Skills_and_Agent_Hosts.md)). |
| `law/*.json` | Server-only structured schedule, descriptions, retrievable IDs, locator map, source metadata and manifest. |
| `capability-releases/<id>/<version>/` | Immutable signed envelopes and assets for 1.4.0 and 2.1.0. |
| `PROTECTION.md` | The protection wording prepended and appended to every managed body. |
| `README.md` | Service contract, configuration and verification commands. |
| `test_*.py` | Capability, schedule, skill store, managed context, deployment, publisher and smoke tests. |

### Embedding Edge Function (`gateway/supabase/functions/embedding-gateway/`)

| File | Responsibility and implementation |
| --- | --- |
| `index.ts` | Supabase/Deno entry point serving the composed handler. |
| `handler.ts` | Authentication, validation, exact token counting, HMAC fingerprinting, reservation/dispatch/provider/settlement/recovery and safe errors. |
| `incidentMail.ts` | Claims bounded incident notifications, validates fields and configuration, sends Resend mail and records completion or failure. |
| `handler_test.ts` | Offline Deno coverage of authentication, accounting, provider validation, recovery, errors and alerts. |
| `generated/embeddingInput.js` | Generated runtime mirror of the desktop request limits and parser. |
| `generated/tokenizer.js`, `tiktoken_bg.js`, `manifest.json`, `package.json`, `LICENSE` | Generated pinned tokenizer runtime and provenance, checked byte for byte by `scripts/build-embedding-edge.cjs`. |

## Database-file map

### Consolidated baseline (`gateway/supabase/baseline/`)

| File | Role |
| --- | --- |
| `001_accounts.sql` | Account and status types, accounts, entitlements and configuration, invites, admins, audit and receipts, credit ledger, provisioning, account and credit RPCs, grants. |
| `002_requests.sql` | Embedding requests, rate limits and incidents; worker-only reserve, dispatch, complete, release, uncertain, reconcile and history functions. |
| `003_account_actions.sql` | Credit requests, closure, legal holds, overview and admin context, access changes, Auth-cleanup tracking. |
| `004_managed_access.sql` | Capability catalog, releases and account entitlements, immutable-release guards, provisioning, authorization and list RPCs. |
| `005_account_web.sql` | Restricted `editorlm_web` schema and tables plus the account-service role grants. |
| `006_manual_retention.sql` | Legal hold, retention preview, closed-free-account purge, expired-record cleanup and identity clearing. |
| `007_operations.sql` | Spend exposure and limits, recovery thresholds, first-admin bootstrap, operational configuration and provider resume. |
| `008_direct_alerts.sql` | Alert mail claim/completion and the daily counter for Edge delivery. |

### Other database material

| File/directory | Role |
| --- | --- |
| `gateway/supabase/migrations/*.sql` | Historical incremental migrations; test inputs for the replacement rehearsal only, never applied to the installed baseline. |
| `gateway/supabase/tests/capabilities.sql` | pgTAP-style capability authorization and immutability checks. |
| `gateway/supabase/tests/embedding_gateway_hardening.sql` | Database-side embedding accounting, authority, recovery and policy checks. |
| `gateway/supabase/config.toml` | Local Supabase project configuration for tests and the Edge Function (`verify_jwt`). |
| `gateway/supabase/README.md` | Gateway/database deployment boundary and Edge configuration-name inventory. |
| `scripts/accounts-enable-beta-signup.sql` | One-time activation script (receipt `beta-first-signup:v1`). |
| `scripts/account-service-login.sql` | Restricted-role creation template. |
| `scripts/accounts-*.sql` | Read-only inventory, state-check, verification, legacy-data and restore-fingerprint queries. |

## Maintenance guidance

- Never rerun the fresh baseline or the activation script against the live database; use a reviewed forward migration executed as a gated operator action.
- Never modify balances outside the ledger-posting functions, and never change a balance to clear an incident.
- Never put `SUPABASE_SERVICE_ROLE_KEY` in Render services, the extension, logs or command arguments; keep the publishable key as the only client-side credential.
- Keep the account-service encryption/rate/OAuth keyring, the embedding HMAC keyring, the provider key, the alert key and the capability signing key separate; never rotate a key or recreate the restricted login to repair a deployment.
- Do not log request bodies, authorization headers or URLs containing codes on any service.
- Preserve immutable signed capability releases; publish a new version rather than changing old bytes; never re-sign preserved releases.
- Coordinate server wire changes with the minimum distributed client version and ship the server first.
- Keep `render.yaml` and the live managed-service plan reconciled before any Blueprint sync; keep the GitHub deployment controller disabled while native auto-deploy is the deployment writer.
- Treat deployments, activation flags, grants, credential rotation, capability publication and production database actions as separately approved operations recorded with a reason and a stable action ID.

Owner test reset update, 22 September 2026: the user designated `markman.gilad@gmail.com` as the dedicated test identity. The operator script now permits only that address and rejects the former administrator address. Read-only inspection confirmed an unused, unpaid, non-admin account; the rollback-only rehearsal passed, then the requested reset completed. Independent cleanup checks confirmed no Auth identity, no account-web records, zero net credits and no pending Auth cleanup; accounting history remains. Future resets require the newly registered UUID and fresh eligibility checks. The Sandbox launcher never resets server accounts.

## GitHub Copilot integration

The request host contract includes github-copilot. Signed provider packages support the declared Windows, macOS and Linux platforms; Linux release acceptance is recorded in Chapter 11. Historical migration/reset chains must not be applied. Production database actions still require their separate authorization.

[Implementation status and evidence](../Archive/Copilot/04_Copilot_Implementation_Verification_HE.md).

## Versioned public legal documents

`gateway/account-service/legal_routes.py` exposes only the fixed public file allowlist under `/legal/`, independently of browser sign-in. The bundled bilingual HTML files preserve the owner-approved publication sections, with version and effective date; internal editorial notes stay in `Docs/Billing`. A same-origin stylesheet preserves Hebrew RTL and English LTR under the existing CSP without inline-script/style exceptions. Future amendments require new document versions and paths. `EDITORLM_TRIAL_LEGAL_DOCUMENTS` explicitly binds signup consent to the deployed URLs and versions; adding routes does not enable trials or change this setting automatically.


### Combined desktop sign-in confirmation (2026-10-04)

When sign-in starts from EditorLM, email confirmation identifies the target VS Code window and confirms account sign-in and connection together. Existing accounts return directly to that window. New accounts retain explicit, version-bound trial consent; its activation button also approves the same window connection, removing the intermediate success and second connection-confirmation pages. Standalone website registration and already-authenticated desktop confirmation remain unchanged. A digest of the browser-bound connection cookie ties the posted approval to the displayed target; changed/expired targets fail closed. No GET approves a connection and no desktop session is minted before redemption. All 176 account-service tests passed, including combined flows and missing consent. Native browser handoff still requires live verification.


### Group-code abuse protection (approved 4 October 2026)

Group-code verification uses failure-only persistent limits: 10 rejected codes per verified account per 15 minutes, 30 per account per 24-hour window, and 30 per trusted source address per hour across accounts. A previously exhausted bucket blocks verification, including a subsequently correct code; successes and page reloads of valid reviews do not increment counters. Shared-address blocking is explained to the user. IPv4-mapped IPv6 shares the IPv4 bucket. Source addresses use the existing configured proxy/Render-edge trust boundary and are stored only as domain-separated HMAC bucket identifiers using the existing rate key.

At 300 global failures per hour, a fixed bounded operator log signal is emitted and an alert is shown on the MFA-protected administrator account page. It is a dashboard/log alert, not email delivery. The global emergency brake starts at 3,000 failures per hour. Each threshold logs once per counter window; active alert status clears when that window expires. HTTP 429 reports the actual longest remaining exhausted-bucket delay, including the daily layer. Ordinary sign-in without a group code remains available.

The existing restricted account-web rate table and PostgreSQL transaction advisory/row locks serialize checks and failure recording across replicas, including first use; no schema change, new runtime grant or data rewrite is needed. Provider/database outages and non-code eligibility conflicts do not count as wrong guesses. Short codes normalize whitespace, dashes and letter case; issued long codes preserve their exact case-sensitive digest. Code length remains six characters. Expiry, revocation, redemption limits, CSRF, CAPTCHA and verified-email requirements remain in force.


## Private cloud compute lifecycle

Every provider-verified active account receives one environment; multiple document folders share it. New environments use Standard_D4as_v5 (4 vCPUs/16 GiB RAM) with a retained 16-GiB document disk. The controller permits 50 saved environments and reserves at most 20 active/start slots before Azure operations. Cloud access no longer requires historical pilot-list membership in either the account website or workspace controller. Account identity, active status and workspace ownership remain mandatory; Azure vCPU quotas and the existing capacity limits still apply.

After one hour without owner activity, the controller may deallocate a closed editor only after its guest verifies no ordinary/background/OCR work, no editor connection and known inactive native agent metadata. It fences admission before committing, waits for Azure acknowledgement of the guard launch, confirms deallocation before releasing the slot and never deletes document disks. Unknown activity, scheduling or operation state retains compute. A lost committed operation is reconciled from durable private state. The same environment wakes through current verified account access and power/editor-health checks. A root-only Nginx gate redirects a sleeping bookmark to its bound account; editor authorization remains native Coder. An open editor connection prevents automatic shutdown even without typing.


### Website entry and sign-in feedback (2026-10-08)

Website sign-in and successful trial activation continue into the account-owned cloud editor using the existing authenticated session. A ready page retains an explicit Enter EditorLM action; approved desktop connection handoffs remain separate and unchanged. Wrong, expired or unavailable-account codes show a prominent focused error with a registration link, without disclosing account existence separately. CAPTCHA, rate limits, billing eligibility and consent remain enforced.


### Account website layout

Account and administration pages share the `site_layout.py` navigation, signed-in identity and sign-out control. Administration uses cards for account lookup, balances, plan assignments, trial settings, invitations, groups and access requests. Existing preview/confirmation forms, CSRF checks and authorization remain in the route handlers. Hebrew pages retain RTL layout. Successful website sign-in and account registration keep the cloud-editor continuation for all eligible active accounts.

### Local operator account/cloud reset

The legacy `reset-owner-test-account.cjs` and `Reset-Test-Account.ps1` provide read-only compatibility preview. `Reset-Cloud-Test-User.ps1` runs `reset-cloud-test-user-local.py` and the shared `reset-cloud-test-user.py` sequence. Supabase/Azure credentials remain on the operator computer; no host credential files are created. `cloud-test-reset-control.py` performs scoped controller, Coder and OCR cleanup through authenticated Azure RunCommand. The guarded tool accepts only the two owner-approved addresses, refuses paid/admin/held/unsettled accounts, verifies immutable resource instances and deletion authority, and resumes partial completion. Under the owner's 2026-10-11 full-reset instruction, both test addresses receive removal of application account records, entitlements, settled accounting/audit history, web/Office records, invitations and trial redemptions/identity hashes. Previous registrations require completed local receipts and host ownership proofs; unknown UUID references roll back the database purge. OCR metadata/configuration and identity-bearing reset receipts are also cleaned; completion retains a non-identifying receipt. Auth deletion uses its Admin API. No schema migration is performed. Coder internal soft-delete records and provider logs/backups remain outside the purge; this is not erasure of every historical copy. Actual deletion is separate from ordinary idle compute release. See Billing 12 for the current operator contract.

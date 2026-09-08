> **Archived on 2026-09-06.** This is the dated implementation and rollout record of the Accounts and Billing track for 2026-09-05 and 2026-09-06. It is read-only history. The current verified state is in [Accounts and Billing — Verification Record](../Accounts_and_Billing/04_Execution_Evidence.md); open items are in [Accounts and Billing — Future Plans](../Accounts_and_Billing/Future_Plans.md). Never implement or repeat steps from this document.

# Accounts and Billing — Execution Evidence

## Objective and scope — 2026-09-05

Review and improve every stage, implement Accounts and Billing, run the complete
test matrix, produce Windows installation files, commit/push, and verify deployed
services before handing the application to the owner for testing. The owner
confirms this is a disposable, pre-distribution database; use a consolidated
baseline, not legacy-data migration machinery. Preserve the signed capability
catalog and server-only secrets when rebuilding. No project files are reset.

The owner's latest 2026-09-05 instruction explicitly defers Track B implementation
to a later paid release. The requested current deliverable is the complete free
beta: 2M embedding tokens per verified signup and manual owner replenishment;
no daily or weekly usage/spend cap. Optional cap settings are disabled, not
pending a budget decision. Users pay Codex/Claude directly. Company accounts (one payer, separate member
logins) were subsequently approved as an addition to the future payment plan,
not current implementation. Do not invent commercial terms or enable charges.
macOS and the explicitly deferred operations-at-scale features remain out of the
current Windows beta. Code, local verification and deployment are separate states.

### Owner-approved test identity reset — 2026-09-05

- The owner authorized deleting all existing EditorLM test users and confirmed
  the permanent deletion after the dashboard inventory showed exactly one user.
- Deleted that application identity through Supabase Authentication's supported
  dashboard action. A full reload showed an empty list and **Total: 0 users**.
- The Supabase organization/project administrator login was not deleted or
  changed. No project files, signed capability releases or server secrets were
  changed. This is evidence of Auth-user deletion, not a database-baseline reset
  or proof that every associated application record has been purged.
- Fresh registration must wait for the coordinated Accounts release. Its new
  verified identity requires an explicit audited administrator assignment;
  email/domain must never confer administrator rights automatically.

## A0 — Current evidence

- Starting commit: `5e73851` on `main`, one commit ahead of `origin/main`; clean
  worktree at the start. Existing local 1.4.3 packages cover capability work, not
  this Accounts and Billing implementation. Do not redistribute them as the final
  deliverable for this objective.
- Baseline release run: 298 Node tests passed; optional installed-Word and live
  database tests skipped; 48 managed-service Python tests passed. New accounting
  acceptance requires a real isolated database and concurrency checks.
- Initial live preflight, before the fresh cutover: skill service health reported
  catalog 21 against local 25, and the transport RPC returned `PGRST202`. The later
  verified replacement supplies the RPC; do not replay its historical migration.
  Managed-service rollout and authenticated hosted checks remain pending.
- Reviewed all five existing documents in this directory and the latest account,
  gateway, capability provisioning and SQL-test implementations.

### Pre-change writer and authority inventory

| Current path | Finding | Required replacement |
| --- | --- | --- |
| `create_editorlm_account_for_user` | Auth insertion activates invited users without waiting for verified email; writes allowance directly | Pending zero account plus verified insert/update activation and exactly-once ledger grant |
| Historical 1M / 2M allowance scripts | Direct balance edits; one can reduce balances | Excluded from fresh baseline; grants use ledger only |
| `reserve_embedding_request` | Entitlement-then-request locking; authenticated caller supplies amount | Trusted gateway computes exact normalized token count; keep atomic locking and duplicate protection |
| `reserve_embedding_recovery` | Missing active-account check; no request-content binding | Same authorization as normal dispatch, one uncharged recovery, server HMAC of normalized input |
| `complete_embedding_request` / `release_embedding_request` | Authenticated end users can call accounting RPCs directly | Revoke client execution; trusted backend-only settlement/release with explicit verified account identity |
| Edge Function missing usage | Substitutes reservation and debits it | No customer debit; unknown usage and separate cost estimate |
| Edge Function completion failure | Releases even after an uncertain settlement response | Reconcile request state; never redispatch or cancel a possibly committed charge |
| Client vs Edge token count | Client tokenizer plus padding; server bytes plus padding | Shared normalization and exact `cl100k_base`; literal special-token text and per-input token limits tested |
| Capability activation trigger | Already provisions missing skill rows on account activation, preserving disabled rows | Carry into baseline; A0H is not an unimplemented live repair |
| Account snapshot | Seven fields; empty result conflates absent/incomplete configuration | Keep fields and add explicit state/fault handling, balance/history |
| Admin/payment writers | Not implemented | Protected role + MFA operations and a single ledger posting path |

### Review corrections

- The plan must not promise that successful client preflight guarantees sufficient
  server balance: another window may spend/reserve before dispatch. Equal counts
  remove estimator disagreement; the transactional server decision remains final.
- Unknown provider usage cannot be called "full measured provider cost". Store
  usage as unknown, retain an explicitly estimated cost exposure for reporting
  and any explicitly enabled future spend cap,
  and never debit the customer using that estimate.
- Generic outage messages cannot promise "nothing was charged" after an uncertain
  settlement. That statement is valid for skill-only operations, not all gateway
  failures. Preserve and reconcile uncertain accounting state.
- Current beta scope excludes per-action MFA freshness, role management,
  cross-account repeat-grant identifiers, scheduled retention and weekly digests.
  Contradictory acceptance bullets must not reintroduce them implicitly.
- Supabase PKCE auth codes expire after five minutes. The product's 60-second
  application handoff is a separate one-use credential, not a configurable claim
  about Supabase's code lifetime.

### External contracts checked

- [OpenAI embeddings](https://developers.openai.com/api/docs/guides/embeddings):
  third-generation models use `cl100k_base`; input length must be token-bounded.
  Real provider usage comparison remains required; no provider call made yet.
- [Supabase PKCE](https://supabase.com/docs/guides/auth/sessions/pkce-flow) and
  [email OTP](https://supabase.com/docs/reference/javascript/auth-signinwithotp):
  email supports PKCE; exchange requires the initiating verifier and is one-use.
- [Supabase server credentials](https://supabase.com/docs/guides/getting-started/migrating-to-new-api-keys):
  separate user-authorized reads from privileged server actions. No privileged
  credential is permitted in the extension, browser or managed-skill service.

## Execution register

| Stage | Current state | Evidence still needed |
| --- | --- | --- |
| A0 | Writer/authority inventory, exact hosted cutover inventory, upstream Auth contracts and consolidated handoff verified | Hosted runtime configuration and integration |
| A0H | Superseded by capability provisioning; fresh-account integration passes locally | Fresh hosted account acceptance |
| A1–A2 | Consolidated baseline and paired gateway/client verified locally; 77 real PostgreSQL and 17 real Auth/PostgREST checks pass; owner-executed hosted cutover verified | Hosted signup/skills/credit checks and live provider comparison |
| A3 | Email and browser-bound handoffs, desktop callbacks and independent OAuth/MFA sessions verified locally | Production mail/configuration, Windows native round trips and remaining UI states |
| A4–A5 | Account/admin/MFA/closure pages, desktop states, legal holds, audit-safe manual retention and isolated backup/restore verified locally; operator procedure documented | Hosted/native acceptance, actual operator run and chosen backup arrangement |
| A6 | Disabled caps, operator controls, direct embedding mail, managed-read outages and opt-in Render deployment/rollback workflow tested locally; Resend domain verified and SMTP saved | Actual inbox delivery, installed-host outage acceptance, wider service alerts, CI activation and hosted deployment/rollback rehearsal |
| A7 | Not ready | Complete acceptance, new packages, commit/push, deployed smoke tests |
| B0 | Deferred to the paid release by owner | Prices, company allowance model, merchant/invoice/refund rules and test provider |
| B1–B3 | Future plan only; company accounts added | Payment posting, company membership/billing, lifecycle/reconciliation and separately approved live pilot |

Do not mark the overall goal complete from a subset of this register.

## Implementation and verification — 2026-09-05

### Database foundation

- Five fresh-schema modules under `gateway/supabase/baseline/` implement account
  provisioning, a single ledger writer, worker-only request accounting, reduced
  administrator operations, closure, managed-capability authorization and the
  account service's separate encrypted flow/session store.
- Verified signup grants once; invites override rather than add to the grant.
  Missing configuration is an error, not a zero balance. Disabled skills remain
  disabled across replay. Credits do not expire.
- Holds, dispatch and completion use an attempt UUID. A timed-out operation cannot
  release or settle a replacement attempt. Recovery is uncharged and bound to the
  original account/input using a server HMAC with a retained key identifier.
- Missing usage and malformed vectors preserve provider-cost evidence but produce
  no customer debit. Definite HTTP rejection can release once; HTTP 5xx and network
  ambiguity retain reconciliation state. In-flight work settles while paused or
  suspended. Account closure waits for uncharged recovery too.
- No production schema has been replaced. The historical migration chain remains
  checked in pending the consolidated baseline/deployment step. Do not deploy the
  new gateway against that old chain.

### Exact counting and transfer boundaries

- `src/gateway/embeddingInput.ts` is the one normalization/validation contract.
  `build-embedding-edge.cjs` mechanically builds the Edge module and packages the
  pinned `@dqbd/tiktoken@1.0.22` lite WASM and `cl100k_base` ranks as JS modules.
  Generated artifacts are checked against their sources; no startup download or
  Docker/static-file loader is needed. The upstream MIT notice is included.
- Counting uses ordinary text encoding, including literal special-token spellings;
  line endings and trimming match across runtimes. Lone surrogates are rejected.
  `inputTokens` replaces the misleading estimate name throughout local quotes,
  chunks and tools. No padding or language multiplier remains.
- A Deno 2.9.6 stress check of the old 32-chunk batch took about 3,841 ms for
  224,032 tokens. [Supabase allows 2 seconds of CPU per request](https://supabase.com/docs/guides/functions/limits).
  Automatic transfers now contain at most 8 chunks, 8,000 UTF-16 code units per
  chunk and 24,000 per request, with the provider's 8,192-token input limit still
  enforced. The approved source scope is unchanged and split across more requests.
  A near-boundary three-chunk Unicode fixture counted 23,997 tokens in about 525 ms
  locally. Hosted CPU/memory verification is still required; this is not a hosted
  performance guarantee.
- Token-aware local splitting preserves surrogate pairs and source-line/page
  provenance. Every successful batch is durably checkpointed before the next.
- Gateway results distinguish nullable provider usage, its basis and customer
  charged tokens. Unknown usage stays null through the bridge and SQLite, not a
  fabricated measured zero. Local index schema 5 targets new projects; older
  pre-release indexes are rejected without modifying their source files.

### Test evidence and boundaries

- `npm test`: **311 passed, 2 optional skipped, 0 failed**. The skipped checks are
  deployed end-user RPC denial and installed-Word rendering. The Windows DPAPI
  test passed outside the restricted sandbox using a disposable test key; the
  production signing key was not accessed or changed.
- `npm run test:accounts-db`: **54 passed** on portable PostgreSQL 17.11, listening
  only on `127.0.0.1:55439`. The script creates and drops only its own random test
  database. Real transactions, roles and concurrent sessions are exercised; Auth
  helper functions are a local fixture, not a claim of live Supabase Auth coverage.
- Deno: **18 passed**, using `deno test --no-config --no-npm --no-remote
  gateway/supabase/functions/embedding-gateway/handler_test.ts`. The real WASM runs
  without network permission. Auth, PostgREST and OpenAI responses are injected
  fixtures; no provider usage was purchased by this run.
- Python managed service: **48 passed, none skipped**, using the existing test
  virtual environment. The nested default-Python run in `npm test` skips optional
  dependency cases; the separate full run covers them.
- Added `.github/workflows/accounts-billing.yml` for source parity, client/Edge
  contracts and a fresh PostgreSQL cluster without Docker. The workflow is not yet
  pushed or observed running on GitHub.
- No new installer, commit, push or deployment has been made during this work.
  Existing 1.4.3 artifacts do not contain these changes.

### Authentication and completion — verified locally

- Built upstream Supabase Auth **v2.196.0** with portable Go **1.27.1**, without
  Docker. The Windows-only test build removes the Unix `SO_REUSEPORT` listener
  option in `cmd/serve_cmd.go`; authentication, HTTP handlers and persistence are
  unchanged. The source archive SHA-256 is
  `11c77d3b64c5bb88517ba0e207cfab1494dbc21a3f656ea4917dd507261df12c`.
  CI builds the unmodified upstream source on Linux. No test binary is packaged.
- `npm run test:accounts-auth`: **14 passed** using real GoTrue, its own Auth
  schema, PostgreSQL, PostgREST, a loopback SMTP sink and the product FastAPI HTTP service.
  Each run creates/deletes only its random test database and restricted login
  role. No real email, production credentials or provider charges are involved.
- The real raw OTP test confirmed that SDK-shaped `options.email_redirect_to`
  was ignored. The new adapter sends `redirect_to` in the query and PKCE fields
  at the top level. The extension now calls the account service, not raw OTP.
- Desktop state/verifier remain in `SecretStorage`; only state/challenge leave
  at initiation. The native callback contains state and a 60-second opaque code,
  never access/refresh tokens. The server requires the original verifier and
  consumes the handoff under a row lock before the Auth exchange. An uncertain
  exchange requires a fresh sign-in and never replaces old desktop credentials.
- The completion page first says to continue in EditorLM. It claims success only
  after the provider exchange and verified-user check have finished. It removes
  code-bearing query parameters through a redirect to a cookie-bound clean page.
  Secure/HttpOnly/SameSite cookies, CSRF/origin checks, body limits, no-store,
  no-referrer and CSP apply. Validation/transport errors do not echo credentials.
- `005_account_web.sql` grants the account service only its own encrypted state
  tables. Startup rejects database creation/role-management authority, Auth-user
  writes, balance writes and accounting/admin RPC authority. Provider config also
  rejects service-role/secret keys supplied as a publishable key. Database TLS is
  required by the production entry point.
- AES-GCM records bind ciphertext to its purpose and row identity, support retained
  encryption keys, and never store plain access/refresh tokens. The schema permits
  non-timeboxed browser sessions. Browser cookies are opaque, HttpOnly/Secure,
  SameSite=Lax and host-only, with browser-limited persistence renewed on account
  visits. Clearing or expiring browser storage requires a new desktop handoff;
  the service imposes no inactivity deadline on the stored Auth session.
- Real OAuth tests proved that an operator-registered confidential account-web
  client can obtain a separate session with the same verified user, without a
  second email or Auth-admin credential. Desktop/browser refreshes are independent.
  Prior-consent auto-approval and actual TOTP enrollment/verification also work;
  the resulting MFA session passes the protected administrator RPC. OAuth client
  registration was performed only in the local test service.
- Sign-in, sign-out and refresh now share the desktop's cross-window lock. Tests
  cover a sign-out/replacement racing refresh, wrong-profile callbacks and failed
  exchanges preserving existing credentials. Fourteen focused Node checks pass,
  including purpose-specific browser state and confirmation outside the lock.
- A local one-minute resend guard preserves the first pending verifier instead of
  replacing it before the server accepts another email. Server limits commit
  rejection counts and return a generic `429`/`Retry-After: 60`, never a false
  email-sent confirmation. Uncertain send failures tell the user to check the inbox
  before retrying; no automatic resend is issued.
- Account service unit/HTTP tests: **64 passed**. These complement, not replace,
  the real Auth test above. Full managed-service tests remain **48 passed**.
- Playwright inspected the real completion rendering in English at 1280×800 and
  Hebrew at 390×844. One primary button, correct RTL, no horizontal overflow and
  no console errors were observed. Screenshots are local under
  `output/playwright/account-completion-en.png` and
  `output/playwright/account-completion-he-mobile.png`. This used synthetic state;
  it did not test native VS Code launch or actual inbox delivery. The browser and
  preview server were closed afterwards.
- `.github/workflows/accounts-billing.yml` now includes the Python service tests
  and real Auth/SMTP/HTTP suite. The edited workflow has not yet run on GitHub.

### Browser handoff and account page — verified locally

- `browserLinkState.ts` uses a separate SecretStorage key and callback purpose.
  Start returns only state/challenge. New-browser confirmation needs its bound
  cookie, the original verifier, the same verified user and a matching six-digit
  number approved in EditorLM. Confirmation never holds the desktop refresh lock
  while waiting for the user. Sign-out/replacement clears pending browser proof.
- Parent/child records lock in a consistent order. Confirmation claims the flow
  before OAuth issuance, so duplicate requests or a lost response cannot mint a
  second session. Finish consumes its candidate once and sets only the opaque
  browser cookie; no access/refresh token or verifier is returned in HTML/URLs.
  Authenticated same-user browser visits reuse their own session without another
  confirmation and adopt the language selected in EditorLM.
- Browser refresh rotates under its own row lock. New credentials commit before
  an independent user lookup can fail. Network/client-configuration failures keep
  recoverable credentials; a definitive invalid grant removes the session. Stale
  lookup failures cannot erase a concurrent refresh/MFA update. Browser sign-out
  revokes only that browser session, not the desktop session.
- `/account` uses a fixed, publishable-key, user-bearer PostgREST adapter with an
  explicit RPC allowlist. It shows available/reserved/used tokens, dated history
  with bounded pagination, one pending credit request and browser sign-out.
  Missing/inconsistent responses and outages never become zero balances. Mutations
  require same-origin forms and CSRF; uncertain credit-request retry retains its
  operation ID. No payment prices or credit-display ratio have been invented.
- The real HTTP test follows browser binding, simultaneous confirm/finish calls,
  independent OAuth issuance, account-page read and credit-request write. It then
  reuses the cookie and refreshes the unchanged desktop session. Real PostgREST
  rejects tampered JWT claims, direct balance-table writes and admin reads without
  MFA; actual TOTP-elevated Auth credentials pass the protected admin RPC.
- Local API runtime: upstream **PostgREST 16.2**, official Windows archive SHA-256
  `f27c3fd12bb6f3a2ff6f7b3283d4fe63ef2a74f718c030cdd387f768ceb15ab9`.
  Its `LIBPQ.dll` dependency comes from the already verified portable PostgreSQL
  directory on the test process's PATH only. No Windows service, permanent PATH
  change or Docker is used. CI pins the official Linux archive and checksum too;
  the edited workflow still awaits a real GitHub run.
- Playwright inspected the handoff and account page in English desktop and Hebrew
  at 390×844; the account page also received a dark-theme check and a link-contrast
  correction. No horizontal overflow or browser console errors were observed.
  Screenshots: `output/playwright/account-browser-en.png`,
  `account-browser-he-mobile.png`, `account-page-en.png`,
  `account-page-he-mobile.png` and `account-page-he-dark.png`. These are real
  rendering with synthetic data, not proof of native VS Code or production TLS.
- Desktop states, stale balances and usage-basis history are covered below.
  Manual retention/legal holds are covered below. Hosted/native acceptance remains;
  this is not yet a complete or deployable Accounts/Billing release.

### Administrator and closure pages — verified locally

- `/admin` checks the verified account and current protected role before showing
  even its setup page. Target lookup and mutations separately require actual
  Auth `aal2` in SQL. Revoked roles fail on the next request; direct POSTs cannot
  bypass MFA. Every form enforces same-origin submission and CSRF.
- Token grants/removals and account/skill pauses require a reason and stable
  action ID. The ledger/audit transaction binds retries to the actor, target,
  amount and reason. A successful grant resolves the current credit request;
  replay cannot resolve a newer request. Uncertain HTTP responses preserve the
  same action and never fabricate balances from missing data.
- MFA enrollment reuses its five-minute pending setup; verification attempts are
  limited per account across browser sessions in separately committed counters.
  Setup keys now use a separate encrypted, expiring record, not the remembered
  browser session. Expired keys cannot be read or verified and are removable by
  bounded cleanup even if the user never returns. Ordinary email login is not a
  recovery bypass.
- **Real integration defect fixed:** GoTrue's authenticator SVG was 321,600
  characters, exceeding the old generic 128KB HTTP and 50KB QR limits. Enrollment
  alone now permits a bounded 1MB response. SVG bytes are bounded at 512KB and
  losslessly compressed to at most 24KB before the existing encrypted 64KB session
  envelope. Display uses bounded decompression and an image data URL; no QR file,
  new dependency, external script or relaxed generic-response limit is needed.
- `/account/close` requires the account holder's explicit credit-cancellation
  approval. Changed balances require a fresh review. Pending/uncertain closure
  retains the approved action/balance; it no longer misleadingly offers “Keep
  account” after closure has already begun. Missing/inconsistent closure data
  cannot be displayed as a successful closure.
- The administrator only records Auth cleanup after user-confirmed closure,
  provider-side deletion and typed target-ID confirmation. SQL checks the actual
  absence of Auth identity before recording completion; it never deletes Auth
  tables or starts another user's closure. A local API deletion verifies this
  explicit beta operator step, not an automated production Auth-admin adapter.
- `npm run test:accounts-auth`: **13 passed**, against real local GoTrue, SMTP
  sink, product HTTP routes, PostgREST and PostgreSQL. New checks cover MFA setup
  and the large rendered SVG, simultaneous repeated grants with one ledger/audit,
  credit-request resolution, removals, account/skill pauses, role revocation,
  concurrent closure, typed cleanup and real Auth deletion. All accounts are
  synthetic; test services and their disposable database are cleaned up.
- Playwright inspected English desktop (1280×900), Hebrew narrow-screen
  (390×900) admin/MFA/closure pages and dark Hebrew admin. No horizontal overflow,
  broken fixture images or console errors/warnings. Visual review led to compact
  status spacing, translated Hebrew account states, wrapping long identifiers
  and a My Account return link on MFA. Screenshots are under `output/playwright/`:
  `account-admin-{en,he,he-dark}.png`, `account-mfa-{en,he}.png` and
  `account-closure-{en,he}.png`. The layout-only QR is visibly marked TEST; real
  factor/SVG behavior is covered separately by the Auth integration, not claimed
  from that placeholder. No production authenticator secret was captured.
- Invalid token amounts now produce a correctable form error instead of a false
  service-outage message. The 59 unit/HTTP tests also cover secret-safe errors,
  repeated failed MFA attempts, expiring setup, forged CSRF and conflicting data.

### Desktop balance and usage details — verified locally

- The shared account snapshot parser requires all seven RPC fields with exact
  nonnegative integer amounts, coherent arithmetic and the approved model. Missing
  fields, coercible strings and configuration faults never become zero balances.
  Invited, suspended, closing, deleted, absent and unavailable are distinct states.
- The panel keeps a credential-bound, memory-only display snapshot. Sign-out and
  native SecretStorage changes invalidate it; an earlier in-flight response cannot
  overwrite a newer balance or expose another account's balance. This display
  cache is never used by `getAllowanceSnapshot` to authorize work.
- A successful changed balance notifies the panel; identical reads do not create
  a refresh loop. The displayed snapshot requests one refresh on expiry. An outage
  shows its last-updated time and a clear stale warning, without repeatedly polling
  while stale. Account options and detailed amounts are collapsed; My Account is
  visible. The initialized panel retains the prominent agent direction and does
  not select a workflow stage.
- Refresh now removes credentials only for explicit Auth session/token rejection
  codes. A generic 400/401 or deployment/API-key problem preserves the session for
  retry. Malformed refreshed tokens and coerced/fractional lifetimes are rejected.
  Existing shared ownership and compare-and-set protections remain.
- `/account/usage` is linked from My Account, leaving technical detail off the
  main balance screen. Its read-only `get_editorlm_usage_history` RPC is scoped by
  the authenticated identity. It includes measured and unknown provider usage,
  uncharged recovery/anomalies and exact customer charges without zero ledger
  entries. `(completed_at, request_id)` pagination handles equal timestamps.
  No source text, input fingerprints, arbitrary target ID or provider secret is
  returned. Price version/rate and decimal cost are historical per-request data;
  a later configuration change cannot rewrite them. Cost details are collapsed,
  explicitly not an extra customer charge, and unknown usage is never shown as
  measured zero. Hebrew timestamps use an isolated left-to-right span.
- Latest verification: **311 Node tests passed, 2 optional skipped; 64 account
  service tests; 54 PostgreSQL checks; 14 real Auth/PostgREST/HTTP checks; 48 managed
  service tests; 18 offline Deno checks**. All required local suites passed. Usage
  integration creates synthetic uncharged work through the actual worker RPCs,
  then renders its unknown usage through real authenticated browser and REST paths.
- Playwright inspected the actual product panel HTML at 320×820 for active, zero,
  stale, paused and signed-out states, plus the free-beta consent page. Details
  expand correctly. Usage pages were inspected at 390×900 in English, Hebrew and
  dark Hebrew; no horizontal overflow or console errors/warnings. Screenshots:
  `output/playwright/desktop-account-{active,zero,stale,paused,signed-out,consent}.png`
  and `account-usage-{en,he,he-dark}.png`. Fixtures contain synthetic data only;
  these checks do not replace hosted HTTPS or native Windows acceptance.
- No new release, commit, push, production secret or deployment was made. Docker
  was not started. The separately approved Auth test-identity deletion is recorded
  above. Next implementation: operational safeguards and the coordinated
  deployment/release gates.

### Manual retention — verified locally

- Added `006_manual_retention.sql`: operator-only legal-hold set/release,
  read-only eligibility preview and an explicitly confirmed, single-account
  purge. Runtime roles cannot execute these operations. Dry-run is the default.
- The purge checks the original UTC calendar-year deadline, completed Auth
  cleanup, closed/zero/reconciled balance and absence of unsettled work,
  unresolved incidents and cross-account ledger references. Paid accounts remain
  excluded until their deferred lifecycle is implemented. An overdue hold review
  does not release the hold.
- `npm run test:accounts-db`: **54 passed** on the isolated PostgreSQL runtime,
  including due-date/leap-year boundaries, concurrent hold/purge serialization,
  repeated atomic purge and preservation of other accounts and signed packages.
  The first run exposed a Windows newline-only test assertion mismatch; the
  corrected assertion and complete rerun passed. No live account retention purge
  was run, and Docker was not used.
- Annual audit cleanup now preserves separate minimal operation receipts for
  existing accounts. Request fingerprints bind original actor/target/action/reason;
  old access and hold actions cannot reapply after a newer action, and a grant
  retry cannot duplicate credit or recreate an expired audit. Free-account purge
  retires the account's old receipts with its accounting data. Orphan receipts
  expire one year after their action unless their remaining audit is held.
- Operational cleanup is bounded to 1–1,000 rows per category, defaults to dry-run,
  skips locked records and audits actual deletion counts atomically. Tests cover
  concurrent flow renewal, retry results, no retention-clock reset and audit
  failure rolling back both cleanup and its receipt. Active balances, unsettled
  work, current rate windows and remembered browser sessions remain untouched.
- Unresolved incidents can record a review owner, reason and deadline; partial
  or invalid review assignments fail. Updating a review does not rewrite the
  incident's creation date. Open incidents still block account purge even after
  a review deadline passes. A6 owns the separate review/notification workflow.
- The separate MFA setup record, five-minute expiry and session-specific removal
  pass the **64** account-service tests. All **14** real Auth/PostgREST/HTTP checks
  pass with all six modules, including removal of encrypted account web records
  after confirmed provider Auth deletion. Full Node tests remain **311 passed,
  2 optional skipped**; managed Python **48 passed**, offline Deno **18 passed**.
- Added [the executable manual procedure](../Accounts_and_Billing/05_Manual_Retention.md), indexed in
  `Docs/Repository_Context.md`. The signed-in Supabase dashboard reports no
  scheduled backups on the current Free plan and no enabled point-in-time
  recovery. No plan or setting was changed. This does not establish provider
  internal-log/backup retention; the document explicitly records that limitation.
- A5 hosted acceptance still requires the chosen backup/export arrangement and
  an authorized operator run against the coordinated deployed baseline. Local
  tests do not establish production cleanup or recovery.

### Authentication deployment contract and remaining gates

- Do not publish this extension until the account service and coordinated database
  are deployed. The old token-bearing callback was removed outright, as approved
  for this pre-distribution application; the new service is not live yet.
- Read-only hosted `/auth/v1/health` returned **GoTrue v2.196.0**, matching the
  upstream version used locally. This does not verify hosted OAuth/SMTP settings.
- Use `gateway/account-service/main.py` with `uvicorn main:app --host 0.0.0.0
  --port <host-port> --no-access-log`. Verify platform/proxy access-log redaction as
  well; suppressing Python access logs alone does not control the hosting layer.
- Required server configuration: `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`,
  `EDITORLM_ACCOUNT_DATABASE_URL` (separate least-privilege login, TLS),
  `EDITORLM_ACCOUNT_ACTIVE_KEY`, `EDITORLM_ACCOUNT_ENCRYPTION_KEYS` (JSON map of
  retained base64-encoded 32-byte keys), `EDITORLM_ACCOUNT_RATE_KEY` (base64 secret,
  at least 32 bytes), `EDITORLM_ACCOUNT_OAUTH_CLIENT_ID` and
  `EDITORLM_ACCOUNT_OAUTH_CLIENT_SECRET`. These are not the capability signing key.
  No production keys have been created or changed during these tests.
- Enable/configure the provider's OAuth-server feature with authorization path
  `/oauth/consent`, disable dynamic client registration, and register only the
  fixed callback `https://app.editorlm.com/auth/browser-complete`. The account
  service pins that client, callback, origin and `email profile` scope. Record
  the production provider configuration and beta-feature support before release.
- Still required: hosted operational cleanup verification; SMTP templates and delivery;
  HTTPS/native Windows/profile/cold-start tests and hosted log inspection. Current HTTP
  tests manually carry a Secure cookie over loopback and therefore are not proof
  of production HTTPS or browser cookie handling.

### Remaining decisions and next implementation

- Complete production Auth configuration, deploy manual retention and configure
  operational alerts. Assemble the deployable fresh baseline with signed catalog
  publication preserved. Verify real provider usage against the exact counter.
- The owner's latest 2026-09-05 decision defers payment implementation to a later
  release. Deliver the free Windows beta to friends/company testers with 2M
  embedding tokens and manual admin replenishment. Users pay Codex/Claude
  directly. Checkout stays disabled; exact token display needs no priced-credit
  ratio. Commercial questions no longer block this release.
- Complete all A0–A7 gates with actual evidence. B0–B3 remain documented future
  work, explicitly deferred by the owner rather than reported as implemented.

### No daily/weekly caps and beta operations — 2026-09-05

- The owner explicitly disabled **both** daily and weekly usage/spend caps. The
  earlier 5 USD rolling-week backstop is superseded. The fresh baseline stores
  `NULL` for both optional caps; no budget is required to enable signup. Normal
  usage stops at the user's token balance and resumes after manual replenishment.
- Added `007_operations.sql`: operator-only configuration, explicit audited first
  admin assignment, manual pause/resume, optional numeric spend caps and UTC
  recovery-anomaly records. Neither runtime roles nor a claimed admin UUID can
  execute the private operator functions. Checkout cannot be enabled by this API.
- Disabled caps bypass spend-history scanning. When explicitly enabled, their
  checks serialize pending estimated exposure and new dispatch; settlement still
  completes while paused. Clearing a cap does not silently resume service.
- Renamed the recovery setting to `recovery_alert_basis_points`: 2% is an alert
  threshold, not a daily usage cap. Exact 2%, above-threshold account/aggregate,
  unknown estimated recovery, zero-charged days and UTC-session independence are
  covered. Alerts do not debit credit or pause normal work.
- Review found service-wide configuration/resume receipts had no account target
  and would have expired with orphan receipts. They now carry a service-lifetime
  marker so annual audit cleanup cannot let an old retry re-enable a cap or undo
  a newer pause. Other account/retention receipt rules are unchanged.
- `npm run test:accounts-db`: **63 passed**, including full 2M-token exhaustion,
  manual replenishment, disabled caps despite synthetic exposure above the former
  backstop, optional daily/weekly controls, concurrent dispatch, bootstrap/audit
  atomicity and replay safety after annual cleanup. No real provider call/spend.
- `npm run test:accounts-auth`: **14 passed** with all seven modules, using real
  local GoTrue, SMTP sink, PostgREST, HTTP and PostgreSQL. No Docker or external mail.
- `npm test`: TypeScript build passed; **311 Node tests passed, 2 optional tests
  skipped**. The nested default-Python managed-service check skips 21 optional
  dependency cases; the earlier dedicated-runtime result remains separately
  recorded, not presented as rerun here. `git diff --check` passed.
- Updated policy, roadmap, deferred operations and retention documentation; added
  [Beta Operating Controls](../Accounts_and_Billing/06_Beta_Operations.md) and indexed it.
- The owner confirmed no existing sender and selected **Resend Free**. Official
  [email quotas](https://resend.com/docs/knowledge-base/account-quotas-and-limits)
  and [Supabase SMTP integration](https://resend.com/docs/send-with-supabase-smtp)
  were checked. Its 100/day and 3,000/month email allowance is separate from
  embedding tokens and shared by sign-in and alerts. Account/domain/credentials,
  direct alert delivery and real inbox checks are still pending.
- These are local changes, not a deployed release. No new release files,
  production configuration, commit or push were made for this update.

### Direct alerts and approved sender-domain setup — 2026-09-05

- Added `008_direct_alerts.sql` and `incidentMail.ts`, called after the embedding
  result/settlement is fixed. Only a trusted worker claims server-generated
  incidents for an exact account/request scope; ordinary users and account-web
  cannot choose a recipient, submit metrics or mark a notification accepted.
- A bounded Resend attempt uses a fixed endpoint, server-only sender settings,
  allowlisted metadata, no redirects and no arbitrary exception logging.
  Provider acceptance, rejection, unknown outcome and quota suppression are
  distinct. Acceptance does not mark inbox delivery or resolve the incident.
- Direct attempts are retained by the supported hosted background mechanism;
  there is no outbox, scheduler or automatic retry. A process crash can leave an
  `attempting` row for operator review. Email failures never alter settlement.
- The private counter permits 20 embedding-alert emails per UTC day to preserve
  part of Resend Free capacity for sign-in. This is an email safeguard, not an
  embedding allowance or daily/weekly spend cap. Suppressed incidents remain
  visible and new valid embedding calls still work.
- Review correction: aggregate alerts now retain their triggering account/request
  for scoped delivery. Those references participate in legal holds and account
  purge so an account deletion does not leave its notification association behind.
- Checks: **68 real PostgreSQL tests**, **14 real local Auth/SMTP/PostgREST/HTTP
  tests**, **24 offline Deno gateway tests**, and **12 Node gateway/security
  checks passed**. SQL tests cover concurrent claims, role denial, spoofed scope,
  delivery-versus-acceptance, conflict-safe receipts, quota suppression and UTC
  reset without balance drift. Deno tests cover transport failures, oversized
  responses, metadata injection, fixed recipients and background completion.
- The owner created the Resend account, explicitly approved registering
  `notify.editorlm.com`, then explicitly approved its three DNS records. Added
  only the DKIM TXT plus `send.notify` SPF TXT and bounce MX in Cloudflare.
  Inventory changed from one record to four; the existing managed-service CNAME
  remained intact. No other domain, root DMARC, root MX or receiving setting changed.
- Resend domain ID: `bdc4d0a8-4f14-4537-a4ff-a9a50c029d8b`, region
  `ap-northeast-1` (Tokyo). The verification check was initiated and showed
  **Pending** at the last observation; DNS responses already expose the records.
  This is not yet proof of verified sending or real message delivery.
- No Resend API key was created/read, no external test email was sent, and no
  Supabase SMTP or accounting-service configuration was changed in this step.
  Direct embedding alerts are locally tested; broader service alerts, production
  key setup, real delivery, coordinated deployment and release remain incomplete.

### Verified sender and SMTP preparation — 2026-09-05

- A subsequent Resend dashboard observation showed **Verified** for
  `notify.editorlm.com`, its DKIM TXT, SPF TXT and bounce MX. The dashboard
  recorded the domain verification at 15:48. This supersedes the earlier pending
  observation, but does not establish inbox delivery.
- The owner explicitly approved preparing Supabase SMTP as **EditorLM** from
  `signin@notify.editorlm.com`, with the owner entering the secret directly.
  Prepared the existing project's custom SMTP form using the official Resend
  settings: `smtp.resend.com`, port `465`, username `resend`. Kept the existing
  60-second per-user interval; this is an email resend guard, not a token cap.
- No key was created or read, and **Save changes was not clicked**. Custom SMTP
  is not claimed as deployed. The owner must supply a scoped sending key in the
  password field and save; real delivery still requires a separate check.

### Atomic deployment handoff and permission review — 2026-09-05

- Added `scripts/prepare-accounts-baseline.cjs`: one offline transaction for all
  eight modules, plus the five existing signed `1.4.0` capability publications.
  It reuses the real signature/asset verifier, refuses changed inventories and
  does not replace signed bytes, reset data, assign an admin or enable signup.
- Added empty-Auth/application-schema checks, account-web role checks, bounded
  locks, post-install disabled-flag checks and a private source-fingerprint
  receipt. Concurrent installation commits once; replay refuses the installed
  schema instead of resetting anything. A late exception rolls everything back.
- Both real-database suites now execute this exact assembled baseline, replacing
  their separate module loops and manual unsigned SQL fixture publication.
  `npm run test:accounts-db`: **74 passed**. New coverage includes non-empty Auth,
  unrelated tables/functions/types, unsafe Auth reads, rollback, concurrency,
  exact signed-envelope preservation and restricted installation-receipt access.
- The first rejection test exposed an early-stdin-close crash in the test
  harness. Both SQL runners now preserve psql's actual error instead of crashing
  on pipe EOF. The one orphaned local test database was inspected (one synthetic
  preflight identity, no application tables or other sessions) and removed by its
  exact name. No production database or user data was involved.
- Added **8 offline handoff tests** for reproducibility, overwrite refusal,
  modified SQL/metadata, forgotten modules/packages, wrong package identities,
  corrupt signatures/assets and portable line endings. CI prepares/checks a
  handoff and runs those tests plus the assembled real-database suites.
- Prepared and verified `.test-runtime/accounts-deployment-20260905/`:
  `accounts-baseline.sql` and `accounts-baseline.manifest.json`.
  Source fingerprint: `c9cc3290a82636ba2d5d518616ac3a89b9f86156add2c64aa820027088ea617a`.
  SQL SHA-256: `80db8b58ee14fd4ca4a3fc5bdffc177afd432a6ac534c0e936a44872092bad34`.
  These are offline artifacts, not a hosted deployment or installer.
- Additional review correction: the account-service authority check had checked
  Auth UPDATE and selected writer RPCs, but could miss read-only Auth credentials,
  other business-table permissions or NOINHERIT role escalation. Startup now
  rejects any direct non-extension Auth/business table access, public application
  RPC access, extra role membership, replication/elevated attributes, schema
  creation/private-schema access and session-user mismatch. It also requires
  effective CRUD authority on both encrypted web-store tables.
- `npm run test:accounts-auth`: **15 passed**, including ten actual privilege
  variations, recovery after each revocation, and all email/OAuth/MFA/account-page
  flows. Dedicated-runtime Python suites: **64 account-service** and **48 managed-
  service** tests passed without skips.
- `npm test`: TypeScript build passed, **319 Node tests passed, 2 optional checks
  skipped**. The initial sandbox run could not use Windows DPAPI; the approved
  local-permission rerun passed using a disposable test key, not the production
  signing key. The nested default-Python run still skips 21 dependency cases;
  the separate 48-test runtime run above covers them. `git diff --check` passed.
- Added and indexed [Fresh Database Deployment](../Accounts_and_Billing/07_Fresh_Database_Deployment.md).
  Hosted teardown/rollout, real email delivery, wider operational alerts, Windows
  acceptance, new release artifacts, commit and push remain incomplete.

### Owner SMTP entry — verification incomplete

- The owner reported creating a Resend key and completing the SMTP settings.
  A subsequent browser observation showed SMTP enabled, sender name `EditorLM`,
  host `smtp.resend.com`, port `465` and interval `60`. No secret was revealed,
  copied or saved by the agent. Sender-email/username values were not exposed in
  the accessibility output, so their persisted values are not claimed verified.
- Auto-review blocked reloading the editable form to avoid discarding a possibly
  unsaved key. No workaround was attempted. Asked the owner whether Save produced
  a success message; persisted configuration and actual delivery remain unproved.

### Native account-service launch preparation — 2026-09-05

- Added `gateway/account-service/serve.py` for the native hosted Python runtime:
  fixed production app, validated platform port, no shell interpolation, no
  request/access logging and no forwarded-header trust. Secure cookies and URLs
  retain the configured canonical origin. No Docker was started or installed.
- Added three launcher checks. The complete dedicated Python account-service
  suite now has **67 passing tests**; this does not replace the separately
  recorded **15 real Auth/PostgREST** integration checks.
- Read Render's official native FastAPI and Free-plan documentation. A second
  Free service shares the workspace's 750 running hours, sleeps after 15 idle
  minutes and can take about a minute to wake. Hosting choice/creation remains
  unapproved; asked the owner whether to use Free for this beta or first review
  always-on pricing. No new service, DNS entry, paid plan or secret was applied.

### SMTP save, hosting decision and managed-read errors — 2026-09-05

- The owner confirmed successful SMTP saving and approved Render Free for the
  new account service. A subsequent safe reload showed SMTP enabled, expected
  server/name/port/interval and Save changes disabled. The owner's screenshot
  confirms the intended sender and `resend` username. The key remained hidden;
  no test mail has been sent, so delivery and key validity remain unverified.
- Render's live dashboard shows one existing service, `editorlm-managed-service`,
  on **0.5c-512mb**, Frankfurt, with deployed revision
  `d7355ab324d2246964c1cdf2d9f36311f21d1543`. The local original Blueprint still
  says Free. This configuration drift must not silently downgrade the live
  service. No live configuration was changed.
- Added separate `render-accounts.yaml`: new Free native-Python account service,
  canonical domain, health check, manually gated initial deploys and exactly the
  eight server configuration fields consumed by the production factory. Added
  `.python-version` for the tested 3.12 series. It is preparation, not deployment;
  source push, fresh database/restricted login, OAuth and secret placement remain.
- Implemented scoped English/Hebrew managed-read outage messages for skills,
  project workflow, tool guidance and schedule lookup. Fetch, timeout, stream and
  HTTP 408/5xx failures no longer expose transport diagnostics. The bridge uses
  the setup locale and preserves that message through MCP. A typed read-only
  boundary prevents embedding errors or spoofed server codes from acquiring the
  no-charge promise. Authorization/rate/validation errors are not relabeled.
- TypeScript compile and the targeted client/security/bridge suite passed:
  **29 tests**, including nine new outage-matrix checks. A hosting configuration
  test and CI coverage were added afterward. The combined deployment/error
  checks passed **25 tests**; the full `npm test` rerun compiled successfully and
  passed **329 tests**, with **2 optional skips**. The nested default-Python
  managed-service check retains its 21 dependency skips; this turn did not rerun
  the separately recorded complete Python/database suites. `git diff --check`
  passed. No installer, commit, push or server deployment was performed.
- A new Supabase SQL editor opened a blank query. Its UI accepted text only with
  a reported verification failure; accessibility exposed a trailing excerpt,
  not the complete query. Auto-review therefore blocked Run. No query executed
  and no workaround was attempted. Added the explicit read-only
  `scripts/accounts-deployment-inventory.sql` for an operator handoff. The query
  editor may contain unsaved inventory text; replace it with the complete file
  before running. Exact hosted inventory and teardown approval remain gates.

### Hosted old-schema inventory and read-only follow-up — 2026-09-05

- The owner ran the inventory manually and supplied the result: **zero Auth
  users**, eleven old public tables, twelve old public functions and
  `on_auth_user_created -> create_editorlm_account_for_user()`. No `editorlm*`
  schema or migration-history table was reported. This is owner-provided SQL
  evidence of the remaining old schema, not evidence of empty application data
  or a deployed Accounts baseline.
- Corrected the inventory's PostgreSQL internal-character concatenation with
  explicit text casts. Removed the direct dependency on the optional
  `supabase_migrations.schema_migrations` relation; `to_regclass` now reports
  absence safely. The whole file passed read-only PostgreSQL tests both with and
  without that table. No schema/history table was created on the hosted service
  to hide the error. The owner was instructed to replace the entire query after
  the separate syntax error; its editor contents were not independently seen.
- Added `scripts/accounts-legacy-data-check.sql`, scoped to the confirmed old
  schema. It reports counts, outstanding reservations, configuration, catalog and
  release statuses, whole-envelope JSONB fingerprints, application types and
  EditorLM role metadata. It returns no user email, credentials or signed
  payload. Its output still needs owner execution and comparison before teardown.
- The real database harness now loads the historical schema only into its own
  disposable localhost fixture and runs the actual follow-up file in a read-only
  transaction. Tests cover empty Auth, an invitation and reserved request,
  inactive/revoked releases, exact signed-envelope fingerprints and private-field
  exclusion. The production deployment remains the fresh baseline, not this
  historical test fixture. **Eight deployment/inventory checks passed**, followed
  by the full **76-check PostgreSQL suite** with no failures. `git diff --check`
  also passed. The first new harness run needed Windows CRLF normalization when
  parsing psql output; the SQL itself executed successfully.
- Rechecked the existing offline handoff: all eight modules and five signed
  releases still match the recorded source/SQL fingerprints. No hosted database
  was changed and no release, commit, push or cloud deployment was performed.

### Exact-release managed-service smoke checker — 2026-09-05

- Completed `gateway/skill-service/smoke_service.py` and connected the existing
  PowerShell smoke task to it. The task now defaults to the pinned stable
  `https://skills.editorlm.com` origin. It reads the shipped client version from
  `package.json`, takes a hidden test credential through a private process pipe,
  refuses redirects, bounds response bytes/network waits and suppresses raw
  transport diagnostics. No package or tool is installed by the checker.
- The twelve requests validate health release identity, both agents' workflow and
  Windows tool guidance with/without medical context, core/medical skill bodies
  and the full deterministic schedule lookup. Complete local release bodies,
  digests, versions, expiry, request IDs and package context must match; an HTTP
  200 or non-empty schedule list alone is not success.
- Eight new Python tests exercise actual FastAPI routes with synthetic Auth RPCs,
  altered bodies/metadata/context, unavailable medical data, revoked entitlement,
  redirects, timeouts, wrong content types, oversize data and hidden-input failure.
  All **56 managed-service Python tests passed without skips**. The TypeScript
  build and **8 server-skill asset tests** passed, including the same full Python
  suite and task/wrapper checks. The PowerShell wrapper syntax check also passed.
- The final `npm test` rerun compiled successfully: **330 Node tests passed,
  2 optional checks skipped**. Its nested managed-service run used the complete
  dedicated runtime and passed all **56 Python tests**, with no dependency skips.
  Windows DPAPI exercised a disposable test key only. Python compilation and
  `git diff --check` passed. No installer or hosted smoke run was produced.
- Corrected the deployment instructions: the old migration/publication recipe is
  superseded by the fresh Accounts baseline; the stable domain is already in
  place; core health does not prove optional medical availability; the paid live
  service and Free checked-in Blueprint differ. Historical local-image evidence
  is explicitly separate from this rollout. No Docker was run.
- The checker has not been run against the hosted service: there is currently no
  Auth test account. Automated authenticated post-deploy checking and semantic
  rollback are still missing, as are the separately recorded hosting/setup gates.
  The publisher's missing branch check and pre-existing-unpushed-commit guard were
  rechecked and remain open. They are not closed by smoke-test improvements.
- Outage review found two remaining paths: optional-skill preauthorization can
  still return generic capability-transport errors, and the MCP bridge's ordinary
  30-second timeout can expire before a managed HTTP request's 120-second timeout.
  The previous typed read-client tests do not prove these paths or installed-host
  outage behavior. Resolve them before claiming the complete outage contract.

### Complete hosted data inventory and publication comparison — 2026-09-05

- The owner supplied the second read-only query's result. Auth users, EditorLM
  accounts, all account entitlements, both rate-limit tables and embedding
  requests are empty; aggregate reserved tokens are zero. There are **three old
  invitations**, one embedding configuration row, seven catalog entries and five
  published release rows. The two application enums are the expected account and
  embedding-request states. No EditorLM-prefixed roles/memberships were returned.
- All catalog entries are active. `ocr.eng` and `ocr.heb` have no signed release;
  the five published identities match the offline baseline. English/Hebrew remain
  base-included OCR languages. Their unused catalog-only entries do not represent
  two extra packages that should be silently invented for the fresh baseline.
- Ran `node scripts/test-accounts-db.cjs --publication-fingerprints`. It executes
  the verified baseline in a disposable local database, passes the eight
  deployment/inventory checks and uses the same whole-envelope JSONB hash
  expression as the hosted query. **All five hosted fingerprints match exactly:**

| Release at 1.4.0 | Whole-envelope JSONB SHA-256 |
| --- | --- |
| `editorlm.core` | `605309885eedc64bab99c0890048d28f1322dd9dfe330a4f70c29a318889f0d2` |
| `medical.il-disability` | `17f8eaf17fdf3693df3d0af05b0a87e62abb3c143aef72f719307a6822c71f91` |
| `ocr.fra` | `eb301ab6d49507036839d04be4a0422a8ef790589a36c8cc13e5cb4b2bcf4c18` |
| `provider.claude-code` | `e9fba99c07b2f0d6d1e4fe2604b74482cc4fda0793fceb99391c0d13f4e5c22b` |
| `provider.codex` | `bb9d05c4f1da01ce095a48561f21a418be4457fa7c189c489685431cc59ced21` |

- Every release has status `published`, null `revoked_at` and original
  `published_at = 2026-09-04T14:47:37.910502+00:00`. Preserve those timestamps as
  well as the signed envelopes in the approved replacement; the ordinary
  empty-database assembler alone uses insertion-time timestamps and does not
  perform an old-schema teardown. A guarded replacement wrapper is still needed.
- The exact old application scope is eleven public tables and their owned
  indexes/triggers, twelve public functions, two public enums and the one
  application-owned Auth signup trigger. Auth/Storage/provider-owned objects and
  SMTP settings must remain. The three old invitations require explicit discard
  approval. Recheck zero users/requests and the exact inventory while locking the
  replacement transaction; these query results are not a maintenance lock.
- No hosted deletion, baseline application, account creation or activation has
  occurred. Signed bytes and publication metadata are verified enough to prepare
  the exact-target operation, not to claim it has run.

### Managed-read deadline and lost-bridge-reply handling — 2026-09-05

- Resolved the two client code gaps recorded above. A shared 150-second managed-
  read scope covers preparation, current authorization and response consumption;
  the bridge allows a five-second delivery margin. Async-local cancellation is
  isolated between calls, prevents late fetch after expired account waiting and
  does not cancel shared refresh ownership. Ordinary HTTP deadlines still apply.
- Capability transport outages have a typed identity. Only skill authorization
  and law extraction translate that type to the appropriate managed-read outage;
  revocation, denial, malformed signed state and forged codes are not relabeled.
  Embedding and mutating/local operations do not enter this read-only scope.
- A connected bridge that closes or returns an error no longer repeats work in
  another VS Code window. Only a descriptor that never connects permits fallback.
  EOF now rejects immediately instead of waiting for the entire timeout.
- Five new checks cover deadline/cancellation isolation, late refresh, typed
  capability failure, exact read-method classification and actual named-pipe
  lost/rejected replies. Existing signed-membership tests now check preauthorization
  outage versus denial. **52 targeted tests and TypeScript compilation passed.**
  Native installed-host acceptance still remains; no server change was needed
  or performed for these client corrections.
- Full regression then passed: TypeScript build, **335 Node tests** with
  **2 optional skips**, and all **56 managed-service Python tests** without
  dependency skips. The copied MCP runtime test covers the new async-local
  module's transitive runtime dependency. `git diff --check` passed. No release,
  commit, push or hosted mutation was performed.

### Approved old-beta replacement handoff — 2026-09-05

- The owner explicitly approved deleting the unneeded old data and replacing the
  old application structure, including the three old invitations. The scope
  preserves Supabase Auth/Storage/provider-owned objects, email settings and all
  five verified signed packages. No further approval is pending for that scope.
- Added `scripts/prepare-accounts-beta-reset.cjs`, an offline, exact-target wrapper
  around the existing fresh baseline. It locks and rechecks the observed schema
  and data before teardown; uses no schema-level or cascading deletion; retains
  verified release envelopes/statuses/original timestamps; and writes a private
  replacement receipt. Activation flags remain off and no admin is created.
- Added a disposable, random localhost PostgreSQL old-schema rehearsal. All
  **20 checks passed**: successful replacement and replay refusal, concurrency,
  rollback even after the new baseline was installed inside the transaction,
  new users/data/objects/configuration/trigger changes, revoked or modified
  publications, unsafe web-role permissions and unrelated dependent views.
  Preserved provider-schema sentinels and release timestamps were checked.
  Test-only injected SQL uses callback replacement so PostgreSQL dollar quotes
  are not rewritten by JavaScript replacement-string rules.
- All **10 offline assembler tests** passed, including two new reset assembly,
  scope, overwrite, tampering and stale-input checks. TypeScript compilation
  passed. Added preparation/test commands and both offline/rehearsal CI steps.
  No Docker was used.
- Generated and rechecked the final handoff under
  `.test-runtime/accounts-beta-reset-20260905-final/`. Source fingerprint:
  `5b06e2583efde789112e4d3c083d066969aad9be6cea6a5ee7e0bcd048cd4612`;
  SQL SHA-256: `54d5ff620af388cc3c056c4a6edfcf1fc292dceed27ea07c91996fa5d8a28cfc`.
  The file returns a non-sensitive receipt summary only after commit.
- Browser inventory timed out twice, then again after explicit session reset.
  No browser action, SQL submission or hosted change was performed. The tested
  SQL file is the owner-operated fallback, not evidence that the reset ran.
  Hosted receipt verification and the remaining deployment/activation gates are
  still pending. No release, commit or push was made.

### Hosted replacement detected after owner execution — 2026-09-05

- The owner reported a missing temporary-table error. No reset was retried by the
  agent. Added `scripts/accounts-reset-state-check.sql`, a read-only query using
  optional receipt lookups, account-column metadata, Auth count and trigger
  identities without user/credential data.
- The returned hosted state shows PostgreSQL 17.6 as `postgres`, zero Auth users,
  18 public tables, the new `auth_user_id` account column, both signup and email-
  verification triggers, and both baseline/replacement receipts. This is evidence
  that the new structure exists, not yet proof that every cutover invariant holds.
  The owner confirmed the earlier error was a paste error. Do not rerun teardown.
- Added `scripts/accounts-reset-verification.sql` for the exact approved receipt
  fingerprints, zero account/ledger/request/admin state, removed invitations,
  unchanged five signed releases and original timestamps, disabled beta defaults
  and private receipts. Owner output is pending.
- The rehearsal now submits the full reset SQL as one database query through
  psql `\gexec`, instead of relying only on per-statement stdin execution. All
  **22 local PostgreSQL checks passed**, including read-only diagnostic execution
  and detection of a changed receipt, activation flag or revoked package.
- Work on wording-publisher branch/destination/prior-commit safeguards began
  before the hosted error arrived. The PowerShell edit is syntax-checked only;
  behavioural tests and acceptance remain unfinished. No real commit or push ran.

### Hosted cutover verification passed — 2026-09-05

- The owner returned `status=verified` from the full read-only verification query.
  Every result was true: replacement receipt, baseline receipt, empty accounts,
  old invitations removed, signed packages preserved, beta settings correct and
  receipts private. The receipt fingerprints match the approved final handoff.
- This confirms removal of the three unneeded invitations and retention of the
  five original signed envelopes, version/status/publication timestamp. No account,
  administrator, request or credit-ledger row exists. Signup/grants/checkout stay
  off, the eligible-signup grant is 2M, both daily/weekly caps are NULL and provider
  pause is false. The old data was deliberately discarded, not archived for reuse.
- No new deletion or reset is required. The missing-temp-table error was the
  owner's paste error, not reproduced by the full-query local rehearsal.
  Account hosting, restricted database/OAuth credentials, updated Edge deployment,
  real email delivery, owner re-registration/admin assignment and Windows release
  acceptance remain outstanding. Do not infer these from the database result.

### Wording publisher safety and full regression — 2026-09-05

- Completed the two recorded publishing fixes. The actual PowerShell entry point
  requires main/origin-main, one identical fetch/push destination, a clean index
  and HEAD equal to a freshly fetched remote before versioning. After validation
  and commit, it checks the exact staged tree, single expected parent, destination
  and remote again. It pushes only the verified commit to main, without automatic
  tag following, and never claims a deployment passed merely because Git pushed.
- Added 14 real Windows publisher cases using only temporary repositories and
  local bare remotes. They exercise wrong/detached branches, wrong upstream,
  earlier unpushed code, stale tracking refs, pre-existing/concurrent staging,
  different/multiple destinations, uncommitted service code, explicit-ref/tag
  isolation, commit-hook changes, concurrent remote updates and rejected-push
  recovery. Failures retain local work/commits; no automatic reset or force-push.
- These tests exposed a separate Windows defect: release preparation wrote CRLF
  into a previously LF manifest and failed Git whitespace validation when Git's
  automatic conversion was disabled. Manifest output now explicitly uses LF.
  Failed validation restores the original bytes, preserving either original line
  ending. Added Python coverage for both endings and success/failure paths.
- All 14 isolated publisher cases pass. They run in normal Windows `npm test`
  and have a separate Windows CI job. The actual service validation is tested
  separately; the publisher fixture replaces only that expensive validation step,
  while executing the real release preparer and complete skill assets.
- Full `npm test`: TypeScript compilation, **338 Node tests passed**, **2 optional
  skips**, and all **57 managed-service Python tests passed** with the dedicated
  runtime. Windows DPAPI used only disposable test keys. `git diff --check` passed;
  the already-applied final database artifact still passes its byte/signature
  check. No Docker, production-key change, real Git commit/push or release build
  occurred. Authenticated deploy/rollback automation and cloud/account setup remain.

### Dashboard-default OAuth compatibility — 2026-09-05

- The owner supplied the OAuth Server and URL Configuration screenshots. Site URL
  and the only general redirect are still the old VS Code callback. Account-web
  hosting must precede the coordinated URL change; no live setting was changed.
- Found an actual deployment mismatch: the account adapter and its isolated test
  client used `client_secret_post`, while a newly created confidential Supabase
  client defaults to `client_secret_basic`. Real GoTrue rejects the former body
  credentials for the default client with `400 / invalid_credentials`.
- Changed code exchange and browser refresh to form-encoded token grants with
  request-scoped Basic authentication. Client credentials are absent from grant
  bodies, URLs, non-token calls and the shared HTTP client's headers. Redirects
  remain disabled; configuration failures remain non-destructive session errors.
- The real Auth test now omits the registration override and asserts the default
  method. It rejects body credentials and a wrong Basic secret, then exercises
  the product adapter, independent sessions, concurrent refresh, email PKCE,
  browser handoff, PostgREST, admin MFA, manual credits and closure successfully.
- **69 account-service unit tests and 16 local Supabase integration checks pass.**
  The test's two initial expected HTTP statuses were corrected from 401 to the
  actual upstream 400, retaining explicit `invalid_credentials` assertions.
  No Docker, external email, production credential, deployment or release action
  occurred. `git diff --check` passed. Hosted authentication remains unverified.
- Added exact OAuth client, redirect, secret-handling and activation-order
  instructions to [Fresh Database Deployment](../Accounts_and_Billing/07_Fresh_Database_Deployment.md).
  Supabase's OAuth beta status and the still-pending hosted setup remain explicit.

### Deployment safety helpers and local authentication proof — 2026-09-05

- Added the deployment state machine, immutable Git asset snapshotter and
  dedicated non-admin smoke-session adapter. Their contracts and remaining
  integration gates are recorded in [Managed Service Deployment](../Operations/Managed_Service_Deployment.md).
  They are not wired to Render or a deployment command yet and cannot currently
  deploy anything. The existing hosted service and its settings are unchanged.
- **27 new local helper tests pass**: previous/candidate/rollback verification,
  semantic failure, failed build preserving the old image, concurrent deployment
  or configuration changes, uncertain writes, retrying only the same observed
  handle, timeout without restart, immutable Git snapshots, unsafe archive paths,
  dirty-checkout preservation, secret/redirect boundaries, non-admin identity
  checks and session cleanup. Full managed-service suite: **84 passed**.
- Extended the real local Auth/PostgREST suite: the new smoke adapter acquires a
  fresh password session for a pre-provisioned synthetic account, verifies active
  status and the authoritative non-admin denial, and revokes only that session.
  A same-account sentinel session remains usable and the single 2M grant remains
  unchanged. Promotion of that synthetic account to admin causes the next smoke
  attempt to be refused while the sentinel still survives. **17 real local Auth
  checks pass**. No user is created by the product smoke adapter itself.
- The first sentinel assertion used the earlier account's desktop token, which
  had already been invalidated by the preceding MFA test. Corrected the fixture
  to create and check a fresh same-account sentinel before testing cleanup; no
  product session-security behavior was weakened to make the test pass.
- Full `npm test`: compilation and **338 Node tests passed**, **2 optional skips**;
  this includes the **84 managed-service Python tests** and **14 isolated Windows
  publisher cases**. Account-service unit suite remains **69 passed** from the
  preceding OAuth change. CI and the local validator compile the new helpers;
  the Accounts workflow includes the new dependency in its path triggers.
- A read of Render's public OpenAPI specification was blocked by the permission
  check. A separate read-only approval was requested; no alternative network path
  was used after that rejection. Render response parsing/workflow wiring and live
  activation remain unfinished. No Docker, production secret, real Git commit/
  push, release packaging or hosted deployment occurred in this continuation.

### Real isolated database backup and restore — 2026-09-05

- Extended `scripts/test-accounts-db.cjs` with an actual custom-format `pg_dump`
  and `pg_restore` into a separately created synthetic database. Added
  `scripts/accounts-restore-fingerprint.sql` to compare data digests, sequence
  values, definitions, ownership, privileges and row-security settings. The
  Accounts CI path filters include that SQL; the existing database job runs it.
- The restored data preserves signed publications, ledger balances, a pending
  provider hold, closure/retention state and private receipts. Runtime-role
  restrictions and reconciliation still pass. Dispatching and completing the
  restored hold twice settles once; the original database is unchanged.
- The initial comparison exposed a test-normalization error, not a restore ACL
  defect: `acldefault` uses lowercase `s` for sequences. Explicit owner-default
  ACLs in the source and implicit defaults after restore provide the same
  SELECT/UPDATE/USAGE privileges. A minimal isolated reproduction confirmed that
  equivalence; the fingerprint now normalizes it correctly without weakening
  ownership, privilege or business-data comparisons.
- **All 77 real PostgreSQL checks passed.** The temporary dump and both owned
  test databases are removed after the rehearsal. No hosted export, production
  restore, paid backup feature or Docker operation occurred. The test Auth schema
  is not a hosted GoTrue backup. Export encryption/expiry, provider-owned Auth
  recovery, manual deletion replay and the chosen hosted backup arrangement
  remain open; see [Manual Account Retention](../Accounts_and_Billing/05_Manual_Retention.md).

### Render adapter and protected workflow wiring — 2026-09-05

- The owner approved the previously blocked public Render specification read.
  It succeeded without account credentials or hosted changes. The documented
  deployment/status/service/pagination and rollback contracts now inform the
  fixed-target adapter; the earlier documentation-access gate is resolved.
- Added `deployment_render.py` and `deployment_main.py`, connecting the existing
  guard, immutable snapshots, private test identity and full smoke checker.
  The adapter checks the fixed service/workspace/repository/configuration and
  explicitly disabled automatic deploys, never mutating those settings. It scans
  bounded paginated history, rejects busy/ambiguous/unknown state and performs
  only one immutable deploy POST or one previous-build rollback POST. An uncertain
  or incomplete write response never causes an automatic retry.
- CI wiring is opt-in on reviewed main pushes/manual runs, after both service/
  container and Windows-publisher jobs pass. It uses a protected environment,
  full-history immutable checkout and isolated step-scoped credentials. Main
  workflow concurrency and the single production controller do not cancel an
  in-flight deployment on a newer push. The job and executable independently
  require the enable flag. Pull requests and forks cannot reach deployment.
- The new **19 Python tests pass**, bringing deployment coverage to **46** and
  the complete managed-service suite to **103**. Coverage includes HTTP wire
  parsing, service/config drift, opaque cursors, unknown/busy/duplicate history,
  redirect/size/status/transport failures, uncertain writes, exact build rollback,
  CI rejection before network, real clean/dirty Git checkout, secret isolation,
  snapshot preflight, private-session cleanup and safe diagnostics. An integrated
  fake Render transport drives the real adapter and guard through verified
  semantic rollback. This does not claim a hosted rollback occurred.
- The assets of the last observed hosted commit
  `d7355ab324d2246964c1cdf2d9f36311f21d1543` also pass actual read-only local Git
  snapshot preparation, with client version `1.4.0`. A sandbox ownership rejection
  was resolved by running that read with approval as the repository owner; no
  Git trust configuration was weakened. This checks archived expectations only,
  not current live service identity or authenticated behavior.
- Full `npm test` passed: TypeScript compilation, **339 Node tests**, **2 optional
  skips**, including **103 Python service tests** and **14 Windows publisher
  fixtures**. The new Node contract test verifies workflow gates and secret/
  container separation. No local Docker, hosted configuration/credential change,
  Git commit/push or installation artifact was produced.
- Updated the roadmap, deployment runbook, retention runbook and repository
  index. The workflow remains disabled. Protected CI setup, live Blueprint/plan
  reconciliation, dedicated smoke identity, owner-approved hosted deployment and
  rollback rehearsal are still gates. Account-web hosting/OAuth, real SMTP/alert
  delivery, owner registration/admin assignment and Windows acceptance also remain.

### Current cloud readiness and recovered browser inspection — 2026-09-05

- Rechecked the public managed-service health: `status: ok`, `catalogVersion:
  "21"`, dataset `1.0.0`. The prior field projection used the new field name and
  therefore returned null; reading the full public response confirms an older
  contract, not an empty catalog. The current exact-release smoke intentionally
  refuses it. Initial coordinated rollout remains necessary; no hosted request
  with credentials, automatic deploy or rollback was attempted.
- `app.editorlm.com` DNS did not resolve from the current machine. This is not
  evidence that the account website is deployed. Restricted database credentials,
  account hosting, domain setup and OAuth remain actual launch prerequisites.
- Browser-specific CUA still timed out. After the owner asked to retry, the
  computer-use skill's native Chrome connection succeeded. Read-only inspection
  reconfirmed saved Resend SMTP settings without revealing its password. OAuth
  Apps then showed **OAuth Server is disabled**, **No OAuth apps found**, and a
  disabled New OAuth App button. Opened OAuth Server settings for the owner;
  the toggle is off. No security setting, client, secret, account or DNS record
  was changed. The skill requires owner action for the security setting.
- Corrected stale current-state gates in the roadmap and this execution register:
  the hosted cutover is verified, no old-user uplift remains, exact token display
  needs no paid-credit ratio, Mac deferral is already recorded, and automated
  privileged Auth administration is future work. Kept real hosted/native/email/
  backup and release gates open. No code, package, commit or push changed in this
  inspection; prior passing test results remain evidence for the unchanged code.

### Saved OAuth setting and deployment-plan reconciliation — 2026-09-05

- After the owner reported OAuth ready, native read-only inspection showed the
  OAuth Server toggle on, Save changes disabled, dynamic registration off and
  authorization path `/oauth/consent`. The Site URL remains the old VS Code URI
  until account HTTPS hosting is ready. The agent changed no security setting.
- Navigation reached the OAuth Apps page, but the native capture failed with
  `window crop is outside captured monitor`, including the permitted recovery.
  Browser-specific CUA also timed out. Client existence/redirects were therefore
  not verified; the owner was asked whether EditorLM Account already exists.
  Do not infer successful client creation or create a duplicate from this result.
- Reconciled the repository index, capability plan and Track A/Stage 14 notes:
  the capability database requirements are already in the verified replacement;
  candidate 1.4.3 is not an Accounts release; no old-account uplift remains; the
  new email/OAuth redirects replace the old callback; the stable origin is shipped;
  rollback automation is implemented but disabled. Outbox/heartbeat/dashboard
  automation remains deferred, not silently restored as a beta prerequisite.
- The existing Render trigger must be reconciled before pushing; local controller
  tests do not establish that a push is deployment-free. No commit, push, release,
  server configuration or credential change was performed in this turn.

### Account-service lifecycle diagnostics and cleanup — 2026-09-05

- Review found that startup database-authority checks and client shutdown bypassed
  request middleware. Their raw exceptions could enter ASGI hosting logs, and a
  startup/first-client failure skipped remaining client cleanup.
- Added five lifecycle tests first; the old implementation reproduced unsafe
  exception propagation and incomplete cleanup. Startup still fails closed before
  serving health or requests, now with `account_service_startup_failed` and no raw
  diagnostic cause. Both HTTP clients are closed even after failed startup.
  Shutdown failures remain observable using `account_service_shutdown_failed`;
  cleanup cannot mask an earlier failure or skip the other client.
- **All 74 account-service unit tests pass**, including the five new cases and
  both shutdown-client failure branches. TypeScript compilation also passes.
  The existing CI Python discovery includes the new tests automatically. This is
  local lifecycle evidence, not proof of hosted connectivity or email delivery.

### Free-host connection wait and regression checks — 2026-09-05

- The full real local Auth/PostgREST/SMTP/browser integration rerun passes all
  **17 checks** after the account-service lifecycle fix. It uses synthetic users
  and local mail only; no hosted identity or real email was created.
- A chronological deployment review found a mismatch between the approved
  sleeping Free account host and the desktop's 15-second initial mutation timeout.
  Simply increasing that timeout would spend part of the two-minute browser-proof
  lifetime waiting for the host and could leave an uncertain email submission.
- `accountService.ts` now waits up to 90 seconds for the fixed public account
  `/healthz` response only on an explicit sign-in/My Account action, before taking
  session ownership or creating proof. That read carries no email, token, API key
  or project data; redirects and oversized/wrong-service responses are rejected.
  It performs no idle keep-alive and no automatic retry. Failed readiness preserves
  existing credentials/proof and gives a localized retry action without sending
  the mutation. Sign-out during browser preparation prevents the later submission.
- `extension.ts` shows concise English/Hebrew connection progress for both entry
  points. Existing short mutation timeouts, refresh ownership, proof expiry and
  one-use callback behavior remain unchanged. Actual Free-host startup and native
  UI acceptance remain hosted gates; the local tests do not prove Render routing
  or cold-start response behavior.
- Four new compiled-client regression tests cover ordering, complete proof lifetime
  after readiness, bounded anonymous request options, malformed/error/timeout
  responses, no retry or email on failure, sign-out during waiting, and absence
  of background wakeup calls. Existing sign-in/browser flow tests also pass.
- Full `npm test`: **343 passed, 2 optional skips, 345 total**, including **103
  managed-service Python tests** and **14 isolated Windows publisher cases**.
  `npm run check:embedding-edge` confirms generated artifacts match their sources;
  all **24 offline Deno Edge tests** pass. The account-service unit suite remains
  **74 passed** from the preceding lifecycle run. No Docker operation, hosted
  deployment, credential change, release artifact, commit or push was performed.

### OAuth client inventory and owner handoff — 2026-09-05

- Native browser inspection recovered. Both the accessibility tree and screenshot
  now show an unfiltered **No OAuth apps found** list, with **New OAuth App**
  enabled. This resolves the earlier uncertainty: enabling OAuth Server did not
  also register the EditorLM Account confidential client.
- Opened **Create a new OAuth app** without entering values or submitting it.
  The observed form has Name, optional Logo, Redirect URIs, **Public Client**
  (off) and **HTTP Basic Auth header (client_secret_basic)** selected by default.
  The deployment instructions now use these actual labels. The owner must keep
  Public Client off, enter the fixed account-server redirect, create the app and
  retain its one-time secret privately. No key or secret was read or generated.
- The computer-use skill requires the security-setting handoff. Server rollout,
  credential placement and the final Windows release remain incomplete. This
  inspection changes the next owner action, not the prior local test results.

### Owner-reported OAuth completion and Render handoff — 2026-09-05

- The owner reported completing OAuth client creation. No client ID or secret
  was requested, read or copied. Current deployment notes now record this owner
  confirmation; saved client settings and hosted authentication are not yet
  independently verified. Do not create a duplicate client.
- The separate account host still needs its restricted database login and private
  credential placement. Before pushing, inspect the existing managed service's
  automatic-deployment setting; do not resync its Blueprint or change its plan.
- Browser-specific navigation timed out. Native navigation opened a clean tab,
  but the subsequent Render capture was rejected by the safety check because the
  target still appeared to be New Tab and could expose unrelated browser metadata.
  No further capture was attempted. The next handoff is for the owner to open the
  Render dashboard and authorize inspection of that page. No hosted setting,
  release artifact, commit or push changed in this turn; code tests were not rerun
  for these documentation-only updates.

### Managed-service automatic deployment disabled — 2026-09-05

- The service dashboard showed **After CI Checks Pass**. With the owner's
  specific approval, changed only Auto-Deploy to **Off** and saved it. The
  read-only control then showed **Off**, and the owner's subsequent screenshot
  confirmed that value after reload. The service still displayed **Live** at
  revision `d7355ab`; no deployment, suspension or plan change was requested.
- Opened the existing Blueprint's Settings page without clicking Manual sync.
  Its separate **Auto Sync** control is present, but the accessibility output
  omits the selected value. Screenshot capture failed, including recovery, with
  `window crop is outside captured monitor`. Requested the owner's screenshot
  of that control; its state remains unknown. Do not push or sync the stale
  Blueprint until this independent trigger and configuration drift are resolved.
- Updated the current rollout notes. No code, credentials, build artifacts,
  commit or push changed; code tests were not rerun for documentation updates.

### Blueprint automatic synchronization disabled — 2026-09-05

- The owner's screenshot established **Auto Sync = Yes**. After separate explicit
  approval, native computer-use recovered and changed only that control to **No**
  on Blueprint `exs-dach2d2jnfac73ci291g`. Saved the change and reloaded the page;
  the read-only control still shows **No**, and the header shows **Sync paused**.
- This resolves the unknown Blueprint trigger from the preceding inspection.
  Together with the confirmed service Auto-Deploy **Off**, both automatic triggers
  are disabled. Did not click Manual sync, deploy, disconnect, or change plan,
  credentials, branch or Blueprint path. The checked-in Free/checks-passed YAML
  remains unreconciled and must not be manually synchronized in its current state.
- Updated the rollout notes and evidence only. No release, commit or push was
  produced; code tests were not rerun for these documentation-only updates.

### Account-host source prerequisite and refreshed checks — 2026-09-05

- A read-only GitHub API check succeeded for repository variables and returned
  `total_count=0`. The repository deployment-enable variable is absent, so the
  new managed-service deployment job's explicit `== 'true'` gate is not enabled.
  No GitHub setting or credential was changed. Both Render automatic triggers
  remain recorded as disabled by the preceding verified owner-approved changes.
- GitHub main is `7115c1f52401c6b1ee4fa786a9982ab6cc314caa`; its account-service
  source path is absent. Local HEAD is still `5e73851`, with the Accounts work
  uncommitted. The separate Render Blueprint cannot build the new service from
  main until this source is pushed. Proposed a source-only checkpoint before
  hosted setup; final Windows packaging remains after the rollout checks.
- Re-ran TypeScript compilation, **56 account/client/deployment/security/outage
  tests**, and **74 account-service Python tests**: all passed. These are local
  results, not hosted authentication or email-delivery evidence. Restricted
  database credentials and account-service secret placement remain unprovisioned.
- No Docker operation, hosted database change, credential generation, new Render
  service, installation artifact, commit or push occurred during this preflight.

### Source checkpoint published; CI database startup correction — 2026-09-05

- With owner approval, committed and pushed the source checkpoint as
  `e1c6e9c8bd8c612ad4f2e35e7d6c639661921b0f` on `main`. The worktree was clean
  and local/remote main matched. This resolves the source prerequisite above;
  no new installer or production deployment was performed.
- [Skill service CI](https://github.com/MarkmanGilad/EditorLM/actions/runs/33978895216)
  passed its service tests, production container build on GitHub, and Windows
  wording-publisher tests. The deployment job was skipped by its disabled gate.
- [Accounts CI](https://github.com/MarkmanGilad/EditorLM/actions/runs/33978895200)
  passed Python, client, offline Edge, compilation and reproducible-handoff
  checks, but its PostgreSQL process failed to start before any database suite
  ran. The original workflow did not emit the server log, so the exact startup
  error is unavailable; do not describe the database suites as passing in CI.
- Corrected the runner setup to put Unix sockets in its private temporary
  cluster rather than rely on the packaged system directory, print the local
  server log on startup failure, and stop only a running owned cluster during
  cleanup. Loopback binding, disposable databases, and all three database/reset/
  real-Auth suites remain unchanged. The Linux CI rerun is the acceptance gate.
- Local validation: the extracted Bash block passed `bash -n`; all five
  deployment-contract checks passed. No application or schema code changed.

### Accounts CI green; account-host repository handoff — 2026-09-05

- Committed and pushed the runner correction as
  `9e95f50c96a7fb68e1c009bb7131f8725d781a7b`.
  [Accounts CI run 33979371818](https://github.com/MarkmanGilad/EditorLM/actions/runs/33979371818)
  completed successfully: 74 account-service Python tests, 105 client checks,
  offline Edge tests, reproducible handoffs, 77 PostgreSQL billing/restore
  checks, 22 replacement checks and 17 real Auth/PostgREST checks. The owned
  PostgreSQL server stopped normally. This resolves the CI startup gate above.
- Refreshed Render through native computer-use after browser automation timed
  out. The existing Blueprint still displays **Sync paused / Auto Sync No**.
  The workspace shows one active service and one total service, named
  `editorlm-managed-service`; no account service is present.
- Opened New Blueprint's repository selector. It lists `MarkmanGilad/EditorLM`.
  The tool's safety review rejected its **Connect** action pending specific
  repository-access approval. Did not bypass the rejection, create a service,
  submit a Blueprint, change credentials, or trigger deployment. The next owner
  decision is whether to connect that repository for the separate account host;
  restricted database login and private credential placement remain subsequent
  prerequisites. Production data and existing hosting were unchanged.

### Account repository connection approved; setup form prepared — 2026-09-05

- The owner explicitly approved the pending repository connection. Native
  computer-use clicked **Connect** for `MarkmanGilad/EditorLM` and reached the
  new Blueprint form. This resolves the repository-approval handoff above; it
  does not mean a Blueprint or service has been deployed.
- The form initially previewed the default `render.yaml`, including unwanted
  changes to the existing service. Did not submit it. Selected
  `render-accounts.yaml` on `main` and entered Blueprint name
  `editorlm-accounts`. The refreshed preview now contains only creation of
  `editorlm-account-service` and addition of `app.editorlm.com` to that new
  service. All eight required environment-value fields remain empty.
- The form warns that Blueprint file updates will synchronize automatically.
  After approved initial creation, disable and verify this new Blueprint's
  separate Auto Sync control, as well as its declared service Auto-Deploy Off.
  The existing managed-service Blueprint and service settings were not changed.
- Did not click **Deploy Blueprint**, generate or transmit secrets, create a
  database login, change DNS, run a database reset, or build installation files.
  Next prepare the restricted login and server keys with owner approval, then
  have the owner place credentials privately before the deployment gate.

### Approved private credential preparation — 2026-09-05

- The owner approved preparing the restricted login and generating server keys.
  Added an operator-only helper and command-window menu, reusing the existing
  Windows DPAPI/CurrentUser-only directory helper. No network operation is
  implemented in this helper. It never prints secret values and refuses captured
  menu execution, existing targets, Git directories and linked paths.
- Generated the real 256-bit database password, independent 256-bit session key
  and 256-bit rate key in
  `%LOCALAPPDATA%\EditorLM\account-service\beta-20260905\account-service.dpapi.json`.
  Verified decryption of the persisted bundle under the Windows owner's identity.
  The sandbox cannot read that private owner-only bundle; the owner-context check
  succeeded. No plaintext file, chat output, repository secret or clipboard
  transfer was produced. This DPAPI file is not a portable backup.
- Prepared the owner-executed restricted-login SQL with an exact baseline-receipt
  guard and SCRAM verifier rather than the raw password. It creates only the new
  `editorlm_account_web_login` membership, refuses password replacement and
  rolls back unsafe inherited permissions. The actual hosted SQL has **not**
  been executed; server credential placement and deployment remain pending.
- Tests: compilation passed; seven focused setup/signing checks passed, including
  real Windows DPAPI persistence, tampering, overwrite and junction rejection.
  The real local Auth/PostgreSQL suite now passes **18 checks**, using the generated
  SQL for its disposable login and the production authority checker afterward.
  It verifies baseline mismatch, unsafe-grant rollback, verifier storage and
  replay refusal. Full `npm test`: **351 total, 349 passed, 2 optional skips,
  0 failures**, including 103 managed-service and 14 Windows publisher checks.
  The clipboard helper passed PowerShell syntax validation; no live clipboard
  test or hosted password-authentication claim is made.
- Added a Windows setup-secret CI job and path coverage for the operator helper.
  The operational handoff documents owner-only copy/paste, session-pooler TLS,
  clipboard cleanup/history opt-out and independent Blueprint Auto Sync disabling.
  No Docker, database reset, deployment or installation artifact was produced.
  Next: the owner opens `scripts/Account-Service-Setup.cmd`, chooses **1**, runs
  the whole copied SQL in the EditorLM Supabase SQL Editor and reports its
  non-secret result. Do not ask for the password, verifier or encryption keys.

### Owner-reported restricted login created; setup CI passed — 2026-09-05

- The owner returned `status=restricted_login_created` and
  `role=editorlm_account_web_login` after running the full generated SQL in
  Supabase. This is the owner-supplied creation/postflight receipt, not proof of
  a hosted password connection or account-service deployment. Do not run the
  creation script again or replace the existing password.
- The initial clipboard paste went back into the local helper rather than the
  browser SQL Editor; the owner corrected the destination. No SQL or credential
  material is retained here. Subsequent steps explicitly name Render as the
  destination and request only completion/status, never secret screenshots.
- [Accounts CI 33981217048](https://github.com/MarkmanGilad/EditorLM/actions/runs/33981217048)
  completed successfully for `45080f52b34074ddcadb420075666f4b42152d07`.
  Both `contracts-and-database` and `windows-setup-secrets` passed. The repository
  was clean at this inspection; these receipt updates are documentation only.
- Next: owner-only placement of the eight account-host settings in the unsaved
  Render form. The independent Blueprint is not deployed, DNS remains pending,
  and signup/grants are not activated. No production mutation was performed by
  the agent while recording this result.

### Managed Blueprint automatic-trigger drift corrected — 2026-09-05

- `render.yaml` still declared `checksPass`, although the owner had explicitly
  disabled Render's direct Auto-Deploy and Blueprint Auto Sync. Changed the
  checked-in trigger to `off` so a later approved sync cannot silently re-enable
  that competing deployment path. A regression check requires one disabled
  trigger and rejects a legacy `autoDeploy` setting.
- Preserved the historical compute-plan value and marked it clearly as requiring
  reconciliation with the approved live plan before any sync. No upgrade,
  downgrade, Blueprint sync, credential change or production deployment occurred.
  Updated the deployment guidance and corrected its moved documentation link.
- `npm run compile` passed. The three focused managed-trigger, opt-in-controller
  and separate-account-host contract tests passed; `git diff --check` passed.
  These are source checks, not hosted acceptance or a new installation release.
- Pushed the correction as `edc6952622112899380ecb825cd94f0ab6114e52`.
  [Skill service CI 33982234371](https://github.com/MarkmanGilad/EditorLM/actions/runs/33982234371)
  completed successfully: service tests/container build and Windows publisher
  passed; the production deployment job was skipped. No local Docker was used.
- The owner initially showed the existing `editorlm-managed-service`, not the
  independent account setup form. Guided the owner to New Blueprint; the latest
  screenshot now shows its repository selector with `MarkmanGilad/EditorLM` and
  **Connect**. No account keys belong in the existing managed service. Private
  Render credential placement and the coordinated hosted rollout remain pending.

### Owner-deployed Free account service; public health verified — 2026-09-05

- The owner filled all eight account-host fields privately, using the encrypted
  helper for the active-key identifier, full JSON encryption keyring, rate key
  and restricted database URL. The owner supplied the Session pooler hostname
  `aws-1-eu-west-3.pooler.supabase.com`. No secret values are retained here.
  The existing confidential OAuth client was reused; its selected secret remains
  unverified until a real sign-in exchange succeeds.
- The owner explicitly approved deployment of only `editorlm-account-service`
  on Free. The attempted computer-use button click failed with geometry
  unavailable; a subsequent check still found the setup form. The owner then
  performed the submission. Later dashboard inspection was blocked to protect
  credential fields; no alternate private-access route was used.
- Owner screenshots show the `editorlm-accounts` Blueprint's creation and domain
  steps complete, followed by the new Python 3 service **Live**, **Free**, on
  `main` revision `ddd1c6e`. The displayed deployment duration was 1m19s.
  This is the independent account host, not a managed-service replacement.
- Independent, unauthenticated HTTPS GET to
  `https://editorlm-account-service.onrender.com/healthz` returned HTTP 200 and
  `{"status":"ok","service":"editorlm-account"}`. In this revision, ASGI
  startup performs the restricted database-authority check before serving; the
  successful health response therefore demonstrates startup passed. It does not
  validate the OAuth secret, mail delivery, ledger actions or native sign-in.
- `https://app.editorlm.com/healthz` could not connect. Both A and CNAME lookups
  returned DNS name-not-found. Render's domain entry alone did not create DNS.
  Next obtain approval for the new DNS record, verify domain HTTPS, and apply the
  exact Auth URLs before the real account-flow checks. Disable and verify the new
  Blueprint's Auto Sync separately; service Auto-Deploy is declared off but its
  live setting is not independently verified yet.
- No database reset, credential rotation, paid-plan change, signup/grant
  activation, old-service deployment or installation build was performed.

### Public signed-out deployment checks; DNS approval — 2026-09-05

- The owner approved only the new `app.editorlm.com` CNAME targeting
  `editorlm-account-service.onrender.com`, DNS only, preserving existing records
  and paid plans. Browser automation timed out, and the native fallback was
  rejected because capture could expose the current Render credential page.
  Stopped browser actions; the owner must open Cloudflare's DNS Records page.
  No DNS record was created or changed.
- Compared five unauthenticated HTTPS GET responses on the public Render host
  with the deployed route contracts: `/account` and `/admin` return 401 with
  their EditorLM next-action pages; `/auth/complete` without a proof returns 410;
  `/docs` returns 404; `/assets/account.css` returns 200 with stylesheet content.
  All five include `no-store`, `no-referrer`, frame denial and the expected CSP,
  and none issues a cookie. Requests used no credentials, cookies or form data.
- These checks verify signed-out routing and response protections only. They do
  not establish canonical-domain HTTPS, OAuth credentials, email delivery,
  authenticated account/admin behaviour or Windows acceptance. No runtime code,
  production configuration, release artifact, commit or push changed.

### Approved account-domain DNS creation and HTTPS check — 2026-09-05

- The owner opened Cloudflare's `editorlm.com` DNS Records page. Its unfiltered
  table contained four records and no `app` conflict. Added only the approved
  CNAME `app` → `editorlm-account-service.onrender.com`, DNS only, Auto TTL.
  A stale accessibility reading initially caused the save to be rejected;
  refreshed the form and confirmed DNS only in both text and screenshot before
  saving. The resulting five-record table shows the new record and all four
  original records unchanged. No website-root, mail, credential or plan settings
  were altered.
- Independent queries to public resolvers `1.1.1.1` and `8.8.8.8` both return the
  expected CNAME. This computer's default resolver still returns the old
  name-not-found result, which also prevents its ordinary HTTPS request.
- Resolved the public A record and used that address only for a single curl
  request to `https://app.editorlm.com/healthz`. Normal SNI/hostname and TLS
  certificate validation remained enabled; no insecure option, hosts-file edit,
  cache flush or DNS-setting change was used. The response was HTTP 200 with
  `{"status":"ok","service":"editorlm-account"}`. This verifies the canonical
  endpoint over HTTPS, not a successful connection through the local resolver.
- Next configure the exact Supabase Auth URLs with the owner and perform hosted
  sign-in after local DNS catches up. New-Blueprint automatic-trigger checks,
  coordinated runtime activation, email, account/admin and Windows acceptance
  remain separate gates. No release artifact, commit or push was produced.

### Owner-updated general Auth URLs — 2026-09-05

- The owner changed Supabase Site URL to `https://app.editorlm.com` and added
  `https://app.editorlm.com/auth/complete` to general Redirect URLs. The supplied
  screenshot shows both exact values and disabled Site URL Save changes.
  The owner subsequently confirmed deleting only the obsolete general
  `vscode://editorlm.editorlm/auth-callback` entry. That final deletion is
  owner-reported; no authenticated dashboard was re-inspected by the agent.
- The OAuth client's separate `/auth/browser-complete` redirect and confidential
  credentials were not changed. No wildcard, signup/grant activation, new user,
  email request, credential rotation or database reset occurred in this step.
- A fresh ordinary request from this machine still fails DNS resolution for
  `app.editorlm.com`; the preceding successful public-resolver/certificate-checked
  health evidence remains distinct. Do not bypass certificate validation or
  change system DNS to claim a successful normal Windows round trip.
- Next inspect and disable the new account Blueprint's automatic triggers with
  the owner's approval before pushing or rolling out more source. Hosted sign-in,
  email, coordinated managed/Edge activation and Windows packaging remain pending.

### Account-host automatic triggers confirmed; normal DNS recovered — 2026-09-05

- The owner's Blueprint screenshot confirms `editorlm-accounts`, branch `main`,
  path `render-accounts.yaml`, Auto Sync **No**, and **Sync paused**. The
  **Disconnect Blueprint** button remains available; pausing synchronization
  did not require disconnecting the Blueprint. No disconnect was requested.
- The subsequent account-service Settings screenshot confirms
  `editorlm-account-service`, start command `python serve.py`, and Auto-Deploy
  **Off**. This resolves both automatic-trigger checks for the new account host;
  the old managed-service controls were verified separately earlier.
- The same screenshot shows `app.editorlm.com` with **Waiting for DNS** and
  certificate **Waiting for Verification**. A fresh independent lookup through
  this machine's ordinary resolver now returns the correct CNAME, and ordinary
  HTTPS `/healthz` returns HTTP 200 with the expected account-service identity.
  No address override, cache flush, certificate bypass or local DNS change was
  used. The earlier local name-resolution failure is resolved.
- Refresh only the domain-row verification status to reconcile Render's display;
  do not click Manual sync or deploy. Successful public health and disabled
  triggers do not establish OAuth, email, signup/grants, ledger/admin or Windows
  acceptance. No credentials, runtime code, release artifacts, commit or push
  changed while recording these results.

### Render domain verified; deployment-entry corrections — 2026-09-05

- The owner reports **Verified** after refreshing the account-domain row. This
  resolves its earlier waiting status; ordinary HTTPS health had already passed
  independently. No additional certificate/dashboard status is inferred from
  that brief report, and no Blueprint sync or runtime deployment was requested.
- Preflight found that the Supabase README still instructed replaying historical
  migrations, adding old-style invitations and using a direct VS Code callback.
  The managed-service README also described its baseline dependencies as
  unexecuted standalone migrations. Corrected both entry points to the verified
  fresh baseline and coordinated runtime rollout; indexed their current roles.
  No SQL, balance, credential or application code was changed.
- The old Edge README omitted the updated handler's required input-fingerprint
  HMAC settings and still described the retired byte-counting contract. It now
  documents exact counting, the separate hex-encoded Edge keyring, direct-alert
  configuration and isolated Accounts acceptance tests. Hosted HMAC/alert setting
  presence remains unverified: inventory names first and obtain scoped approval
  for any new key preparation or placement. Never reuse the account-session keys.
- These corrections do not establish a successful provider call, Auth exchange,
  email delivery, signup/grant activation or Windows release. The next setup
  step is the Edge configuration inventory, before an approved runtime rollout.
- Validation: `git diff --check` and `npm run check:embedding-edge` pass. The
  generated tokenizer artifacts match the canonical source. No installation
  artifact, commit, push or production runtime change was made in this step.

### Approved first embedding input key — 2026-09-05

- The owner supplied an unfiltered Edge Secrets screenshot showing only
  `OPENAI_API_KEY` under custom secrets. Both input HMAC settings and direct-alert
  settings are absent. No existing secret value was read or altered.
- The owner approved generating a new independent input key locally and preparing
  its two Supabase settings. Added a first-key-only Windows helper and clipboard
  menu; persisted the bundle outside Git with CurrentUser DPAPI and restricted
  directory ACLs. Saved-file decryption and a separate check both returned
  `verified: true`. Output contained only path, project reference, key identifier
  and verification status. No key or account/provider credential was printed.
- Compilation and all 10 account/embedding setup tests pass. The Windows tests
  exercised real DPAPI, reload, tamper rejection, no-overwrite, Git/junction
  refusal, exact hex-key JSON and redacted CLI errors. Sandboxed ACL operations
  were unavailable; the same disposable tests passed with approved Windows-user
  access. The Windows CI job now includes this setup suite. The shared clipboard
  helper was reused; no live clipboard or Supabase write was performed.
- The preceding documentation checkpoint `023e50e` was pushed; both its Accounts
  and managed-service CI runs passed, with production deployment skipped. This
  new helper is not a release or proof of hosted key configuration.
- The owner then confirmed two separate successful saves: the active identifier
  `input-v1`, followed by the full HMAC JSON copied privately with menu option 2.
  This records owner-reported placement only; no hosted secret was inspected and
  no embedding request has yet verified the configuration. Direct-alert setup
  and coordinated runtime/Windows acceptance remain pending.
- Final focused regression run also includes protected signing-key tests:
  **11 passed, 0 failed**. No production bundle is read by these fixtures.
- The owner approved alert mail from `alerts@notify.editorlm.com`, with recipient
  and reply-to `gilad@markman.co.il`, and a separate domain-restricted sending-only
  Resend key. Official key-creation documentation confirms the permission/domain
  controls. Key creation/private placement and actual delivery remain pending;
  the existing Supabase Auth SMTP setup is unchanged.

### Alert settings saved by the owner — 2026-09-05

- The owner reported creating `EditorLM Alerts` following the sending-only,
  `notify.editorlm.com`-restricted instructions. The owner then separately
  confirmed saving `EDITORLM_ALERT_RESEND_KEY` and the approved three address
  settings in Supabase Edge Secrets. No API key, screenshot of the new key,
  clipboard content or hosted secret value was read by the agent.
- The latest helper checkpoint `558c1a4` is pushed. Its Accounts CI run
  [33987726311](https://github.com/MarkmanGilad/EditorLM/actions/runs/33987726311)
  passed both Windows setup-secrets and contracts/database jobs. No service
  deployment occurred in that workflow.
- Key placement is owner-reported; no real alert, provider request or hosted
  Auth exchange has yet verified the configuration. The next gate is explicit
  coordinated Edge/managed-service rollout approval, preserving the installed
  database, existing plans and disabled signup/grant/checkout flags. The Supabase
  CLI is not currently available on PATH. No tool installation, service upload,
  database reset or Windows release was performed in this step.

### Approved Edge and managed-service bootstrap — 2026-09-05

- The owner approved installing the deployment tool and updating the existing
  embedding and skills services, preserving database/hosting plans and keeping
  signup off. Installed official Supabase CLI `2.116.0` into ignored
  `.test-runtime/supabase-cli-2.116.0/`; verified Windows AMD64 archive SHA-256
  `d88832770615c915e1782af99ba6475afcfdc026f939214940f7eea9aaa2341e` before use.
  No system PATH or local Docker change. Saved CLI authentication already worked;
  credential storage was not inspected and no new credential was created.
- Name-only inventory independently confirms `OPENAI_API_KEY`, both input HMAC
  settings and all four direct-alert settings. Values were neither printed nor
  changed. An initial all-false result came from an incorrect PowerShell array
  unwrap; the corrected root-array parser verified presence. It was not a service
  configuration failure and no replacement secrets were generated.
- Fresh read-only preflight and post-upload reads match baseline receipt
  `c9cc3290a82636ba2d5d518616ac3a89b9f86156add2c64aa820027088ea617a`:
  zero Auth users/accounts, five signed releases, 2,000,000 signup tokens,
  signup/grants/checkout false, provider pause false, and both optional caps NULL.
  No application-data/schema write or reset SQL was run.
- `npm run check:embedding-edge` passes. API-downloaded deployed version 12 source
  is preserved in `.test-runtime/embedding-deployed-v12-20260905/`. Uploaded only
  `embedding-gateway` with `--use-api`, explicit project and `gateway` workdir:
  same function ID `3bb6c6f7-192c-48e6-b425-f7bd28b4b241`, version **13**, **ACTIVE**,
  `verify_jwt=true`. No prune, JWT bypass or deployment of another function.
- Downloaded version 13 into a separate verification directory. All six runtime
  files match local SHA-256 values exactly, with no unexpected runtime files.
  The API bundle appropriately excludes unimported tests and build metadata;
  comparison of every repository file was narrowed to the actual imported set.
- Render manual exact-commit deployment **dep-dae7asou01pc73dct2h0** succeeded and
  is **Live** at **558c1a4be20a295b89371204b9b484329c4c2ff4** (31 seconds).
  Target remained the existing `srv-dach3sifngtc73dfthc0`, Docker, `0.5c-512mb`;
  no Blueprint sync, plan, environment, automatic trigger or account-host change.
  Managed source is unchanged from `023e50e`, whose managed-service CI passed;
  the newer helper checkpoint's Accounts CI also passed. No duplicate deployment
  was started during observation.
- Ordinary certificate-checked HTTPS managed health returns HTTP 200 with
  `skillCatalogRevision=25`, `datasetVersion=1.0.0`, matching reviewed manifests.
  Account health remains HTTP 200 with `service=editorlm-account`. Unauthenticated
  POST checks return HTTP 401 for both embedding and managed-skill routes; no
  project data, authenticated provider request or acceptance email was sent.
- Runtime bootstrap is complete, not beta acceptance. Signup/grants activation
  needs separate approval, followed by owner registration, OAuth/email, exact-once
  2M grant, administrator/MFA, manual top-up, approved small embedding/alert tests
  and Windows packaging/installed-host acceptance. Automated deployment controller
  remains disabled; no new VSIX or installer was created.

### Approved first beta signup activation — 2026-09-05

- Added `scripts/accounts-enable-beta-signup.sql` for the first-use dependency:
  normal operational configuration needs an administrator, while the first
  administrator must register before assignment. This is an operator-only script,
  not a new runtime endpoint. It pins the verified baseline, serializes with Auth,
  requires empty account state and the expected settings/five publications, then
  changes only signup/grants and writes an existing service-lifetime receipt.
  A replay cannot undo a later kill switch, even after audit-log retention.
- Real isolated PostgreSQL: **81 passed**. Includes unauthorized/changed-state
  rejection, rollback on audit failure, concurrent first activation and replay
  after a later kill switch. Real local Auth/SMTP/PostgREST: **19 passed**, now
  using the actual activation script before signup and exact-once grant checks.
  Account Python: **74 passed**. Edge handler Deno: **24 passed**. No local Docker,
  external email or production provider call was used by these test fixtures.
- After the owner's explicit approval, the whole script was executed once using
  the linked CLI against `kggaqypblwbpttlovtns`. Exact file SHA-256:
  `6e65475bb03ac9b96b092cd2b0e98527634b5d9792f03a1b012e59e74335766f`.
  Result `beta_signup_enabled`: signup/grants true, signup tokens **2,000,000**,
  checkout false. Independent postflight found one `beta-first-signup:v1`
  service-lifetime receipt, zero users/accounts/admins/ledger entries, five
  preserved signed packages, provider pause false and both optional caps NULL.
  No schema reset, account creation, role assignment or direct credit occurred.
- Owner designated `gilad@markman.co.il` as administrator. Assignment awaits a
  verified new Auth UUID and explicit audited bootstrap. On the subsequent
  "no email" check, the account web store had zero sign-in requests and Auth had
  zero users, including the owner. No encrypted records, tokens or links were
  read. Enabling signup or opening the website does not itself request mail;
  the owner must start Sign in from the new Windows client. Actual delivery,
  hosted grant, OAuth, admin/MFA and embedding acceptance remain unverified.

### Windows major-release owner-test files — 2.0.0, 2026-09-05

- The owner requested major version **2.0.0**. Both package manifests and the
  installer consume that version. The five signed capability 1.4.0 publications
  are deliberately unchanged; signature verification plus dependency resolution
  confirms all five are compatible with client 2.0.0 on Windows x64.
- Package inspection caught root Supabase CLI cache and the account deployment
  Blueprint in intermediate 1.4.4. Excluded `supabase/**` and `render*.yaml`,
  ignored root CLI cache in Git, and strengthened actual-archive validation.
  A regression runs the verifier against eleven synthetic forbidden archive
  entries and confirms refusal before loading. No server code or development
  metadata remains in the final package. Intermediate 1.4.5 also passed before
  the owner's major-version decision; neither intermediate is the deliverable.
- Final `npm run package:release`: **354 Node passed, 0 failed, 2 optional
  skipped** (356 total), **103 managed Python passed**, **14 isolated Windows
  publisher checks passed**. The existing test virtual environment supplies
  service dependencies. Three sandbox DPAPI/ACL failures were rerun successfully
  under approved normal Windows-user permissions; security checks were not
  weakened and production key material was not read by fixtures.
- Final VSIX contains **564 entries**; package.json and VSIX manifest both read
  **2.0.0**. Isolated extension loading and tokenizer/WASM execution passed.
  Windows PowerShell parsing and Inno compilation succeeded; the EXE product
  version trims to **2.0.0**. Authenticode status is **NotSigned**, not a signed
  installer claim. The earlier missing-root-license and JS-bundling warnings
  remain nonfatal packaging warnings, not resolved licensing/performance claims.
- Final local files and SHA-256:
  - `release/editorlm-2.0.0.vsix` — 19,622,761 bytes;
    `87fbd3aa7de075c2d93a84a4865c0f519a9042bb01956620c31b698baed825d0`.
  - `release/EditorLM-Setup-2.0.0.exe` — 19,435,268 bytes;
    `924570bb8b66121ab6addd6f42640d7f23e6dc61d705149deb5f4a175de73893`.
- At the owner's request, deleted the seven old local release files: VSIX/EXE
  pairs 1.4.3, 1.4.4 and 1.4.5, plus the 1.4.3 build log. Exact paths were checked
  inside `release/`, after the final files passed. This was direct deletion, not
  recycling or archiving. Only the final 2.0.0 pair remains; no GitHub release,
  server publication or signed capability was removed.
- Public HTTPS health recheck: account `ok`, managed `ok`, catalog **25**, dataset
  **1.0.0**. No runtime redeployment follows this version-only/package fix. Actual
  installer execution, email/OAuth, admin/MFA, hosted grant and embedding still
  require the owner pilot. The automatic deployment controller remains disabled.

### Pushed-release verification and tester handoff — 2026-09-05

- Release commit `15a98a1dfebdf6243906199c5714c408c47a0e83` is pushed to `main`.
  [Accounts CI run 33989964216](https://github.com/MarkmanGilad/EditorLM/actions/runs/33989964216)
  completed **successfully**. Both Windows setup-secrets and contracts/database
  jobs passed. The latter includes real local Auth/PostgREST, PostgreSQL, Python
  account-service tests, Edge failure paths and client accounting checks. This
  workflow did not deploy or change production configuration.
- Source comparison confirms no account-service changes since deployed
  `ddd1c6e`, and no managed-service or embedding-runtime changes since `558c1a4`.
  The major client version does not require another backend deployment.
- A read-only production snapshot at **2026-09-05 20:26:50 UTC** still shows zero
  Auth users, owner users, verified owner users, accounts, administrators, ledger
  entries and account-service email requests. Signup/grants are true, the grant
  is 2M, checkout is false and both optional caps are NULL. No signup, email or
  admin operation was synthesized to bypass the owner-operated sign-in check.
- Added [short 2.0.0 release notes](Release_Notes_2.0.0.md), including
  Windows/unsigned status, first sign-in, free-token policy, privacy and support.
  Indexed the document and linked it from Release Readiness. These are docs-only
  follow-ups; the verified 2.0.0 installation files are not rebuilt or replaced.
- Completion remains unproven for hosted email/OAuth, owner admin/MFA, actual
  grant/embedding/top-up, the approved pilot observation window and production
  backup/retention arrangements. The installer is ready for owner testing; local
  tests and health checks do not claim those live acceptance outcomes.

### Owner sign-in finding: Chromium form origin — 2026-09-05

- The owner initiated real signup. The read-only 20:35:06 UTC snapshot showed one
  owner Auth identity, one unverified account and one email request; no verified
  identity, administrator or ledger grant existed yet. The owner found the email
  in Junk, confirming actual receipt, then supplied the `/auth/complete/open`
  failure `request_not_allowed`. Receipt is proven; completed sign-in is not.
- Reproduced the exact HTTP 403 in isolated headless Chrome 152 using the real
  account-service `SafeRequests` middleware and rendered form helper, with only
  synthetic local data. Under the deployed `Referrer-Policy: no-referrer`, Chrome
  sends `Origin: null` on the ordinary form POST; both the middleware and form
  handler correctly reject it. Earlier HTTP integration tests manually supplied
  Origin and therefore missed this browser-generated-header incompatibility.
- Changed the server response policy to `strict-origin`. The repeated real
  browser form succeeds: Origin is the exact local origin, while Referer contains
  only that origin, not `/fixture?private=synthetic-secret`. No null/missing/foreign
  Origin exemption was added. CSRF, secure cookies, no-store and CSP are unchanged.
  The shared fix also covers browser-account/admin forms using the same policy.
- Added regression coverage for the completion policy and rejection of null,
  missing, foreign and downgraded origins even with a valid CSRF token. A subsequent
  exact-origin submission still succeeds, proving rejected attempts did not consume
  the flow. Updated both security-header expectations. **75 account-service tests
  pass**, and **19 real isolated Auth/SMTP/PostgREST checks pass**. No production
  email was resent or live token/link/cookie read by the browser reproduction.
- Server-only correction: retain the verified **2.0.0** EXE/VSIX unchanged. The
  live public health response still has `no-referrer` before deployment. Explicit
  approval was requested for updating only the existing account host; no database,
  secret, hosting-plan or managed/embedding-service changes are needed. After the
  approved deployment, inspect the live header and retry with a fresh owner email.

### Live correction and approved owner test reset — 2026-09-06

- Account-only correction `8e558d020d59a1f6547e79c104b1fc804533a598` passed
  [Accounts CI 33990959419](https://github.com/MarkmanGilad/EditorLM/actions/runs/33990959419).
  Approved Render deployment `dep-dae81m7qj5pc73ak3pb0` became Live after 54.1s.
  Independent HTTPS `/healthz` returned 200, `service=editorlm-account`,
  `Referrer-Policy: strict-origin` and `Cache-Control: no-store`. The managed
  service, Edge function, secrets, plans, DNS and deployment triggers were unchanged.
- A read-only inspection found one verified, active owner test account with one
  2M signup grant, zero usage/reservations/embedding requests and no admin role,
  payments, legal holds or incidents. This proves the hosted grant, not the native
  callback or authenticated account/embedding/admin acceptance flow.
- The owner explicitly confirmed deleting this test account and its unused 2M.
  A rollback-only rehearsal checked the exact identity and closure invariants.
  The operator then posted an idempotent -2M cancellation using the existing
  private ledger writer, recorded confirmed closure and disabled its skill access.
  The supported Auth Admin API deleted only the verified target identity; no
  credential was displayed or persisted by the operation. No fake administrator
  role, schema reset, direct ledger rewrite or broad user deletion was used.
- Independent postflight at **2026-09-05 21:01:24 UTC**: zero Auth users/open
  accounts/admins, zero old account web records, old ledger net zero and
  `auth_cleanup_pending=false`. One closed account and its two ledger entries
  remain for the approved one-year retention. The same email can register as a
  new identity; old confirmation links must not be reused. Local projects and
  hosting-administration accounts were untouched.
- Five signed packages remain. Signup/grants are true with 2M per eligible signup;
  checkout is false and both optional caps are NULL. Admin bootstrap awaits the
  new verified identity. Do not rerun closure, reset or first-activation scripts.

### Inline registration form — client 2.0.1, 2026-09-06

- Replaced the VS Code top email popup with a shared labelled form in welcome
  and panel surfaces. Request progress, invalid-address feedback, failure and
  retry guidance are inline; the existing successful callback notification is
  retained. Enter submits, duplicate submissions are blocked in browser and host,
  and success is shown only after the service confirms the email request.
- Host checks consent and signed-out state, validates untrusted email values and
  escapes rendered state. The webview only posts messages; CSP forbids form
  navigation and direct network calls. English/Hebrew form text, RTL labels and
  LTR address input are included. Unsubmitted text is memory-only, survives
  background rendering and is cleared on sign-out/connection; late results cannot
  restore a reset form. Transport details are not exposed in error messages.
- Eight focused regressions cover these contracts, including simulated Enter,
  duplicate prevention, partial typing, safe errors and reset races. The focused
  form/workflow/CSP run passed **101 tests**. Chrome local preview uses actual
  compiled renderers and a synthetic `postMessage` receiver; no real email is sent.
  Invalid input remains inline, valid input sends one command, and the 320px
  Hebrew sidebar fits without horizontal scrolling. Sent/retry guidance is
  checked separately from real service delivery. Playwright was used only for
  isolated local UI verification, not to operate the owner's current browser.
- Final `npm run package:release`: **362 Node passed, 0 failed, 2 optional
  skipped** (364 total), including the managed Python suite and isolated Windows
  publisher checks. The VSIX has **565 entries**; isolated extension loading and
  tokenizer/WASM execution passed. Inno compilation and Windows PowerShell parse
  checks passed; the EXE product version is **2.0.1**, Authenticode **NotSigned**.
  Existing missing-root-license and JS-bundling warnings remain nonfatal and are
  not presented as resolved licensing/performance findings.
- New files and SHA-256:
  - `release/editorlm-2.0.1.vsix` — 19,625,494 bytes;
    `0fcd83bfddba9ac21d5df2b033149605d8f05217cba936496c9b21d0d0fad546`.
  - `release/EditorLM-Setup-2.0.1.exe` — 19,471,001 bytes;
    `44dcba18e10c9c2b9a626b1602809dfbe199123a41dcdf26a874750c65d25f63`.
- This is a new patch version, not an overwrite of 2.0.0. Installed-host acceptance
  remains the owner's next check, followed by a fresh link and admin bootstrap.
- The old 2.0.0 VSIX was moved to ignored local
  `.test-runtime/release-archive/2.0.0/`, retaining recovery outside `release/`.
  Its EXE is still locked by the running old installer; no installer process was
  stopped. Archive that exact EXE only after the owner closes it. The five signed
  capability publications and new 2.0.1 pair are untouched.

### Registration-form spacing correction — 2026-09-06, source only

- The shared welcome/sidebar form now reserves one feedback line even when empty,
  keeping a visible gap between the email input and submit button. Longer messages
  may expand normally; no placeholder text is announced to screen readers.
- Added a regression for both surfaces in English/Hebrew. Compilation and all 124
  focused form/account/workflow/webview tests passed. Local browser inspection
  confirmed a 35.5px input-to-button gap and unchanged button position when a
  one-line sending message appears; the Hebrew sidebar was also inspected.
- This changes source code only. No release was built or installed, no email was
  sent, and the existing 2.0.1 artifacts remain unchanged.

### One-window setup, inline project folder and logout — 2026-09-06

- New sign-in requests resolve the official VS Code external callback URI for
  their originating window and send it to the account service. Both sides accept
  only `vscode://editorlm.editorlm/auth-callback?windowId=<positive bounded integer>`.
  The encrypted one-time email flow retains that URI and appends only state/code.
  Foreign schemes/extensions, extra fields, duplicate IDs and fragments are
  rejected. The local callback checks any retained window ID against its pending
  flow; VS Code may consume that routing field. PKCE, state, expiry, CSRF and replay
  checks are unchanged. No token or arbitrary return URL is put in the callback.
- Continue transfers ownership of the existing welcome webview to capability
  setup. Subsequent welcome requests reveal that setup instead of creating another
  tab; the old welcome message handler no longer processes messages on it.
- Continue from choices displays a separate inline folder step, with explanation,
  default location, editable full path and explicit create/open action. No native
  folder picker remains. New/empty local folders only; root, home ancestors,
  application/system paths, nonempty folders and unsafe links are rejected. The
  existing `forceReuseWindow: true`/EditorLM profile options are preserved. Creating
  a directory does not install a shell or packages; the next approval still gates
  those effects. Blank input, double submission, Enter, back and error retry are
  covered without opening an actual user folder.
- EditorLM opens its sidebar on no-folder activation and at the beginning of
  installer activation, before waiting for remote account/registration work.
  Visible English/Hebrew **Sign out or change account** controls in welcome,
  capability setup and sidebar clear credentials, pending proofs, entered email
  and setup draft, then show registration. Projects/packages and independent
  authenticated browser sessions are preserved. Account switching is not account
  deletion.
- Final local suite: **370 Node passed, 0 failed, 2 optional skipped (372 total)**;
  its managed-service Python sub-suite passed **103 tests**. The separate account
  service passed **77 tests**, including an HTTP completion-to-window handoff and
  malicious routing rejection. Initial full-suite attempts exposed sandbox DPAPI
  access and the wrong Python interpreter, plus outdated source/copy assertions;
  the final run used the existing `.test-runtime/Scripts/python.exe` environment
  and permitted synthetic DPAPI tests, without relaxing product checks.
- With explicit owner permission, Playwright CLI was installed through npm. An
  isolated Chrome session rendered the actual compiled setup HTML at loopback,
  using a synthetic message receiver: Continue produced no folder action; explicit
  create produced exactly one `chooseProject` message; logout produced `signOut`.
  Hebrew 900x850 and 360x800 and English 360x800 screenshots were inspected; no
  horizontal overflow or browser errors appeared. Local images are under ignored
  `output/playwright/`. No real email, sign-in or folder creation was performed by
  browser automation. This does not prove native VS Code window routing.
- Source-only handoff: **no release build, installation, deployment, commit or
  push in this change**. The new account server must deploy before the new client,
  since the old strict request model rejects the added field. Server-first rollout
  can still serve 2.0.1 requests. The next native acceptance must start with a fresh
  owner email and confirm same-window return, immediate sidebar, inline folder
  creation and logout/sign-in with another email. Release packaging requires a new
  patch version; existing 2.0.1 EXE/VSIX bytes are unchanged.

### Repeatable owner reset — 2026-09-06

- Added `scripts/reset-owner-test-account.cjs`, an operator-only helper excluded
  from VSIX. Default is read-only preview. Rehearse/apply require the exact reviewed
  account UUID and `--confirm-email gilad@markman.co.il`; project and email are pinned.
  Tests cover argument/SQL-injection rejection, rollback-only rehearsal, stable
  per-account action IDs, non-test/admin/usage/hold checks and retained history.
- Owner directly requested deleting the new test registration. Read-only preview
  identified **15589956-352a-452e-aaed-a041224f9c37**, verified/active with exactly
  one unused 2M signup grant, no reservations/embedding requests, payments, admin
  role, holds, incidents or redeemed invitations. A guarded rollback rehearsal
  passed before apply; live state was locked and checked again on apply.
- The existing ledger writer cancelled the unused 2M, the account was closed and
  the supported Auth Admin API deleted only that UUID. Independent SQL postflight:
  target and owner-email Auth counts **0**, ledger net **0**, account web records
  **0**, `auth_cleanup_pending=false`, signed published packages **5**. Previous
  closed test identities and retained accounting/audit records were not removed.
  The registration deletion is permanent; retained audit history is not an account
  backup. Local files and Supabase/Render management accounts were untouched.
- Keys were captured only in memory and never printed or stored by the helper.
  Uncertain API outcomes stop without an automatic deletion retry. The helper is
  intentionally not suitable for paid customers, admins or accounts with usage.

### Approved 2.0.2 packaging and account-server rollout — 2026-09-06

- Owner approved updating the account server and preparing a Windows installer.
  Version `2.0.2` was assigned before packaging. The callback-only server commit
  `934b86d47883734b301a0166817ca4eedf8d994e` was committed and pushed first; the
  remaining client/version/documentation changes stay in the release commit.
  [Accounts and billing CI run 34014395916](https://github.com/MarkmanGilad/EditorLM/actions/runs/34014395916)
  passed both Windows setup-secrets and contracts/database jobs for that exact
  server commit before any deployment was attempted.
  No account reset, production database, managed-service, embedding, DNS, secrets,
  plan or deployment-trigger change was performed in this release task.
- `npm run package:release` succeeded: **370 Node passed, 0 failed, 2 optional
  skipped (372 total)**, including **103 managed-service Python tests**. Separate
  account-server **77 tests** and the actual local Auth/SMTP/PostgreSQL **19
  scenarios** passed. Tests used synthetic local identities and the existing test
  runtime, without Docker or external mail. VSIX exclusion and isolated module/
  tokenizer-WASM loading, Windows PowerShell parsing and Inno compilation passed.
- Artifacts, checked directly after packaging:
  - `release/editorlm-2.0.2.vsix`: **19,629,485 bytes**;
    SHA-256 `4502b699b9e1fe247858757c6912d5f8393c8d1ae480471324b309dbe080b06b`.
  - `release/EditorLM-Setup-2.0.2.exe`: **19,474,961 bytes**;
    SHA-256 `0474fd24907a60b6c783a3cffea7bb1bd345b57ace641bdf5370f9c9e96b0a83`.
  Packaged manifest and EXE product versions are `2.0.2`; Authenticode is
  `NotSigned`. The EXE was not run and no native installation is claimed.
- After verification, removed exactly `editorlm-2.0.1.vsix`,
  `EditorLM-Setup-2.0.1.exe` and `EditorLM-Setup-2.0.0.exe` from `release/`.
  An initial conservative reparse-point guard stopped without deleting anything;
  inspection established ordinary Dropbox cloud placeholders with no link target,
  and exact leaf-file deletion succeeded. No new backup was created. The active
  folder now contains only the 2.0.2 pair and unchanged `capabilities-1.4.0`.
  The owner requested this cleanup and a commit after every verified release;
  both standing rules are recorded in the development guide.
- **Deployment still pending at this checkpoint:** browser-plugin discovery timed
  out; the native-browser fallback was stopped before reading an unrelated user
  page. The owner was asked to open the account service in Render. No deployment
  was triggered. Server-first rollout remains mandatory because the old request
  model rejects `callback_uri`; new-client registration must wait for verified
  deployment of `934b86d`. The new server remains compatible with 2.0.1 clients.

### Owner installation test and 2.0.3 UI correction — 2026-09-06

- Before owner testing, Render showed account service `srv-dae5odv40ujc73dub06g`
  Live at `8e558d020d59a1f6547e79c104b1fc804533a598`. Its public health endpoint
  returned HTTP 200 and `{"status":"ok","service":"editorlm-account"}`.
  A manual deployment of `b30623130ad6c6a05c3f9a45836bc2ea10e19316` completed:
  deployment `dep-daeg1m1t0dsc73a2t630` showed **Deploy succeeded | Live**, duration
  57.8 seconds, with live log timestamp 2026-09-06 08:58:42 GMT+3. No deployment
  or Blueprint-sync settings were changed. This closes the preceding server-first
  deployment gate, not the native email/callback acceptance test.
- The owner chose to test personally. Their 2.0.2 screenshot showed the welcome
  editor, no folder open, Explorer selected, and Hebrew email/button labels inside
  an English page before language selection. Sidebar startup acceptance failed;
  email placement and spacing were visible, but later workflow checks were not
  reported. No account was deleted and no development project was initialized.
- The delayed welcome step explicitly reopened Explorer. Version 2.0.3 removes
  that switch and uses the contributed `editorlm.home.focus` command after opening
  the EditorLM container, including initial activation and reopening setup.
  Registration no longer inherits the global language saved by an earlier
  capability setup: welcome/sidebar labels, validation, progress and email requests
  use English. Capability language selection remains available later.
- The initial sandbox release check encountered three Windows DPAPI restrictions
  and a system Python without service dependencies. Re-running with the existing
  `.test-runtime/Scripts/python.exe` and normal Windows permissions passed
  **371 Node tests, 0 failures, 2 optional skips (373 total)**, including **103
  managed-service Python tests**. No dependency installation was needed for these
  test-environment corrections. Native acceptance remains the owner's next step.
- `npm run package:release` then passed VSIX isolation/exclusion and tokenizer/WASM
  execution checks, Windows PowerShell parsing and Inno compilation. Artifacts:
  - `release/editorlm-2.0.3.vsix`: **19,629,559 bytes**; SHA-256
    `7fad888a018066a5885a5fb01538f334525f44960c0f575a8fbc2689855c5738`.
  - `release/EditorLM-Setup-2.0.3.exe`: **19,476,448 bytes**; product version
    `2.0.3`; SHA-256
    `3011c1ff566bcb80ff89dc7c7cdb02e2058b0019972eec269ae0a2e4877aeb1f`.
  The new installer was not launched. After verification, removed exactly the
  superseded `editorlm-2.0.2.vsix` and `EditorLM-Setup-2.0.2.exe`; no backup was
  created. `release/capabilities-1.4.0` was preserved. No further server deployment,
  live signup, account deletion or provider operation was performed.

### 2.0.3 owner screenshot and 2.0.4 email correction — 2026-09-06

- Owner screenshot confirms the EditorLM sidebar selected alongside the setup
  editor and English labels in both email forms. Their email attempt shows the
  generic uncertain-send message; later onboarding steps remain untested.
- Public `https://app.editorlm.com/healthz` returned HTTP 200 and the expected
  account-service identity. Render application logs show successful startup of
  the earlier `b306231` deployment; request logs are unavailable on this service.
  No deployment, hosting-setting change, email retry or account reset was made.
- Read the installed VS Code `a44adf7f53` URI implementation. Native URL routing
  appends `windowId=<number>`; default `Uri.toString()` percent-encodes its `=`.
  Executing that installation's pure URI formatting functions locally against a
  synthetic fixed callback produced `?windowId%3D1`, rejected by EditorLM before
  any email HTTP request. Its `toString(true)` produced `?windowId=1`, accepted by
  the unchanged validator. No authentication values were read or printed.
- A compiled account-service regression using a URI object with the native
  serialization behavior failed with `editorlm_callback_routing_unavailable`
  before the correction. Existing plain-string mocks had hidden the defect.
  The 2.0.4 fix preserves separators with `toString(true)` and retains the exact
  callback/window allowlist, PKCE and single-request behavior.
- Release build passed **372 Node tests, 0 failures, 2 optional skips (374 total)**,
  including **103 managed-service Python tests**, with the existing test runtime.
  The new native-serialization regression now passes. VSIX exclusions, isolated
  module/tokenizer-WASM loading, PowerShell parsing and Inno compilation passed.
  - `release/editorlm-2.0.4.vsix`: **19,629,653 bytes**; SHA-256
    `8c885555f473af9e5bc0c2931a422cb4aedb6f06b9f331bcaec81f5f064a59a5`.
  - `release/EditorLM-Setup-2.0.4.exe`: **19,442,529 bytes**, product version
    `2.0.4`; SHA-256
    `ee07be74c84ea7e281c66b194ceb43d0163a5623b932670b9d22aa457dd5358c`.
  The installer was not launched. Exactly the superseded 2.0.3 VSIX and EXE were
  removed after verification, without a new backup. `capabilities-1.4.0` remains.

### 2.0.5 owner setup corrections — 2026-09-06

- Owner screenshots show registered account state and a 2,000,000-token balance.
  They report Back to choices freezing, unexpected Hebrew defaults, mixed
  languages, unwanted main-page logout, an awkward full-path folder field, and
  a second apparent freeze following agent extension installation. Registration
  is visibly active; exact original-window email return remains unverified.
- Read only safe local transaction fields and the registration inventory's
  schema/entry structure. The 09:16 transaction is `cancelled`; the 09:25
  transaction is `failed` with `registration_inventory_invalid`. The local
  inventory has the valid schema-1 format written by 1.4.0. No token/credential
  values were read, and no live inventory or project was changed.
- Progress polling formerly called `hostStatus` before reporting any operation
  state. The uninitialized-project error stopped its timer, stranding disabled
  approval buttons even as the operation cancelled or installed packages. Host
  diagnostics now run only at connection/terminal stages, and their failures do
  not suppress transaction state. Poll generations discard stale responses;
  transient status failures do not stop observation. Tests execute the real
  transaction manager's cancellation and the real webview script, plus failure,
  repeated confirmation, connection and reload/resume paths.
- Legacy inventory reads validate every entry and identity before deriving the
  schema-2 installation ID. Listing does not rewrite the file. A subsequent save
  retains all old leases; invalid identities/paths still fail closed. Isolated
  tests verify preservation of existing configuration and invalid legacy data.
- New setup begins in English rather than inheriting a global preference.
  The selected interface language is shared with the sidebar/welcome and saved
  per workspace. Folder handoffs are account-, time- and target-folder-bound;
  Windows path casing does not lose selections. Interface, chat and document
  language remain independent. Sign-out is now sidebar-only.
- Replaced the prefilled full-path field with a separate explanation and native
  VS Code folder chooser. Existing files remain in place; new folders can be
  created through that dialog. The host saves choices before invoking
  `vscode.openFolder` with `forceReuseWindow: true` and the EditorLM profile.
  Selecting/cancelling itself installs nothing. Unfinished setup reopens after
  reload and offers explicit retry, never an automatic package installation.
- `npm run package:release` passed **379 Node tests, zero failures, two optional
  skips (381 total)**, including **103 managed-service Python tests**. VSIX
  exclusion/isolation and tokenizer/WASM execution checks, PowerShell parsing
  and Inno compilation passed using the existing local test/runtime tools.
  - `release/editorlm-2.0.5.vsix`: **19,633,943 bytes**; SHA-256
    `73db950978e7454821ba0e27cd74a2efca00380a8d807a6ae1fa9c184d22da8a`.
  - `release/EditorLM-Setup-2.0.5.exe`: **19,479,507 bytes**, product version
    `2.0.5`; SHA-256
    `a94d26056879c5623c80697a3c145a05403ba0fa8d2aa8e62a1e2dee25fb5443`.
- The new installer was not launched. Removed the superseded 2.0.4 VSIX without
  a backup after verification. Removing its EXE failed because the old 2.0.4
  installer processes are still running; they were not terminated. **Pending:
  close that installer, then remove only its old EXE.** `capabilities-1.4.0` is
  preserved. No Render deployment/sync settings, account records, provider login
  or native installed extensions were changed by this development run.
- Remaining owner checks: post-fix visual language/layout, cancellation and
  review-again, native same-window folder selection and restored choices,
  complete selected-package/agent connection flow, and logout/account switching.

### Browser-to-desktop handoff feedback — 2026-09-06, deployment pending

- Owner screenshot shows the browser's Open EditorLM page remaining unchanged
  after the click. Added same-origin, CSP-compatible progressive enhancement to
  the ordinary completion form. On submit it replaces the heading/message with
  **Continue setup in VS Code**, explains the browser permission prompt and
  original-window continuation, and relabels the button **Open EditorLM again**.
  English and Hebrew are supported. It does not claim desktop launch or sign-in
  success merely from a click and does not forcibly close the tab.
- The existing CSRF/origin-protected POST and window-routed 303 callback are
  unchanged. There is no JavaScript token access, additional request, automatic
  retry or navigation interception. Without JavaScript the original flow still
  works. A server-confirmed completed view explicitly says to continue setup in
  VS Code and that the tab may be closed.
- Verification: **78 account-service Python tests passed**, TypeScript compile
  passed, and the new executed-JavaScript test passed for English/Hebrew submit
  feedback, accessible status, unchanged form submission and explicit retry.
  Existing account tests still verify callback window routing, redemption,
  CSRF/origin rejection, expiry and security headers. Native browser/external-app
  visual acceptance remains open.
- **Not deployed.** Manual Render account-service publication is needed before
  this browser change is visible. No installer update/version bump is needed;
  the 2.0.5 client artifacts are unchanged. Deployment/sync settings, account data,
  live installer processes and capabilities-1.4.0 were not changed.

## 2026-09-06 — Client 2.0.6 release and owner-confirmed test-account reset

- Built the requested Windows release with sidebar disclosure persistence,
  post-install Languages and add-ons access, truthful named English provider
  diagnostics, and visible sign-out progress/error handling. Duplicate sign-out
  clicks share one operation. A failure after local sign-out is distinguished
  from failure to clear the session. The owner's native sign-out failure has not
  been reproduced; no claim of native acceptance is made.
- `npm run package:release` passed 387 Node tests, zero failures and two optional
  skips (389 total), including 103 passing managed-service Python checks. VSIX
  isolated module loading/tokenizer/WASM checks and Inno compilation passed.
  The unsigned installer was not launched. Old 2.0.5 EXE/VSIX files were removed
  after verification; capabilities-1.4.0 was preserved.
- Artifact SHA-256: EXE (19,482,136 bytes)
  `7ce815c9b9569f132115a1485d6df11d7af9b0e993416592afc49f3b461ef8a9`;
  VSIX (19,635,543 bytes)
  `8d0e57f7abe1bafb7a4f37481edca433a48814108d727bae8fa7766e82cb0aa8`.
- The owner requested account cancellation for a fresh test and then explicitly
  confirmed deletion. The pinned owner-reset preview found one active account,
  zero EditorLM admin memberships, no payment or embedding use, one unused 2M
  signup grant and no reserved balance. The guarded rollback rehearsal passed.
  Apply cancelled the unused grant and deleted only the reviewed Auth identity;
  independent SQL verification returned zero matching Auth users, ledger net zero,
  no pending Auth cleanup, no account web records and all five signed packages
  still published. Closure/ledger/audit history was preserved, not erased.
- After completion, the owner added that this was "the admin". Reported the
  completed deletion immediately and requested clarification: the reviewed row
  had no EditorLM admin role. No Supabase/Render management identity was touched.
  Do not assign an admin role automatically on re-registration.
- Remaining: native fresh-profile acceptance, missing Codex MCP ownership receipt
  repair (separate approval), and manual publication of the existing browser
  feedback enhancement. No deployment/sync change, live MCP mutation, local
  profile deletion or project initialization was performed by this release task.

## 2026-09-06 — Missing-account guidance release 2.0.7

- Packaged the owner's requested recovery wording: both sidebar and welcome
  direct a stale saved sign-in to sidebar sign-out/change-account, then email
  sign-in. Removed the misleading owner-contact and primary connection-retry
  guidance for this state. Error guidance stays English in both interface locales;
  logout remains sidebar-only and local project files are preserved.
- `npm run package:release` passed 388 tests, zero failures, two optional skips
  (390 total), plus isolated VSIX loading/tokenizer/WASM verification and Inno
  compilation. The unsigned installer was not launched. Native acceptance and
  the previously recorded MCP/server-deployment gaps remain open.
- SHA-256: `EditorLM-Setup-2.0.7.exe` (19,481,230 bytes)
  `a7972c3a3e1549f5629300a4426b38305b533d4e3aaf9254a3d8b9a3e3798d14`;
  `editorlm-2.0.7.vsix` (19,635,607 bytes)
  `f87a7e3a574df6e4d3d4f323a1d2a3422f378d965f3552e7d78747a89a5ad45d`.
- Removed only superseded 2.0.6 EXE/VSIX artifacts after verification; their
  source remains in Git. Preserved capabilities-1.4.0. No account, profile, live
  MCP configuration, deployment or automatic sync changes were made.

## 2026-09-06 — Repeated setup failure and second requested test reset

- The owner explicitly requested a product-level installer fix, not a manual
  repair of the current installation. Read-only inspection confirms the existing
  Codex entry targets the old unversioned `mcp-runtime/mcp/server.js`, with 24
  tool-approval entries, while its ownership receipt is absent. Retry now records
  generic `capability_installation_failed` after rollback remains incomplete.
  The migration/retry fix is still pending; no live MCP configuration was changed.
- The owner subsequently requested deletion of the newly registered test account
  and EditorLM VS Code profile. Preview again found no application-admin membership,
  payment, usage or reserved tokens. The guarded rollback rehearsal passed, then
  explicit apply cancelled the unused 2M signup grant and deleted the reviewed Auth
  identity. Independent checks returned zero matching Auth identities, ledger net
  zero, no pending Auth cleanup, no account web records, and five published signed
  packages. Audit history and local project files were preserved.
- The only returned VS Code window used the EditorLM profile. Windows Computer
  Use opened the Command Palette but failed on profile-management input with
  unavailable input geometry, then unavailable cached element after reobservation.
  Profile deletion was not performed; no direct storage/database edit was used
  as a fallback. The user was told that account/profile deletion alone does not
  simulate a new computer because shared credentials and host MCP state remain.

## 2026-09-06 — Host retry regression reproduced with a second account

- The owner reported the same ownership error on the main computer with a new
  EditorLM account, followed by generic installation failure after opening the
  agent panels and retrying. Read-only inspection confirmed a local EditorLM
  Codex section matching the exact historical template and no ownership receipt.
  Changing the EditorLM email does not isolate this machine-level configuration.
  No live configuration, credential, account or profile was changed.
- Product changes recognize only the exact pre-receipt template, save an
  exclusive byte-for-byte backup before migration, and retain a legacy lease so
  older projects are not silently unregistered. Modified or foreign sections
  remain protected; retry does not bypass ownership checks.
- A second regression was reproduced in an isolated setup fixture: retry reused
  the operation ID but overwrote the original transaction baseline after the
  newly created shell had been retained. It then treated that shell as an
  existing installation and left failed registration intents behind. Setup now
  preserves the original initialization baseline and checks restored state before
  another attempt. Recovery preserves the actionable original error, and resume
  publishes an active state before returning instead of returning the old failure.
- All 30 focused manager, capability-service, Codex-ownership and installer
  progress tests passed. Coverage includes three repeated failures without
  leaked intents or modification of foreign configuration, followed by a
  successful retry after resolving the conflict inside the test fixture only.
  These changes are not yet in the existing 2.0.7 installer; a packaged release
  and native acceptance test remain required.

## 2026-09-06 — 2.0.8 clean-install and progress verification

- The owner's Sandbox screenshots identify a different terminal failure:
  LibreOffice could not be provisioned because winget was unavailable. The
  Windows installer now uses the vendor's pinned MSI directly, preserving an
  already installed renderer. MSI/UAC failures remain failures; exit 3010 never
  causes an automatic reboot and requires renderer discovery before proceeding.
- Downloaded the 374,906,880-byte official LibreOffice 26.8.0 x64 MSI into an
  ignored verification directory, without installing it. Its SHA-256 matches
  the vendor metadata and the pinned value in the installer. Authenticode status
  is Valid, with The Document Foundation / LibreOffice Build Team as signer.
- Native setup now receives worker stage, elapsed time, real download byte count
  and qualified inactivity messages, plus an installation-log button. The
  supervisor observes the MSI log as activity and preserves child exit status.
  A real synthetic worker test verifies changing status and nonzero completion;
  mocked MSI tests cover ten outcomes without installing software on the host.
- `npm run package:release` test gate passed 402 tests, zero failures, two optional
  skips (404 total), including all 103 Python service tests. A stale static check
  was updated to assert consent precedes the new `ExecAndLogOutput` launch.
- No host/Sandbox installation, live MCP repair, account mutation, server deploy
  or sync setting change was performed. Native testing of the new MSI/UAC flow,
  visible progress layout, original-window callback, package completion, and
  account switching remains required. Preserve capabilities-1.4.0.
- Release packaging completed: isolated VSIX module loading/tokenizer/WASM
  verification and Inno Setup 6.7.3 compilation passed. The installer was not
  launched. Packaging still warns about absent license metadata and unbundled
  JavaScript; these warnings are not new native-install acceptance evidence.
- SHA-256: `EditorLM-Setup-2.0.8.exe` (19,485,506 bytes)
  `c9ec4709483160d3fd2f86a989c3650c7263335443c8e811c228ae0b9a53854b`;
  `editorlm-2.0.8.vsix` (19,637,700 bytes)
  `fa423a4514a730fc18585a6d2a8987ec533d624f84cb039b86e337093a609ef6`.
- Removed only superseded 2.0.7 EXE/VSIX files after the replacement pair passed
  packaging verification. Prior source remains in Git for rebuilding; existing
  Sandbox snapshots were not changed. All capabilities-1.4.0 files remain.

## 2026-09-06 — Setup page disappears after signed-in installer activation

- The owner observed the setup/language entry page briefly appear and close in
  2.0.8, leaving an active account but no initialized project. The activation
  cleanup disposed `activeWelcomePanel` whenever the account was active, both
  immediately and again after one second. The independent startup welcome timer
  could open that page between those cleanup passes.
- Removed product-panel disposal from installer cleanup. It now closes only
  generated non-dirty installer Markdown and Microsoft welcome tabs. Signed-in
  activation explicitly opens the welcome page when setup remains necessary.
- Compilation and 94 focused tests passed: 93 project-workflow tests and one
  executable cleanup regression against the compiled function. The latter
  preserves an existing setup panel, a language panel opened between cleanup
  passes, dirty content and unrelated documents. No live installation was
  changed. This correction is source-only, pending the next versioned release;
  the existing 2.0.8 installer has not been overwritten.

## 2026-09-06 — Release 2.0.9 for setup-page retention

- Packaged the owner's requested correction: installer completion no longer
  disposes the EditorLM setup page for a signed-in account, including the delayed
  second cleanup. Signed-in activation still opens setup for an unfinished
  project. Existing 2.0.8 live-progress, direct LibreOffice MSI and safe MCP retry
  changes are retained.
- `npm run package:release` passed 403 tests, zero failures and two optional skips
  (405 total), plus isolated VSIX loading/tokenizer/WASM verification and Inno
  Setup compilation. Native installation and visible setup-page acceptance remain
  for the user's next test; the installer was not launched by this release action.
- SHA-256: `EditorLM-Setup-2.0.9.exe` (19,487,487 bytes)
  `ba666090a4a5753334da2818dff80cc79e5a83b6ed9ae707f3e5dc924429c3d8`;
  `editorlm-2.0.9.vsix` (19,637,764 bytes)
  `4f957888875bc219a57dc24c808ff2cb03f539e1248ad63cf50b7213d1fac5c2`.
- Removed only superseded 2.0.8 EXE/VSIX installers after replacement verification;
  their source remains in Git for rebuilding. Preserved capabilities-1.4.0 and
  existing Sandbox snapshots. No live account, profile, MCP configuration,
  installation, deployment or automatic sync settings were changed.

## 2026-09-06 — 2.0.10 manual-test candidate: two narrowly scoped fixes

- Read-only inspection of the installed 2.0.9 recognition code confirmed the
  repeated MCP conflict: the same live legacy section was recognized with its
  old VS Code globalStorage registry path, but rejected with the actual new
  LocalAppData/EditorLM registry path. No ownership receipt existed. The earlier
  migration test incorrectly kept the source and destination registry identical.
- Added a regression with distinct Roaming/Code and Local/EditorLM locations and
  observed `codex_mcp_ownership_conflict` before changing production code. The
  registration caller now supplies legacy locations derived only from VS Code's
  trusted extension storage path, including the default-profile location for a
  named profile. Recognition still requires the entire exact historical template;
  edited policies, foreign paths and mismatched receipts remain protected.
- The owner separately confirmed loss of focus before typing in the email field.
  Welcome rendering previously replaced the webview HTML on unchanged background
  refreshes. It now deduplicates per-panel render state and uses an explicit form
  render revision: draft edits do not replace input DOM; submission, feedback and
  sign-out/reset still render. The sidebar uses the same draft distinction.
- Before the owner's request to defer further tests, 19 focused tests passed,
  including the compiled registration entry point with both default/named-profile
  storage and a compiled welcome-refresh regression before/between keystrokes.
  Live config was not repaired or modified. Native verification is still pending.
- At the owner's explicit request, 2.0.10 uses compilation and packaging only:
  no new full-suite run or post-package execution test. Manual acceptance should
  first verify uninterrupted email entry, then Codex registration and one retry.
  No unrelated UI, prerequisite, account, server or sync behavior is changed.
- Compilation, VSIX packaging and Inno Setup build completed. As requested, the
  automated suite and isolated post-package execution verifier were not rerun.
  This candidate is for manual testing, not a claim that native setup is fixed.
- SHA-256: `EditorLM-Setup-2.0.10.exe` (19,487,877 bytes)
  `5f6abf65c2758b182fd605d1116c5c15d8c58a4defaa23914e82b93ff8aa9ff4`;
  `editorlm-2.0.10.vsix` (19,638,349 bytes)
  `6c09a8d98b799413cb20f16a732f78b17acb39944c3046235672796bd50b793f`.
- Superseded 2.0.9 EXE/VSIX files were removed after successful packaging;
  source commit a0f4688 permits rebuilding them. capabilities-1.4.0 and all live
  accounts, installations, configuration and Sandbox snapshots were preserved.

## 2026-09-06 — 2.0.11 manual-test candidate: connection step only

- The owner reported a transient English result after Check connection while
  both assistant accounts were signed in. The observer posted the generic state
  every 1.5 seconds, overwriting the button handler's result. The verification
  result now remains part of that state's updates, names missing hosts, and is
  cleared only by another check, actual readiness, or a state transition.
- Read-only local inspection found neither host readiness record for the current
  2.0.10 test project. Code inspection established that readiness was recorded
  only after successful get_skill. A native MCP tools/list request already asks
  the authenticated, workspace-bound bridge for project capabilities, but that
  connection was not recorded. This confused workflow-skill loading with setup
  connectivity. Discovery now records readiness only for a selected host with
  an installed provider operation and accepted usage consent; secret validation,
  workspace matching and trust checks still precede the record.
- Instructions now explicitly say to reload the same VS Code window once to
  load changed tool configuration, open the selected assistant panels, approve
  EditorLM if prompted, and check connection. No new sign-out, account login or
  installation is presented as the remedy for an already signed-in user.
- Added two focused regressions for authenticated discovery and persistent
  verification feedback. They have NOT been run: the owner's deferred-test
  direction is preserved. This release uses compilation and packaging only.
  Native checks must confirm both hosts connect without loading a workflow skill,
  missing-host errors remain visible, and Check connection can complete setup.
- Changes are limited to this connection step, its wording, tests and release
  metadata. No account, project content, live MCP configuration, provider session,
  server, sync settings or unrelated installer behavior was changed.
- Compilation completed and the VSIX/Windows installer artifacts were produced.
  Automated regression execution and native acceptance remain deferred; artifact
  creation is not evidence that the end-to-end installation now succeeds.
- SHA-256: `EditorLM-Setup-2.0.11.exe` (19,487,977 bytes)
  `b29c4d9073d15421ec70f60879950528e7b2a8d0564aaee2c86e14b42eccfa3d`;
  `editorlm-2.0.11.vsix` (19,639,028 bytes)
  `7af974f4ac5bddecdbed97990581963a742bcc955e2586029f9432537bfea75b`.
- Superseded 2.0.10 EXE/VSIX artifacts were removed; commit f0de2fb retains their
  rebuildable source. capabilities-1.4.0 and existing Sandbox snapshots remain.

## 2026-09-06 — 2.0.12 manual-test candidate: local setup checks and panel controls

- The owner approved removing assistant-session observation as an installation
  gate. Observations were operation-bound and asynchronous; a repeat installation
  could invalidate the earlier observation without any assistant sign-out.
- Setup now automatically checks each selected extension and reads back its
  EditorLM MCP registration. It starts only the trusted installed EditorLM Node
  runtime (never a command taken from user configuration), checks MCP initialize,
  the expected tools/list, and a strict authenticated project-bridge response.
  The child process has a 15-second deadline and is terminated on completion or
  failure. No provider request, workflow tool execution or assistant login occurs.
- tools/list still has its normal core-tool fallback, so it alone cannot pass the
  setup check. The additional local `editorlm/setup-check` must succeed. Discovery
  no longer writes an assistant-readiness receipt. Repeated setup and the retry
  button perform fresh local checks, without waiting for an assistant callback.
- Successful local checks finish setup automatically. Failure remains visible,
  names the assistant/configuration/runtime stage, and permits an explicit local
  recheck. Completion instructs users to open their assistant panel, sign in only
  if prompted, and approve tools when required. It does not certify a live agent
  session or tool approval. Existing ownership/collision protection is unchanged.
- Renamed the setup entry to Settings / הגדרות. Initialized panels place Settings
  with a gear icon and Account with a simple avatar at the bottom. The avatar
  toggles explicit My Account, Refresh balance and Sign out/change account buttons;
  its open/closed state survives document refresh. Existing command handlers are
  reused. No account or sign-out backend behavior was changed.
- Owner explicitly requested no tests and local commit only. TypeScript compilation,
  VSIX packaging and Inno compilation succeeded. Existing affected test fixtures
  were adjusted, but no automated tests, packaged execution checks, native UI tests
  or live installation were run. Manual acceptance remains pending for initial
  setup, repeated settings installation, local-check failure/retry, and the account
  menu remaining open and dispatching each action. No push or server deployment.
- SHA-256: `EditorLM-Setup-2.0.12.exe` (19,436,151 bytes)
  `8ce02a60b529d8a8d66d84ff3b8a74c2061ebae62c945a09945aec1fc13c1988`;
  `editorlm-2.0.12.vsix` (19,642,800 bytes)
  `d3c6dd3193efd9403e569af8a466839e581e123304c56d1b779e8df4146b66eb`.
- Superseded 2.0.11 EXE/VSIX artifacts were removed after packaging. Commit 0f31754
  retains their rebuildable source. capabilities-1.4.0, live installations and
  existing Sandbox snapshots were preserved.

## 2026-09-06 — 2.0.13 manual-test candidate: keep the sidebar visible

- The owner reported that the EditorLM panel disappeared at installation end.
  Code inspection found that Done disposed the setup tab without restoring the
  sidebar, and automatic completion did not explicitly reveal the sidebar. This
  establishes missing visibility handling, not which native action hid the view.
- Scope is limited to showing the existing EditorLM activity-bar view once on
  completion and again after Done closes the setup tab. There is no recurring
  focus timer and no change to MCP verification, accounts, or panel content.
- Automated tests and native UI acceptance remain deferred at the owner's request.
  Manual acceptance: complete setup, then click Done; EditorLM's sidebar must
  remain visible while the setup tab closes normally.
- TypeScript compilation, VSIX packaging and Inno compilation succeeded; no tests
  were run. The owner additionally reported that Account did not respond. It is
  not yet established whether this means the local avatar menu or My Account's
  browser-link request; no speculative account changes are included in 2.0.13.
- SHA-256: `EditorLM-Setup-2.0.13.exe` (19,434,966 bytes)
  `4170e802ee35085f6285519444e2b71ffff32da39a0ad1c46a52479389f7ae60`;
  `editorlm-2.0.13.vsix` (19,642,960 bytes)
  `573e06a6b05c69456b5e3255a72bdad9f97cee8b3ee6bf719fbfb156ed652557`.
- The superseded 2.0.12 VSIX was removed and can be rebuilt from commit 8d8ad04.
  Its EXE remains because Windows reported it in use; cleanup is pending release
  of that file. No process was interrupted. capabilities-1.4.0 was preserved.

## 2026-09-06 — 2.0.15 manual-test candidate: native Account menu

- The owner clarified that the unresponsive control is Account beside the avatar,
  not My Account's browser-link request. The old menu lived inside the regenerated
  webview. Code inspection shows background account reads change snapshot times
  and can replace that document; the exact native click failure was not reproduced
  because the owner requested no tests.
- Replaced only that inline toggle/menu with the normal webview command dispatcher
  and a native VS Code selection menu. Opening the menu performs no account or
  network read. Its three choices reuse My Account, Refresh balance and Sign out
  actions. Cancellation performs no action. A duplicate-open guard lasts only while
  the menu is visible, not while a selected browser/account request runs.
- The native menu is independent of webview layout and refresh; it does not close
  on focus loss. Settings, balance display, MCP checks, server/session code and
  the preceding sidebar completion fix are unchanged.
- An intermediate 2.0.14 package was superseded before handoff to keep the menu
  available while a browser-link request is pending. Package version was incremented
  again per the local VSIX rule. Affected existing test expectations were updated
  but not run. Only compilation and packaging were performed; native click, menu
  persistence, cancellation and all three actions still need manual acceptance.
- TypeScript compilation, VSIX packaging and Inno compilation succeeded. SHA-256:
  `EditorLM-Setup-2.0.15.exe` (19,435,541 bytes)
  `090b257ebba25be820b8da39e0e22ccbb3dcc61237ffbc553b6c6dcecf71f817`;
  `editorlm-2.0.15.vsix` (19,643,006 bytes)
  `2ae0f55d8fa15d159d69db47a98d1a2446bce21acf5b2e69a796b078b108d667`.
- Superseded 2.0.13 and intermediate 2.0.14 pairs were removed. The 2.0.13
  source remains in d15ccf1; 2.0.14 was an unhanded-off intermediate build of this
  change. The 2.0.12 EXE remains locked and was left untouched. Capability packages,
  live installations and server/sync settings were preserved. Local commit only.

## 2026-09-06 — 2.0.16 candidate: visible user folders and Getting Started help

- Scope approved by the owner: hide entire `.agents`, `.claude` and `.editorlm`
  parents; expose an initially empty `user Skills/` folder; put user-excluded
  documents in `sources/excluded/`. No migration of previous projects was added.
  TypeScript discovery and Python processing share the direct-subtree exclusion;
  same-named nested evidence folders remain valid. Personal skills remain editable,
  receive native discovery stubs, and do not trigger misplaced-source warnings.
- Added a short bilingual, themed Getting Started guide with folder explanations,
  recommended workflow bullets, and a reminder to ask the assistant. Done after
  initial setup opens it while preserving the EditorLM sidebar. Help (?) at the
  panel footer opens the same guide; repeated clicks reuse its tab, and closing it
  does not alter setup or project state. No workflow-stage inspection was added.
- The owner subsequently authorized tests. The focused suite passed **114/114**:
  gettingStarted, projectLayout, projectWorkflow, userSkills, projectFileVisibility,
  panelInteraction, setupConnectionRegression. Coverage includes English/Hebrew
  Help dispatch, guide close/reopen, Done routing, hidden parents, personal skill
  discovery, and exclusion from registration, extraction and OCR. One older VM
  regression harness was updated to reference the extracted bridgeSecurity import;
  authentication product code was not changed.
- Full `npm test` before the final Done-routing test: **405 passed, 7 failed,
  2 skipped (414 total)**. Three Windows DPAPI tests failed with Windows key
  protection unavailable in this execution context; the Python service test could
  not import `httpx` (three module-import errors, 29 Python skips). Three existing
  UI expectations still assert old inline Sign out/My Account or old connection
  wording. These out-of-scope product areas and test expectations were not changed.
  No claim of a fully green release or successful native installation is made.
- TypeScript compilation, VSIX packaging, isolated packaged extension/tokenizer
  verification, and Inno compilation passed. Native visual/installation acceptance
  remains pending. No installed extension, Sandbox, account or provider session was
  modified. The server workflow source reflects the new folders but was not pushed
  or deployed; hosted workflow guidance still needs a separately approved release.
- SHA-256: `EditorLM-Setup-2.0.16.exe` (19,496,773 bytes)
  `8e5af43182097251bef79dcefa13bf0d4588a8f23e3abc76d08fb29952ab95d7`;
  `editorlm-2.0.16.vsix` (19,646,634 bytes)
  `1d7bf29966f7fb1dfc9aff461238042078959840bc4172c4eecd593340a048c8`.
- Keep the preceding 2.0.15 EXE while full/native acceptance is incomplete; the
  superseded 2.0.15 VSIX can be rebuilt from 48c0471. The locked 2.0.12 EXE and
  independently versioned capabilities-1.4.0 are untouched. Local commit only.

## 2026-09-06 — 2.0.16 test-only follow-up: all seven failures resolved

- The owner authorized updating the three stale UI tests and diagnosing the test
  environment while testing the application manually. No production source,
  account, installation, server, package version or installer was changed.
- Updated assertions to match the approved native Account menu and independent
  local MCP setup checks. Configuration failures keep sign-in guidance hidden;
  successful completion shows it without claiming the assistant account was
  checked. Added execution coverage for native menu localization, cancellation,
  My Account, balance refresh and sign-out routing. The test uses mock host actions
  only and checks that opening the menu performs no account action.
- The three Windows DPAPI tests passed unchanged when rerun outside the restricted
  tool sandbox: 11/11 tests across accountSetup, embeddingKeySetup and
  protectedSigningKey. They use generated temporary keys, never installed secrets.
  This isolates the previous failures to the execution environment; no encryption
  code or security policy was relaxed.
- The existing `.test-runtime/Scripts/python.exe` already contains the pinned
  httpx 0.28.1, fastapi 0.116.1 and uvicorn 0.35.0 dependencies. The previous default
  Python lacked httpx. Selecting the existing environment through
  `EDITORLM_TEST_SERVICE_PYTHON` ran all 103 Python service tests successfully,
  with no skips or dependency installations.
- Focused UI tests: 26 passed. Full `npm test`: **414 passed, 0 failed, 2 skipped
  (416 total)**, including the 103-test Python subprocess and 14 isolated Windows
  publisher scenarios. The two optional skips are deployed database integration
  and installed-Word rendering; neither was enabled. No real deployment or push
  was performed by the isolated publisher fixtures.
- Reproduction from the repository in a normal authorized Windows user context:
  set `$env:EDITORLM_TEST_SERVICE_PYTHON = (Resolve-Path -LiteralPath
  '.test-runtime/Scripts/python.exe').Path`, then run `npm.cmd test`. The environment
  override is scoped to that shell; no global Python or application setting changes.
- The owner's manual acceptance is still pending. The 2.0.16 EXE hash remains
  `8e5af43182097251bef79dcefa13bf0d4588a8f23e3abc76d08fb29952ab95d7`.
  No replacement installer is required for these test-only changes. Local commit
  only; the preceding installer files remain untouched during manual testing.

## 2026-09-06 — account action page replaces the native picker

- At the owner's request, Account beside the avatar now opens an EditorLM account
  tab instead of a Quick Pick at the top of VS Code. The localized page lists My
  Account, Refresh balance and Sign out or change account, each with a brief
  explanation, plus Close. My Account still opens the existing browser account
  flow; this is not a replacement account portal.
- Opening/revealing the page does not read account state or access the network.
  Repeated Account clicks reuse the tab without rerendering it. Action buttons
  show pending feedback and reject duplicates while a command is pending; Close
  remains usable. Completion does not claim successful login or a fresh balance.
  Confirmed sign-out closes the account tab through the existing reset-views hook.
- Existing account, refresh, sign-out, browser-proof and server implementations
  are unchanged. TypeScript compilation and 22 focused tests passed (accountPage,
  panelInteraction, interfaceLocale, gatewaySecurity, gettingStarted, signOut).
  Tests execute the actual page script and host method with mocked host actions;
  native visual acceptance remains pending.
- This source change, the preceding guide introduction and settings Close button
  are not yet in a replacement installer. The owner can continue testing the
  unchanged 2.0.16 binary. No build, installation, server deployment or push was
  performed; changes are committed locally.

## 2026-09-06 — Settings reconciliation and browser-account recovery, 2.0.17 candidate

- Settings now uses one Apply changes / החל שינויים action and an explicit
  confirmation summary of the retained/selected components, components disabled
  in this project, and conversation/document/scan languages. Separate Update and
  Disable controls were removed. Reinstall / התקנה מחדש uses the installed
  selection and pinned installed versions, not unsaved checkbox edits; it is not
  an EditorLM VSIX/application updater.
- New selected components are applied before retiring deselected components.
  Replacing an assistant requires a verified local configuration for the selected
  replacement, not an account-login observation. Pending/failed replacement rolls
  back the change; retry resumes the whole atomic change. Project settings/state
  snapshots reject stale confirmation. Core and at least one assistant remain
  required. Source files, user notes, external extensions and cached component
  files are retained. OCR defaults reflect the selected recognition packages on
  reopening Settings; this does not change agent-requested additive OCR installs.
- Reproduced a browser-account defect locally: a transient refresh failure in an
  existing browser session blocked a fresh desktop-issued handoff before number
  matching. The regression failed before the change. Session reuse now falls back
  to the normal number-matching flow on that failure, retaining the old session
  and requiring both desktop proof and browser cookie before issuing a new one.
  This is a demonstrated failure path, not proof of the exact cause of the owner's
  screenshot: the old page hid several distinct error codes.
- Browser error pages now distinguish expiry/reuse, cancellation, authorization,
  service outage and rate limiting, with fixed non-secret English error codes and
  explicit instructions to create a new request from My Account. They explain that
  no VS Code confirmation is pending for the failed page. One-use and 60-second
  server expiry, PKCE, CSRF, exact origin checks and account matching are unchanged.
- Verification: 426 Node tests passed, zero failures, two optional live DB/Word
  skips; the child managed-service suite passed 103 Python tests and the isolated
  publisher suite passed 14 checks. Separately, all 81 local account-service Python
  tests passed, including the HTTP regression with a stale cookie and unavailable
  refresh provider. These tests use isolated/mocked services, not the live account.
- Account-service deployment and installed-host manual acceptance remain separate
  gates. The Windows client installer cannot update the hosted browser service.
- `npm run package:release` completed: VSIX isolated extension loading and
  tokenizer/WASM checks passed, Windows PowerShell payload parsing passed and
  Inno Setup compiled the matching EXE. Standard missing-license and bundling
  advisories remain unchanged. The new installer was not run on the owner's host.
- Candidate files in `release/`: `EditorLM-Setup-2.0.17.exe` (19,445,253 bytes),
  SHA-256 `c12f03e2a47de69de9d87ca3e5d6f91f624f9cd348f303de662d92ab0dcdd19d`;
  `editorlm-2.0.17.vsix` (19,651,135 bytes), SHA-256
  `7967cc634f94df938d5b7a4f6fcbb14307f38891eaa1ce960c60d8d13f6930e3`.
  Superseded 2.0.16 EXE/VSIX files were removed after these checks; independently
  versioned `release/capabilities-1.4.0/` was preserved. No push or server deployment
  has been performed at this checkpoint.

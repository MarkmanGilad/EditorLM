# Track A — Free Signup and Credit Management

## Scope

- Parent: [roadmap and status register](01_Overview.md).
- Policy: [account/billing plan](00_Accounts_Signup_and_Billing_Plan.md). Approved amounts, retention periods, deletion confirmation and admin MFA rules apply unchanged.
- Deliver free signup, explainable credit, account/admin access and operational readiness. Do not build paid checkout in this track.
- Proposed new web service location: `gateway/account-service/`; confirm during A0. Existing managed-skill service remains separate.

## A0 — Baseline and contracts

**Work**

1. Inspect `src/gateway/`, `gateway/supabase/migrations/`, the embedding Edge Function, account UI, tests and release configuration.
2. Inventory every allowance/usage writer, reservation/recovery path, account-status check and entitlement creator. Confirm the missing future skill-row and recovery-authorization findings against current code.
3. Record repository versus deployed migration state separately. Report the proposed 2M uplift's affected account classes without exposing identities.
4. Run existing gateway/consent/client tests and SQL tests in an isolated environment. Record pre-existing failures.
5. Specify account/closure state transitions, ledger key/sign rules, lock order, retained identity references and compatible RPC responses. Resolve how legacy grants count toward signup eligibility so existing accounts do not receive a duplicate grant.
6. Validate supported Auth code exchange, MFA freshness and narrow revocation/deletion integration in a test environment. Resolve feasibility before building the public flow.
7. Resolve the HMAC key-version/rotation contract before A2. Older unexpired redemption records must remain detectable without storing raw email or extending their retention.

**Exit gate:** writer inventory, reproducible baseline, approved migration/credential boundaries and a concrete test matrix. No unresolved accounting transition is hidden behind a UI assumption.

**Deployment/recovery:** read-only inventory only. No production migration or new credential deployment.

## A0H — Isolated beta provisioning repair

**Entry:** A0 confirms the missing future skill-entitlement path; separate approval to implement/deploy the repair. Do not wait for A1.

- Amend `create_editorlm_account_for_user` to provision the default skill row; backfill only missing rows. Preserve status, allowances and deliberately disabled access; keep signup invite-only.
- Test new invited users, pending users, suspended/disabled accounts and idempotent backfill. Verify managed-skill access using a test account after deployment.
- Exit: repair evidence and affected-user communication recorded by the incident owner. No assertion of production impact without verification.
- Recovery: roll back the trigger change if necessary without deleting valid entitlement rows or altering balances.

## A1 — Ledger and safe accounting cutover

**Depends on:** A0 accounting contract.

**Work**

1. Add ledger, operation uniqueness, retention-safe references, restricted posting functions and paginated account-history reads in new migrations. Do not rewrite already-deployed migrations.
2. Preserve entitlement columns; atomically update ledger, cache and requests using the documented lock order. Apply account gates to normal and recovery dispatch.
3. Implement stable grant/adjustment/completion keys and conflicting-retry rejection. Recovery remains uncharged to the customer.
4. Backfill opening allowance and negative opening usage, skipping zeros. Preserve pending holds and higher grants; do not award new credit through backfill.
5. Rehearse a locking/maintenance cutover that backfills and replaces **all** writers without a gap. Keep minimum reconciliation available from cutover, not only after the dashboard is built.
6. Capture provider usage, model and historical rate from the first new dispatch, including uncharged recovery and settlement anomalies. A6 adds aggregation/UI, not the first durable capture. Mark pre-cutover historical cost unknown where no reliable snapshot exists.
7. Inventory `202608220003_editorlm_beta_allowance.sql` and `202609030002_editorlm_free_grant_allowance.sql` explicitly. Never replay the former's unconditional one-million assignment against existing higher allowances. Resolve approved legacy changes before opening backfill, or post only an approved positive difference through the ledger with migration/account-specific keys; no raw allowance writes after cutover.
8. Revoke unnecessary direct access on existing account, entitlement, request, invite and configuration tables, not just new ledger tables. Test effective role privileges and every executable posting function.
9. Handle above-reservation actual usage without silently clamping it: preserve no customer debit on this rejected-settlement branch, durably record full provider-paid usage and a terminal anomaly, release the hold once and alert. An uncertain completion response requires state reconciliation before any release or retry.
10. Align client/Edge Function tokenizers and normalized input, independently recomputing on the server. Fix the stale byte-estimator comment during implementation. Calibrate a shared versioned percentage/floor reservation margin; validate the runtime package rather than assuming WASM compatibility. Test near-balance limits without copying unverified language ratios into acceptance criteria.
11. Record measured/estimated/unknown usage explicitly; make fallback estimates visible in history/metrics. Obtain the owner's missing-usage charging rule and absorbed-cost budget before accepting A1. Never silently debit the full hold as measured usage.

**Tests:** extend the existing 23-assertion SQL suite with multi-account suspension/skill/RLS tests and real concurrent reserve/complete/release/grant/removal cases. Cover duplicate/conflicting keys, uncharged recovery, price changes, above-reservation anomalies, lost completion responses, unsafe legacy migration replay, crashes and ledger/cache/hold equality. Existing pgTAP success alone does not establish this coverage.

**Exit gate:** before/after balances match on migration fixtures, holds settle once, zero drift and compatible old-client request behaviour.

- Additional acceptance: quote/reservation policy parity on multilingual fixtures; absorbed anomalies produce full uncharged provider records and no customer debit; missing-usage responses retain their basis and follow the approved rule. Freeze `embedding-wire-v1` compatibility fixtures from A0.

**Deployment/recovery:** deploy only after authorized backup/restore rehearsal. On failure before commit, roll back the transaction; after cutover, disable new exposure and use ledger-compatible code or roll forward. Never restore pre-ledger writers.

## A2 — Verified signup and eligibility

**Depends on:** A1 and the A0 HMAC key-lifecycle contract.

**Work**

1. Add server configuration, disabled signup/grant flags and atomic pending-account/embedding/skill provisioning.
2. Handle verified inserts and first verification updates. Activate eligible users and post one configured grant; valid invites override the amount rather than add another grant.
3. Add unique email-redemption HMAC records and blocked-domain handling. Define active-account redemption tracking and the approved deletion-expiry lifecycle.
4. Backfill missing skill entitlements and legacy redemption evidence without re-enabling intentionally disabled or suspended accounts.
5. Separate expected business outcomes: pending verification, zero grant, exhausted credit and unavailable service. Never report a temporary failure as an empty balance.
6. Audit and remove legacy balance-expiry bounds/checks under the approved no-expiry policy, including invite and entitlement period handling. Do not change allowance, used tokens or holds. Explicit active-account authorization remains mandatory on normal and recovery paths.
   Update `create_editorlm_account_for_user` as well as existing rows so new invitations no longer copy period expiry into balances. Preserve any separately approved invitation-validity rule without turning it into credit expiry.

**Tests:** concurrent signup/verification replay, legacy accounts, invite override, blocked domain, flag off, suspended/deleted state, email normalization, one-year boundary and key rotation. An active account with an old expired period retains its balance and can use it after migration; invited/suspended/deleted accounts remain denied. Registration without another grant must remain possible.

**Exit gate:** verified signup creates one consistent account/grant/skill state; unverified users cannot spend or retrieve skills; migration awards no duplicate free credit.

**Deployment/recovery:** flags stay disabled for public users. Disabling new grants must not disable existing credit, Auth sign-in or request settlement.

## A3 — Sign-in, completion and email

**Depends on:** A0 validated Auth contract; use A2 accounts for final integration tests.

**Work**

1. Add the separate server-rendered completion service and supported PKCE/state exchange. Update the extension callback without breaking the documented old-client window.
2. Implement purpose-bound, one-use desktop and browser handoffs; secure cookie/CSRF handling; coordinated refresh and profile routing.
3. Configure test sender/templates and safe resend; prepare production sender/domain configuration without applying it automatically.
4. Add completion, expiry, wrong-profile and service-failure messages, each with one clear next action.
5. Own cross-window refresh coordination in `src/gateway/accountService.ts` and its shared host mechanism: serialize rotation, re-read credentials after acquiring ownership and prevent a stale failure from deleting newer credentials. A per-window mutex alone is insufficient.
6. Replace the shipped token-bearing URI callback deliberately. Before release, record the minimum supported extension version and a dated legacy-callback retirement milestone; require an upgrade after the compatibility window instead of extending the insecure path indefinitely.

**Tests:** interception/replay, 60-second handoff expiry, 15-minute pending state, concurrent refresh, closed app, wrong profile, separate browser, stale link, SMTP failure and enumeration resistance. Inspect logs for credential leakage.

- Include browser handoff during desktop refresh: sessions remain independent, with no shared rotating refresh token or lost desktop credentials.

**Exit gate:** real Windows and macOS round trips, retained cross-folder sessions, authenticated browser handoff and representative mail delivery evidence. A mocked callback is insufficient.

**Deployment/recovery:** approve DNS/SMTP/secrets separately. Keep old allowlisted callbacks through the compatibility window; rollback must preserve working credentials and existing access.

## A4 — Balance, history and administrator actions

**Depends on:** A1–A3.

**Work**

1. Extend account snapshots and panel/account pages with available/reserved/spent amounts, stale state and history. Confirm the display ratio before shipping it.
2. Add request-more-credit flow and known-account admin lookup. Keep workflow planning/source content out of these surfaces.
3. Add protected grant/adjustment, suspend/reactivate, skill-control and role operations; atomic audit, stable action IDs and last-admin protection.
4. Enforce MFA for admin access and trusted fresh verification for sensitive actions. Add the approved Auth-admin adapter; no broad public RPC or provider-owned Auth-table mutation.
5. Preserve all seven existing `get_current_editorlm_account` result fields and distinguish pending, absent account and missing-entitlement/configuration faults. Pending signup already provisions a zero entitlement; a missing row is not automatically normal pending state. Prefer an additive versioned RPC if return-type changes would break callers; otherwise replace transactionally with grants/dependencies verified.
6. Show exact token amounts on every history row even when headline balances use credits. Reject credit removal beyond available credit with `insufficient_available_credit`; unrelated existing holds do not prohibit a smaller valid removal.
7. Show provider-cost estimates with pricing version/time separately from customer credits. A provider-rate configuration change alone does not change the credit ratio. Serve balances/payment state from EditorLM records, not a synchronous payment-provider request.

**Tests:** arithmetic/rounding, pagination, stale snapshot, cross-account access, forged roles, direct RPC bypass, stale MFA despite fresh token, concurrent last-admin removal, audit failure and grant ceiling confirmation.

**Exit gate:** user can explain the balance; authorized admin action appears once; revoked/suspended access fails on every relevant remote path. No provider/admin secrets in client artifacts.

**Deployment/recovery:** pilot admin allowlist first. Disable an unsafe action independently without hiding balances or reverting ledger data. If Auth administration is unavailable, report its operator step explicitly; do not claim automated revocation complete.

## A5 — Account closure and retention

**Depends on:** A1, A2, A4; approved backup/HMAC/disclosure settings.

**Work**

1. Implement separately confirmed deletion showing the remaining credit and irreversible cancellation warning. Ordinary cancellation/suspension preserves credit.
2. Gate new dispatch, settle in-flight work, post one final closure adjustment and close the account consistently. Track external Auth failures as retryable closure work rather than pretending cross-service atomicity.
3. Detach/minimize retained references without losing reconciliation or late-operation protection; re-registration cannot restore cancelled credit.
4. Implement the approved one-year schedules with their distinct starting events, early usage deletion on account removal, and redemption expiry during eligibility lookup.
5. Add purge/restore-replay procedures. Keep active ledger and unresolved accounting operations outside telemetry cleanup.
6. Require all outstanding work reconciled and `reserved_tokens = 0` before the final balance-cancelling adjustment. Return `account_closure_pending_requests` with a retry/status action while work remains; do not expose an unexplained database constraint error.
   Also query outstanding request states, including `charged_to_account = false` recovery and settlement reconciliation. Test closure when the entitlement hold is zero but recovery is still reserved.

**Tests:** missing confirmation, zero balance, in-flight completion, repeated deletion, failed Auth revocation, late callback, leap-year/UTC boundaries, no retention reset on lookup, key rotation and restore with previously deleted records.

**Exit gate:** confirmed closure cancels once, retained data is minimal, expiry/purge is reproducible and backup limitations are disclosed. No effect on local project files.

**Deployment/recovery:** dry-run cleanup reports before enabling deletion jobs. Preserve evidence of pending closures; retries resume the recorded state. Never restore cancelled credit or reset retention timestamps automatically.

## A6 — Metrics and operational readiness

**Depends on:** A1–A5. Minimum reconciliation and durable provider-price/usage capture already exist in A1.

**Work**

1. Aggregate the A1 provider-usage/price records into trusted daily metrics and add durable rejection accounting. Separate customer charges, uncharged recovery and absorbed anomalies; never infer historical prices from current configuration. Separate attempted/allowed/rejected skill calls rather than using the rate-limit counter as successful delivery volume.
2. Add admin dashboard, notification outbox, digest, independent heartbeat/health monitoring and cleanup freshness checks.
3. Apply the policy's scheduling/retry defaults. Verify actual scheduler/provider support and incident-recipient delivery.
4. Obtain explicit numeric budget/volume settings; implement independent signup/grant/checkout controls and the approved provider-spend pause/resume procedure.
5. Capture skill attempts, authorization outcomes and delivery outcomes at their trusted service/authorization boundary. The resetting rate-limit counter cannot reconstruct historical delivery; distinguish an allowed request from a failed response.

**Tests:** historical price changes, uncharged recovery, SQL rollback rejection counts, forged metrics, retries, zero-activity digest, daylight saving, failed mail/scheduler, repeated alerts, retained-window labels and circuit-breaker recovery.

**Exit gate:** injected incidents are observable without relying solely on the failing component; reconciliation is clean; thresholds/owner/runbooks are recorded with no customer source data.

**Deployment/recovery:** deploy observability before public signup. Alert thresholds do not automatically confiscate credit or suspend users. Pausing new provider work still allows settlement of already-dispatched requests.

## A7 — Pilot, packaging and public signup

**Depends on:** accepted A0–A6; explicit production approval.

1. Run the complete policy acceptance matrix and record release evidence, not just test names.
2. Rehearse production migration and restore against an isolated representative dataset; confirm no pre-ledger writer remains.
3. Build/version matching VSIX and installers; run clean Windows/macOS and older-client compatibility checks. Keep only current release artifacts under release policy.
4. Deploy reviewed migrations/services with public signup disabled; smoke-test existing accounts, skills, normal/recovery embedding, history, admin access and deletion.
5. Enable a controlled pilot; verify real sender delivery, credits, exhaustion, digest/alerts and recovery. Record an owner-approved observation window and incident-free exit criteria before starting it.
6. Obtain public-activation approval; enable signup independently of payments. Keep paid checkout disabled.

- Before the pilot, classify unauthorized access, lost/duplicate customer charges, data leakage, unexplained drift and unrecoverable sign-in failures as stop conditions requiring correction and a new observation window. Absorbed anomalies are not automatically harmless: each must reconcile and remain within the owner-approved rate/cost budget. Exceeding that budget stops the pilot; do not assume language predicts an acceptable anomaly rate.

**Exit gate:** deployed revision/migrations/flags documented; no unexplained balance drift or critical failures; all required platform/security checks passed; rollback/pause has been exercised.

**Recovery:** disable new signup/grants as appropriate, preserve sign-in and accrued credit, reconcile pending work, then restore compatible services or roll forward. Never undo posted grants by deleting ledger rows.

## Review comment — A1 token counting (2026-09-04)

**Owner decision: use the existing tokenizer and count exactly; do not estimate.** `estimateEmbeddingReservationTokens` in `src/gateway/embeddingContract.ts` already counts with `cl100k_base` via the packaged tiktoken build, which is the encoding `text-embedding-3-large` bills in. A1 items 10 and 11 should be read against that decision rather than against a calibrated-margin approach:

- The work in item 10 is to run that same counting in the Edge Function — which today recomputes UTF-8 bytes — and to share one normalization rule between the two sides, so the number quoted, held and charged is the same number. Computing server-side is not optional: accepting the client's count would let an understated value buy free embeddings.
- "Calibrate a shared versioned percentage/floor reservation margin" is superseded. The one thing to settle is whether any floor is needed at all, and that is a measurement, not a calibration: capture the `usage` block from a real `text-embedding-3-large` response and compare `total_tokens` to the local count. If they match, no margin. If they differ, a small fixed per-request floor — not a percentage, not a language multiplier.
- Item 9's absorb-and-alert branch stays, and becomes more useful: with an exact count it fires only on a real mismatch instead of on the difference between two estimators.
- Item 11's `usage_basis` field stays valuable for the case where the provider omits `usage` entirely. With exact counting the fallback debits the true count, but the response should still be recorded as unmeasured.

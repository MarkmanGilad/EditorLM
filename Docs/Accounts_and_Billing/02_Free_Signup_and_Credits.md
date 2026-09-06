# Track A — Free Signup and Credit Management

## Scope

- Parent: [roadmap and status register](01_Overview.md).
- Policy: [account/billing plan](00_Accounts_Signup_and_Billing_Plan.md). Approved amounts, retention periods, deletion confirmation and admin MFA rules apply unchanged.
- Deliver free signup, explainable credit, account/admin access and operational readiness. Do not build paid checkout in this track.
- Account web service location: `gateway/account-service/`. Email PKCE, browser-bound handoff, account/history/credit-request, protected admin/MFA and confirmed closure pages are implemented and tested locally. Desktop account states and manual retention are also tested locally. Operational alerts, hosted/native acceptance, backup arrangement and production deployment remain. Existing managed-skill service stays separate.

## A0 — Baseline and contracts

**Work**

1. Inspect `src/gateway/`, `gateway/supabase/migrations/`, the embedding Edge Function, account UI, tests and release configuration.
2. Inventory every allowance/usage writer, reservation/recovery path, account-status check and entitlement creator. Confirm the missing future skill-row and recovery-authorization findings against current code.
3. Record repository versus deployed schema state separately. The approved fresh replacement is now verified with zero accounts; the 2M amount is the new verified-signup grant, not an uplift/backfill. Do not repeat the reset.
4. Run existing gateway/consent/client tests and SQL tests in an isolated environment. Record pre-existing failures.
5. Specify account/closure state transitions, ledger key/sign rules, lock order, retained identity references and compatible RPC responses. Test exactly one signup grant per account in the fresh schema; no legacy-grant accounting is required.
6. Validate supported Auth code exchange, MFA assurance and narrow revocation/deletion integration in a test environment. Local GoTrue integration now verifies PKCE, independent OAuth sessions and TOTP assurance; production settings remain a gate. Automated Auth revocation/deletion remains the separately approved future adapter, with the beta's explicit operator step.
7. No redemption-identifier work is required: repeat-grant prevention is deferred. Confirm the ledger's one-signup-grant-per-account constraint covers the in-beta case.

**Exit gate:** writer inventory, reproducible baseline, approved migration/credential boundaries and a concrete test matrix. No unresolved accounting transition is hidden behind a UI assumption.

**Deployment/recovery:** read-only inventory only. No production migration or new credential deployment.

## A0H — Provisioning repair already implemented

Capability migration `202609040001` already provisions the missing skill row on
activation and preserves explicitly disabled rows. The fresh Accounts baseline
carries that behavior forward, activates only verified eligible accounts, and has
local tests for zero-credit skill access and disabled-row preservation. Verify the
coordinated deployment with a fresh real account; no additional interim repair or
owner-account backfill is needed.

## A1 — Baseline schema, ledger and reconciliation

**Future paid-capability dependency:** the current closed beta intentionally grants
eligibility for every active catalog capability, including the medical package, to
every active account. Project activation remains opt-in. Before any capability is
sold separately, replace that automatic eligibility policy with an explicit product/
grant model and migrate already-created beta eligibility deliberately; do not infer
purchase from the existing `eligible=true` rows.

**Depends on:** A0 accounting contract.

**Work**

1. Use one consolidated baseline for accounts, entitlements, requests, skill entitlements and the ledger, with operation uniqueness, retention-safe references, restricted posting functions and paginated history reads. The owner-executed hosted replacement is verified. Historical unconditional allowance assignment and unsafe recovery/table-access paths are superseded; the earlier skill-provisioning repair is preserved. Keep runtime RPC contracts coordinated with the Edge Function and managed service. No additional teardown or historical capability migration remains.
2. Preserve entitlement columns; atomically update ledger, cache and requests using the documented lock order. Apply account gates to normal and recovery dispatch.
3. Implement stable grant/adjustment/completion keys and conflicting-retry rejection. Recovery remains uncharged to the customer.
4. Post the owner's intended allowance as an ordinary ledger grant with a stable key. There is no opening backfill and no opening entry kinds; nothing exists to preserve.
5. The schema contains no direct balance-write path: every change goes through the ledger by construction. Keep minimum reconciliation available from the start, not only after the dashboard is built.
6. Capture provider usage, model and historical rate from the first new dispatch, including uncharged recovery and settlement anomalies. A6 adds aggregation/UI, not the first durable capture. No legacy request backfill is needed in the fresh baseline.
7. The historical allowance migrations are superseded by the baseline schema and are not carried into it.
8. Revoke unnecessary direct access on existing account, entitlement, request, invite and configuration tables, not just new ledger tables. Test effective role privileges and every executable posting function.
9. Handle above-reservation actual usage without silently clamping it: preserve no customer debit on this rejected-settlement branch, durably record full provider-paid usage and a terminal anomaly, release the hold once and alert. An uncertain completion response requires state reconciliation before any release or retry.
10. Count reservation tokens exactly on both sides rather than estimating. Run the existing `cl100k_base` counting from `src/gateway/embeddingContract.ts` inside the Edge Function, which today recomputes UTF-8 bytes, and share one normalization rule so the number quoted, held and charged is identical. The server recomputes independently and never accepts the client's count. Validate that the packaged tokenizer loads in the Edge Function runtime rather than assuming WASM compatibility. Add no percentage margin: compare `total_tokens` from one real `text-embedding-3-large` response against the local count, and add a small fixed per-request floor only if they differ, recording the evidence. Fix the stale byte-estimator comment and the `estimatedTokens` naming in the same change. Test near-balance limits and concurrent holds.
11. Record measured/estimated/unknown usage explicitly; make non-measured settlement visible in history and metrics. A response without provider `usage` produces no customer debit: release the hold once, retain unknown usage with explicitly estimated provider-cost exposure, and alert. Never silently debit the reservation as measured usage. Alert above 2% uncharged recovery per UTC day and on any above-reservation event, without pausing usage or removing credit. **Owner decision, 2026-09-05: no daily or weekly cap.** Both optional server spend caps default to `NULL`; the former 5 USD weekly default is superseded. Test the disabled beta setting and future explicitly enabled caps separately.

**Tests:** extend the existing 23-assertion SQL suite with multi-account suspension/skill/RLS tests and real concurrent reserve/complete/release/grant/removal cases. Cover duplicate/conflicting keys, uncharged recovery, price changes, above-reservation anomalies, lost completion responses, fresh-baseline deployment isolation, crashes and ledger/cache/hold equality. Existing pgTAP success alone does not establish this coverage.

**Exit gate:** the owner's balance is explained entirely by ledger entries, holds settle once, reconciliation shows zero drift, and the schema offers no path that changes a balance without a ledger entry.

- Additional acceptance: client and server produce identical counts on multilingual fixtures; the server cannot reject solely because it used a different estimator. Concurrent work may change the balance after preflight, so server reservation remains authoritative. Absorbed anomalies retain provider records with no customer debit; missing usage stays unknown, with any cost exposure explicitly estimated. Freeze the narrow request fixtures from A0.

**Deployment/recovery:** the database is disposable until the first distribution, so recovery is rebuild-from-schema rather than restore-and-reconcile. Backup, restore rehearsal and forward-only recovery become requirements at the first distributed installer, not before.

The [fresh deployment procedure](07_Fresh_Database_Deployment.md) now assembles
the eight SQL modules and verified immutable capability publications into one
guarded transaction. Both isolated database suites use that same artifact path.
Preparation does not authorize the exact hosted teardown, rollout or activation.

## A2 — Verified signup and eligibility

**Depends on:** A1.

**Work**

1. Add server configuration, disabled signup/grant flags and atomic pending-account/embedding/skill provisioning.
2. Handle verified inserts and first verification updates. Activate eligible users and post one configured grant; valid invites override the amount rather than add another grant.
3. Add blocked-domain handling. Repeat-grant prevention across deleted accounts is deferred; the ledger constraint that allows one signup grant per account stays.
4. The baseline schema provisions the skill row with the account; no backfill or legacy redemption evidence exists to carry.
5. Separate expected business outcomes: pending verification, zero grant, exhausted credit and unavailable service. Never report a temporary failure as an empty balance.
6. Audit and remove legacy balance-expiry bounds/checks under the approved no-expiry policy, including invite and entitlement period handling. Do not change allowance, used tokens or holds. Explicit active-account authorization remains mandatory on normal and recovery paths.
   Update `create_editorlm_account_for_user` as well as existing rows so new invitations no longer copy period expiry into balances. Preserve any separately approved invitation-validity rule without turning it into credit expiry.

**Tests:** concurrent signup/verification replay, invite override, blocked domain, flag off, suspended/deleted state, email normalization, one-year boundary and key rotation. New credits have no expiry bounds; invited/suspended/deleted accounts remain denied. Registration without another grant must remain possible.

**Exit gate:** verified signup creates one consistent account/grant/skill state; unverified users cannot spend or retrieve skills; repeated verification awards no duplicate free credit.

**Deployment/recovery:** flags stay disabled for public users. Disabling new grants must not disable existing credit, Auth sign-in or request settlement.

## A3 — Sign-in, completion and email

**Local status — 2026-09-05:** email PKCE, encrypted one-use records, the completion
page and the replacement desktop callback are implemented. Real GoTrue/SMTP/HTTP
tests pass, including concurrent redemption and independent OAuth/MFA sessions.
The browser-bound account-page handoff and independent session refresh are now
implemented, including a matching-number confirmation for a new browser and reuse
of an existing same-user browser session. Explicit desktop sign-in/My Account
actions now allow a bounded public connection wait before creating expiring proof,
with concise progress in English/Hebrew; background account checks do not keep the
Free host awake. Existing short mutation deadlines and proof lifetimes remain.
The 2.0.1 client places a labelled email input directly on both the welcome page
and signed-out panel. Enter submits; progress, validation and retry errors stay
inline. Host-side validation and duplicate protection preserve the consent/account
gate. Unfinished typing survives background refresh in memory only; sign-out or
successful connection clears it. The VS Code top input and request notifications
are removed. English/Hebrew form states and narrow layout are checked locally.
The 2026-09-06 source correction reserves the feedback-line gap before sending.
Each new email flow obtains the current VS Code window's callback through
`env.asExternalUri`, keeps that exact allowlisted `windowId` URI in the encrypted
flow, and returns to it with the one-time state/code. The window ID is routing,
not authentication; PKCE, expiry, CSRF and one-use checks remain mandatory.
Deploy the account service before packaging/installing this new client; the live
2.0.1 client does not send the new field. Previously started flows are accepted by
the new server without weakening the new-flow allowlist.
Welcome, capability setup and the sidebar expose **Sign out or change account**.
Logout clears local credentials, pending proofs, entered email and the setup draft;
it preserves local projects and does not delete the hosted account or independently
authenticated browser session. A different email may then sign in on this computer.
Hosted mail receipt and one verified 2M grant were observed before the approved
owner test-account closure. The Chromium origin correction is now deployed.
Fresh native Windows registration, real Free-host cold-start behaviour and
authenticated browser handoff still require owner acceptance. See
[execution evidence](04_Execution_Evidence.md#authentication-and-completion--verified-locally).

**Depends on:** A0 validated Auth contract; use A2 accounts for final integration tests.

**Work**

1. Add the separate server-rendered completion service and supported PKCE/state exchange. Replace the extension callback outright: no installed client exists elsewhere, so there is no compatibility window to honour on this first release.
2. Implement purpose-bound, one-use desktop and browser handoffs; secure cookie/CSRF handling; coordinated refresh and profile routing.
3. Configure test sender/templates and safe resend; prepare production sender/domain configuration without applying it automatically.
4. Add completion, expiry, wrong-profile and service-failure messages, each with one clear next action.
5. Own cross-window refresh coordination in `src/gateway/accountService.ts` and its shared host mechanism: serialize rotation, re-read credentials after acquiring ownership and prevent a stale failure from deleting newer credentials. A per-window mutex alone is insufficient.
6. Own the Stage 14 email and completion-page items: production SMTP provider, sender domain, SPF/DKIM/DMARC and delivery monitoring, prepared here and applied under separate approval; and the production-domain completion page with its visible **Open EditorLM** action. Record the minimum supported extension version and upgrade path as the supported-version policy.
7. Remove the shipped token-bearing URI callback rather than deprecating it; nothing in the field depends on it. Record the first distributed version as the baseline minimum supported version, so that every release after the first distribution carries a real compatibility window instead of inheriting an assumption that none is needed.
8. Keep registration email entry and request feedback inside the page where the user starts signup, with safe resend and no separate VS Code input popup. Do not store the address in project files or send mail directly from the webview.

**Tests:** interception/replay, 60-second handoff expiry, 15-minute pending state, concurrent refresh, closed app, wrong profile, separate browser, stale link, SMTP failure and enumeration resistance. Inspect logs for credential leakage.

- Include browser handoff during desktop refresh: sessions remain independent, with no shared rotating refresh token or lost desktop credentials.

**Exit gate:** real Windows round trips, retained cross-folder sessions, authenticated browser handoff and representative mail delivery evidence. A mocked callback is insufficient. macOS is deferred.

**Deployment/recovery:** approve DNS/SMTP/secrets separately. The old callback allowlist entry is removed with the callback; rollback must preserve the owner's working credentials.

## A4 — Balance, history and administrator actions

**Local status — 2026-09-05:** My Account now opens the cookie-bound balance,
paginated token history and credit-request page. Admin/MFA pages support lookup,
manual token changes, account/skill pauses and truthful operator Auth-cleanup
confirmation. Real GoTrue/PostgREST HTTP tests verify MFA, role revocation,
concurrent grants and confirmed closure. UI checks cover English, Hebrew mobile
and dark mode. Desktop states now distinguish paused, closing, closed, absent and
unavailable accounts; the panel exposes My Account and an expandable balance.
Credential-bound display snapshots refresh on expiry and show a dated stale
warning on failure, never a made-up zero. Usage details include uncharged work,
unknown provider usage and historical cost metadata. Hosted/native acceptance
remains; local rendering is not proof of a production Windows round trip.

**Depends on:** A1–A3.

**Scope decided by the owner on 2026-09-04: build the administrator page, reduced.** A real page is required — granting credit during the beta is not reduced to a script — but it carries only what a single administrator needs. Kept: account lookup by email or ID, grant and remove credit, suspend and reactivate, disable skills, a required reason with a stable action ID, an atomic audit entry, typed confirmation for deletion, and MFA on the administrator session. [Deferred](../Future_Plans/Accounts_Operations_At_Scale.md): per-action fresh MFA re-verification, configured amount ceilings with a second confirmation, administrator role management and last-administrator protection. The monitoring dashboard deferred from A6 is a different surface and is not this page.

**Work**

1. Extend account snapshots and panel/account pages with available/reserved/spent amounts, stale state and history. The owner confirmed exact embedding-token display for the free beta; a priced-credit ratio is a future decision.
2. Add request-more-credit flow and known-account admin lookup. Keep workflow planning/source content out of these surfaces.
3. Add protected grant/adjustment, suspend/reactivate and skill-control operations, each with a required reason, a stable action ID and an atomic audit entry. The single administrator is assigned by the audited operator action already specified; no in-product role management, and therefore no last-administrator protection to enforce.
4. Enforce MFA on the administrator session, checked on every server request. Per-action fresh re-verification is deferred. Session revocation and account deletion use the explicit provider-dashboard operator step for the beta; the Auth-admin adapter is built when it is automated. No broad public RPC and no provider-owned Auth-table mutation, ever.
5. Preserve all seven existing `get_current_editorlm_account` result fields and distinguish pending, absent account and missing-entitlement/configuration faults. Pending signup already provisions a zero entitlement; a missing row is not automatically normal pending state. Prefer an additive versioned RPC if return-type changes would break callers; otherwise replace transactionally with grants/dependencies verified.
6. Show exact token amounts on every history row even when headline balances use credits. Reject credit removal beyond available credit with `insufficient_available_credit`; unrelated existing holds do not prohibit a smaller valid removal.
   Implemented as credit history plus a linked `/account/usage` detail page. The latter uses an account-scoped read-only RPC with a `(completed_at, request_id)` cursor; uncharged recovery and unknown usage remain visible without inventing zero-value ledger postings. No request input, fingerprints or project metadata are exposed.
7. Show provider-cost estimates with pricing version/time separately from customer credits. A provider-rate configuration change alone does not change the credit ratio. Serve balances/payment state from EditorLM records, not a synchronous payment-provider request.
   Provider details are collapsed by default. Usage remains explicitly measured or unknown; estimated cost is never presented as measured usage or an extra customer charge. Decimal arithmetic preserves small costs and historical price versions.

**Tests:** arithmetic/rounding, pagination, stale snapshot, cross-account access, forged roles, direct RPC bypass, an administrator session without MFA, and audit failure blocking the mutation. Step-up, ceiling and last-administrator tests belong with the deferred protections.

**Exit gate:** user can explain the balance; authorized admin action appears once; revoked/suspended access fails on every relevant remote path. No provider/admin secrets in client artifacts.

**Deployment/recovery:** pilot admin allowlist first. Disable an unsafe action independently without hiding balances or reverting ledger data. If Auth administration is unavailable, report its operator step explicitly; do not claim automated revocation complete.

## A5 — Account closure and retention

**Depends on:** A1, A2, A4; approved backup and disclosure settings.

**Local status — 2026-09-05:** the account holder sees the remaining balance and
separately approves irreversible cancellation. Balance changes require review;
pending/uncertain retries keep the approved action ID. Closure cancels once.
The platform administrator cannot initiate another user's closure. After the
user-confirmed closure, the administrator deletes the Auth identity through the
provider dashboard and types the exact account ID in EditorLM to record verified
cleanup. SQL refuses to record success while the Auth identity still exists.
The real local integration test executes that operator step through the supported
Auth API, never by editing provider-owned tables. Module 6 implements manual
retention/legal holds, bounded annual audit and expired web-state cleanup. Separate
minimal operation receipts preserve retry safety after audit expiry. MFA setup
keys are encrypted in separate five-minute records; cleanup preserves remembered
browser sessions. The [operator runbook](05_Manual_Retention.md) includes dry runs,
typed single-account confirmation, exception review and observed backup limitations.
Hosted execution and the chosen database backup arrangement remain pending; the
current Free-plan dashboard reports no scheduled backups or enabled PITR.

**Work**

1. Implement separately confirmed deletion showing the remaining credit and irreversible cancellation warning. Ordinary cancellation/suspension preserves credit.
2. Gate new dispatch, settle in-flight work, post one final closure adjustment and close the account consistently. Track external Auth failures as retryable closure work rather than pretending cross-service atomicity.
3. Detach/minimize retained references without losing reconciliation or late-operation protection; re-registration cannot restore cancelled credit.
4. Implement the approved one-year schedules with their distinct starting events and early usage deletion on account removal. No redemption identifier is stored in the beta, so nothing expires through the eligibility lookup.
5. Document the retention procedure and run it manually for the beta; the scheduled purge jobs, cleanup-freshness alerting and restore-replay procedure are [deferred](../Future_Plans/Accounts_Operations_At_Scale.md). The policy and its due dates are unchanged. Keep active ledger and unresolved accounting operations outside any cleanup.
6. Require all outstanding work reconciled and `reserved_tokens = 0` before the final balance-cancelling adjustment. Return `account_closure_pending_requests` with a retry/status action while work remains; do not expose an unexplained database constraint error.
   Also query outstanding request states, including `charged_to_account = false` recovery and settlement reconciliation. Test closure when the entitlement hold is zero but recovery is still reserved.

**Tests:** missing confirmation, zero balance, in-flight completion, repeated deletion, failed Auth revocation and late callback. Test retention due-date boundaries in the manual purge procedure now. Redemption-key rotation and restore-replay automation tests accompany those deferred features; there is no redemption eligibility record to read in the beta.

**Exit gate:** confirmed closure cancels once, retained data is minimal, the retention procedure is documented and executable, and backup limitations are disclosed. No effect on local project files.

**Deployment/recovery:** preserve evidence of pending closures; retries resume the recorded state. Never restore cancelled credit or reset retention timestamps. Dry-run cleanup reports are required when the deletion jobs are built.

## A6 — Metrics and operational readiness

**Depends on:** A1–A5. Minimum reconciliation and durable provider-price/usage capture already exist in A1.

**Work**

1. Keep the A1 per-dispatch capture of provider usage, model and price version as the durable record; never infer historical prices from current configuration. Daily aggregation, durable rejection accounting and skill attempt/authorization/delivery telemetry are [deferred](../Future_Plans/Accounts_Operations_At_Scale.md) — they are reads over data A1 already retains, and can be added when there is volume to read.
2. Send the threshold and incident alerts directly to the incident owner. The admin dashboard, notification outbox with retries, weekly digest, independent heartbeat monitoring and cleanup-freshness checks are [deferred](../Future_Plans/Accounts_Operations_At_Scale.md); the owner inspects the database directly at beta scale. Keep the managed service's health check.
3. Verify that alerts actually reach the incident owner. The scheduling and retry defaults in the policy document apply when the deferred notification machinery is built.
4. Implement anomaly alerts, independent signup/grant/checkout controls, the grant kill switch and audited manual provider pause/resume. Preserve optional daily and weekly automatic spend caps, **disabled for this beta**. Normal usage is limited by each account's remaining tokens, with manual replenishment; no automatic time-based refill or cap. Alerts do not interrupt valid usage.
5. Own the Stage 14 operations items at beta scale: health checks, rate-limit and error alerting to the incident owner, and the deployment pipeline — image build and publish, a post-deployment smoke test covering both skill retrieval and impairment-schedule lookup with digest verification, and rollback on failure. Blue-green deployment and uptime monitoring follow the deferred plan. The managed-service outage message is implemented in [Stage 14](14_Production_Deployment_and_Operations.md#managed-service-outage-message--client-implementation-2026-09-05), in Hebrew and English with correct direction. Keep it distinct from exhausted credit, suspension and pending verification; a temporary failure must never render as an empty balance. With no local fallback this is a release prerequisite, not follow-up work.
6. When skill telemetry is built, capture attempts, authorization outcomes and delivery outcomes at their trusted service or authorization boundary. The resetting rate-limit counter cannot reconstruct historical delivery and is not a substitute.

**Tests:** disabled daily/weekly defaults, balance exhaustion and manual top-up, historical prices, uncharged recovery, forged metrics, anomaly alerts reaching the owner, manual pause/resume, and explicitly enabled optional caps. Disabling a cap never silently resumes service. Digest, daylight-saving, scheduler-failure and alert-deduplication tests belong to the deferred plan.

**Exit gate:** an injected anomaly reaches the owner without imposing a usage cap; manual pause/resume works; optional automatic caps pass isolated tests but remain disabled in the deployed beta. Reconciliation is clean; settings, owner and runbooks are recorded without customer source data.

**Deployment/recovery:** deploy observability before public signup. Alert thresholds do not automatically confiscate credit or suspend users. Pausing new provider work still allows settlement of already-dispatched requests.

## A7 — Pilot, packaging and public signup

**Depends on:** accepted A0–A6; explicit production approval.

1. Run the complete policy acceptance matrix and record release evidence, not just test names.
2. Rehearse deployment and restore against an isolated dataset before distributing. This is where backup and restore discipline starts to matter: from the first installer onward the database is no longer disposable.
3. Build/version matching VSIX and Windows installer with the service origins preconfigured, and publish through the approved delivery channel with release notes and truthful signing status. Increment beyond the existing 1.4.3 capability test candidate for the coordinated Accounts release; independently signed capability packages remain 1.4.0. Run clean Windows checks. There is no older customer client to support on this release; from the next release onward, compatibility against the distributed beta version is required. macOS is deferred to Stage 23 by owner decision: activation does not wait for it, but the beta is offered to Windows users only and says so at download and signup. Do not claim macOS OCR or Word support or offer a macOS download before its gates pass. Keep only current release artifacts under release policy.
4. Deploy reviewed migrations/services with public signup disabled; smoke-test existing accounts, skills, normal/recovery embedding, history, admin access and deletion.
5. Enable a controlled pilot; verify real sender delivery, credits, exhaustion, manual replenishment, alerts and recovery. Verify both spend caps are disabled. Record an owner-approved observation window and incident-free exit criteria before starting it. Digests remain deferred.
6. Obtain public-activation approval; enable signup independently of payments. Keep paid checkout disabled.

- Before the pilot, classify unauthorized access, lost/duplicate customer charges, data leakage, unexplained drift and unrecoverable sign-in failures as stop conditions requiring correction and a new observation window. Investigate absorbed anomalies and above-reservation events; confirm that usage and balances reconcile. The 2% recovery threshold is an alert, not a pilot usage quota or automatic stop. There is no daily or weekly spend ceiling. The operator can pause for a confirmed fault, without confiscating accrued credit. Do not assume language predicts an acceptable anomaly rate.

**Exit gate:** deployed revision/migrations/flags documented; no unexplained balance drift or critical failures; all required platform/security checks passed; rollback/pause has been exercised.

**Recovery:** disable new signup/grants as appropriate, preserve sign-in and accrued credit, reconcile pending work, then restore compatible services or roll forward. Never undo posted grants by deleting ledger rows.

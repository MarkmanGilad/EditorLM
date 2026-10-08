# 13 — Accounts and Billing: Operations and Retention

**מקום בסדר הפיתוח, 2026-10-08:** המסמך נשאר רלוונטי ולכן מוספר, ולא הועבר לארכיון. ניטור תשלומים, תור התראות, רעננות ושחזור שייכים לשלב 4 שב־[מסמך 01](01_Development_Order_HE.md) וחוסמים פתיחת גבייה. ניהול משתמשים ומשאבי ענן ומסלול האיפוס הידני מפורטים ב־[מסמך 12](12_Cloud_User_Administration_and_Resource_Lifecycle_HE.md); זכאות בעקבות ביטול/כשל תשלום משולבת בשלב 6 וב־[מסמך 11](11_Paid_Billing_Implementation_HE.md). דוחות רחבים ותקציר שבועי נשארים אחרי ההפעלה; הגנות מנהלים נוספים נבנות כשמרחיבים את סמכויות הניהול. אין לבצע מחדש מחוון או מניעת ניסיון שכבר נמסרו, ואין להחליף את תנאי השימור במחיקת משתמש שאינו משלם.

**Updated 2026-10-07. Status:** remaining operational work after free-trial delivery. The user dashboard, repeat-trial prevention and scheduled free-allocation/identity maintenance are implemented; they are not future features. Production evidence and open acceptance checks are recorded in [Billing 05](05_Stage_3_Web_Trial_And_Release_HE.md) and [Billing 10](10_Admin_User_Dashboard_HE.md). The paid-launch subset is specified in [Billing 11](11_Paid_Billing_Implementation_HE.md); that plan takes precedence over earlier deferral assumptions here.

Payment alerts, durable retry, reconciliation and independent worker-freshness monitoring must be accepted before paid launch. Weekly digests and broader analytics can remain deferred. No new live verification was performed for this status update.

## Deferred — metrics and operations

| Item | What it does | Interim arrangement |
| --- | --- | --- |
| Financial dashboard additions | Add revenue, fees, refunds, reconciliation and webhook health to the implemented user/balance/usage dashboard | Billing 10 is delivered. Payment health is a launch gate; full profitability reporting can follow. |
| Weekly digest, including the zero-activity digest and daylight-saving handling | A scheduled summary that arrives even when nothing happened, proving the pipeline is alive | Not needed while the owner reviews activity directly and receives threshold alerts. |
| Notification outbox with retry and backoff | Pending/sent/failed states, retries at 1, 5, 15 and 60 minutes then hourly to 24 hours, stable deduplication keys, provider-acceptance versus delivery | Threshold alerts are sent directly. A failed send is visible because the owner is the only recipient and expects them. |
| Independent heartbeat and scheduler-freshness monitoring | Detects a dead scheduler that cannot alert on its own failure, and cleanup that has not run | The health check on the managed service stays. Scheduler liveness is inferred from the owner's own use. |
| Alert deduplication, severity escalation and recovery notices | One notification per condition, account and UTC day, with separate escalation and recovery messages | Alerts are sent as they occur; volume is bounded by a handful of accounts. |
| Per-account daily usage aggregates and retained reporting windows | Trend and per-account analysis over a labelled retention window | Provider usage, model and rate are still captured durably per dispatch. Aggregation is a later read over that data. |
| Durable rejection accounting and skill attempt/authorization/delivery telemetry | Counts rejections and skill calls at their trusted boundary, outside transactions that roll back | Diagnostic rather than protective. The rate-limit counters remain unsuitable as a historical source, which is why this needs real work when it is done. |

**Kept in the beta:** anomaly alerts, audited manual provider pause/resume, the grant kill switch, and durable per-dispatch capture of usage, model and rate. **Owner decision: no daily or weekly cap.** Optional automatic spend caps remain available but disabled (`NULL`); users exhaust their token balance and receive more only by manual grant. Enabling future caps requires an explicit owner decision.

## Delivered — repeat-trial prevention and maintenance

Verified-email HMAC eligibility, key-version handling, one-year retention, atomic trial activation and a bounded maintenance worker are implemented. A scheduled production run is recorded; end-to-end failure-alert receipt and the remaining live exercises are still open in Billing 05. Restore/key-continuity tests already exist; do not rebuild these mechanisms or restore the old automatic signup grant. Administrator-approved free extensions/gifts remain distinct from another automatic trial, including after paid launch.

## Deferred — administrator protections

The administrator page itself is built for the beta: account lookup, credit grant and removal, suspend and reactivate, disable skills, required reason, stable action ID, atomic audit entry, typed deletion confirmation and MFA on the session. What was removed is the machinery that assumes more than one administrator or an adversary inside an authenticated session.

| Item | What it does | Interim arrangement |
| --- | --- | --- |
| Per-action fresh MFA step-up | Requires re-verification within five minutes before a credit change, suspension, skill disablement, role change or deletion, using a trusted authentication timestamp | MFA is enforced on the administrator session and checked on every server request. The owner is the only administrator and the only person who can reach the page. |
| Amount ceiling with a second confirmation | Blocks a large grant behind an extra explicit step | Every credit change already carries a required reason and an audit entry, and the owner reviews the ledger directly. |
| Administrator role management | Adding and removing administrators from the product | The single administrator is assigned by the audited operator action. No in-product path exists. |
| Last-administrator protection | Prevents concurrent role removal, suspension or deletion from leaving no administrator | Not reachable: without role management there is no way to remove the only administrator. Build it together with role management, not separately. |
| Automated Auth session revocation and account deletion | A narrow server-only adapter performing exactly those operations against the identity provider | The explicit provider-dashboard operator step, already specified as the interim path. Incomplete revocation is reported truthfully rather than claimed. |

**Trigger:** a second administrator, or the first time someone other than the owner can reach the administrator page.

## Deferred — retention automation

| Item | What it does | Interim arrangement |
| --- | --- | --- |
| Scheduled purge jobs for usage aggregates, audit records and closed notification records | Automatic deletion at each record's own expiry, measured from its own starting event | The approved retention policy stands unchanged and is executed as a documented manual procedure. At beta scale the number of records is small and the owner performs it. |
| Cleanup freshness alerting | Monitor the existing trial worker and extend coverage to future purge jobs | The trial worker has local health checks and a recorded scheduled run; independent freshness and actual alert delivery require acceptance. |
| Restore-replay procedure | Reapplies deletions after a restore, before service resumes | Required from the first restore of a database holding other people's data. Scoped production-copy restore rehearsals already exist; full recovery and payment replay remain explicit acceptance gates. Never rebuild a populated production database from the baseline. |
| Broader cleanup and paid restore tests | Extend existing scheduler/restore/key-continuity coverage to new retained financial records | Trial recovery and key tests already exist. Keep their evidence; add only coverage needed for the new features. |

**Kept in the beta:** confirmed deletion with its warning and separate credit-cancellation confirmation, the atomic closure adjustment and its preconditions (all work reconciled, no entitlement hold and no outstanding recovery request), removal of email and display name on deletion, and the rule that account deletion never touches local project files.

## What must not be deferred with these

- Retention promises made to users are unaffected. Deferring the automation defers *how* deletion happens, never *whether* it happens or when it is due.
- Manual pause, the grant kill switch and anomaly alerts stay in the beta. Daily/weekly spend caps are optional and disabled; do not reinstate the superseded 5 USD weekly default when implementing the deferred operations features.
- Per-dispatch capture of provider usage, model and price version stays in the beta. Aggregation can be added later over retained rows; usage that was never captured cannot.

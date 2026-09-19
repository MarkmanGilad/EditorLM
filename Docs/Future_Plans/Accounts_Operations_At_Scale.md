# Accounts and Billing — Operations at Scale

**Status:** deferred by design. Specified, approved in principle, and not implemented for the free beta. This document holds the operational machinery that was left out of the delivered accounts and billing track ([Chapter 7](../Project_Book/07_Hosted_Services_Auth_and_Data.md), [Chapter 8](../Project_Book/08_Testing_Build_Installation_and_Operations.md#maintainer-runbook)) because it is sized for a public service rather than for a controlled beta. The track's own open items are in [Accounts and Billing — Future Plans](Accounts_and_Billing_Future_Plans.md).

## Why it was deferred

The first beta is distributed by the owner sending installer links to named users, so the number of users is chosen rather than discovered. At that scale the owner sees the whole system directly: a handful of accounts, a database he can query, and users he can contact. The controls that protect money and data stayed in the roadmap. The controls that substitute for not being able to watch a system by hand were deferred here.

**Trigger to implement:** whichever comes first — the beta widens beyond individually chosen recipients, paid subscriptions begin (Track B), or the owner stops being able to inspect activity directly. Each item below states what it replaces in the meantime.

## Deferred — metrics and operations

| Item | What it does | Interim arrangement |
| --- | --- | --- |
| Administrator dashboard | Signups, activation, cost estimates, outstanding credit, quota friction, high consumers, reconciliation and webhook health, on one page | The owner queries the database directly. Access is already restricted and audited. |
| Weekly digest, including the zero-activity digest and daylight-saving handling | A scheduled summary that arrives even when nothing happened, proving the pipeline is alive | Not needed while the owner reviews activity directly and receives threshold alerts. |
| Notification outbox with retry and backoff | Pending/sent/failed states, retries at 1, 5, 15 and 60 minutes then hourly to 24 hours, stable deduplication keys, provider-acceptance versus delivery | Threshold alerts are sent directly. A failed send is visible because the owner is the only recipient and expects them. |
| Independent heartbeat and scheduler-freshness monitoring | Detects a dead scheduler that cannot alert on its own failure, and cleanup that has not run | The health check on the managed service stays. Scheduler liveness is inferred from the owner's own use. |
| Alert deduplication, severity escalation and recovery notices | One notification per condition, account and UTC day, with separate escalation and recovery messages | Alerts are sent as they occur; volume is bounded by a handful of accounts. |
| Per-account daily usage aggregates and retained reporting windows | Trend and per-account analysis over a labelled retention window | Provider usage, model and rate are still captured durably per dispatch. Aggregation is a later read over that data. |
| Durable rejection accounting and skill attempt/authorization/delivery telemetry | Counts rejections and skill calls at their trusted boundary, outside transactions that roll back | Diagnostic rather than protective. The rate-limit counters remain unsuitable as a historical source, which is why this needs real work when it is done. |

**Kept in the beta:** anomaly alerts, audited manual provider pause/resume, the grant kill switch, and durable per-dispatch capture of usage, model and rate. **Owner decision: no daily or weekly cap.** Optional automatic spend caps remain available but disabled (`NULL`); users exhaust their token balance and receive more only by manual grant. Enabling future caps requires an explicit owner decision.

## Deferred — repeat-grant prevention

The approved policy is unchanged: one free grant per person, and any identifier kept to enforce it is minimal, protected, used for nothing else, and deleted one year after account deletion. What is deferred is the mechanism.

| Item | What it does | Interim arrangement |
| --- | --- | --- |
| Keyed HMAC of the verified email, stored as a unique redemption record | Detects that a person who already redeemed a free grant is registering again after deleting the account | The ledger's partial unique constraint allows one signup grant per account, so no account is granted twice. Deleting and re-registering is visible in the account list while installers go to individually chosen recipients. |
| Key lifecycle and rotation contract | Keeps duplicate detection working across key versions without storing raw email or extending retention | Not applicable while no key exists. |
| Expiry enforcement during the eligibility check, and automatic purge one year after deletion | Ends the restriction at its due date and removes the record | Not applicable while no record is stored. |

Notes for whoever builds it:

- The record is pseudonymous, not anonymous. It must stay independent of account cascades, be disclosed to users as an exception to account deletion, and never be used for marketing or analytics.
- Claim the redemption and post the grant in one transaction, so two concurrent registrations cannot both receive it.
- Do not strip dots or plus-addressing across all providers, and do not treat email verification or a domain list as proof of one person per account. This mechanism raises the cost of repeat grants; it does not make them impossible.
- Blocked-domain handling and the disposable-domain list ship in the beta and are unaffected.

**Trigger:** distribution beyond individually chosen recipients, or the first observed attempt to re-register for a second grant.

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
| Scheduled purge jobs for usage aggregates, audit records, closed notification records and expired redemption identifiers | Automatic deletion at each record's own expiry, measured from its own starting event | The approved retention policy stands unchanged and is executed as a documented manual procedure. At beta scale the number of records is small and the owner performs it. |
| Cleanup freshness alerting | Alerts when the last successful cleanup is more than 26 hours old | Not applicable without a scheduled job. |
| Restore-replay procedure | Reapplies deletions after a restore, before service resumes | Required from the first restore of a database holding other people's data. Until then the database is rebuilt from the baseline schema. |
| Automated cleanup and redemption-key test suite | Scheduler/restore replay and future redemption-key rotation continuity | Current manual retention already has real PostgreSQL UTC/leap-year, expiry, legal-hold and idempotency checks. Scheduler-specific and not-yet-built redemption tests accompany those deferred features. |

**Kept in the beta:** confirmed deletion with its warning and separate credit-cancellation confirmation, the atomic closure adjustment and its preconditions (all work reconciled, no entitlement hold and no outstanding recovery request), removal of email and display name on deletion, and the rule that account deletion never touches local project files.

## What must not be deferred with these

- Retention promises made to users are unaffected. Deferring the automation defers *how* deletion happens, never *whether* it happens or when it is due.
- Manual pause, the grant kill switch and anomaly alerts stay in the beta. Daily/weekly spend caps are optional and disabled; do not reinstate the superseded 5 USD weekly default when implementing the deferred operations features.
- Per-dispatch capture of provider usage, model and price version stays in the beta. Aggregation can be added later over retained rows; usage that was never captured cannot.

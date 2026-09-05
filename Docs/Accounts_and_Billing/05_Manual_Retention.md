# Accounts — Manual retention procedure

## Scope and prerequisites

This is the controlled Windows beta procedure, not a scheduled cleanup service.
Run it only after the coordinated fresh baseline, including
`gateway/supabase/baseline/006_manual_retention.sql`, is deployed. The functions
are tested locally; no live retention run is claimed.

- Owner: the EditorLM operator. Review retention and unresolved incidents daily
  during the beta; scheduling and cleanup-freshness alerts remain deferred.
- Use an explicitly authorized database-operator connection, never a browser
  user, account-web login or embedding service key. Retention functions live in
  the unexposed private schema and reject runtime roles.
- Record the project ID, date, operator, intended scope and dry-run result before
  execution. Keep the report in restricted operational records, not in a user's
  project or a public repository. Do not include email, source content or secrets.
- The `actor_id` below must be an explicitly assigned, active, verified EditorLM
  administrator. It is not the Supabase organization identity. An email address
  does not automatically grant the role.
- Examples use `psql` variables. Set `actor_id`, `account_id`, `action_id`,
  `reason` and, where used, `review_at` to inspected values. Generate one UUID per
  new operation (`select gen_random_uuid()`); reuse it for an uncertain retry.
  Never reuse another action's ID or put credentials in a command/history file.
- Use short, non-identifying reasons. Do not change original creation, closure
  or expiry timestamps. Do not change balances to make a purge pass.

## What is retained

| Category | Manual cleanup rule |
| --- | --- |
| Expired email/handoff/browser-flow and MFA-setup records | Remove after their explicit expiry. Every read already enforces that expiry. MFA setup lasts five minutes and is stored separately from the browser session. |
| Remembered browser sessions | No inactivity expiry. Preserve until sign-out, definite Auth rejection or confirmed account/Auth cleanup. |
| Rate counters | Remove only after their own window ends; never use them as usage history. |
| Administrator/security audit | One UTC calendar year from the action; preserve records covered by an actor or target legal hold. |
| Resolved incidents | One UTC calendar year from resolution; preserve holds on either the incident account or its triggering account. Unresolved incidents are never swept. |
| Active-account ledger, requests and operation receipts | Excluded from annual cleanup. They explain balances and prevent duplicate operations. |
| Service configuration/resume receipts | Preserve for the service lifetime, separately from the annual audit. Old retries must not re-enable a cap or resume a newer emergency pause. |
| Closed free-account ledger and settled requests | Purge together, no earlier than one UTC calendar year from closure and the stored retention deadline. |
| Paid accounts | Excluded from this free-account procedure. The seven-year policy applies; implementation awaits the paid lifecycle. |

Operational receipts are not a second audit log. They contain an operation key,
target ID, request fingerprint, minimal result and original timestamp; no separate
actor identity or free-text reason. They survive audit expiry while their target
account exists. Account purge removes its old receipts. A purge receipt remains
for one year from that purge so an uncertain retry is safe, then becomes eligible
for operational cleanup. A legal hold covering its remaining audit also protects
the receipt. These are pseudonymous records, not anonymous data.

Configuration and provider-resume receipts have a `service_lifetime` marker:
their target is the service rather than an account, so the missing-account rule
does not make them eligible for annual cleanup. They retain only the same
minimal receipt fields plus that marker, never a sender key or email content.

No daily usage aggregate, notification outbox or cross-account signup-redemption
identifier is stored by this beta. Their deferred cleanup jobs are not required
to remove nonexistent records.

Direct email-attempt status lives on the incident, not in a retry queue. An
aggregate incident may still identify the account/request that triggered it;
that association participates in hold checks and closed-account purge too.
Provider email acceptance does not resolve the incident or start its retention
clock. Only an explicitly resolved incident becomes eligible for expiry.

## 1. Inspect and resolve pending closure

The account holder must first confirm account closure and credit cancellation in
My Account. An administrator cannot initiate that flow for someone else.

1. Wait for all pending work to settle. Never release an uncertain provider hold
   merely to complete deletion.
2. Confirm the account reports closure, with zero remaining and reserved tokens.
3. Delete its Auth identity using Supabase Authentication's supported dashboard
   action. Do not write or delete provider-owned Auth tables with SQL.
4. In the EditorLM administrator page, record Auth cleanup with the exact account
   ID and reason. SQL verifies that the identity is actually absent. This step
   also removes that account's encrypted web records and redeemed email invite.
5. Do not promise immediate erasure from provider logs or independent backups.

The owner's explicitly authorized, pre-distribution test-identity reset is a
separate operation. It does not replace this future user-closure procedure.

## 2. Inspect a closed free account

```sql
select editorlm_private.account_retention_preview(:'account_id'::uuid);
```

Read `eligible`, `due_at`, `blockers` and the ledger/request row counts. The
deadline is the later of the stored deadline and one calendar year from the
original deletion time. Merely inspecting a record never postpones deletion.

If blocked, do not force the purge. Missing configuration, unsettled work,
nonzero/unreconciled balances, unresolved incidents and cross-account references
need investigation. Paid accounts require the future paid-account procedure.
Confirming or releasing a legal hold is not permission to ignore those checks.

### Record an unresolved accounting exception

An unresolved exception needs an owner, reason and future review deadline. Use
the existing incident where possible; for a newly discovered retention issue,
the operator may insert a `retention-review:<account-id>` incident. Example:

```sql
begin;
select editorlm_private.retention_operator(:'actor_id'::uuid);
insert into public.editorlm_incidents
  (operation_key, account_id, code, review_owner_id, review_reason, review_at)
values ('retention-review:' || :'account_id', :'account_id'::uuid,
  'retention_blocked', :'actor_id'::uuid, :'reason', now() + interval '7 days');
commit;
```

For an existing open incident, update only its review owner/reason/deadline using
its exact inspected operation key. Never rewrite `created_at`, account deletion
time or retention expiry. After investigation and reconciliation, explicitly
record `resolved_at = now()` for that incident; do not mark it resolved merely
to bypass a blocker. Keep provider evidence outside the product's source data.
The purge remains blocked while an incident is unresolved, including after its
review date passes. A6 must provide the separate operator review/alert workflow.

## 3. Set or release a legal hold

Set a hold only for an actual proceeding requiring retention. Review dates are
mandatory; passing a review date never releases a hold automatically.

```sql
select editorlm_private.set_account_legal_hold(
  :'account_id'::uuid, :'actor_id'::uuid, :'action_id'::uuid,
  :'reason', :'review_at'::timestamptz);
```

Use a new action ID to update the review date. The original active hold's start
date remains unchanged. Release explicitly after review, with a new action ID:

```sql
select editorlm_private.set_account_legal_hold(
  :'account_id'::uuid, :'actor_id'::uuid, :'action_id'::uuid,
  :'reason', null, true);
```

Both actions are audited. Retrying an old set operation after a later release
returns its original result; it does not reimpose the old hold.

## 4. Purge one eligible closed free account

First run the default dry-run. It does not delete anything:

```sql
select editorlm_private.purge_closed_free_account(
  :'account_id'::uuid, :'actor_id'::uuid, :'action_id'::uuid, '', :'reason');
```

After reviewing its exact target, eligibility and counts, execute with the same
action ID and a separately typed `confirmation` matching the target UUID:

```sql
select editorlm_private.purge_closed_free_account(
  :'account_id'::uuid, :'actor_id'::uuid, :'action_id'::uuid,
  :'confirmation', :'reason', true);
```

The function rechecks eligibility under a lock shared with legal-hold changes.
Accounting history and related rows are removed atomically. Audit failure rolls
back the transaction. No other account balance, signed package or local project
file is changed. A success is permanent; an uncertain response must be retried
with the same target/action/reason, not a new operation ID.

## 5. Clean expired operational records

Preview first, using a new action ID:

```sql
select editorlm_private.cleanup_expired_operational_records(
  :'actor_id'::uuid, :'action_id'::uuid, :'reason');
```

Execute the reviewed batch:

```sql
select editorlm_private.cleanup_expired_operational_records(
  :'actor_id'::uuid, :'action_id'::uuid, :'reason', true, 1000);
```

- The limit is **per category**, between 1 and 1,000 rows. Preview and execute
  must use the same limit. Each new batch needs a new action ID.
- The returned counts are the rows actually deleted. Locked records may be
  skipped; run a new preview after completion. Do not claim the whole backlog is
  gone from a single bounded batch.
- Reuse the same ID only to recover the result of that batch. Replays do not
  remove newly expired records or reset original timestamps.
- Active browser sessions, current rate counters, legal holds, active-account
  receipts, balances and unsettled work are excluded. Cleanup requires no
  decryption key and never prints sealed data or credentials.
- Check unresolved incidents and overdue hold reviews separately. Scheduled
  cleanup, heartbeat monitoring and automated restore replay remain deferred.

## Backups and restoration — observed 2026-09-05

The signed-in [EditorLM scheduled-backup page](https://supabase.com/dashboard/project/kggaqypblwbpttlovtns/database/backups/scheduled)
reported that the **Free plan does not include project backups**. The
[point-in-time page](https://supabase.com/dashboard/project/kggaqypblwbpttlovtns/database/backups/pitr)
showed an upgrade offer, not enabled recovery. No plan or backup setting was
changed. There is no configured scheduled-backup retention window to quote.

This observation does not prove absence of Supabase's internal logs or disaster
recovery copies. Their actual retention, and any future manual database exports,
must be recorded before claiming a comprehensive erasure period. The existing
encrypted capability-signing-key backup is not a database backup.

Before beta distribution, record the chosen database backup arrangement and
explicit expiry/access rules for any exports. No paid backup plan is authorized
by this document. Do not claim account balances can be restored today. Before a
restore is used, keep serving disabled, inspect retained closure/purge evidence,
reapply required deletions manually, reconcile balances and only then reopen
service. Automated restore replay is deferred; allowing deleted users or
cancelled credits to reappear is not.

### Isolated restore rehearsal — passed 2026-09-05

`npm run test:accounts-db` now creates a real PostgreSQL custom-format backup of
its disposable synthetic database, restores it into a separately named empty test
database, and compares deterministic fingerprints before performing settlement.
The 77-check suite passes, including this rehearsal. No production export was
created or restored; both test databases and the temporary dump are removed by
the test. This is not an encrypted or scheduled hosted backup arrangement.

`scripts/accounts-restore-fingerprint.sql` compares data digests/counts, sequence
values, columns, functions, enums, constraints, indexes, triggers, ownership,
schema/relation/function privileges and row-security settings. Explicit default
ACLs and equivalent implicit defaults normalize to the same effective permissions.
The restored database retains accounting, pending holds, closure/retention state,
private receipts and signed releases. Runtime roles remain unable to read the
ledger or private baseline directly. Reconciliation reports no drift. Settling
the restored pending request twice charges once; the source database stays
unchanged. No `--no-owner`, `--no-acl` or destructive restore-over-source option is
used to make the checks pass.

This fixture includes a test Auth schema, not a full hosted GoTrue backup. Actual
Supabase Auth/account integration is tested separately. Operator access, export
encryption/expiry, hosted recovery, provider-owned Auth restoration and required
deletion replay remain explicit gates; the rehearsal does not silently reactivate
signup or authorize restoring a deleted user's identity.

## Verification

- `npm run test:accounts-db`: real PostgreSQL due-date/leap-year, authorization,
  legal-hold, concurrency, expiry, replay, atomic rollback and isolated backup/
  restore checks.
- `npm run test:accounts-auth`: real Auth/PostgREST/browser closure and verified
  deletion remove the account's encrypted web state.
- Account-service Python tests: separate MFA expiry and session-specific cleanup,
  with remembered browser sessions preserved.
- These tests use disposable local data without Docker. Hosted configuration,
  the chosen backup arrangement and an actual authorized operator run remain
  release evidence, not consequences of passing local tests.

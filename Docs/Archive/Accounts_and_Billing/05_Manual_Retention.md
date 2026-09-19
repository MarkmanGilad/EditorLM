> **Archived 2026-09-19.** Historical record only; superseded by the Project Book (`Docs/Project_Book/`, Hebrew edition in `Docs/Project_Book_Hebrew/`). Do not implement, plan or cite current behaviour from this document.
> **הועבר לארכיב ב־19.09.2026.** מסמך היסטורי בלבד; ספר הפרויקט (`Docs/Project_Book/`, ובעברית `Docs/Project_Book_Hebrew/`) מחליף אותו. אין לממש, לתכנן או לצטט ממנו התנהגות נוכחית.

# Accounts — Manual Retention Procedure

## Scope and prerequisites

Retention in the beta is a manual operator procedure, not a scheduled service. The
functions live in `gateway/supabase/baseline/006_manual_retention.sql`, in the
unexposed private schema; runtime roles cannot execute them. The scheduled purge
jobs, cleanup-freshness alerts and automated restore replay are deferred
([Operations at Scale](../Future_Plans/Accounts_Operations_At_Scale.md)).

- Owner: the EditorLM operator, who reviews retention and unresolved incidents
  during the beta.
- Use an explicitly authorized database-operator connection, never a browser
  user, the account-web login or the embedding service key.
- Record the project ID, date, operator, intended scope and dry-run result before
  execution. Keep the report in restricted operational records, never in a user's
  project or a public repository, and never include e-mail, source content or
  secrets.
- The `actor_id` below must be an explicitly assigned, active, verified EditorLM
  administrator. It is not the Supabase organization identity; an e-mail address
  never grants the role.
- Examples use `psql` variables. Set `actor_id`, `account_id`, `action_id`,
  `reason` and, where used, `review_at` to inspected values. Generate one UUID per
  new operation (`select gen_random_uuid()`) and reuse it only for an uncertain
  retry of that same operation.
- Use short, non-identifying reasons. Never change original creation, closure or
  expiry timestamps, and never change balances to make a purge pass.

## What is retained

| Category | Manual cleanup rule |
| --- | --- |
| Expired e-mail/handoff/browser-flow and MFA-setup records | Remove after their explicit expiry. Every read already enforces that expiry. MFA setup lasts five minutes and is stored separately from the browser session. |
| Remembered browser sessions | No inactivity expiry. Preserve until sign-out, definite Auth rejection or confirmed account/Auth cleanup. |
| Rate counters | Remove only after their own window ends; never use them as usage history. |
| Administrator/security audit | One UTC calendar year from the action; preserve records covered by an actor or target legal hold. |
| Resolved incidents | One UTC calendar year from resolution; preserve holds on either the incident account or its triggering account. Unresolved incidents are never swept. |
| Active-account ledger, requests and operation receipts | Excluded from annual cleanup. They explain balances and prevent duplicate operations. |
| Service configuration/resume receipts | Service lifetime, separately from the annual audit. Old retries must not re-enable a cap or resume a newer emergency pause. |
| Closed free-account ledger and settled requests | Purge together, no earlier than one UTC calendar year from closure and the stored retention deadline. |
| Paid accounts | Excluded from this free-account procedure. The seven-year policy applies when the paid lifecycle exists. |

Operational receipts are not a second audit log. They contain an operation key,
target ID, request fingerprint, minimal result and original timestamp; no separate
actor identity or free-text reason. They survive audit expiry while their target
account exists; account purge removes its old receipts, and a purge receipt
remains for one year from that purge so an uncertain retry is safe. A legal hold
covering the remaining audit also protects the receipt. These are pseudonymous
records, not anonymous data. Configuration and provider-resume receipts carry a
`service_lifetime` marker and are never eligible for annual cleanup.

No daily usage aggregate, notification outbox or cross-account signup-redemption
identifier is stored by this beta. Direct e-mail attempt status lives on the
incident; an aggregate incident may identify the account/request that triggered
it, and that association participates in hold checks and closed-account purge.
Provider e-mail acceptance does not resolve an incident; only an explicitly
resolved incident becomes eligible for expiry.

## 1. Inspect and resolve pending closure

The account holder must first confirm closure and credit cancellation in My
Account; an administrator cannot start that flow for someone else.

1. Wait for all pending work to settle. Never release an uncertain provider hold
   merely to complete deletion.
2. Confirm the account reports closure, with zero remaining and reserved tokens.
3. Delete its Auth identity using Supabase Authentication's supported dashboard
   action (or the Auth Admin API). Never write or delete provider-owned Auth
   tables with SQL.
4. In the EditorLM administrator page, record Auth cleanup with the exact account
   ID and a reason. SQL verifies that the identity is actually absent. This step
   also removes that account's encrypted web records and redeemed e-mail invite.
5. Do not promise immediate erasure from provider logs or independent backups.

The owner-only test reset (`scripts/reset-owner-test-account.cjs`) is a separate
pre-distribution tool for the pinned owner e-mail; it is not this procedure.

## 2. Inspect a closed free account

```sql
select editorlm_private.account_retention_preview(:'account_id'::uuid);
```

Read `eligible`, `due_at`, `blockers` and the ledger/request row counts. The
deadline is the later of the stored deadline and one calendar year from the
original deletion time. Inspecting a record never postpones deletion.

If blocked, do not force the purge. Missing configuration, unsettled work,
non-zero or unreconciled balances, unresolved incidents and cross-account
references need investigation. Paid accounts require the future paid-account
procedure. Confirming or releasing a legal hold is not permission to ignore
those checks.

### Record an unresolved accounting exception

An unresolved exception needs an owner, reason and future review deadline. Use
the existing incident where possible; for a newly discovered retention issue the
operator may insert a `retention-review:<account-id>` incident:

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
its exact operation key. Never rewrite `created_at`, deletion time or retention
expiry. After investigation, explicitly record `resolved_at = now()`; do not mark
an incident resolved merely to bypass a blocker. The purge stays blocked while an
incident is unresolved, including after its review date passes.

## 3. Set or release a legal hold

Set a hold only for an actual proceeding requiring retention. Review dates are
mandatory; passing a review date never releases a hold automatically.

```sql
select editorlm_private.set_account_legal_hold(
  :'account_id'::uuid, :'actor_id'::uuid, :'action_id'::uuid,
  :'reason', :'review_at'::timestamptz);
```

Use a new action ID to update the review date; the original hold's start date is
unchanged. Release explicitly after review, with a new action ID:

```sql
select editorlm_private.set_account_legal_hold(
  :'account_id'::uuid, :'actor_id'::uuid, :'action_id'::uuid,
  :'reason', null, true);
```

Both actions are audited. Retrying an old set operation after a later release
returns its original result; it does not reimpose the old hold.

## 4. Purge one eligible closed free account

Run the default dry run first; it deletes nothing:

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
Accounting history and related rows are removed atomically; audit failure rolls
back the transaction. No other account balance, signed package or local project
file is changed. A success is permanent; an uncertain response must be retried
with the same target, action and reason, not a new operation ID.

## 5. Clean expired operational records

Preview first, with a new action ID:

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
  must use the same limit; each new batch needs a new action ID.
- The returned counts are rows actually deleted. Locked records may be skipped;
  run a new preview afterwards rather than assuming the backlog is gone.
- Reusing the same ID only recovers the result of that batch; replays remove no
  newly expired records and reset no timestamps.
- Active browser sessions, current rate counters, legal holds, active-account
  receipts, balances and unsettled work are excluded. Cleanup needs no decryption
  key and never prints sealed data or credentials.
- Check unresolved incidents and overdue hold reviews separately.

## Backups and restoration

The Supabase project is on the Free plan, which includes no scheduled project
backups and no point-in-time recovery. There is therefore no configured backup
retention window to quote, and account balances cannot currently be restored from
a hosted backup. This does not prove absence of the provider's internal logs or
disaster-recovery copies; their retention is not documented. The encrypted
capability-signing-key backup is not a database backup. Choosing and recording a
backup arrangement is an open item in [Future Plans](Future_Plans.md).

If a restore is ever used: keep serving disabled, inspect retained closure/purge
evidence, reapply required deletions manually, reconcile balances, and only then
reopen service. Deleted users or cancelled credit must never reappear.

The restore mechanics are rehearsed in `npm run test:accounts-db`: it dumps its
disposable synthetic database with `pg_dump` (custom format), restores it into a
separately named empty database and compares deterministic fingerprints
(`scripts/accounts-restore-fingerprint.sql`: data digests, sequences, columns,
functions, enums, constraints, indexes, triggers, ownership, privileges and
row-security settings). The restored database retains accounting, pending holds,
closure/retention state, private receipts and signed releases; runtime roles still
cannot read the ledger; settling a restored pending request twice charges once.
This is a mechanism test with a test Auth schema, not a hosted backup arrangement.

## Verification

- `npm run test:accounts-db`: due-date/leap-year boundaries, authorization,
  legal holds, concurrency, expiry, replay, atomic rollback and the isolated
  backup/restore rehearsal.
- `npm run test:accounts-auth`: real Auth/PostgREST/browser closure and verified
  deletion removing the account's encrypted web state.
- Account-service Python tests: separate MFA expiry and session-specific cleanup
  with remembered browser sessions preserved.

# Accounts, Self-Signup, and Billing Plan

## Contents

- [Purpose](#purpose)
- [Verified current state](#verified-current-state)
- [Service split](#service-split)
- [One product surface](#one-product-surface)
- [Core decision: a credit ledger](#core-decision-a-credit-ledger)
- [Ledger data model](#ledger-data-model)
- [Phase A — free self-signup](#phase-a--free-self-signup)
- [Phase B — paid subscriptions and top-ups](#phase-b--paid-subscriptions-and-top-ups)
- [Sign-in persistence on a device](#sign-in-persistence-on-a-device)
- [Explicit boundaries](#explicit-boundaries)
- [Migration and work order](#migration-and-work-order)
- [Acceptance criteria](#acceptance-criteria)
- [Open decisions](#open-decisions)

## Purpose

Replace invite-only access with self-service registration, then add paid access, without
changing the embedding gateway contract in Stage 7 or moving any project data off the
user's device.

This document is the single plan for account access, credit accounting, and payment. It
supersedes the scattered "billing-ready" notes in
[EditorLM Account and Embedding Gateway](EditorLM_Account_and_Gateway.md) and the payment
line items in [Stage 15](Implementation/15_Remaining_Implementation_and_Release_Work.md);
those documents keep their existing technical specifications and point here for access and
billing decisions.

## Verified current state

Read from the repository, not assumed:

| Area | State |
| --- | --- |
| Authentication | Supabase passwordless magic link (`/auth/v1/otp`), callback `vscode://editorlm.editorlm/auth-callback`. |
| Account records | `editorlm_accounts` with `status` (`invited`/`active`/`suspended`/`deleted`) and empty `billing_customer_id`, `billing_plan_id`, `billing_status` columns. |
| Allowance | `embedding_entitlements` holds three scalars: `allowance_tokens`, `used_tokens`, `reserved_tokens`, plus an optional period window. |
| Usage records | `embedding_requests` keyed `(account_id, request_id)` with `reserved`/`completed`/`released` states and atomic reserve/complete/release functions. |
| Access gate | `editorlm_invites` (email → allowance, default 1,000,000 tokens). The `on_auth_user_created` trigger sets `active` **only** when a matching invitation exists; otherwise the account is `invited` and cannot reserve. |
| Rate limits | 30 embedding attempts per account per minute; 60 skill requests per account per minute (`authorize_skill_request`). |
| Pricing metadata | `embedding_service_config` (single row): model, `pricing_version`, `input_microusd_per_million_tokens`. |
| Skill access | `skill_entitlements` (`enabled`, `plan`, `expires_at`) separate from the embedding allowance. |
| Render | One service, `editorlm-managed-service`: Python FastAPI in Docker from `gateway/skill-service`, Frankfurt, free plan, health check `/healthz`. It serves skills and impairment-schedule lookups. It hosts **no** web pages today. |
| Missing | Self-signup, credit history, payment collection, Stripe, a billing page, a user-visible balance page, and any admin surface for granting credits. |

The important structural gap: the current allowance is a **balance without a history**. It
can answer "how much is left" but not "why", and it cannot express a grant that expires, a
purchase that does not, a refund, or a plan change.

## Service split

```
app.editorlm.com  (Render — FastAPI + server-rendered pages)
  -> signup / sign-in landing and auth-completion page
  -> account page: balance, credit history, plan
  -> admin: manual grants, suspend, inspect usage
  -> Stripe Checkout redirect and verified webhook endpoint (Phase B)

Supabase
  -> Auth (magic link, sessions, refresh tokens)
  -> PostgreSQL: accounts, credit ledger, usage records, entitlements
  -> Edge Function: embedding gateway (provider key, reserve/settle)

Stripe
  -> cards, subscriptions, invoices, tax, customer portal

EditorLM extension
  -> sign-in, cached balance display, embedding and skill requests
  -> deep link out to app.editorlm.com for top-up and billing
```

Render is chosen for the web and webhook tier because it already runs the FastAPI managed
service; adding pages there avoids a fourth platform. The embedding gateway stays a
Supabase Edge Function so the provider key and the allowance check remain in one place next
to the database that enforces them.

## One product surface

The user sees `app.editorlm.com` and the EditorLM panel. Nothing in the visible flow names
Supabase, Render, or Stripe.

- Signup, sign-in, the auth-completion page, the account page, and checkout all live under
  `app.editorlm.com` with one layout and one sender identity.
- Supabase Auth emails are sent through the production SMTP sender on the EditorLM domain
  (already a Stage 14 requirement) and their links resolve to `app.editorlm.com`, never to
  a Supabase-generated hostname.
- Stripe Checkout and the Customer Portal are the only externally branded screens. They are
  entered from an EditorLM page and return to one, and the transition is labelled as a
  secure payment step so it reads as intentional rather than as a hand-off to a different
  product.
- The extension never renders a payment form. It links to `app.editorlm.com` with the
  session already established.

## Core decision: a credit ledger

Credit state becomes an append-only ledger of transactions rather than three mutable
scalars:

```
+50,000   signup_free_grant
-1,240    embedding_usage
+100,000  admin_manual_grant
+500,000  monthly_subscription_grant
+200,000  paid_topup
```

This is what makes pricing changes, plan changes, credits, refunds, manual grants, and a
truthful user-facing balance explanation possible without a schema migration each time.

**The hot path must not sum the ledger.** Every embedding request already takes a single
row lock on `embedding_entitlements` to reserve tokens; summing an append-only table per
request would replace that with a growing scan and change the concurrency behaviour that
Stage 7's hardening and pgTAP tests established. So:

- `credit_ledger` is the **source of truth** for history, audit, and reconciliation.
- `embedding_entitlements` becomes a **derived cache** of the current balance, updated in
  the same transaction as the ledger insert. Reserve, complete, and release keep their
  current shape and their existing tests.
- A scheduled reconciliation job recomputes the cached balance from the ledger and alerts
  on any drift. Drift is a bug signal, not a routine correction.

Renaming `allowance_tokens`/`used_tokens` to a single `balance_tokens` is tempting but is
deferred: those columns are read by the deployed Edge Function, the extension's
`get_current_editorlm_account` snapshot, and the pgTAP suite. Phase A keeps the columns and
adds the ledger beside them; a later additive migration can introduce `balance_tokens` as a
generated or maintained column once the ledger is authoritative.

## Ledger data model

```sql
create type public.credit_entry_kind as enum (
  'signup_free_grant',
  'admin_manual_grant',
  'monthly_subscription_grant',
  'paid_topup',
  'embedding_usage',
  'adjustment',
  'expiry'
);

create table public.credit_ledger (
  id bigint generated always as identity primary key,
  account_id uuid not null references public.editorlm_accounts(id) on delete cascade,
  kind public.credit_entry_kind not null,
  delta_tokens bigint not null check (delta_tokens <> 0),
  reason text,
  external_ref text,              -- Stripe event/invoice id, admin action id, request id
  expires_at timestamptz,         -- null = does not expire
  created_at timestamptz not null default now()
);

create unique index credit_ledger_external_ref_idx
  on public.credit_ledger (account_id, kind, external_ref)
  where external_ref is not null;

create index credit_ledger_account_created_idx
  on public.credit_ledger (account_id, created_at desc);
```

Rules:

- **Append-only.** No `update` or `delete`. A mistake is corrected with an `adjustment`
  row. Row-level security stays off for clients; only `security definer` functions write.
- **Idempotent grants.** The partial unique index makes a replayed Stripe webhook, a
  double-clicked admin button, or a retried signup trigger a no-op rather than a second
  grant.
- **Expiry is a column, not a policy branch.** A monthly subscription grant carries
  `expires_at = period_ends_at`; a purchased top-up carries `null`. An `expiry` job writes
  negative rows for lapsed grants, so the balance never silently changes without a visible
  entry.
- **Usage rows are aggregate.** `embedding_usage` records a token count and a request UUID.
  It never records chunk text, source paths, project names, or file counts.
- **Consumption order** when a balance mixes expiring and non-expiring credit: spend the
  soonest-expiring credit first, so purchased credit is not consumed while granted credit
  lapses. This requires the balance cache to track expiring and non-expiring buckets
  separately — decide the exact representation during Phase B design, before the first
  subscription grant is written.

## Phase A — free self-signup

Goal: a user registers alone, receives an initial credit grant, and starts working. When
the grant runs out, an administrator can add credits manually. This removes the invite-only
dependency without introducing payment.

### Access change

- `on_auth_user_created` sets `status = 'active'` for every verified new user and writes a
  `signup_free_grant` ledger row with a **server-configured** amount.
- `editorlm_invites` is kept, demoted from a gate to an override: a matching invitation
  grants a larger amount or a longer period. No invitation is no longer a block.
- The free grant amount lives in a configuration row (alongside
  `embedding_service_config`), changeable without a migration or a VSIX release. It should
  be small enough to survive abuse and large enough to complete one realistic evaluation
  corpus — set it from measured Stage 8 corpus costs, not by guess.
- **Blocker found while writing this plan:** `on_auth_user_created` inserts into
  `editorlm_accounts` and `embedding_entitlements` only. Migration
  `202609030001_editorlm_skill_entitlement.sql` backfilled `skill_entitlements` for accounts
  that existed at migration time and nothing creates a row for accounts created after it, so
  `authorize_skill_request` returns `entitlement_required` and managed skills fail for every
  new user. This already affects any account created since 2026-09-03, invited or not, and
  must be fixed before self-signup opens: extend the trigger to insert the default
  `skill_entitlements` row and backfill the accounts created since that migration.

### Abuse controls

Self-signup with a funded resource behind it is the point where cost becomes attacker-
controlled. Required before the gate opens:

- One free grant per verified email address, enforced by the ledger's unique index rather
  than by application logic.
- Signup rate limiting per IP and per email domain at the Render page.
- CAPTCHA or equivalent challenge on the signup form.
- A disposable-domain blocklist, refreshable without a deployment.
- Keep the existing 30-per-minute embedding limit and 60-per-minute skill limit.
- A daily aggregate spend alert with a defined threshold and a documented owner, plus a
  server-side kill switch that suspends new signups without a deployment.

The deliberate tradeoff: a **low** free grant plus an easy manual top-up path is safer than
a generous grant plus sophisticated fraud detection, and it is the only version of this that
one maintainer can operate.

### Surfaces to build

- `app.editorlm.com` signup and sign-in pages, plus the auth-completion page Stage 14
  already requires (succeeded / return to EditorLM / **Open EditorLM** action).
- An account page showing plan, current balance, and credit history rendered from the
  ledger — the reason a ledger exists is that this page can explain the balance.
- A "request more credits" path for an exhausted account: a form that reaches the
  maintainer, not a dead end.
- An admin page: look up an account, grant credits, suspend, and view aggregate usage.
  Manual grants write `admin_manual_grant` rows with the acting admin recorded in `reason`.
- Extension: the exhausted-balance message points to the account page. The panel's cached
  balance snapshot already exists; extend it to show the balance in credit terms and a link.

Admin actions must authenticate as an EditorLM administrator and must not require the
Supabase service-role key to be present anywhere the skill service can reach — the skill
service intentionally holds only the publishable key, and Stage 14 records that as a
boundary worth protecting.

## Phase B — paid subscriptions and top-ups

Goal: a monthly subscription that grants a renewing credit allotment, plus one-time top-ups
when a user exhausts it mid-month.

### Flow

1. The account page offers a plan. A **Stripe Checkout** session is created server-side on
   Render and the user is redirected.
2. Stripe handles the card, the subscription, the invoice, and tax. EditorLM stores
   `billing_customer_id`, `billing_plan_id`, and `billing_status` on the existing account
   columns — no card data, ever.
3. A **verified webhook** on Render receives `checkout.session.completed`,
   `invoice.paid`, `customer.subscription.updated/deleted`, and payment-failure events. It
   writes ledger rows keyed by the Stripe event id, so replays are no-ops.
4. Subscription renewal writes `monthly_subscription_grant` with `expires_at` at the period
   end. A top-up purchase writes `paid_topup` with no expiry.
5. The **embedding gateway never calls Stripe.** It continues to check the cached balance
   and the account status exactly as it does today. This is the property Stage 7's
   acceptance criteria already commit to, and it is what keeps the request contract stable.
6. The **Stripe Customer Portal** handles payment methods, invoices, plan changes, and
   cancellation, so EditorLM builds none of those screens.

### Decisions this phase forces

- **Customer-facing unit.** Bill in abstract EditorLM credits, not provider tokens, so a
  provider price change does not change the published price or the user's mental model.
  `embedding_service_config` already separates model and pricing version from the enforced
  balance, which makes a credits-per-token conversion a configuration value rather than a
  schema change. Tokens remain the internal accounting unit.
- **Renewal semantics.** Recommended: the monthly grant expires at period end (use it or
  lose it) while purchased top-ups roll over indefinitely. This is the common expectation
  and it bounds EditorLM's liability. It requires the expiring/non-expiring bucket split
  noted above.
- **Failed payment.** Define the dunning path: which Stripe event moves the account out of
  `active`, whether a grace period applies, and whether an unpaid account keeps read access
  to its own history. Local projects and local vectors are unaffected either way — nothing
  is hosted — which makes a hard stop on new embedding requests an acceptable failure mode.
- **Tax and jurisdiction.** Israeli VAT handling, Stripe Tax configuration, invoice
  requirements, supported countries and currency, and the terms/refund policy must be
  settled before the first charge. This is a business gate, not an implementation step.

## Sign-in persistence on a device

Already implemented and worth stating so it is not rebuilt: the session is stored in
`vscode.SecretStorage` under `editorlm.accountSession`, which is scoped to the VS Code
installation and profile rather than to a workspace. Opening another project folder in the
same EditorLM profile does not require signing in again, and `editorlm.supabaseUrl` and
`editorlm.supabasePublishableKey` ship as package defaults so a folder without
`.vscode/settings.json` is still configured. An expired access token is refreshed
automatically; only a rejected refresh (`400`/`401`) deletes the session and requires a new
sign-in.

Two things remain undefined and belong in Phase A:

- **Session lifetime policy.** JWT expiry and refresh-token rotation/reuse-interval are
  Supabase project settings currently left at their defaults. Set them deliberately,
  record the values, and state the expected re-sign-in frequency in support material.
- **Re-sign-in after reinstall.** Reinstalling or resetting the isolated `EditorLM` VS Code
  profile clears secret storage. The account page should make recovery obviously
  self-service — enter the email, get a link — so a wiped profile is never a support ticket.

## Explicit boundaries

- No card numbers, no card data, and no payment-form rendering in EditorLM or in the
  extension. Stripe holds all of it.
- The embedding request contract from Stage 7 does not change:
  `embed(chunks, model) -> vectors, usage`.
- The ledger stores account ids, kinds, token counts, timestamps, and external references.
  It never stores chunk text, source paths, source filenames, project names, summaries,
  vectors, or Codex data.
- No hosted projects, no hosted vectors, no cloud sync. Billing adds no new user data
  category beyond payment identifiers held by Stripe.
- The skill service keeps only the publishable Supabase key. A service-role key must not
  be introduced there to support admin or billing features.
- No generic provider proxy endpoint is added for any billing reason.

## Migration and work order

Each migration is additive and independently deployable, matching the Stage 14 rule that a
deployment must roll back without a schema change.

1. `credit_ledger`, `credit_entry_kind`, indexes, and `security definer` write functions.
   Backfill one `admin_manual_grant` row per existing account equal to its current
   `allowance_tokens`, and one aggregate `embedding_usage` row per account equal to its
   current `used_tokens`, so today's balances reconcile from day one.
2. Wire `complete_embedding_request` to write an `embedding_usage` row in the same
   transaction as the existing cache update. Extend the pgTAP suite to assert ledger and
   cache agreement, then run both the pgTAP suite and the concurrent-reservation
   integration test against the migrated database before deployment — the same gate
   Stage 7 applied.
3. Signup configuration row and the revised `on_auth_user_created` trigger, deployed
   **behind a disabled flag** so the self-signup gate opens as an operational decision
   rather than as a side effect of a migration.
4. Render web tier: signup, sign-in, auth-completion, account page, admin page. Custom
   domain and stable origin first, per Stage 14's decoupling rule.
5. Abuse controls, spend alerting, and the signup kill switch. Then enable the flag.
6. Extension: credit-based balance display and links to the account page.
7. Phase B: Stripe products, Checkout, webhook, Customer Portal, expiring-bucket balance,
   dunning, tax. Gated on approved pricing.

## Acceptance criteria

Phase A:

- A user with no invitation can register at `app.editorlm.com`, receive the configured free
  grant, sign in from the extension, and complete an embedding request.
- The account page shows a balance and a credit history whose entries sum to that balance.
- An administrator can grant credits to an exhausted account, and the effect is visible to
  the user without an extension release.
- A replayed signup, a double-submitted admin grant, and a retried trigger each produce
  exactly one ledger row.
- The embedding gateway's reserve/complete/release behaviour, request contract, rate limit,
  and concurrency guarantees are unchanged, proven by the existing test suites.
- Reconciliation reports zero drift between the ledger and the cached balance.
- Signup rate limits, the disposable-domain blocklist, the spend alert, and the kill switch
  are all demonstrated in a live test.

Phase B:

- A subscription purchase grants credits through a verified webhook, and a replayed webhook
  event grants nothing further.
- A top-up purchase adds credit that survives a period boundary; an unused subscription
  grant expires with a visible `expiry` entry.
- The embedding gateway makes no Stripe call on any request path.
- A failed payment moves the account to the documented state and produces an accurate
  user-facing message, with local projects and local vectors unaffected.
- Invoices, VAT, and refunds are handled by Stripe and match the published terms.

## Open decisions

1. The free-grant amount, set from measured corpus costs.
2. The credits-per-token conversion and the published price.
3. Renewal semantics (recommendation above: subscription grants expire, top-ups do not) and
   the exact expiring/non-expiring balance representation.
4. Whether Phase A's admin surface is a Render page or a maintainer-only script for the
   first cohort. A script ships sooner; a page is the thing that eventually has to exist.
5. Dunning policy and grace period.
6. Israeli VAT, Stripe Tax configuration, supported countries, currency, terms, and refund
   policy.
7. Supabase session lifetime and refresh-token rotation values.
8. Whether skill-service access remains coupled to a single account status or becomes a
   separately priced entitlement — `skill_entitlements` already allows the split.

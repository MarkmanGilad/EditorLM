# Accounts and Billing — Future Plans and Open Items

Everything in the accounts track that is **not implemented** or that remains an **evaluation the owner repeats against the hosted system**. Nothing here is committed work unless the owner schedules it. The current state of accounts, billing and hosted services is described in [Chapter 7](../Project_Book/07_Hosted_Services_Auth_and_Data.md) and the operator procedures in [Chapter 8](../Project_Book/08_Testing_Build_Installation_and_Operations.md); when an item here is done, describe the result there and remove it here.

## 1. Hosted evaluation checklist for the free beta

These checks exercise the deployed system end to end from an installed client. Local suites and public health checks do not replace them; the owner runs them after any server or wire change and records the result in the Project Book's history appendix ([Chapter 11](../Project_Book/11_Current_State_Verification.md)).

| Check | What to exercise |
| --- | --- |
| Hosted authenticated round trip on an installed Windows host | Fresh e-mail registration from the installed client, return to the originating VS Code window, one 2,000,000-token grant, My Account browser handoff (new-browser number matching and same-browser reuse), a small approved embedding call with settlement visible in usage history, a credit request and a manual grant, and account closure. |
| Administrator path | The owner's verified account bootstrapped with `bootstrap_editorlm_admin` on its UUID; TOTP enrolled; `/admin` lookup, grant, removal, pause and Auth-cleanup recording exercised with a reason and audit entry for every action. |
| Real alert delivery | One synthetic, non-customer embedding incident; the message from `alerts@notify.editorlm.com` reaches the owner's inbox (provider acceptance is not delivery). |
| Provider usage comparison | `total_tokens` from one real `text-embedding-3-large` response compared with the local exact `cl100k_base` count; record whether a fixed per-request floor is needed (expected: none). |
| Hosted CPU/memory behaviour of the Edge tokenizer | The 8-chunk / 24,000-code-unit request bound keeps hosted requests under the Edge CPU limit. |
| Account-service cold start | A real Render Free wake-up during sign-in and My Account, including the 90-second readiness wait. |
| Deployed-commit parity | The live account service and managed service run the commits the repository describes as current; a deploy always uses the exact approved commit. |
| Installed-host client acceptance | The installer matrix in [Chapter 8](../Project_Book/08_Testing_Build_Installation_and_Operations.md#windows-installation): setup wizard, MCP registration for Codex and Claude Code, native menus, language switching, sign-out/account switching, uninstall. |
| Native Windows installer path | Clean-machine run of the current EXE (Windows Sandbox harness `scripts/Start-Clean-Install-Test.cmd`): LibreOffice MSI/UAC path, live progress, Trust prompt, e-mail callback. |

## 2. Operational items not yet settled

| Item | Position |
| --- | --- |
| Database backup arrangement | The Supabase Free plan has no scheduled backups or PITR; balances cannot be restored from a hosted backup today. Choose and record an arrangement (paid backups, or manual encrypted exports with expiry and access rules) and the restore-replay procedure. A paid plan requires the owner's decision. |
| Managed-service Blueprint plan drift | `render.yaml` still declares the historical `free` plan while the live service runs `0.5c-512mb`. Reconcile before any Blueprint sync or deployment-controller activation; never downgrade the live service. |
| Automated managed-service deployment controller | Implemented and tested locally, disabled (`EDITORLM_MANAGED_DEPLOY_ENABLED` unset); the managed service deploys through Render's native after-CI auto-deploy instead ([Chapter 8](../Project_Book/08_Testing_Build_Installation_and_Operations.md#continuous-integration)). Activation needs a dedicated non-admin smoke identity with core and medical entitlement, credentials in the protected `managed-service-production` environment, a hosted deploy/rollback rehearsal, plan reconciliation, and a deliberate switch of deployment model, because `deployment_render.py` requires `autoDeploy: no`. |
| Wider service alerts | Only embedding incidents are e-mailed. Managed-service rate-limit and error alerting, uptime monitoring, heartbeat and digest are deferred to [Operations at Scale](Accounts_Operations_At_Scale.md). |
| Automated Auth administration | Session revocation and Auth-user deletion use the provider dashboard or the Auth Admin API from an operator script. A narrow server-only adapter for automated revocation/deletion needs a separately approved credential boundary. |
| Resend allowance | Free plan (100/day, 3,000/month, shared by sign-in and alerts). Upgrading requires an owner decision when testing widens. |
| Code signing | The Windows installer is unsigned; SmartScreen warns. Signing and macOS notarization are outside the beta. |
| Supported-version policy | The managed-service manifest carries a `minimumClientVersion`; every server or wire change must either keep the distributed client working or be released together with a client that the owner installs. A formal policy for external users is undecided. |

## 3. Deferred by design (specified elsewhere)

- [Operations at Scale](Accounts_Operations_At_Scale.md): administrator dashboard, weekly digest, notification outbox with retries, heartbeat and scheduler-freshness monitoring, alert deduplication, per-account daily aggregates, durable rejection and skill telemetry, cross-account repeat-grant prevention, per-action MFA step-up, amount ceilings, role management and last-administrator protection, scheduled retention purge and cleanup-freshness alerting.
- [macOS Feature Parity](23_macOS_Feature_Parity.md): macOS OCR runtime, Word route, installer verification, signing and notarization.
- [Single Active Computer per Account](Single_Active_Computer_Per_Account.md): server-side work lease limiting new protected requests to one computer per account.
- A future paid or restricted capability requires an explicit product/grant model and a deliberate migration of the beta's automatic `eligible=true` entitlement rows (capability architecture: [Chapter 3](../Project_Book/03_Technical_Architecture_and_Repository.md#capability-architecture)).

## 4. Track B — Payments (deferred to a later paid release)

Deferred by the owner. Checkout stays disabled; there are no payment or subscription controls in the beta. Reuse the ledger, account service, administrator boundary and monitoring from the free beta; never add a second balance system or put a payment provider on the embedding hot path. Stripe is the planned integration, subject to seller/provider fit; a different provider requires an explicit decision.

### Decisions already taken for the paid release

- Pricing model: monthly subscription plus fixed additional token packs, subject to approved commercial terms. Prices, grant sizes and pack sizes are undecided.
- Rollover: paid credit carries forward without expiry; no calendar or invoice reset.
- Failed payment: preserve accrued credit and skill access; withhold only the unpaid grant. Cancellation never deletes the account.
- Revenue recognition on receipt of money; refunds are adjustments in a later period.
- Financial and paid-account records retained seven years, with legal hold to extend an individual account while a proceeding is open; an account that has ever had a paid transaction moves permanently to that schedule.
- Customer identity for tax invoices lives only in the invoicing system; EditorLM keeps a pseudonymous reference from a ledger entry to its invoice and no name, address or business number.
- Credit units: if a priced display unit is ever introduced (proposed 1 credit = 1,000 tokens), the ratio is served from configuration, never hides the last spendable tokens, and a provider-price change never silently devalues sold credit.

### B0 — Commercial and provider contract

- Approve merchant eligibility, supported markets and currencies, subscription/pack amounts, invoice/tax handling and published terms; confirm local invoice requirements with the seller's accounting adviser and name the issuing system and reconciliation owner if the payment provider is insufficient.
- Specify upgrades/downgrades, proration, discounts/trials, duplicate subscriptions, failed payment, refunds/chargebacks and consumed/reserved-credit handling. The ledger prohibits negative available credit; debt or consuming holds needs separately approved invariant changes. Provider refunds and token adjustments are distinct and reconciled.
- Define eligible invoice/payment business keys and grant calculation from server-controlled product configuration.
- Decide deletion behaviour around pending payments and subscription cancellation before closure.
- Exit gate: no undefined scenario can debit or credit a customer; an approved scenario table maps payment outcomes to grants, adjustments and account state; no real checkout enabled.

### B1 — Checkout and payment posting

- Create hosted Checkout server-side for the authenticated account from allowlisted server-controlled prices and quantities; never trust client amounts or arbitrary customer IDs.
- Verify signatures over the raw webhook body; keep a bounded durable event inbox (unique event ID, processing state, retry/error metadata) with a retrying worker and restricted posting authority; acknowledge only durably accepted work.
- Deduplicate event delivery by event ID **and** posting by stable invoice/payment business key. Grant subscription credit only for eligible paid invoice lines; packs only after confirmed successful payment, including delayed outcomes. Checkout completion and invoice-paid must not each grant the initial credit.
- Reconcile reordered events against authoritative payment state; stale events never overwrite newer state. Stuck-inbox and unmatched-payment alerts with an identified incident owner precede even a pilot.
- Tests: forged signature, wrong account/product/currency, duplicate events, distinct events for one invoice, initial Checkout plus invoice-paid, unpaid/delayed payment, conflicting keys, worker crash and retry. Exit gate: provider test-mode purchases post exactly once; no client-controlled grant, cross-account access, card data or unnecessary payload retention.

### B2 — Subscription lifecycle and reconciliation

- Supported customer-portal actions and account payment-state messages; balance, plan and payment status served from EditorLM records with stale indicators so provider outages never block balance viewing.
- B0 lifecycle/refund rules, historical pricing and trusted reconciliation against payment records; paid-account deletion and late events without future charges, reactivation or duplicate grants.
- Every five minutes: check durably received paid-but-uncredited events and notify the incident owner; reconcile the provider's recent payments with deduplicated replay; alert on stale reconciliation. Hourly ledger checks are additional.
- Tests: renewals, rollover, cancellation, failure/recovery, plan changes, refund after partial consumption, chargeback with a hold, paid-but-uncredited invoice, late events after closure. Exit gate: every B0 scenario has evidence; drift is detected and recoverable. Disabling new Checkout never disables verified settlement or reconciliation; events are never discarded and posted credit never reversed as a rollback.

### B3 — Paid pilot and activation

1. Verify production product/customer separation, secret storage, signature configuration, disclosures and support/refund procedures.
2. Obtain explicit approval for a limited real-payment pilot and its spend/refund scope; sandbox success is not live evidence.
3. Verify invoice, credit posting, history, portal, notifications and reconciliation end to end; record the observation period and owner sign-off.
4. Enable public Checkout only after acceptance. Recovery: stop new purchases, continue authorized settlement/refunds and reconciliation, preserve balances, communicate exact payment state; no destructive financial rollback.

### Company accounts (approved addition)

One company pays for several people; each person keeps a separate login; a company administrator manages membership and billing (not an EditorLM platform-admin role); company billing grants no access to members' local projects; individual paid accounts remain available.

Decide in B0: shared token pool versus per-member allocation and member spending limits; company/seat pricing, invitation acceptance, membership limits and multi-company membership; ownership of unused tokens when a member leaves and movement between personal and company billing (no automatic transfers or duplicated signup grants); administrator handover/recovery, company closure, departure and personal deletion as distinct actions.

Implement in B1–B2: a company billing entity with explicit permission-checked memberships (never overload a person's account); the paying entity and acting user recorded on each request when work begins, with the chosen pool/allocation applied atomically in the existing ledger path; leaving a company blocks new company-funded work but never reassigns an existing reservation or settlement; checkout, invoices, usage views and company-admin actions scoped to verified membership and role; a safe upgrade from the distributed beta schema without restructuring it now.

Acceptance before B3: cross-company isolation, unauthorized invitations and role changes, duplicate payment grants, concurrent spending by several members, exhausted company credit, departure with in-flight work, administrator handover, and the distinct closure/deletion cases.

# Track B — Payments

## Status and boundaries

- Status: deferred; not required for the free-signup launch.
- Parent: [roadmap](01_Overview.md). Policy: [account/billing plan](00_Accounts_Signup_and_Billing_Plan.md).
- Reuse the ledger, account service, admin boundary and monitoring from Track A. Do not add a second balance system or put a payment provider on the embedding hot path.
- Stripe is the planned integration, subject to seller/provider fit. A different provider requires an explicit decision, not an implementation workaround.

## B0 — Commercial and provider contract

**Entry:** Track A foundation available; owner ready to decide paid access.

- Approve merchant eligibility, supported markets/currencies, subscription/pack amounts, invoice/tax handling and published terms.
- Specify upgrades/downgrades, proration, discounts/trials, duplicate subscriptions, failed payment, refunds/chargebacks and consumed/reserved credit handling.
- Paid-record retention is settled at seven years with a legal-hold extension, and revenue is recognized on receipt; see the policy document. Customer identity for invoices is held in the invoicing system only, never in EditorLM's database; EditorLM keeps a pseudonymous reference to the invoice. What B0 still decides here is deletion behaviour around pending payments and subscription cancellation before account closure.
- Define eligible invoice/payment business keys and grant calculation from server-controlled product configuration.
- Confirm local invoice requirements with the seller's accounting adviser. Name the issuing system and reconciliation owner if the payment provider is not sufficient; do not infer compliance from a successful Checkout test.
- Specify commercial repricing and customer notice without silently devaluing previously sold credit. Provider-cost metadata changes alone do not change pack contents or the credit ratio.
- Record an explicit consumed/reserved-credit refund decision. The current ledger prohibits negative available credit; do not implement debt or consume holds without separately approved changes to that invariant. Provider refunds and token adjustments must be distinguished and reconciled.

**Tests/evidence:** approved scenario table mapping payment outcomes to grants, adjustments and account state; verify provider test-environment capabilities.

**Exit gate:** no undefined scenario can debit/credit a customer. Business and retention decisions are recorded; no real checkout enabled.

**Recovery:** no production financial changes at this stage.

## B1 — Checkout and payment posting

**Depends on:** B0, A1, A4 and A6 operational alerting.

- Create hosted Checkout from trusted account/customer/product mappings; allowlist server-controlled prices and quantities.
- Add verified raw-body webhook handling, durable event inbox, worker retries and restricted posting authority.
- Deduplicate event delivery and business posting separately. Grant subscription credit only for eligible paid invoice lines; packs only after successful payment, including delayed outcomes.
- Keep inbox/posting state consistent under crashes; acknowledge only durably accepted work.
- Add stuck-inbox/unmatched-payment alerts through A6, with an identified incident owner and retry path before accepting even a pilot deployment.

**Tests:** forged signature, wrong account/product/currency, duplicate events, distinct events for one invoice, initial Checkout plus invoice-paid, unpaid/delayed payment, conflicting keys and worker crash/retry.

**Exit gate:** provider test-mode purchases post exactly once; no client-controlled grant or cross-account access; no card data or unnecessary payload retention.

**Deployment/recovery:** checkout disabled; receive only isolated test events. If posting fails, preserve the inbox and replay safely rather than manually altering balances.

## B2 — Subscription lifecycle and reconciliation

**Depends on:** B1.

- Integrate supported customer-portal actions and account payment-state messages.
- Implement B0's lifecycle/refund rules, historical pricing and trusted reconciliation against payment records.
- Failed renewal preserves accrued credit and skills; cancellation does not delete the account. Reordered events cannot overwrite newer state.
- Handle paid account deletion and late events without future charges, reactivation or duplicate grants.
- Serve balance, plan and payment status from EditorLM's own records with last-updated/stale indicators; provider outages must not prevent balance viewing. Explicit Checkout/portal actions may call the provider and report temporary unavailability.
- Check durably received paid-but-uncredited events every five minutes and notify the incident owner on detection; display pending credit and a support action rather than asking the customer to purchase again. Also reconcile the provider's authoritative recent payments every five minutes with deduplicated replay and overlap, subject to validated API limits before acceptance. If provider access fails, alert on stale reconciliation rather than claiming a five-minute payment guarantee. Hourly ledger checks are additional, not the customer-payment detection path.

**Tests:** renewals, rollover, cancellation, failure/recovery, approved plan changes, refund after partial consumption, chargeback with a hold, paid-but-uncredited invoice and late events after closure.

**Exit gate:** every B0 scenario has test evidence; payment/ledger drift is detected and recoverable; retention and user notices are verified.

**Deployment/recovery:** disable new Checkout without disabling verified webhook settlement/reconciliation. Never discard events or reverse posted credit as a release rollback.

## B3 — Paid pilot and activation

**Depends on:** B0–B2 accepted and Track A release stable.

1. Verify production product/customer separation, secret storage, signature configuration, disclosures and support/refund procedures.
2. Obtain explicit approval for a limited real-payment pilot and its spend/refund scope. Sandbox success is not live-payment evidence.
3. Verify invoice, credit posting, account history, portal, notification and reconciliation end to end.
4. Record observation period, unresolved incidents and owner sign-off; enable public Checkout only after acceptance.

**Exit gate:** all paid acceptance cases passed; live pilot reconciled; embedding remains independent of payment-provider availability.

**Recovery:** stop new purchases, continue authorized settlement/refunds and incident reconciliation, preserve accrued balances and communicate the exact payment state. No destructive financial rollback.

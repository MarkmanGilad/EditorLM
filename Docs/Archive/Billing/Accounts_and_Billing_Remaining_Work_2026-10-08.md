> Archived on 2026-10-08: this duplicate roadmap is superseded by [Billing 01](../../Billing/01_Development_Order_HE.md), [11](../../Billing/11_Paid_Billing_Implementation_HE.md), [12](../../Billing/12_Cloud_User_Administration_and_Resource_Lifecycle_HE.md) and [13](../../Billing/13_Operations_and_Retention.md). Historical context only.

# Accounts and Billing — Remaining Work

**Updated 2026-10-07.** The free-trial implementation is delivered and active. Paid checkout and subscription lifecycle are not implemented. This page indexes remaining work; it does not redefine commercial policy or repeat superseded Track B decisions.

## Authoritative plans and current state

- [Billing general plan](../../Billing/00_Billing_General_Plan_HE.md): approved product rules, including monthly allocation expiry, top-up treatment and continued administrator-issued free licenses after paid launch.
- [Implementation status and remaining order](../../Billing/01_Development_Order_HE.md): delivered stages 1–3, open acceptance checks and remaining stages 4–9.
- [Paid implementation plan](../../Billing/11_Paid_Billing_Implementation_HE.md): code-grounded gaps, free/paid coexistence, data and posting authority, checkout/events, allocations, lifecycle, reconciliation and launch gates.
- [Free-release evidence](../../Billing/05_Stage_3_Web_Trial_And_Release_HE.md): deployed trial registration, consent, CAPTCHA/mail and single-grant evidence, with unresolved live/operator/native checks explicitly retained.
- [Hosted implementation](../../Project_Book/07_Hosted_Services_Auth_and_Data.md) and [release verification](../../Project_Book/11_Current_State_Verification.md): implementation and version-specific evidence.

The old blanket statements that all paid credit rolls over forever, failed payment preserves access indefinitely, all capabilities are automatically eligible, and legacy-account migration is required are superseded. Use Billing 00 for the precise rules. No migration work is included. An existing valid free assignment or gift is preserved when paid billing is deployed.

## Remaining implementation

| Work | Scope and gate |
| --- | --- |
| Free licenses alongside checkout | Preserve existing audited assignment, extension and token/capability gifts; separate checkout controls; no card, automatic charge or provider dependency. Test with checkout enabled and disabled. |
| Provider contract and paid allocations | Verify Paddle mapping and product-policy compatibility early; add immutable price mappings, purchase intents, subscription/payment records, payment-scoped allocations and complete reservation funding in the existing ledger. |
| Checkout and event processing | Server-controlled purchases, authenticated ownership, raw-body signature verification, durable normalized inbox, bounded worker/retries, business-key deduplication and recovery. |
| Paid lifecycle | Monthly/yearly billing with monthly allocations, renewal failures, approved upgrade arithmetic, cancellation, refunds/disputes, paid-account closure and reconciliation. |
| Pre-payment operations | Delivered backups are reused; add payment/reconciliation alerts and independent freshness monitoring, restore acceptance for new records, and complete relevant open free-release gates. |
| Paid pilot | Provider/account approval, configured commercial terms, accounting approval, published paid terms, required release checks, explicitly approved real-money pilot and separate public-opening sign-off. |
| Company accounts | Shared company pool, verified memberships and authorized company administrators, separate personal subscription, member limits, departure and company closure. Optional after individual paid launch; not offered before implementation and isolation acceptance. |
| Revenue reporting | Extend the existing administrator user dashboard with reconciled revenue/refund/fee/margin reporting; not a launch blocker. |

## Operational items

| Item | Current position and remaining work |
| --- | --- |
| Backups | Supabase Pro upgrade was owner-reported; completed automatic backup, encrypted export and scoped restore rehearsals are recorded in Billing 02/05. Full recovery and portable-secret/operator acceptance remain where explicitly open. Do not describe the database as still having no backups. |
| Managed-service Blueprint drift | Previously recorded `render.yaml` plan drift must be checked before Blueprint synchronization; do not downgrade a live service. No live recheck was performed for this documentation update. |
| Wider alerts | Payment inbox, paid-but-uncredited, reconciliation and worker freshness are paid-launch requirements in Billing 11. Weekly digest and broader telemetry remain in [Operations at Scale](../../Billing/13_Operations_and_Retention.md). |
| Auth administration | Automated revocation/deletion requires a narrowly authorized server adapter; current operator procedures remain until implemented and verified. |
| Mail allowance | Verify actual allowance and expected signup/alert load before widening rollout; provider upgrade requires an owner decision. Historical quotas are not a fresh verification. |
| Code signing/native acceptance | Windows signing remains a gate in the approved Billing plan; platform-specific installer and macOS acceptance are tracked against the actual release, not inferred from archive checks. |
| Additional administrators | Per-action fresh MFA, amount ceilings, role management and last-administrator protection remain separately scoped in Operations at Scale. |

Recurring hosted evaluations remain in [Chapter 8](../../Project_Book/08_Testing_Build_Installation_and_Operations.md#release-procedure-and-checklist). Company billing never grants access to members' local projects. Free access is a normal, continuing owner-controlled route, not a temporary fallback that checkout disables.

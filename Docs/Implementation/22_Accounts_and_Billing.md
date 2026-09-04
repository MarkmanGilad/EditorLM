# Stage 22 — Accounts and Billing

## Status

**Planned. Not specified here.** This stage has no content of its own: it exists so the implementation sequence shows where the work goes after [Stage 21 — Capability Packages and Agent Selection](21_Capability_Packages_and_Agent_Selection.md).

## Where the work is

All specifications, decisions, and execution order for this stage live in **[`Docs/Accounts_and_Billing/`](../Accounts_and_Billing/01_Overview.md)**.

| Document | Role |
| --- | --- |
| [Accounts, Self-Signup, and Billing Plan](../Accounts_and_Billing/00_Accounts_Signup_and_Billing_Plan.md) | Authoritative policy: free self-signup, credits, retention, billing decisions. |
| [Roadmap and Stage Register](../Accounts_and_Billing/01_Overview.md) | Execution order, dependencies, verification, and rollout. Start here. |
| [Track A — Free Signup and Credit Management](../Accounts_and_Billing/02_Free_Signup_and_Credits.md) | Free signup, credit ledger, account and admin access, operational readiness. |
| [Track B — Payments](../Accounts_and_Billing/03_Payments.md) | Deferred paid checkout and subscription work. |
| [Stage 14 — Production Deployment and Operations](../Accounts_and_Billing/14_Production_Deployment_and_Operations.md) | Distribution, signing, notarization, update channel, monitoring, incident response, support ownership. |

## Entry conditions

- Stage 21 is delivered, with the single exception of task A0H — the repair of missing skill-entitlement provisioning — which fixes a live defect and does not wait.
- The track's own roadmap governs order within the stage. Do not duplicate or restate its decisions here.

Do not add specifications to this file. If this stage needs a document that is not about accounts, billing, or operations, that document takes the next free stage number in this folder instead.

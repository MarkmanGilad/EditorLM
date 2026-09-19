> **Archived 2026-09-19.** Historical record only; superseded by the Project Book (`Docs/Project_Book/`, Hebrew edition in `Docs/Project_Book_Hebrew/`). Do not implement, plan or cite current behaviour from this document.
> **הועבר לארכיב ב־19.09.2026.** מסמך היסטורי בלבד; ספר הפרויקט (`Docs/Project_Book/`, ובעברית `Docs/Project_Book_Hebrew/`) מחליף אותו. אין לממש, לתכנן או לצטט ממנו התנהגות נוכחית.

# Stage 22 — Accounts and Billing

## Status

**Delivered as the free Windows beta (2.0.x).** This stage has no content of its own: it exists so the implementation sequence shows where the account, credit and hosted-operations work sits after [Stage 21 — Capability Packages and Agent Selection](21_Capability_Packages_and_Agent_Selection.md).

Delivered: the consolidated Accounts database baseline, free e-mail self-signup with a 2,000,000-token grant per verified account, exact-count embedding accounting through the Edge gateway, the account website (`app.editorlm.com`) with My Account, usage history, credit requests, administrator/MFA pages and closure, manual retention, beta operating controls, direct incident alerts, and the coordinated Windows client. Payments and company accounts are deferred.

## Where the work is described

| Document | Role |
| --- | --- |
| [Accounts and Billing — Overview](../Accounts_and_Billing/01_Overview.md) | What the beta is, what is deployed where, and the standing rules. Start here. |
| [Accounts, Signup and Billing Policy](../Accounts_and_Billing/00_Accounts_Signup_and_Billing_Plan.md) | The policy and contracts in force. |
| [Free Signup and Credit Management](../Accounts_and_Billing/02_Free_Signup_and_Credits.md) | The implemented behaviour. |
| [Verification Record](../Accounts_and_Billing/04_Execution_Evidence.md) | Test coverage and verified hosted state. |
| [Manual Retention](../Accounts_and_Billing/05_Manual_Retention.md), [Beta Operating Controls](../Accounts_and_Billing/06_Beta_Operations.md), [Accounts Database Baseline](../Accounts_and_Billing/07_Fresh_Database_Deployment.md) | Operator procedures and the installed baseline. |
| [Stage 14 — Production Deployment and Operations](../Accounts_and_Billing/14_Production_Deployment_and_Operations.md) | Hosting, distribution, monitoring and deployment rules. |
| [Accounts and Billing — Future Plans](../Accounts_and_Billing/Future_Plans.md) | Remaining acceptance checks, open operational items, Track B payments and company accounts. |

Do not add specifications to this file. If this stage needs a document that is not about accounts, billing or operations, that document takes the next free stage number in this folder instead.

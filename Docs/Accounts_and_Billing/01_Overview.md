# Accounts and Billing — Implementation Roadmap

## Status and authority

- Status: planned; implementation has not started under this roadmap.
- Product decisions: [Accounts, Self-Signup, and Billing Plan](00_Accounts_Signup_and_Billing_Plan.md). That document remains authoritative for policy; do not duplicate or silently revise it here.
- The same document now includes the [existing account/gateway contract](00_Accounts_Signup_and_Billing_Plan.md#existing-account-and-gateway-contract). Stage 7 remains historical implementation evidence, not a parallel account plan.
- This directory defines execution order, dependencies, verification and rollout. It is separate from `Docs/Implementation/` and does not renumber the original project stages.
- This track is [Stage 22](../Implementation/22_Accounts_and_Billing.md) in the implementation sequence; that file is a pointer and holds no specifications.
- **Entry point:** this track begins after [Stage 21 — Capability Packages and Agent Selection](../Implementation/21_Capability_Packages_and_Agent_Selection.md) is delivered. Until then, only A0 baseline work and the A0H provisioning repair may proceed, because the repair fixes a live defect.
- [Stage 14 — Production Deployment and Operations](14_Production_Deployment_and_Operations.md) moved into this track on 2026-09-04. It carries product distribution, signing and notarization, the update channel, monitoring, incident response and support ownership alongside the account and email work. Those are not billing tasks and must be scheduled explicitly rather than absorbed into Track A.
- Existing behaviour and production configuration must be verified, not inferred from this roadmap.
- Creating or approving the roadmap does not authorize production migration, purchases, credential changes or public activation.

## Tracks and stage register

| Stage | Outcome | Depends on | Status |
| --- | --- | --- | --- |
| A0 | Baseline, risk inventory and implementation contracts | None | Not started |
| A0H | Isolated beta skill-provisioning repair, if confirmed | A0 finding; separate implementation/deployment approval | Not started |
| A1 | Atomic ledger, safe cutover and reconciliation | A0 accounting contract | Not started |
| A2 | Verified signup, grant eligibility and skill provisioning | A1; A0 HMAC contract | Not started |
| A3 | Secure sign-in, completion page and transactional email | A0 Auth feasibility | Not started |
| A4 | Account page, balance and protected admin operations | A1–A3 | Not started |
| A5 | Confirmed closure and approved retention | A1, A2, A4 | Not started |
| A6 | Metrics, alerts, cleanup and operational controls | A1–A5 | Not started |
| A7 | Compatibility release, pilot and free-signup activation | A0–A6 accepted | Not started |
| B0 | Approved payment/commercial contracts | Track A; owner decisions | Deferred |
| B1 | Checkout, payment inbox and exactly-once credit posting | B0, A1, A4, A6 | Deferred |
| B2 | Subscription lifecycle and payment reconciliation | B1 | Deferred |
| B3 | Paid pilot and activation | B0–B2 accepted | Deferred |

- [Track A — Free Signup and Credit Management](02_Free_Signup_and_Credits.md): detailed implementation stages.
- [Track B — Payments](03_Payments.md): separate gated payment work; it does not block free-signup development.
- [Stage 14 — Production Deployment and Operations](14_Production_Deployment_and_Operations.md): distribution, signing, monitoring and support-ownership work inherited from the implementation stages. Assign its items to tracks during A0 rather than leaving them unowned.
- A3 can progress independently of A1/A2 once its A0 contract is validated. Production activation still requires the complete Track A gate.
- The dependency column gives entry prerequisites. A3 final integration acceptance additionally requires A2 accounts; it cannot be signed off independently of A2. Detailed stage prerequisites govern; update this register in the same change whenever they change.
- A0H does not wait for the ledger. Confirm actual affected beta users before declaring an outage; keep the repair limited to provisioning missing skill rows without enabling suspended or deliberately disabled accounts. Track communication to affected users with the incident owner.

## Stage completion protocol

1. Inspect the current implementation and dirty worktree; preserve unrelated changes.
2. Record entry prerequisites and unresolved decisions in the relevant stage section.
3. Add tests for the changed behaviour, then implement the smallest coherent change.
4. Record commands/results, affected files, migration IDs and remaining limitations. Do not copy secrets or customer data into evidence.
5. Review compatibility and recovery before deployment. A passing unit test is not a production deployment result.
6. Update the register and append dated evidence to that stage. Reference this register from broader work tracking instead of maintaining competing copies of its status.

Stage evidence fields: `code status`, `tests/evidence`, `migration/deployment status`, `feature exposure`, `commit`, `open gate`, `next action`.
Use code states `not started`, `in progress`, `verified`; record deployment and public activation separately. Never mark deployment complete from a local build alone.

### Evidence record template

Append one record per stage here when work begins; until then the register's status applies. Keep detailed test output in linked evidence, not a wide duplicate status table.

| Field | Required value |
| --- | --- |
| Stage / owner / updated | Stage ID, responsible implementer and date |
| Code status / commit | Actual state and revision, or not committed |
| Tests/evidence | Commands, outcomes and evidence references |
| Migration/deployment status | Local/test/production and migration/revision evidence |
| Feature exposure | Disabled, pilot or public; verified flag state |
| Open gate / next action | Remaining blocker and concrete next step |

## Release rules

- Use isolated test accounts/projects and synthetic data. Never initialize an EditorLM project shell in this development repository.
- Keep signup, new grants and paid checkout independently disabled until their gates pass. Flags must not erase balances or interrupt settlement of already-dispatched work.
- Database cutover changes all balance writers together. After cutover, an old writer that bypasses the ledger is not a valid rollback.
- Deploy reviewed migrations separately from application activation; verify backups and restore before changing production accounting.
- For client releases, increment the package version and align VSIX/Windows/macOS artifacts. Keep only the latest release artifacts under repository policy; retain recovery evidence outside the active release set.
- Run relevant TypeScript/build, SQL/pgTAP, concurrency and service tests. Execute real Windows/macOS Auth/profile checks before claiming platform parity.
- SQL acceptance means A1's expanded multi-account/authorization/concurrency matrix, not merely the original 23 assertions in `embedding_gateway_hardening.sql`.
- Obtain explicit production rollout approval; record deployed revision, migrations, smoke-test results and flag states.

## Open gates and their deadlines

| Gate | Must be resolved before |
| --- | --- |
| Actual 2M uplift scope and deployed migration inventory | Any production balance migration |
| Reservation calibration, absorbed-cost budget and missing-usage charging policy | A1 acceptance; retain measured/estimated/unknown distinctions |
| Display-unit ratio, currently proposed in the policy | Shipping credit-unit UI in A4; keep internal token accounting unchanged |
| Supported Auth exchange, MFA assurance and privileged Auth-admin adapter | A3/A4 integration acceptance |
| HMAC key lifecycle and duplicate-detection continuity | Before A2 eligibility implementation |
| Backup expiry and retention disclosure | A5 acceptance |
| SMTP sender, supported scheduling, numeric alert/spend limits and incident recipient | A6 acceptance and A7 pilot |
| Pricing, payment-provider fit, financial retention and refund/lifecycle rules | B0 acceptance; no real charges beforehand |

## First execution step

Start A0 with repository inspection and an isolated baseline test run. Production inspection uses separately authorized read access. Do not begin by applying the existing broad allowance-uplift migration.
- Never replay the unconditional 1M migration against an existing or restored account database. An empty isolated migration-test database may apply historical migrations in order; that is not permission to reset real balances.

## Review comment — reservation gate (2026-09-04)

The gate reading "reservation calibration" should be restated. The owner's decision is that token counting is exact: the codebase already contains a `cl100k_base` tokenizer and `text-embedding-3-large` bills in that encoding, so there is nothing to calibrate. What remains before A1 acceptance is narrower and cheaper — confirm that the packaged tokenizer runs in the Edge Function under Deno, and compare `total_tokens` from one real provider response against the local count to decide whether any fixed per-request floor is needed. See the comments at the end of `00` and `02`.

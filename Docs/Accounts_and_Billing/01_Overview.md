# Accounts and Billing — Implementation Roadmap

## Status and authority

- Status: planned; implementation has not started under this roadmap.
- Product decisions: [Accounts, Self-Signup, and Billing Plan](00_Accounts_Signup_and_Billing_Plan.md). That document remains authoritative for policy; do not duplicate or silently revise it here.
- The same document now includes the [existing account/gateway contract](00_Accounts_Signup_and_Billing_Plan.md#existing-account-and-gateway-contract). Stage 7 remains historical implementation evidence, not a parallel account plan.
- This directory defines execution order, dependencies, verification and rollout. It is separate from `Docs/Implementation/` and does not renumber the original project stages.
- This track is [Stage 22](../Implementation/22_Accounts_and_Billing.md) in the implementation sequence; that file is a pointer and holds no specifications.
- **Entry point, narrowed on 2026-09-04.** [Stage 21 — Capability Packages and Agent Selection](../Implementation/21_Capability_Packages_and_Agent_Selection.md) does not block this whole track. It couples to it in three specific places, and only those stages wait:
  - **A4** rebuilds panel and account surfaces inside the extension, which Stage 21 is also reworking, and the signup entry point sits inside the onboarding sequence Stage 21 changes. A4 waits until Stage 21's setup and installation UI has settled.
  - **A7** builds VSIX and installer artifacts. Stage 21 targets release 1.4.0. Reconcile the two release trains before A7 packaging; do not run competing version streams.
  - **A0, A0H, A1, A2, A3, A5 and A6** are database, Edge Function and separate-web-service work with no shared schema or surface. Stage 21's database work is the capability tables, verified separately. These stages do not depend on Stage 21 and may be scheduled on their own merits.
- **Sequencing decided by the owner on 2026-09-04:** Stage 21 is in construction and completes before this track starts. The narrowing above stays as the technical record in case that sequencing changes; it is not a licence to interleave the two.
  - Because Stage 21 lands first, A0's baseline inventory runs against the **post-Stage-21** codebase, not today's. Stage 21 changes project initialization, MCP registration, the skill store and the core/package split, so an inventory taken before it would be re-verified anyway.
  - **A0H is the exception and should not wait.** Stage 21's own P0 and P7 verification requires a new-account entitlement check, and [Release Readiness](../Operations/Release_Readiness.md) records that broken new-account provisioning blocks every evaluation depending on a newly registered account. The repair is a database trigger with no packaging surface, so it can proceed during Stage 21 and unblocks Stage 21's acceptance rather than competing with it.
- **Target of this track: a Windows-only public beta.** Owner decision, 2026-09-04. Stages 21 and 22 complete Windows-only, and the deliverable at the end of A7 is a beta that Windows users install, register for themselves and use. The macOS OCR runtime and the macOS Word route stay in [Stage 23](../Implementation/23_macOS_Feature_Parity.md).
  - Stage 23 blocks **general availability**, not this beta. Its parity decision is scoped accordingly: EditorLM is offered to Windows users only until Stage 23 is accepted, and the offer says so. The Stage 23 document still states parity before "release" without this distinction and should be updated to match.
  - No document, installer, store listing or UI text may claim macOS OCR or macOS Word support, or offer a macOS download, before Stage 23's gates pass. A Windows-only beta is stated as such at the point of download and at signup.
  - Consequence for A7: the pilot and the beta both run on Windows, and platform checks cover Windows. macOS enters at Stage 23 with its own installer verification.
  - Accepted cost: Stage 21's P5 builds the runtime manifest and both installers without the macOS entry, and Stage 23 reopens those same files. Reviewing whether that manifest stays extensible is deferred to the Stage 21 review, which happens after that stage is finished.
- Narrowing the recorded dependency is not a scheduling instruction. With a single implementer, running A1 alongside Stage 21 splits attention and risks a mixed worktree; sequencing remains an owner decision made per stage. The register states what is technically blocked, not what is convenient.
- [Stage 14 — Production Deployment and Operations](14_Production_Deployment_and_Operations.md) moved into this track on 2026-09-04. It carries product distribution, signing and notarization, the update channel, monitoring, incident response and support ownership alongside the account and email work. Those are not billing tasks and must be scheduled explicitly rather than absorbed into Track A.
- **Current scale, 2026-09-04:** pre-distribution. One account exists, the owner's; nothing is installed elsewhere and the database is disposable. A1 therefore rebuilds one consolidated baseline schema instead of migrating, and the first release has no compatibility window. See the current-scale section in the [policy document](00_Accounts_Signup_and_Billing_Plan.md#current-scale--recorded-2026-09-04). Migration and compatibility obligations begin at the first distributed installer; verify that nothing has been distributed before relying on this.
- Existing behaviour and production configuration must be verified, not inferred from this roadmap.
- Creating or approving the roadmap does not authorize production migration, purchases, credential changes or public activation.

## Tracks and stage register

| Stage | Outcome | Depends on | Status |
| --- | --- | --- | --- |
| A0 | Baseline, risk inventory and implementation contracts | None | Not started |
| A0H | Isolated beta skill-provisioning repair, if confirmed | A0 finding; separate implementation/deployment approval | Not started |
| A1 | Baseline schema, ledger and reconciliation | A0 accounting contract | Not started |
| A2 | Verified signup, grant eligibility and skill provisioning | A1 | Not started |
| A3 | Secure sign-in, completion page and transactional email | A0 Auth feasibility | Not started |
| A4 | Account page, balance and protected admin operations | A1–A3; Stage 21 setup/installation UI settled | Not started |
| A5 | Confirmed closure and approved retention, manual purge | A1, A2, A4 | Not started |
| A6 | Spend controls, alerts and deployment pipeline | A1–A5 | Not started |
| A7 | Compatibility release, pilot and free-signup activation | A0–A6 accepted; Stage 21 release train reconciled | Not started |
| B0 | Approved payment/commercial contracts | Track A; owner decisions | Deferred |
| B1 | Checkout, payment inbox and exactly-once credit posting | B0, A1, A4, A6 | Deferred |
| B2 | Subscription lifecycle and payment reconciliation | B1 | Deferred |
| B3 | Paid pilot and activation | B0–B2 accepted | Deferred |

- [Track A — Free Signup and Credit Management](02_Free_Signup_and_Credits.md): detailed implementation stages.
- [Track B — Payments](03_Payments.md): separate gated payment work; it does not block free-signup development.
- [Operations at Scale](../Future_Plans/Accounts_Operations_At_Scale.md): dashboard, digest, notification outbox, heartbeat monitoring, aggregation and retention automation, deferred on 2026-09-04 because the beta is distributed to individually chosen users. Implement when the beta widens, payments begin, or direct inspection stops being possible.
- [Stage 14 — Production Deployment and Operations](14_Production_Deployment_and_Operations.md): distribution, monitoring and support-ownership work inherited from the implementation stages. Its items were assigned to owning stages on 2026-09-04; see the assignment table in that document. A0 verifies the already-deployed gateway and the skill-service origin default rather than rebuilding them, and macOS signing/notarization stays with Stage 23.
- A3 can progress independently of A1/A2 once its A0 contract is validated. Production activation still requires the complete Track A gate.
- Only A4 and A7 carry a Stage 21 prerequisite; no other stage in this track does.
- The dependency column gives entry prerequisites. A3 final integration acceptance additionally requires A2 accounts; it cannot be signed off independently of A2. Detailed stage prerequisites govern; update this register in the same change whenever they change.
- A0H does not wait for the ledger. Confirm actual affected beta users before declaring an outage; keep the repair limited to provisioning missing skill rows without enabling suspended or deliberately disabled accounts. Track communication to affected users with the incident owner.

## What the Windows beta additionally requires

**Distribution is controlled: the owner sends installer links to named users.** There is no store listing and no public download page, so the number of beta users is chosen rather than discovered.

Stage 21 followed by this track produces a beta a Windows user can install, register for and work with. The requirements below are of two different kinds and must not be confused: one is functional — without it a user is stuck — and the rest are verification, which raise confidence in quality but do not prevent the product from running.

| Requirement | Where it lives | Note |
| --- | --- | --- |
| Stage 21 delivered | [Stage 21](../Implementation/21_Capability_Packages_and_Agent_Selection.md) | Without it there is no installation path that provisions an agent host and the domain package. A registered user with credit and no agent host cannot work. |
| Release Readiness evaluations for Windows | [Release Readiness](../Operations/Release_Readiness.md) | **Verification, not a functional gate.** As of 2026-09-04 none are recorded as run: project definition; the OCR and vision corpus on Windows; page-aware retrieval; DOCX/PPTX creation; evidence-PDF copying; VSIX setup, upgrade, uninstall and MCP cleanup. With controlled distribution to named users these can run in parallel with the beta rather than before it, provided defects found there are treated as beta findings and recorded. The macOS installer evaluation belongs to Stage 23. |
| Gateway database suites run against a real database | [Release Readiness](../Operations/Release_Readiness.md), item 8 | **Functional for A1.** It is already a precondition for deploying any further gateway migration, so it gates the ledger cutover regardless of the beta. |
| Working new-account provisioning | A0H | **Functional.** Without it a newly self-registered user receives no managed skills at all and cannot work. It also blocks every evaluation that needs a new account. |

- Beta scope is settled by distribution rather than by a signup gate: the installer link is the control. Self-signup removes per-user provisioning work; it does not widen who receives the software. Revisit only if links are forwarded beyond the intended recipients, in which case a domain allowlist or invite code is the next control.
- Beta operating reality: each account receives the free grant and nothing more until Track B. Exhausted users request credit and an administrator grants it manually, so support load is proportional to uptake. The spend circuit breaker and grant kill switch are the controls for that.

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
- The schema permits no balance change outside the ledger. Until the first distribution the database is rebuilt rather than migrated; cutover, rollback and restore discipline become release rules from that point.
- Deploy reviewed migrations separately from application activation; verify backups and restore before changing production accounting.
- For client releases, increment the package version and align VSIX/Windows/macOS artifacts. Keep only the latest release artifacts under repository policy; retain recovery evidence outside the active release set.
- Run relevant TypeScript/build, SQL/pgTAP, concurrency and service tests. Execute real Windows/macOS Auth/profile checks before claiming platform parity.
- SQL acceptance means A1's expanded multi-account/authorization/concurrency matrix, not merely the original 23 assertions in `embedding_gateway_hardening.sql`.
- Obtain explicit production rollout approval; record deployed revision, migrations, smoke-test results and flag states.

## Open gates and their deadlines

| Gate | Must be resolved before |
| --- | --- |
| Actual 2M uplift scope and deployed migration inventory | Any production balance migration |
| Reservation floor confirmation | A1 acceptance; retain measured/estimated/unknown distinctions. Reservation policy, absorbed-cost budget and missing-usage charging are settled in the policy document. The remaining check is mechanical: one real provider response confirming whether a fixed per-request floor is needed |
| Display-unit ratio, currently proposed in the policy | Shipping credit-unit UI in A4; keep internal token accounting unchanged |
| Supported Auth exchange, MFA assurance and privileged Auth-admin adapter | A3/A4 integration acceptance |
| Backup expiry and retention disclosure | A5 acceptance; retention periods themselves are settled (one year free, seven years paid, with legal hold) |
| SMTP sender, supported scheduling, numeric alert/spend limits and incident recipient | A6 acceptance and A7 pilot |
| Pricing, payment-provider fit, financial retention and refund/lifecycle rules | B0 acceptance; no real charges beforehand |

## First execution step

Start A0 with repository inspection and an isolated baseline test run. Production inspection uses separately authorized read access. Do not begin by applying the existing broad allowance-uplift migration.
- Never replay the unconditional 1M migration against an existing or restored account database. An empty isolated migration-test database may apply historical migrations in order; that is not permission to reset real balances.

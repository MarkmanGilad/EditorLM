# Accounts and Billing — Implementation Roadmap

## Status and authority

- Status: implementation in progress, updated 2026-09-06. All three service deployments are verified. Signup and the 2M grant are enabled; checkout and optional daily/weekly caps remain off. The owner received mail in Junk and reached a verified account with exactly one grant. The Chromium form-origin correction is deployed at `8e558d0`; live health and `strict-origin` headers are verified. At the owner's request, that test identity was subsequently closed and removed from Auth, with its unused credit cancelled through the ledger. Client patch 2.0.1 moves email entry, progress and retry errors into the registration page and panel. Fresh hosted signup/native callback, OAuth, embedding and admin acceptance remain pending. [Execution evidence](04_Execution_Evidence.md) distinguishes these outcomes from end-to-end acceptance.
- Latest owner scope, 2026-09-05: deliver Track A as a free Windows beta for friends/company testers, with 2M embedding tokens and manual replenishment. **No daily or weekly cap**; optional server spend caps stay disabled. Users pay Codex/Claude directly. Track B implementation and charging are deferred to a later release; its commercial choices do not block this beta. Exact token display needs no priced-credit conversion.
- Product decisions: [Accounts, Self-Signup, and Billing Plan](00_Accounts_Signup_and_Billing_Plan.md). That document remains authoritative for policy; do not duplicate or silently revise it here.
- The same document now includes the [existing account/gateway contract](00_Accounts_Signup_and_Billing_Plan.md#existing-account-and-gateway-contract). Stage 7 remains historical implementation evidence, not a parallel account plan.
- This directory defines execution order, dependencies, verification and rollout. It is separate from `Docs/Implementation/` and does not renumber the original project stages.
- This track is [Stage 22](../Implementation/22_Accounts_and_Billing.md) in the implementation sequence; that file is a pointer and holds no specifications.
- **Entry point, narrowed on 2026-09-04.** [Stage 21 — Capability Packages and Agent Selection](../Implementation/21_Capability_Packages_and_Agent_Selection.md) does not block this whole track. It couples to it in three specific places, and only those stages wait:
  - **A4** rebuilds panel and account surfaces inside the extension, which Stage 21 is also reworking, and the signup entry point sits inside the onboarding sequence Stage 21 changes. A4 waits until Stage 21's setup and installation UI has settled.
  - **A7** builds VSIX and installer artifacts. The owner reconciled Stage 21 and Accounts into major client release **2.0.0**. Existing signed capability packages retain their independent 1.4.0 versions; do not run competing client release streams.
  - **A0, A0H, A1, A2, A3, A5 and A6** are database, Edge Function and separate-web-service work with no shared schema or surface. Stage 21's database work is the capability tables, verified separately. These stages do not depend on Stage 21 and may be scheduled on their own merits.
- **Sequencing updated by the owner on 2026-09-05:** implement this complete track against the corrected Stage 21 source, then produce one coordinated Windows release. The disposable database may be rebuilt from a consolidated baseline. The older sequencing notes below are dependency context, not a reason to pause implementation.
  - Because Stage 21 lands first, A0's baseline inventory runs against the **post-Stage-21** codebase, not today's. Stage 21 changes project initialization, MCP registration, the skill store and the core/package split, so an inventory taken before it would be re-verified anyway.
  - **A0H's interim repair is already implemented.** Capability migration `202609040001` provisions missing skill rows on account activation and preserves explicitly disabled rows. The consolidated baseline still needs verified-signup and fresh-account tests; do not describe the original missing-row defect as uncorrected.
- **Target of this track: a Windows-only public beta.** Owner decision, 2026-09-04. Stages 21 and 22 complete Windows-only, and the deliverable at the end of A7 is a beta that Windows users install, register for themselves and use. The macOS OCR runtime and the macOS Word route stay in [Stage 23](../Implementation/23_macOS_Feature_Parity.md).
  - Stage 23 blocks a **macOS support claim**, not this Windows beta. Its current document already records the owner-approved deferral; no additional Mac work or test machine is required for this rollout.
  - No document, installer, store listing or UI text may claim macOS OCR or macOS Word support, or offer a macOS download, before Stage 23's gates pass. A Windows-only beta is stated as such at the point of download and at signup.
  - Consequence for A7: the pilot and the beta both run on Windows, and platform checks cover Windows. macOS enters at Stage 23 with its own installer verification.
  - Accepted cost: Stage 21's P5 builds the runtime manifest and both installers without the macOS entry, and Stage 23 reopens those same files. Reviewing whether that manifest stays extensible is deferred to the Stage 21 review, which happens after that stage is finished.
- Narrowing the recorded dependency is not a scheduling instruction. With a single implementer, running A1 alongside Stage 21 splits attention and risks a mixed worktree; sequencing remains an owner decision made per stage. The register states what is technically blocked, not what is convenient.
- [Stage 14 — Production Deployment and Operations](14_Production_Deployment_and_Operations.md) moved into this track on 2026-09-04. It carries product distribution, signing and notarization, the update channel, monitoring, incident response and support ownership alongside the account and email work. Those are not billing tasks and must be scheduled explicitly rather than absorbed into Track A.
- **Current scale, updated 2026-09-06:** pre-distribution owner testing. Following the specifically approved test-account closure, there are zero Auth users and zero open accounts. One closed account and its grant/cancellation ledger remain under retention; this was not a schema reset or history purge. The owner can register anew with the same email. Do not repeat the earlier baseline reset. The 2.0.0 client baseline and subsequent patches must remain compatible with the deployed services.
- Existing behaviour and production configuration must be verified, not inferred from this roadmap.
- Creating or approving the roadmap does not authorize production migration, purchases, credential changes or public activation.

## Tracks and stage register

| Stage | Outcome | Depends on | Status |
| --- | --- | --- | --- |
| A0 | Baseline, risk inventory and implementation contracts | None | Writer inventory, exact hosted cutover inventory, reproducible baseline and local Auth contracts verified; current hosted rollout checks remain |
| A0H | Isolated beta skill-provisioning repair, if confirmed | A0 finding | Superseded by existing capability provisioning |
| A1 | Baseline schema, ledger and reconciliation | A0 accounting contract | Local accounting/atomic-installation tests pass; owner-executed hosted replacement verified against exact receipts, release hashes and beta defaults; hosted runtime integration pending |
| A2 | Verified signup, grant eligibility and skill provisioning | A1 | Local Auth/PostgREST checks pass; one hosted verified owner signup and 2M grant observed before approved closure; repeat signup/native acceptance pending |
| A3 | Secure sign-in, completion page and transactional email | A0 Auth feasibility | Email received; Chromium correction deployed; inline desktop email form tested locally; fresh hosted/native completion pending |
| A4 | Account page, balance and protected admin operations | A1–A3; Stage 21 setup/installation UI settled | Desktop states/stale balances and usage history tested locally; account/admin/MFA use real Auth/PostgREST; hosted/native acceptance pending |
| A5 | Confirmed closure and approved retention, manual purge | A1, A2, A4 | Closure, legal holds, audit-safe retention, expired web-state cleanup and isolated backup/restore tested locally; operator runbook added; hosted run and backup arrangement pending |
| A6 | Optional spend controls, alerts and deployment pipeline | A1–A5 | Beta controls, direct alerts, managed-read outages, exact-release smoke, publisher safeguards and opt-in Render deployment/rollback workflow tested locally; SMTP saved; CI activation/configuration, installed-host/hosted checks and real delivery pending |
| A7 | Compatibility release, pilot and free-signup activation | A0–A6 accepted; Stage 21 release train reconciled | Initial signup/grants enabled; 2.0.0 major baseline followed by 2.0.1 inline-registration patch. Packaging evidence is separate from hosted/native pilot acceptance |
| B0 | Approved payment/commercial contracts | Track A; owner decisions | Deferred by owner; not a free-beta gate |
| B1 | Checkout, payment inbox and exactly-once credit posting | B0, A1, A4, A6 | Deferred to paid release |
| B2 | Subscription lifecycle and payment reconciliation | B1 | Deferred to paid release |
| B3 | Paid pilot and activation | B0–B2 accepted | Deferred; separate real-payment approval required |

- [Track A — Free Signup and Credit Management](02_Free_Signup_and_Credits.md): detailed implementation stages.
- [Track B — Payments](03_Payments.md): separate gated payment work; it does not block free-signup development.
- [Fresh Database Deployment](07_Fresh_Database_Deployment.md): reproducible offline handoff and tested old-beta replacement. Hosted receipts, preserved releases, service deployments and approved first signup activation are verified; authenticated/native acceptance remains pending.
- [Operations at Scale](../Future_Plans/Accounts_Operations_At_Scale.md): dashboard, digest, notification outbox, heartbeat monitoring, aggregation and retention automation, deferred on 2026-09-04 because the beta is distributed to individually chosen users. Implement when the beta widens, payments begin, or direct inspection stops being possible.
- [Stage 14 — Production Deployment and Operations](14_Production_Deployment_and_Operations.md): distribution, monitoring and support-ownership work inherited from the implementation stages. Its items were assigned to owning stages on 2026-09-04; see the assignment table in that document. A0 verifies the already-deployed gateway and the skill-service origin default rather than rebuilding them, and macOS signing/notarization stays with Stage 23.
- A3 can progress independently of A1/A2 once its A0 contract is validated. Production activation still requires the complete Track A gate.
- Only A4 and A7 carry a Stage 21 prerequisite; no other stage in this track does.
- The dependency column gives entry prerequisites. A3 final integration acceptance additionally requires A2 accounts; it cannot be signed off independently of A2. Detailed stage prerequisites govern; update this register in the same change whenever they change.
- A0H's provisioning repair already exists. Fresh-baseline tests preserve disabled rows and separate skill access from embedding credit; deployment evidence remains part of A7.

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
- Beta operating reality: each account receives the free grant; exhausted users request more and an administrator replenishes it manually. No daily/weekly allowance or spend cap is imposed. Manual provider pause, anomaly alerts and the grant kill switch remain available; automatic spend caps are optional and disabled.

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
| Owner's first verified signup and administrator bootstrap | Before authenticated pilot checks; services and initial signup flags are deployed, but no owner account or role is inferred from the supplied email |
| Reservation floor confirmation | A1 acceptance; retain measured/estimated/unknown distinctions. Reservation policy, disabled beta caps and missing-usage charging are settled in the policy document. The remaining check is mechanical: one real provider response confirming whether a fixed per-request floor is needed |
| Hosted Auth/OAuth configuration and real Windows round trip | A3/A4 acceptance; local PKCE/Basic OAuth/MFA pass. OAuth Server is saved with dynamic registration off; the owner reports creating the confidential client. Its saved configuration, server credential placement and hosted round trip remain unverified. Automated privileged Auth administration is deferred; the explicit operator cleanup step remains |
| Backup expiry and retention disclosure | A5 acceptance; retention periods themselves are settled (one year free, seven years paid, with legal hold) |
| SMTP sender, direct alert delivery and incident recipient | A6 acceptance and A7 pilot; daily/weekly caps are disabled by owner decision, not an outstanding budget choice |
| Pricing, payment-provider fit, financial retention and refund/lifecycle rules | B0 acceptance; no real charges beforehand |

## Deployment record and next acceptance step

Latest, 2026-09-06: the account host is Live at `8e558d0`, with its Chromium
form-origin fix independently checked over HTTPS. No further service deployment
is required for the 2.0.1 client-only email form. Install the new client and repeat
owner registration with a fresh email link; assign admin only to the newly
verified identity. Earlier bootstrap details below are historical configuration
evidence, not steps to repeat.

The Accounts source and private setup helper are published at `45080f5`.
[Accounts CI](https://github.com/MarkmanGilad/EditorLM/actions/runs/33981217048)
passes both the real PostgreSQL/Auth suites and the Windows encrypted-setup job;
the preceding managed-service source also passed its CI. These checks do not
prove hosted readiness.
The owner completed private credential entry and approved deployment of only the
new Free account service. The `editorlm-accounts` Blueprint uses `main` and
`render-accounts.yaml`; the owner's screenshots show both creation steps complete
and `editorlm-account-service` **Live**, Python 3, Free, at `ddd1c6e`.
An independent GET to `https://editorlm-account-service.onrender.com/healthz`
returned HTTP 200 with the expected account-service identity. The deployed startup
path checks restricted database authority before serving requests, so this proves
startup passed, not that OAuth sign-in or account operations work end to end.
With the owner's approval, added the `app` CNAME pointing to
`editorlm-account-service.onrender.com`, DNS only, Auto TTL. Cloudflare shows the
saved record and the four existing records unchanged. Both public DNS resolvers
checked return the expected CNAME. HTTPS `/healthz` returns HTTP 200 with the
expected identity and normal certificate validation. The local resolver now also
returns the expected CNAME, and an ordinary HTTPS request passes without an
address override. No local DNS settings or certificate checks were changed.
The owner's screenshot confirms
Site URL `https://app.editorlm.com` and the exact HTTPS `/auth/complete` general
redirect saved. The owner then confirmed removing the obsolete general VS Code
callback. Hosted sign-in remains unverified; do not treat URL setup as activation.
The new account Blueprint now shows Auto Sync **No** and **Sync paused**, and
the account service shows Auto-Deploy **Off**, confirmed by owner screenshots.
The owner refreshed the domain row and reports **Verified**, resolving its
previous waiting status. Ordinary HTTPS health passed independently; this is
not an OAuth or signup acceptance result. No Blueprint sync or plan change was
needed for domain verification.

The owner reports completing OAuth client creation. The approved database-password
and server-key bundle is generated and DPAPI-verified in private LocalAppData
storage. The owner ran the complete restricted-login script and returned
`restricted_login_created,editorlm_account_web_login`. Do not rerun it or reset
the password. The owner supplied the actual Session pooler hostname to the helper
and pasted its restricted TLS connection value privately. The new host passed its
database-authority startup gate; the owner's chosen OAuth secret still requires
a real sign-in check. The owner's initial Edge Secrets screenshot showed only the
existing OpenAI custom secret; input-fingerprint and direct-alert settings were absent.
With approval, a separate first input-fingerprint key was prepared and its saved
Windows-encrypted bundle verified. The owner subsequently confirmed saving both
HMAC settings in Supabase. Values were not inspected; correct runtime use remains
unverified. Existing OpenAI and account-session keys were not read, reused or
changed. The owner also confirmed creating the separate restricted Resend alert
key, saving it in Edge Secrets, and saving the approved sender/recipient/reply-to
settings. Hosted values were not read; real alert delivery remains unverified.
The owner then approved deployment-tool installation and the coordinated Edge/
managed-service update. Required secret names are independently present; values
were not read. Edge version 13 is active with JWT verification preserved and all
six deployed runtime files matching the reviewed source. Render deployment
`dep-dae7asou01pc73dct2h0` is Live at `558c1a4`; public health reports the expected
skill catalog revision `25` and dataset `1.0.0`. Both services reject unauthenticated
requests with HTTP 401. The account host remains healthy at its prior deployment.
Real authenticated flow and delivery tests are the next gate, not completed evidence.
Do not reveal, regenerate or rotate credentials to diagnose it.
Exact token display is settled for the free beta; a priced-credit ratio is not a
current blocker. After the owner approved first signup activation, the tested
operator-only script enabled signup/grants and recorded its service-lifetime
receipt. Checkout and optional caps remain off. The owner designated
`gilad@markman.co.il` as administrator; explicit assignment awaits a verified new
account. This is owner-pilot preparation, not completed public-release acceptance.
Do not rerun the database reset or historical allowance migrations. The existing
managed service now serves the reviewed contract after the approved one-time
bootstrap; the opt-in automated rollback controller remains disabled and unaccepted.
The owner-approved service Auto-Deploy change is saved as **Off** and confirmed
by the owner's post-reload screenshot. Blueprint Auto Sync was separately approved,
saved as **No** and verified after reload with **Sync paused**. Both automatic
triggers are disabled, and the checked-in `render.yaml` now also keeps its direct
automatic trigger off. Its historical plan still needs reconciliation before
any later approved Blueprint sync or deployment-controller activation.

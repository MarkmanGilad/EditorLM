# Stage 14 — Production Deployment and Operations

> **Moved on 2026-09-04** from `Docs/Implementation/` into the Accounts and Billing track, keeping stage number 14. It covers both account/email operations and product distribution, signing, monitoring, and support ownership; the distribution half must not be lost inside the billing work. Execution order is set by the [Accounts and Billing roadmap](01_Overview.md).

**Status, updated 2026-09-05:** **Partially implemented.** The fresh hosted database and account/managed/Edge service deployments are verified. The owner approved first beta signup and 2M-grant activation; checkout and daily/weekly caps remain off. Managed-read outage handling, direct alerts, exact-release smoke and opt-in deployment/rollback automation pass local tests; the controller remains disabled and hosted/native acceptance is pending. The remaining work is tracked in the [Accounts and Billing roadmap](01_Overview.md) and [Release Readiness](../Operations/Release_Readiness.md).

## Goal

Deploy the approved EditorLM services and distribute supported EditorLM releases so real users can install, sign in, receive updates, and use the embedding gateway reliably.

## Scope

1. Deploy the Stage 7 EditorLM account and embedding gateway to the selected cloud host.
2. Configure production secrets, passwordless email authentication, the 2M verified-signup grant, request-rate protections, error handling, and data-retention controls. The free beta has manual replenishment and no daily/weekly spend cap. Resend custom SMTP is saved; real delivery remains to be tested.
3. Host an EditorLM authentication-completion page on the production domain. Before the initiating desktop has exchanged its PKCE proof, show **Open EditorLM** and explain that sign-in finishes there. Only report success after the provider exchange and verified-user check. Never leave the user on a blank page or treat receipt of an opaque Auth code as completed sign-in. Local implementation and pending production configuration are recorded in [Execution Evidence](04_Execution_Evidence.md#authentication-deployment-contract-and-remaining-gates).
4. Publish a signed, versioned EditorLM release through the chosen delivery channel. The first supported delivery may remain a Windows installer that installs VS Code and the EditorLM VSIX; a standalone Code - OSS application is a later delivery option, not a prerequisite.
5. Establish production configuration for the gateway URL, supported extension versions, release notes, upgrade paths, monitoring, incident response, and rollback. Keep the first beta free with server-configured allowances.
6. Distribute installer links to the owner's chosen beta users, with self-signup, explicit privacy disclosure, support channels, and operational review before broader availability. Distribution is controlled; an invitation code is not required by the current signup policy.

## Explicit boundaries

- Source documents, processed text, summaries, local vectors, and the SQLite index remain on the user's device.
- Production logs must not retain source content, source paths, project names, prompts, summaries, vectors, or Codex conversations.
- The production service stores only the minimum account, allowance, security, and aggregate-usage data needed to operate the gateway.
- Deployment does not create a new Codex chat, take control of the user's ChatGPT account, or proxy Codex requests.
- A deployment must not silently migrate, delete, or upload user projects.

## Prerequisites

- Stage 7 gateway contract, local development environment, authentication flow, rate limits, and privacy behavior are implemented and tested.
- Stage 8 local embedding/index flow uses the gateway successfully in a controlled test environment.
- Stage 9 writing and delivery workflows are implemented and behaviorally evaluated.
- Stage 10 OCR is implemented and its selected release evaluations pass.
- Stage 11 directed document retrieval is either implemented or explicitly excluded from the target release in [Future Plans](../Future_Plans/11_Directed_Document_Retrieval_for_Evidence_Gaps.md).
- Stage 12 evaluation, privacy, packaging, and recovery criteria are approved.
- Stage 13 server-skills service is deployed; its remaining installed-behaviour evaluation passes the applicable [Release Readiness](../Operations/Release_Readiness.md) gates.
- The selected cloud host, domain, email provider, deployment pipeline, and support owner are explicitly approved.
- A production SMTP provider, sender domain, authentication records, and email-delivery monitoring are configured and tested.

## Acceptance criteria

- A fresh supported Windows installation can install EditorLM, required extension dependencies, and its managed local runtime without a user-managed API key.
- A chosen beta tester can accept both installation acknowledgements, verify their email, receive exactly one eligible signup grant, and use embedding through the gateway under that standing consent.
- Production secrets are server-side only and are never included in the VSIX, installer, local project, logs, or client telemetry.
- The service has health checks, rate-limit alerts, error monitoring, documented rollback, and a tested procedure for revoking an account or rotating a provider key.
- A failed deployment can be rolled back without loss of local project files or the local retrieval index.
- Beta users receive clear release notes, privacy information, and a way to report a problem.

## Assignment to roadmap stages — 2026-09-04

This stage was moved into the track with its items unassigned. Every item now has an owning stage. Nothing here is new scope; it is the existing scope placed where it will be executed and accepted.

| Stage 14 item | Owning stage | Note |
| --- | --- | --- |
| Deployed account/embedding gateway and its production configuration | A0 for inventory; A6/A7 for rollout | Historical gateway deployment is not proof of the new Accounts runtime. The fresh database is verified; account, Edge and managed-service deployment must be coordinated. |
| Production SMTP provider, sender domain, SPF/DKIM/DMARC and delivery monitoring | A3 | A3 already owns transactional email; this is the same work. Production sender configuration is prepared in A3 and applied under separate approval. |
| Authentication-completion page on the production domain with a visible **Open EditorLM** action | A3 | Identical to A3 item 1. No separate deliverable. |
| Supported extension versions, upgrade path and release notes | A3 for the supported-version policy; A7 for the published notes | The first distributed Accounts release establishes the minimum version. No installed-customer legacy callback must be supported. |
| Production data-retention controls | A5 | A5 owns the approved retention schedules and purge procedures. |
| Health checks, uptime and rate-limit alerting, error monitoring, incident response and support ownership | A6 | Direct incident alerts and operator controls are current beta work. Outbox, digest, heartbeat and operational dashboard automation are deferred in Operations at Scale; do not describe them as implemented or required for this closed beta. Real alert delivery and operator coverage still need evidence. |
| Deployment pipeline: build, exact-release post-deployment smoke and automatic semantic rollback | A6 | The opt-in Render controller is implemented and tested locally, but disabled. Its twelve reads cover both hosts, capability-tailored guidance, skills and the full schedule response. Compatible initial deployment, protected configuration and hosted recovery acceptance remain. |
| Human-gated migration approval, invitation/entitlement decisions and secret placement | A1 for migration approval and additive-migration rollback; A4 for invitation and entitlement decisions | Already stated as release rules in the roadmap; recorded here so the pipeline design does not automate them. |
| Signed, versioned release through the delivery channel; Windows installer that installs VS Code and the VSIX with the service origin preconfigured | A7 | Increment from the existing 1.4.3 capability test candidate for the new coordinated Accounts build. Signing and distribution status must be stated accurately. |
| Documented rollback that loses no local project files or local index | A7 | Exercised during A7, per its existing exit gate. |
| Owner-selected beta distribution with privacy disclosure, support channel and operational review | A7 | This is the A7 pilot, using verified self-signup. |
| User-facing message for a managed-service outage | A6 | Drafted below on 2026-09-04. With no local fallback, service availability is product availability, so the message is a release prerequisite rather than follow-up work. |
| macOS signing, notarization and platform parity | Out of this track — [Stage 23](../Implementation/23_macOS_Feature_Parity.md) | Stage 23 is release-blocking and sequenced independently. Owner decision of 2026-09-04: Stages 21 and 22 complete Windows-only, this track ships a Windows-only public beta, and macOS waits for Stage 23. Stage 23 gates general availability, not the beta. |

### Managed-service outage message — client implementation 2026-09-05

Requirements. For **skill-only and schedule-only failures**, name what stopped working, state that local work is intact and that the failed operation used no credit, then give one next action. Do not reuse the no-charge wording for an uncertain embedding/provider/settlement outcome. It must not expose a hostname, platform, provider name or HTTP status, blame the user's network or configuration, or resemble an empty balance, suspended account or unverified signup.

Hebrew, primary:

> טעינת ההנחיות המנוהלות אינה זמינה כרגע.
> הפרויקט, הקבצים והאינדקס המקומי לא השתנו. הבקשה הזו לא ניצלה טוקנים ולא חויבה.
> נסו שוב בעוד מספר דקות.

English, primary:

> Managed guidance is temporarily unavailable.
> Your project, documents and local index are unchanged. This request used no tokens and incurred no charge.
> Try again in a few minutes.

Schedule failures substitute only the first sentence with “Impairment-schedule
lookup is temporarily unavailable.” / “החיפוש בלוח הליקויים אינו זמין כרגע.”
Do not claim both endpoints are down from one failed request. The no-charge
statement applies to this non-billable read, not prior work or an embedding batch.

The four managed read clients classify fetch/deadline/response-stream failures
and HTTP 408/5xx with a typed outage error. The authenticated bridge selects the
setup interface locale; MCP preserves this curated message. Token refresh,
authorization, rate limits, invalid responses and embedding retain their own
errors. No automatic retry, partial-body use or local managed-skill fallback is
introduced. Optional-skill and law-extraction preauthorization now translate only
typed transport failures into the matching managed-read outage. Denials, revoked
releases, changed accounts and invalid signed state remain separate errors.

The five non-billable read methods share a 150-second operation deadline across
preparation, authorization and HTTP body consumption. The bridge waits 155 seconds
to allow the localized result to arrive. Async-local signals cancel expired HTTP
work without cancelling another call or the shared account-refresh owner; a late
refresh cannot issue another request after its caller expires. Embedding, install,
OCR and account mutations do not use this read-only deadline or no-charge message.
Once a bridge connection succeeds, a lost or rejected reply never retries the
operation in another window. A descriptor that cannot connect may still fall back
to another matching window. Real installed-host outage acceptance is pending.

The operator smoke checker now exercises twelve authenticated/public read requests
against exact local release bodies and the complete deterministic schedule response.
Both agent hosts and core-only/medical-enabled guidance contexts are covered. Its
local fault tests pass; see [Managed Service Deployment](../Operations/Managed_Service_Deployment.md).
The disabled-by-default deployment pipeline now runs the checker before and after
deployment, observes the exact deployment handle and rolls back only its own
confirmed failed candidate to the verified previous build. Hosted authenticated
execution, compatible initial deployment and recovery acceptance remain pending.

Short form, for a status bar or inline notice where the full text does not fit:

> **he:** שירותי EditorLM אינם זמינים כרגע. העבודה המקומית נשמרת; לא בוצע חיוב.
> **en:** EditorLM services are temporarily unavailable. Local work is safe; nothing was charged.

Render with the locale and direction already used for setup surfaces (`lang` and `dir` selected by locale, RTL for Hebrew). Neighbouring states keep their own wording and must not reuse this text: exhausted credit offers the request-credit action, a suspended account explains its status and support path, and a pending signup says verification is incomplete.

For uncertain embedding settlement, use a distinct message: “This request is still
being checked. Your local work is safe. Check the account status again shortly.”
Never promise no charge, release the hold or create a fresh provider request solely
because the completion response was lost.

### Resolved: skill-service client decoupling

The section below asks for two changes before the first production deployment: a stable custom domain in front of the service, and that origin shipped as the setting's default. **Both are already in place.** `editorlm.skillServiceUrl` in `package.json` defaults to `https://skills.editorlm.com`, not an empty string and not a platform-generated hostname. A0 confirms this against the deployed service and marks the requirement satisfied; no separate repair stage is needed. The surrounding pipeline guidance still applies.

## Current skill-service deployment and client coupling

Stage 13 added a separately deployed container service. Its deployment differs from the
Edge Function path in one way that governs everything else: **the client half cannot be
deployed.** The production client pins `https://skills.editorlm.com`; a server
deployment and a client release are two different events. Runtime code and wire
contracts must still be coordinated when either side changes.

### Stable origin — implemented

The service uses a stable custom domain and the client ships that origin. No
tester must supply a Render hostname or managed-service API key.

`package.json` retains the stable setting default. Production transport does not
accept arbitrary origins; isolated tests use their own explicit boundaries. Host
changes behind the domain still require TLS, protocol and authenticated checks.

### What can be automated

The current implementation is a reviewed main-branch push/manual workflow, not a
release-tag trigger. The enable flag is off until the protected environment and
single deployment controller are approved:

- Run the service's unit and compile checks as a gate.
- Ask the existing Render service to build the exact reviewed commit, after tests
  and a full authenticated baseline check. Do not enable competing Blueprint and
  workflow triggers or resync the stale Free-plan declaration.
- Observe the returned deployment handle. A timeout or uncertain write requires
  inspection, not a replacement deployment or speculative rollback.
- Verify complete release bodies for both hosts and core/medical contexts, plus
  deterministic schedule lookup. Roll back only a confirmed owned failed
  candidate to the previously verified retained build, then verify recovery.
- Build VSIX/installers separately under A7 with the fixed service origins and a
  new client version. A successful server job is not an installer acceptance result.

### What should stay gated by a person

- **Database changes.** The one-time fresh replacement is complete and must not
  be repeated. After distribution, retain reviewed migration/restore discipline;
  a container rollback cannot undo ledger or schema changes.
- **Invitations and entitlements.** Business decisions, not deployment steps.
- **Secrets.** Set once in the platform secret store, never per deployment. The skill
  service takes the publishable Supabase key; a service-role key there would remove the
  per-user authorization boundary entirely. This is exactly the class of mistake an
  automated pipeline repeats silently, so the value belongs in a reviewed secret store
  rather than in pipeline configuration.

### Operational consequence to accept

With no local fallback, service availability is product availability. Health checks,
uptime alerting, and a defined user-facing message for the outage case are release
prerequisites rather than follow-up work. The localized outage message is implemented
above; installed-host behaviour, hosted monitoring and support ownership still require
acceptance evidence. Do not infer uptime or zero downtime from local controller tests.

# Stage 14 — Production Deployment and Operations

> **Moved on 2026-09-04** from `Docs/Implementation/` into the Accounts and Billing track, keeping stage number 14. It covers both account/email operations and product distribution, signing, monitoring, and support ownership; the distribution half must not be lost inside the billing work. Execution order is set by the [Accounts and Billing roadmap](01_Overview.md).

**Status:** **Partially implemented.** The beta gateway is deployed and verified; full production distribution and operations are not implemented. The remaining work is tracked in the [Accounts and Billing roadmap](01_Overview.md) and [Release Readiness](../Operations/Release_Readiness.md).

## Goal

Deploy the approved EditorLM services and distribute supported EditorLM releases so real users can install, sign in, receive updates, and use the embedding gateway reliably.

## Scope

1. Deploy the Stage 7 EditorLM account and embedding gateway to the selected cloud host.
2. Configure production secrets, passwordless email authentication, invite-only allowances, rate limits, error handling, and data-retention controls. Use a production custom SMTP provider rather than Supabase's restricted built-in email service, so passwordless sign-in delivery is reliable and production email limits are appropriate.
3. Host an EditorLM authentication-completion page on the production domain. After an email link is confirmed, it must plainly say that sign-in succeeded, explain that the user may return to EditorLM, and provide a visible **Open EditorLM** action that hands off to the VS Code callback. Never leave the user on a blank browser page.
4. Publish a signed, versioned EditorLM release through the chosen delivery channel. The first supported delivery may remain a Windows installer that installs VS Code and the EditorLM VSIX; a standalone Code - OSS application is a later delivery option, not a prerequisite.
5. Establish production configuration for the gateway URL, supported extension versions, release notes, upgrade paths, monitoring, incident response, and rollback. Keep the first beta free with server-configured allowances.
6. Run an invite-only beta with explicit privacy disclosure, support channels, and operational review before broader availability.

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
- An invited user can accept both installation acknowledgements, sign in to EditorLM, and submit only consent-gated embedding requests through the gateway.
- Production secrets are server-side only and are never included in the VSIX, installer, local project, logs, or client telemetry.
- The service has health checks, rate-limit alerts, error monitoring, documented rollback, and a tested procedure for revoking an account or rotating a provider key.
- A failed deployment can be rolled back without loss of local project files or the local retrieval index.
- Beta users receive clear release notes, privacy information, and a way to report a problem.

## Assignment to roadmap stages — 2026-09-04

This stage was moved into the track with its items unassigned. Every item now has an owning stage. Nothing here is new scope; it is the existing scope placed where it will be executed and accepted.

| Stage 14 item | Owning stage | Note |
| --- | --- | --- |
| Deployed account/embedding gateway and its production configuration | A0 | Already deployed for the beta. A0 records the deployed revision, migrations and settings as evidence rather than re-deploying. |
| Production SMTP provider, sender domain, SPF/DKIM/DMARC and delivery monitoring | A3 | A3 already owns transactional email; this is the same work. Production sender configuration is prepared in A3 and applied under separate approval. |
| Authentication-completion page on the production domain with a visible **Open EditorLM** action | A3 | Identical to A3 item 1. No separate deliverable. |
| Supported extension versions, upgrade path and release notes | A3 for the supported-version policy and compatibility window; A7 for the published notes | A3 must record the minimum supported version anyway to retire the legacy callback. |
| Production data-retention controls | A5 | A5 owns the approved retention schedules and purge procedures. |
| Health checks, uptime and rate-limit alerting, error monitoring, incident response and support ownership | A6 | A6 already builds the alerting, outbox, heartbeat and incident-owner routing. |
| Deployment pipeline: image build and publish, rolling or blue-green deploy, post-deployment smoke test against both endpoints with digest verification, automatic rollback | A6 | Deploy observability and safe deployment before public signup. The smoke test must exercise skill retrieval **and** impairment-schedule lookup; one endpoint passing is not a healthy deployment. |
| Human-gated migration approval, invitation/entitlement decisions and secret placement | A1 for migration approval and additive-migration rollback; A4 for invitation and entitlement decisions | Already stated as release rules in the roadmap; recorded here so the pipeline design does not automate them. |
| Signed, versioned release through the delivery channel; Windows installer that installs VS Code and the VSIX with the service origin preconfigured | A7 | A7 already owns packaging. Reconcile the version stream with Stage 21's 1.4.0 target before building. |
| Documented rollback that loses no local project files or local index | A7 | Exercised during A7, per its existing exit gate. |
| Invite-only beta with privacy disclosure, support channel and operational review | A7 | This is the A7 pilot. |
| User-facing message for a managed-service outage | A6 | Drafted below on 2026-09-04. With no local fallback, service availability is product availability, so the message is a release prerequisite rather than follow-up work. |
| macOS signing, notarization and platform parity | Out of this track — [Stage 23](../Implementation/23_macOS_Feature_Parity.md) | Stage 23 is release-blocking and sequenced independently. Owner decision of 2026-09-04: Stages 21 and 22 complete Windows-only, this track ships a Windows-only public beta, and macOS waits for Stage 23. Stage 23 gates general availability, not the beta. |

### Managed-service outage message — drafted 2026-09-04

Requirements. The message must name what stopped working in product terms, state plainly that local work is intact, state that nothing was charged, and give one next action. It must not expose a hostname, platform, provider name or HTTP status; must not blame the user's network or configuration; and must never be phrased so that it can be mistaken for an empty balance, a suspended account or an unverified signup. Those are separate states with separate messages, and reporting a temporary failure as a zero balance is explicitly prohibited.

Hebrew, primary:

> שירותי EditorLM אינם זמינים כרגע, ולכן פעולות מנוהלות — אחזור מיומנויות וחיפוש בלוח הליקויים — לא יפעלו כעת. הפרויקט, הקבצים והאינדקס המקומי לא נפגעו, ואפשר להמשיך לעבוד עליהם. לא נוצלה יתרה ולא בוצע חיוב. נסו שוב בעוד מספר דקות; אם התקלה נמשכת, אפשר לפנות לתמיכה.

English, primary:

> EditorLM services are temporarily unavailable, so managed operations — skill retrieval and impairment-schedule lookup — cannot run right now. Your project, documents and local index are unaffected, and you can keep working on them. No credit was used and nothing was charged. Try again in a few minutes; if it continues, contact support.

Short form, for a status bar or inline notice where the full text does not fit:

> **he:** שירותי EditorLM אינם זמינים כרגע. העבודה המקומית נשמרת; לא בוצע חיוב.
> **en:** EditorLM services are temporarily unavailable. Local work is safe; nothing was charged.

Render with the locale and direction already used for setup surfaces (`lang` and `dir` selected by locale, RTL for Hebrew). Neighbouring states keep their own wording and must not reuse this text: exhausted credit offers the request-credit action, a suspended account explains its status and support path, and a pending signup says verification is incomplete.

### Resolved: skill-service client decoupling

The section below asks for two changes before the first production deployment: a stable custom domain in front of the service, and that origin shipped as the setting's default. **Both are already in place.** `editorlm.skillServiceUrl` in `package.json` defaults to `https://skills.editorlm.com`, not an empty string and not a platform-generated hostname. A0 confirms this against the deployed service and marks the requirement satisfied; no separate repair stage is needed. The surrounding pipeline guidance still applies.

## Skill-service deployment pipeline and client coupling (2026-09-03)

Stage 13 added a separately deployed container service. Its deployment differs from the
Edge Function path in one way that governs everything else: **the client half cannot be
deployed.** `editorlm.skillServiceUrl` lives in each user's VS Code settings, so a server
deployment and a client release are two different events.

### Decouple the client before the first production deployment

Two changes make the rest of this section possible. Without them every server deployment
implies touching installed clients.

1. **Put a stable custom domain in front of the service.** Never distribute a
   platform-generated hostname. With a stable origin the host, region, or platform can
   change without any installed client noticing.
2. **Ship that origin as the setting's default value.** The default is currently an empty
   string, so every installation needs manual configuration and an unconfigured client
   reports the same failure as an unreachable service. The setting should remain only as
   an override for local development and testing.

### What can be automated

Everything on the server side, as one pipeline triggered by a release tag:

- Run the service's unit and compile checks as a gate.
- Build and publish the container image.
- Deploy with a rolling or blue-green strategy. Because there is no local full-skill
  fallback, a deployment with downtime is a full outage of every managed workflow for
  every user simultaneously.
- Run a post-deployment smoke test against a real test account, and roll back
  automatically on failure. The smoke test must call **both** endpoints — skill retrieval
  and impairment-schedule lookup — and verify a well-formed response and a matching
  digest. One endpoint passing does not prove the deployment is healthy.
- Build the VSIX and installers with the origin already configured.

### What should stay gated by a person

- **Database migrations.** Automating the run is fine; automating the decision is not.
  Container rollback is symmetric, migration rollback is not, so migrations must be
  additive and a deployment must be able to roll back without a schema change. Keep an
  approval step.
- **Invitations and entitlements.** Business decisions, not deployment steps.
- **Secrets.** Set once in the platform secret store, never per deployment. The skill
  service takes the publishable Supabase key; a service-role key there would remove the
  per-user authorization boundary entirely. This is exactly the class of mistake an
  automated pipeline repeats silently, so the value belongs in a reviewed secret store
  rather than in pipeline configuration.

### Operational consequence to accept

With no local fallback, service availability is product availability. Health checks,
uptime alerting, and a defined user-facing message for the outage case are release
prerequisites rather than follow-up work. The message itself is still unspecified — see
Stage 13.

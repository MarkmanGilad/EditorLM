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

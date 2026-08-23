# Stage 14 — Production Deployment and Operations

**Status:** Planned. This stage follows the implementation and validation of the local application, the account gateway, and semantic retrieval. It does not change the local-first data model.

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
- Stage 10 OCR is implemented and evaluated, or explicitly deferred.
- Stage 11 directed document retrieval for evidence gaps is implemented and evaluated, or explicitly deferred.
- Stage 12 evaluation, privacy, packaging, and recovery criteria are approved.
- Stage 13 protected workflow policy service is either approved for production use or explicitly deferred.
- The selected cloud host, domain, email provider, deployment pipeline, and support owner are explicitly approved.
- A production SMTP provider, sender domain, authentication records, and email-delivery monitoring are configured and tested.

## Acceptance criteria

- A fresh supported Windows installation can install EditorLM, required extension dependencies, and its managed local runtime without a user-managed API key.
- An invited user can accept both installation acknowledgements, sign in to EditorLM, and submit only consent-gated embedding requests through the gateway.
- Production secrets are server-side only and are never included in the VSIX, installer, local project, logs, or client telemetry.
- The service has health checks, rate-limit alerts, error monitoring, documented rollback, and a tested procedure for revoking an account or rotating a provider key.
- A failed deployment can be rolled back without loss of local project files or the local retrieval index.
- Beta users receive clear release notes, privacy information, and a way to report a problem.

## Deferred decisions

- Cloud host and deployment architecture.
- Domain, email provider, and authentication implementation.
- SMTP provider, sender identity, email templates, email-delivery monitoring, and final rate-limit policy.
- Code-signing certificate and extension distribution channel.
- Production observability vendor, retention schedule, support process, and service-level targets.
- Whether and when to ship the standalone Code - OSS EditorLM desktop application.
- Pricing, Stripe product/price configuration, taxes, supported countries, and the approval point for enabling payment collection after the free beta.

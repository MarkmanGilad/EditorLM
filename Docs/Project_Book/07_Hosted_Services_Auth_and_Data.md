# 7. Hosted Services, Authentication, and Data

## Contents

- [Service map](#service-map)
- [Identity model](#identity-model)
- [Account website and registration service](#account-website-and-registration-service)
- [Supabase Auth and PostgreSQL](#supabase-auth-and-postgresql)
- [Embedding gateway](#embedding-gateway)
- [Managed skill, capability, and schedule service](#managed-skill-capability-and-schedule-service)
- [Data retention and privacy](#data-retention-and-privacy)
- [Deployment model](#deployment-model)
- [Service-file map](#service-file-map)
- [Database-file map](#database-file-map)
- [Maintenance guidance](#maintenance-guidance)

## Service map

EditorLM uses four hosted components, not a single general backend:

| Component | Current host | Purpose | Explicitly not stored |
| --- | --- | --- | --- |
| Account website/service | Render, `app.editorlm.com` | E-mail sign-in completion, secure browser handoff, My Account, usage/credit views, admin/MFA, closure | Project files, source paths/text, vectors, agent credentials |
| Managed service | Render, `skills.editorlm.com` | Managed workflow/skills/tool guide, capability catalog/resolution/assets, impairment schedule | User documents, project state, vectors, patient narrative |
| Auth and database | Supabase Auth + PostgreSQL | User identity, account state, allowance ledger, request accounting, entitlements, admin/retention/operations | Corpus, chunks, summaries, plans, agent chats |
| Embedding gateway | Supabase Edge Function | Validate/count chunks, reserve usage, call OpenAI embeddings, settle usage, return vectors | Persisted source text, filenames, paths, returned vectors |

The current account and managed Render services have auto-deploy disabled. Database changes, capability publication, and production deployments are separately reviewed operations.

## Identity model

### Agent identity

Codex/ChatGPT and Claude authentication belong to their respective extensions. EditorLM never sees those credentials. Users pay those providers directly.

### EditorLM identity

EditorLM uses Supabase Auth with passwordless e-mail and PKCE. The desktop starts a flow with a one-time state/challenge and exact `vscode://editorlm.editorlm/auth-callback` routing. The account host sends the e-mail through configured Supabase SMTP, stores only encrypted short-lived flow records, and returns an authorization code. The desktop redeems it with the verifier and stores refresh/access tokens in VS Code SecretStorage.

Browser My Account/admin handoff is separate from sign-in. It uses a one-time proof, short-lived browser session cookie, visible number confirmation in the originating VS Code window, exact origin/CSRF validation, and never shares the desktop refresh token with the browser.

## Account website and registration service

The account service is a Python 3.12 FastAPI application with server-rendered English/Hebrew pages. It exposes:

- health and static CSS/JavaScript;
- desktop passwordless sign-in start, completion, open-desktop, and redeem;
- browser handoff start/proof/confirmation;
- account overview, embedding usage history, credit history, and credit request;
- admin context, account lookup, grants/cancellations, account state, and MFA pages;
- user account closure and administrator cleanup recording.

It has no public password form. Request bodies are bounded, unsafe origins/methods are rejected, security headers disable framing and broad script/network access, API docs are disabled, redirects are not followed on upstream calls, raw transport/database errors are not logged or returned, and database connections require TLS.

The service uses a restricted PostgreSQL login for encrypted short-lived web records and the user's bearer token plus Supabase publishable key for permission-checked RPCs. It never receives a service-role key.

## Supabase Auth and PostgreSQL

The current database is the consolidated eight-module baseline under `gateway/supabase/baseline/`. It replaced the historical development migration chain for a fresh deployment and is now treated as non-disposable production state.

### Main public/account state

- `editorlm_accounts`: account status and cached allowance/reservation totals linked to Auth UID.
- `credit_ledger`: append-only grants, debits, adjustments, releases, and closure entries.
- `embedding_entitlements` and `embedding_service_config`: model/price/feature and operational switches.
- `editorlm_invites` and blocked-grant domains: signup/grant eligibility.
- `skill_entitlements`, `capability_catalog`, `capability_releases`, and `account_capability_entitlements`: managed-content and immutable release authorization.
- `editorlm_admins`, audit, and operation receipts: administrator authority and idempotent operations.

### Embedding request state

- `embedding_requests`: reservation, dispatch, settlement, recovery, usage basis, fingerprints, and anomaly state.
- `editorlm_rate_limits`: bounded request rate independent of allowance.
- `editorlm_incidents` and mail counter: anomaly records and bounded direct alert delivery.

### Account lifecycle and operations

- credit requests, account closures, and legal holds;
- retention preview, eligible purge, expired operational-record cleanup, and Auth cleanup tracking;
- spend exposure/limits, recovery thresholds, first-admin bootstrap, operational configuration, and provider resume.

Row-level security is enabled and table access is revoked by default. User-facing operations are functions that derive account identity from `auth.uid()`. Worker-only accounting functions require a private worker/service authority. Ledger and cached totals are checked together; direct balance changes are prohibited.

Historical files under `gateway/supabase/migrations/` document incremental development and must not be replayed against the installed baseline.

## Embedding gateway

The Deno Edge Function accepts only `POST` with the fixed request contract: request UUID, fixed model, array of normalized chunk strings, and optional bounded recovery UUID. Paths, source IDs, user-supplied token counts, and arbitrary models are rejected.

The handler:

1. validates the bearer token through Supabase Auth and requires confirmed e-mail;
2. reads the current active EditorLM account through a user RPC;
3. parses input and counts exact tokens with the bundled pinned tokenizer;
4. uses an account-scoped HMAC fingerprint of model/chunks for idempotency/recovery without storing text;
5. reserves exact input tokens and rate limit through worker-only RPCs;
6. marks dispatch before calling `https://api.openai.com/v1/embeddings`;
7. validates model, vector count/order, 3,072 finite dimensions, and provider usage;
8. settles the ledger with measured usage or explicit unknown/anomaly handling;
9. returns vectors and bounded usage to the desktop;
10. releases pre-provider failures or marks uncertain post-dispatch failures, and sends bounded incident notification when required.

The gateway never trusts client token counts and never invents a zero charge when provider usage is missing. A timeout after settlement is resolved by reading the same attempt; it never blindly repeats a possibly billed provider call.

## Managed skill, capability, and schedule service

The managed service is a rootless Dockerized Python/FastAPI application. It exposes unauthenticated `/healthz` and authenticated `/v1/` endpoints:

- `POST /v1/project-workflow/get`;
- `POST /v1/project-tool-guide/get`;
- `POST /v1/skills/get`;
- `POST /v1/impairment-schedule/lookup`;
- capability catalog, authorize, resolve, and declared asset download routes.

Every protected request validates bearer token, client version, UUID, entitlement, response contract, and (for optional content) exact enabled capability version. The service calls permission-checked Supabase RPCs with the user's bearer token and publishable key, never a service-role key.

Structured impairment data remains server-side. Search normalizes terms, scores provision text and ancestor titles, filters by chapter/limit, and returns unique retrievable provision IDs. A `source` or `both` request returns a bounded locator; the desktop independently verifies retained local law HTML hash/version and extracts only that provision.

Capability assets are present in the immutable container image beneath a declared release root. Downloads can access only manifest-declared paths whose size/hash match the signed envelope.

## Data retention and privacy

Project content is not part of the hosted retention model. Hosted records are account, entitlement, security, request accounting, aggregate usage, incident, administrator, and lifecycle data.

Free-account closure has explicit confirmation and balance checks. Legal holds can prevent purge. Manual retention functions preview, purge one eligible closed free account, clean expired operational records, and record pending Auth cleanup. Paid-account seven-year financial retention is a future policy and no payment records exist in the beta.

Logs intentionally omit request/response bodies, query text, patient information, URLs containing codes, tokens, keys, provider bodies, and arbitrary exception messages. Render access logs are disabled for sensitive services.

## Deployment model

`render-accounts.yaml` defines the account service and `render.yaml` the managed service. Both specify Frankfurt and disabled automatic deployment. `render.yaml` contains a historical `free` plan value that must not be used to downgrade the existing managed service.

The managed service has an optional gated GitHub deployment controller. It runs only for the expected repository/main branch when `EDITORLM_MANAGED_DEPLOY_ENABLED` is true and the protected environment/secrets exist. It snapshots the exact commit, verifies tests/container, deploys through Render, performs public/authenticated checks, and restores the previous live build on failed verification.

The 2.2.4 release records a manual exact-commit managed-service deployment and targeted live checks. A service health check or package build is not a substitute for the full installed-client acceptance matrix.

## Service-file map

### `gateway/account-service/`

| File | Responsibility and implementation |
| --- | --- |
| `.python-version` | Selects Python 3.12 for compatible hosted/development runtime managers; exact libraries remain pinned in `requirements.txt`. |
| `main.py` | Reads required environment, validates TLS database configuration, constructs encrypted flow store/Auth/account clients, and creates the production app. |
| `serve.py` | Hosted Uvicorn entry point with safe server options and disabled access logging. |
| `web_app.py` | FastAPI composition, security middleware, static assets, passwordless desktop flow, safe exception mapping, and route registration. |
| `auth_provider.py` | Pinned Supabase Auth client, publishable-key validation, PKCE exchange/refresh/user/OAuth/MFA operations with bounded transport. |
| `email_signin.py` | One-time e-mail flow lifecycle, rate-keyed abuse controls, callback routing, view/redeem semantics, and expiry. |
| `flow_store.py` | Restricted PostgreSQL transaction store for encrypted short-lived records and rate state. |
| `secret_records.py` | Generates opaque tokens, hashes record IDs, and encrypts/decrypts records with an active keyring. |
| `browser_sessions.py` | Creates, validates, refreshes, rotates, and invalidates browser account sessions. |
| `browser_handoff.py` | Secure desktop-to-browser linking with one-time proof and number confirmation. |
| `browser_routes.py` | Browser handoff/API routes, cookies, exact-origin form parsing, and CSRF controls. |
| `account_gateway.py` | Strict allowlisted Supabase PostgREST RPC client and response validation for overview/history/credit/admin/closure operations. |
| `account_routes.py` | My Account, usage/credit history, and credit-request pages/actions. |
| `admin_routes.py` | Admin/MFA context, account lookup, grants/cancellations, and access-state actions. |
| `closure_routes.py` | User closure preview/confirmation and cleanup-status pages. |
| `totp_qr.py` | Packs/unpacks QR SVG safely for MFA display. |
| `account.css` | Same-origin server-rendered account page styles. |
| `desktop-handoff.js` | Same-origin browser script for explicit VS Code return during sign-in. |
| `browser-handoff.js` | Same-origin script for My Account number confirmation/link completion. |
| `live_auth_probe.py` | Operator smoke probe for live Auth identity behavior without exposing secrets. |
| `requirements.txt` | Pinned Python service dependencies. |
| `test_account_gateway.py` | RPC allowlist, strict response arithmetic/state, and failure mapping. |
| `test_admin_web.py` | Admin pages, MFA, CSRF, idempotent grants/cancellations, and safe rendering. |
| `test_auth.py` | Auth, e-mail flow, secret record, rate, refresh, and provider contracts. |
| `test_browser_web.py` | Browser-rendered routes and security headers/forms. |
| `test_browser.py` | Browser session/handoff proof, number confirmation, rotation, expiry, and isolation. |
| `test_lifecycle.py` | Account closure and lifecycle routes. |
| `test_serve.py` | Production server entry configuration. |
| `test_web.py` | Sign-in endpoints, middleware, CSP/origin/body/error behavior. |

### `gateway/skill-service/`

| File | Responsibility and implementation |
| --- | --- |
| `app.py` | FastAPI routes and authorization for workflow, guide, skill, schedule, and capability transport. |
| `skill_store.py` | Manifest/bodies/references/capability-section/platform validation and exact payload assembly. |
| `schedule_store.py` | Loads structured schedule, validates manifests/locators, flattens provisions, searches text and ancestor titles, and retrieves exact IDs. |
| `build_schedule_release.py` | Rebuilds/validates server schedule manifest and local-source locator fragments from structured law data. |
| `capability_routes.py` | Catalog, authorize, resolve, and asset routes with user-token RPC authorization. |
| `capability_store.py` | Filters and validates catalog rows for category/platform/locale responses. |
| `capability_resolution.py` | Resolves exact dependency-ordered releases and validates assets/compatibility. |
| `capability_assets.py` | Opens only safe declared assets beneath immutable release root and revalidates size/hash. |
| `release_skill.py` | Wording-release/catalog bump helper with Git scope validation. |
| `smoke_service.py` | Full authenticated deployed-service smoke client. |
| `deployment_guard.py` | Deployment/rollback state machine and invariants. |
| `deployment_snapshot.py` | Extracts a verified exact Git snapshot for deployment. |
| `deployment_render.py` | Restricted Render API adapter and deployment polling. |
| `deployment_smoke.py` | Creates/validates a short-lived smoke identity without leaking secrets. |
| `deployment_main.py` | Gated production controller that verifies, deploys, tests, and rolls back. |
| `Dockerfile` | Builds rootless immutable service image with protected content and capability assets. |
| `requirements.txt` | Pinned runtime/test dependencies. |
| `manifest.json`, `workflow/`, `tool-guide/`, `skills/` | Managed content catalog and source bodies described in Chapter 4. |
| `law/*.json` | Server-only structured schedule, descriptions, retrievable IDs, locator map, source metadata, and manifest. |
| `capability-releases/**` | Immutable versioned signed package envelopes/assets. OCR traineddata is binary third-party data; law HTML/source extractor are medical package assets. |
| `PROTECTION.md` | Threat model and copying-resistance limits for managed assets. |
| `README.md` | Service contract, current rollout, configuration, tests, and deployment entry point. |
| `test_capability_*.py` | Capability catalog, resolution, routes, authorization, path, and asset validation. |
| `test_schedule_*.py` | Search/retrieval, source correspondence, and HTTP schedule behavior. |
| `test_skill_store.py`, `test_managed_context.py` | Managed payload, reference, version, filtering, and invariant tests. |
| `test_deployment_*.py` | Guard, Render adapter, snapshot, smoke, entry-point, and rollback tests. |
| `test_release_skill.py`, `test_smoke_service.py` | Wording publisher and authenticated smoke contracts. |

### Embedding Edge Function

| File | Responsibility and implementation |
| --- | --- |
| `functions/embedding-gateway/index.ts` | Supabase/Deno entry point that serves the composed handler. |
| `handler.ts` | Authentication, validation, exact token counting, HMAC fingerprinting, reservation/dispatch/provider/settlement/recovery, and safe errors. |
| `incidentMail.ts` | Claims bounded incident notification, validates fields/configuration, sends Resend mail, and records completion/failure. |
| `handler_test.ts` | Offline Deno coverage for authentication, accounting, provider validation, recovery, error handling, and alerts. |
| `generated/embeddingInput.js` | Generated runtime mirror of desktop request limits/parser. |
| `generated/tokenizer.js`, `tiktoken_bg.js`, manifest/package/license | Generated pinned tokenizer runtime and provenance; checked byte-for-byte by build scripts. |

## Database-file map

### Consolidated baseline

| File | Current role |
| --- | --- |
| `baseline/001_accounts.sql` | Account/status types, accounts, entitlements/config, invites, admins/audit/receipts, credit ledger, provisioning, account/credit RPCs, and grants. |
| `baseline/002_requests.sql` | Embedding requests/rate/incidents and worker-only reserve/dispatch/complete/release/uncertain/reconcile/history functions. |
| `baseline/003_account_actions.sql` | Credit requests, closure, legal holds, overview/admin context, access changes, and Auth cleanup tracking. |
| `baseline/004_managed_access.sql` | Capability catalog/releases/account entitlements, immutable-release guards, provisioning, and authorization/list RPCs. |
| `baseline/005_account_web.sql` | Restricted `editorlm_web` schema/tables and account-service database role grants. |
| `baseline/006_manual_retention.sql` | Legal hold, retention preview, closed-free-account purge, cleanup, and identity clearing. |
| `baseline/007_operations.sql` | Spend exposure/limits, recovery thresholds, first admin, operational configuration, and provider resume. |
| `baseline/008_direct_alerts.sql` | Alert mail claim/completion and rate counter for service-role Edge delivery. |

### Other database material

| File/directory | Role |
| --- | --- |
| `gateway/supabase/migrations/*.sql` | Historical incremental migrations retained as development history; not the deployment path for the installed baseline. |
| `gateway/supabase/tests/capabilities.sql` | pgTAP-style capability/authorization/immutability checks. |
| `gateway/supabase/tests/embedding_gateway_hardening.sql` | Database-side embedding accounting, authority, recovery, and policy checks. |
| `gateway/supabase/config.toml` | Local Supabase test/project configuration. |
| `gateway/supabase/README.md` | Current gateway/database deployment boundary and environment-name inventory. |

## Maintenance guidance

- Never rerun the fresh baseline against the live database; use a reviewed forward migration.
- Never modify balances outside ledger-posting functions.
- Never put `SUPABASE_SERVICE_ROLE_KEY` in Render services, the extension, logs, or command arguments.
- Keep account-service encryption, rate, OAuth, embedding HMAC, provider, and alert keyrings separate.
- Do not log request bodies or URLs containing codes.
- Preserve immutable signed capability releases; publish a new version rather than changing old bytes.
- Coordinate server wire changes with the minimum distributed client version.
- Treat deployments, activation flags, grants, credential rotation, and production database actions as separately approved operations.

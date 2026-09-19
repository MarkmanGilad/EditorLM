> **Archived 2026-09-19.** Historical record only; superseded by the Project Book (`Docs/Project_Book/`, Hebrew edition in `Docs/Project_Book_Hebrew/`). Do not implement, plan or cite current behaviour from this document.
> **הועבר לארכיב ב־19.09.2026.** מסמך היסטורי בלבד; ספר הפרויקט (`Docs/Project_Book/`, ובעברית `Docs/Project_Book_Hebrew/`) מחליף אותו. אין לממש, לתכנן או לצטט ממנו התנהגות נוכחית.

# Stage 14 — Production Deployment and Operations

Stage 14 covers hosting, distribution, monitoring and support for the EditorLM
services and the Windows client. It moved from `Docs/Implementation/` into this
track on 2026-09-04, keeping its number. This document states what is in place;
the parts of the original scope that are not yet accepted or are deliberately
deferred are in [Future Plans](Future_Plans.md).

## What is deployed

| Item | Current state |
| --- | --- |
| Account and embedding gateway | Supabase project with the consolidated Accounts baseline and Edge Function `embedding-gateway` v13 ([database baseline](07_Fresh_Database_Deployment.md)). |
| Account website | `https://app.editorlm.com`, Render Free native-Python service, Live at `b306231` ([hosting](06_Beta_Operations.md#account-service-hosting)). |
| Managed skill and schedule service | `https://skills.editorlm.com`, Render Docker service on `0.5c-512mb`, Live at `558c1a4`, catalog 25 / dataset 1.0.0 ([deployment](../Operations/Managed_Service_Deployment.md)). |
| Transactional e-mail | Resend Free with verified `notify.editorlm.com`: Auth SMTP for sign-in, HTTPS API for incident alerts. |
| Distribution | The owner sends `release/EditorLM-Setup-<version>.exe` (Windows x64, unsigned) to chosen testers. The current pair is VSIX 2.0.23 / EXE 2.0.22; capability packages remain 1.4.0. No store listing, no public download page, no invitation code. |
| Service origins in the client | `app.editorlm.com` and `skills.editorlm.com` are pinned in `transportPolicy.ts` with machine-scoped settings (`editorlm.skillServiceUrl` defaults to `https://skills.editorlm.com`); testers configure no hostname or key. |
| Health and monitoring | Public `/healthz` on both Render services and Supabase Auth health. Embedding incidents (uncharged recovery above 2%, above-reservation usage, unknown usage, malformed results, spend-cap events) are recorded in the database and e-mailed directly to the owner, capped at 20 alert messages per UTC day. |
| Operator controls | Audited configuration, provider pause/resume, grant kill switch (`grants_enabled`), signup switch, optional caps disabled ([runbook](06_Beta_Operations.md)). |
| Retention | Manual operator procedure with legal holds and bounded cleanup ([Manual Retention](05_Manual_Retention.md)). |
| Support | Testers report problems to the person who supplied the installer, with app version, action and visible error; secrets and documents stay out of reports ([beta handoff](../Operations/Windows_Beta_Handoff.md)). |

## Explicit boundaries

- Source documents, processed text, summaries, local vectors and the SQLite index remain on the user's device. Production logs retain no source content, paths, project names, prompts, summaries, vectors or agent conversations.
- The hosted services store only the minimum account, allowance, security, ledger and aggregate-usage data needed to operate the gateway.
- Deployment never creates a second chat, takes control of a user's ChatGPT or Claude account, proxies agent requests, or migrates, deletes or uploads user projects.
- Server secrets exist only server-side: Edge secrets, Render secret fields and Supabase settings. Nothing sensitive is in the VSIX, installer, project or client telemetry.

## Managed-service outage message

With no local fallback, service availability is product availability. The client shows a localized message when a **skill-only or schedule-only** read fails (fetch/deadline/stream failures and HTTP 408/5xx), naming what stopped, stating that local work is intact and that the failed operation used no credit, and giving one next action. It never exposes a hostname, platform, provider or status code, blames the user's network, or resembles an empty balance, suspended account or unverified signup.

Hebrew, primary:

> טעינת ההנחיות המנוהלות אינה זמינה כרגע.
> הפרויקט, הקבצים והאינדקס המקומי לא השתנו. הבקשה הזו לא ניצלה טוקנים ולא חויבה.
> נסו שוב בעוד מספר דקות.

English, primary:

> Managed guidance is temporarily unavailable.
> Your project, documents and local index are unchanged. This request used no tokens and incurred no charge.
> Try again in a few minutes.

Schedule failures replace only the first sentence with "Impairment-schedule lookup is temporarily unavailable." / "החיפוש בלוח הליקויים אינו זמין כרגע." One failed request never claims both endpoints are down. Short form for a status bar:

> **he:** שירותי EditorLM אינם זמינים כרגע. העבודה המקומית נשמרת; לא בוצע חיוב.
> **en:** EditorLM services are temporarily unavailable. Local work is safe; nothing was charged.

Rendering follows the setup locale and direction (`lang`/`dir`, RTL for Hebrew). Neighbouring states keep their own wording: exhausted credit offers the request-credit action, a suspended account explains its status and support path, and a pending signup says verification is incomplete. For an uncertain embedding settlement the distinct message is "This request is still being checked. Your local work is safe. Check the account status again shortly." — never a no-charge promise.

Implementation: the four managed read clients classify transport failures into a typed outage error; the authenticated bridge selects the setup locale and MCP preserves the message; token refresh, authorization, rate-limit, invalid-response and embedding errors keep their own wording. The five non-billable read methods share a 150-second operation deadline (the bridge waits 155 seconds); async-local cancellation cannot cancel another call or the shared refresh owner. A lost or rejected reply on a connected bridge never retries in another window; only a descriptor that never connects may fall back. Optional-skill and law-extraction preauthorization translate only typed transport failures into this outage; denials, revoked releases and invalid signed state remain separate errors.

## Deployment rules

- **Managed-service automatic publication (owner approved 2026-09-18).** Render deploys eligible `main` changes only after GitHub CI passes (`checksPass`); development branches are merged through reviewed PRs. The independent CI deployment controller stays disabled to avoid competing writers. The account service remains manual, and Blueprint Auto Sync stays off. See [Managed Service Deployment](../Operations/Managed_Service_Deployment.md).
- **Server before client.** A server change that accepts new request fields ships and is verified before the client that sends them; the server remains compatible with the distributed client.
- **Gated by a person.** Database migrations, invitation and entitlement decisions, secret placement and rotation, hosting-plan changes and DNS changes are never automated. The managed service uses the publishable Supabase key only; a service-role key there would remove the per-user authorization boundary.
- **Client releases.** Increment `package.json`, run `npm run package:release`, keep only the latest verified VSIX/EXE pair plus `capabilities-1.4.0`, record hashes in [Release Readiness](../Operations/Release_Readiness.md), and commit the source/version/documentation change. Superseded installers can be rebuilt from Git.
- **Rollback.** A container that fails `/healthz` is not promoted by Render. For a semantic problem, use Render's rollback to a previous build (dashboard rollback also disables automatic deploys) and correct the source in Git. A container rollback cannot undo ledger or schema changes; those follow migration discipline. Local project files and the local index are never affected by a service rollback.
- **Skill wording updates** go through the tested publisher task (`EditorLM: publish server skill changes`), which pushes an immutable commit to `main`; service-code, law-data, Blueprint, dependency and database changes go through the normal reviewed flow ([Managed Service Deployment](../Operations/Managed_Service_Deployment.md)).
- **Signing.** The Windows installer is unsigned; the capability packages are Ed25519-signed with key `editorlm-capabilities-20260904`, kept outside the repository under Windows DPAPI with a password-encrypted portable backup ([Windows Installer](../Operations/Windows_Installer.md#production-signing-key)). macOS signing and notarization belong to [Stage 23](../Implementation/23_macOS_Feature_Parity.md).

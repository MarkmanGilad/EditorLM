> **Archived 2026-09-19.** Historical record only; superseded by the Project Book (`Docs/Project_Book/`, Hebrew edition in `Docs/Project_Book_Hebrew/`). Do not implement, plan or cite current behaviour from this document.
> **הועבר לארכיב ב־19.09.2026.** מסמך היסטורי בלבד; ספר הפרויקט (`Docs/Project_Book/`, ובעברית `Docs/Project_Book_Hebrew/`) מחליף אותו. אין לממש, לתכנן או לצטט ממנו התנהגות נוכחית.

# Accounts — Beta Operating Controls

Operator runbook for the deployed free beta. It applies to the installed
consolidated baseline (`gateway/supabase/baseline/001`–`008`), the deployed Edge
Function, the account service on Render and the managed service on Render.
Policy is in [Accounts, Signup and Billing Policy](00_Accounts_Signup_and_Billing_Plan.md);
verified revisions are in the [Verification Record](04_Execution_Evidence.md).

General rules:

- Use an authorized database-operator connection for the private functions
  below. Runtime roles, including the account web service and embedding worker,
  cannot execute them.
- `actor_id` must be an active, verified EditorLM administrator — separate from
  the Supabase project/organization administrator.
- Use a fresh UUID for each new action and keep it for retries of that exact
  action. Reusing an ID with different settings or reason is rejected.
- Examples use `psql` variables set to inspected values. Never place passwords,
  sender keys, user documents or identifying reasons in these scripts.

## Approved beta settings

- Eligible verified signup: 2,000,000 embedding tokens.
- No daily or weekly token/spend cap; no time-based refill; no credit expiry.
- An exhausted user requests more; the owner makes a manual grant in Admin.
- Codex/Claude subscriptions are separate and paid directly by users.
- Checkout is disabled; `checkout_enabled:true` is rejected until a paid lifecycle exists.
- Optional spend caps are implemented and disabled (`NULL`).
- Anomaly alerts never pause usage or remove credit; the operator can pause
  provider dispatch during an incident, and already-dispatched work still settles.

Inspect the non-secret state:

```sql
select signup_enabled, grants_enabled, checkout_enabled, provider_paused,
       pause_reason, signup_grant_tokens, provider_daily_limit_microusd,
       absorbed_weekly_limit_microusd, recovery_alert_basis_points
from public.embedding_service_config where singleton;
```

Expected in the beta: `signup_enabled` and `grants_enabled` true,
`checkout_enabled` false, `provider_paused` false, `signup_grant_tokens`
2000000, both limit columns `NULL`, `recovery_alert_basis_points` 200.

## First beta activation — completed; do not rerun

`scripts/accounts-enable-beta-signup.sql` was the one-time operator action that
enabled signup and grants before any administrator existed. It pinned the
verified baseline, required an empty account database, and recorded the
service-lifetime receipt `beta-first-signup:v1`. Any later execution is rejected,
even after signup/grants are disabled or the audit log is purged. Use the normal
audited configuration function below for every subsequent change.

## First EditorLM administrator

The owner's designated administrator e-mail is `gilad@markman.co.il`. An e-mail
address alone never grants the role. Once the owner's account is registered and
verified, inspect its UUID and assign the role explicitly:

```sql
select editorlm_private.bootstrap_editorlm_admin(
  :'account_id'::uuid, :'action_id'::uuid, :'reason');
```

This does not create or activate an account. Assignment and its audit commit
together; a second first-administrator assignment is rejected. Never reuse the
UUID of a deleted test Auth user. The administrator must then enrol TOTP on
`/admin` before any administrative action.

## Configure and pause

Keep both caps disabled without changing signup, grants or an existing pause:

```sql
select editorlm_private.configure_editorlm_operations(
  :'actor_id'::uuid, :'action_id'::uuid,
  '{"provider_daily_limit_microusd":null,"absorbed_weekly_limit_microusd":null}',
  :'reason');
```

Pause new provider dispatch during an actual incident:

```sql
select editorlm_private.configure_editorlm_operations(
  :'actor_id'::uuid, :'action_id'::uuid, '{"provider_paused":true}', :'reason');
```

The same action accepts separate `signup_enabled` and `grants_enabled` booleans.
Changes never alter balances. Setting `provider_paused` to false here is
deliberately rejected; use the resume action.

Positive integer micro-dollar values enable the optional caps in a future
owner-approved configuration: daily cost covers the current UTC day; absorbed
cost covers the rolling seven days; both conservatively include estimated
pending dispatch. At or above an enabled limit, new dispatch pauses and an
incident records the basis.

## Resume

Review the incident and pending work, then use a **new** action ID:

```sql
select editorlm_private.resume_editorlm_provider(
  :'actor_id'::uuid, :'action_id'::uuid, :'reason');
```

An explicitly enabled cap still exceeded by current exposure prevents resume.
Disabling a cap does not resume service. Retrying an older successful resume
returns its receipt without undoing a later pause.

## Anomalies, not quotas

- Uncharged recovery above 2% of charged tokens alerts at account and aggregate
  level for the UTC day; exactly 2% does not alert; positive recovery with zero
  charged tokens also alerts.
- Unknown provider usage remains unknown and uncharged, with an explicit cost
  estimate for exposure reporting only.
- Above-reservation usage and malformed provider results keep separate incidents.
  Investigate and reconcile; never change a balance to clear an incident.
- Review ownership and retention follow [Manual Retention](05_Manual_Retention.md).

### Direct embedding-incident e-mail

- After accounting commits, the Edge Function claims the incidents linked to
  that request and sends one bounded Resend HTTPS message with allowlisted codes,
  UUIDs, timestamps and metrics — no source text, prompts, vectors, fingerprints,
  exception text or caller-chosen recipient. `EdgeRuntime.waitUntil` keeps the
  attempt from delaying the embedding response; there is no queue or automatic
  retry.
- Concurrent claims cannot send an incident twice; a stable Resend idempotency
  key identifies the attempt. Outcomes are visible in `mail_status` /
  `mail_error_code`; a killed background process can leave `attempting`, which
  the operator reviews. `accepted` means provider acceptance only; `notified_at`
  stays unset without delivery evidence and the incident stays unresolved.
- A private UTC counter allows at most 20 embedding-alert e-mails per day so
  alerts cannot exhaust Resend Free's shared allowance. Suppression is visible on
  the incident. This cap limits e-mail, not tokens.
- Inspect failed, unknown, suppressed or long-running attempts through the
  operator connection. Never delete an uncertain provider hold or alter accounting
  to clear an e-mail warning.

Edge settings (values live only in Supabase Edge Secrets):

| Setting | Value |
| --- | --- |
| `EDITORLM_ALERT_FROM` | `alerts@notify.editorlm.com` |
| `EDITORLM_ALERT_RECIPIENT` | `gilad@markman.co.il` |
| `EDITORLM_ALERT_REPLY_TO` | `gilad@markman.co.il` |
| `EDITORLM_ALERT_RESEND_KEY` | Separate sending-only Resend key restricted to `notify.editorlm.com`. |
| `EDITORLM_INPUT_HMAC_ACTIVE_KEY` | `input-v1` (non-secret identifier). |
| `EDITORLM_INPUT_HMAC_KEYS` | JSON map of identifiers to independent 32-byte hex keys; retry/recovery input matching. Unrelated to the account service keyring. |
| `OPENAI_API_KEY` | Provider key. |

Never put these values in the extension, the account service, the repository or
chat. Add no other sending domain and change no DNS without approval.

## E-mail service

Resend Free (100 messages/day, 3,000/month, shared by sign-in and alerts).
Domain `notify.editorlm.com` is verified in Resend (DKIM TXT, `send.notify` SPF
TXT and bounce MX in Cloudflare, Auto TTL, MX priority 10; region
`ap-northeast-1`). The pre-existing `skills.editorlm.com` CNAME, root MX/DMARC
and receiving setup are unchanged.

Supabase Auth custom SMTP: sender `signin@notify.editorlm.com`, name
`EditorLM`, host `smtp.resend.com`, port `465`, username `resend`, per-user
interval 60 seconds. Tracking stays disabled on authentication mail. Exceeding
the free allowance requires an owner decision; there is no automatic upgrade.
Sign-in mail sometimes lands in Junk; the client tells users to check it.

## Account-service hosting

Render Free service `editorlm-account-service` (native Python runtime, no
Docker), created from the independent Blueprint `editorlm-accounts`
(`render-accounts.yaml`, branch `main`): root `gateway/account-service`, build
`python -m pip install -r requirements.txt`, start `python serve.py`, health
`/healthz`, `.python-version` pinned to the 3.12 series. The launcher reads
Render's `PORT`, disables access logging and forwarded-header trust, and starts
the production configuration factory. Session state lives in the restricted
Supabase web store, not on Render's filesystem. The service sends no SMTP.

Custom domain `app.editorlm.com`: Cloudflare CNAME `app` →
`editorlm-account-service.onrender.com`, DNS only, Auto TTL; Render shows the
domain Verified with a valid certificate. Blueprint Auto Sync is **No** and the
service's Auto-Deploy is **Off**; deployments are manual, per approved commit.
The service is Live at `b306231`.

Free-plan limits: the service sleeps after 15 idle minutes and takes about a
minute to wake; Free services share 750 running hours per workspace per month.
The desktop therefore waits up to 90 seconds for `/healthz` only when the user
explicitly signs in or opens My Account; background checks never wake the host,
and no keep-alive traffic is used. The existing managed service is on
`0.5c-512mb`, not Free; do not downgrade it.

The eight server settings (`SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`,
`EDITORLM_ACCOUNT_DATABASE_URL`, `EDITORLM_ACCOUNT_ACTIVE_KEY`,
`EDITORLM_ACCOUNT_ENCRYPTION_KEYS`, `EDITORLM_ACCOUNT_RATE_KEY`,
`EDITORLM_ACCOUNT_OAUTH_CLIENT_ID`, `EDITORLM_ACCOUNT_OAUTH_CLIENT_SECRET`) are
stored in Render's secret fields. The database URL uses the restricted login
`editorlm_account_web_login.<project-ref>` through the Session pooler
(`aws-1-eu-west-3.pooler.supabase.com`, port 5432, TLS); transaction mode (6543)
is rejected. The account host holds no admin, service-role or `postgres`
credential and no Supabase Auth-admin key.

### Private credential helpers

`scripts/account-service-setup.cjs` (`scripts/Account-Service-Setup.cmd`)
prepared the restricted database password, session-encryption keyring and rate
key. Values are stored outside Git in a CurrentUser-only directory encrypted
with Windows DPAPI: `%LOCALAPPDATA%\EditorLM\account-service\beta-20260905\account-service.dpapi.json`.
The interactive menu copies one value to the clipboard (with history/cloud-sync
exclusion requested) and clears it on Enter; it refuses captured execution and
never prints a value. Menu 1 generates the restricted-login SQL (a SCRAM
verifier, not the password) — it has been executed once and must not be rerun;
menus 2–4 fill the Render key fields; menu 5 builds the pooler URL from the
hostname. The bundle is machine/user-bound, not a portable backup; do not delete
or rotate it to repair a deployment.

`scripts/embedding-key-setup.cjs` (`scripts/Embedding-Key-Setup.cmd`) prepared
the first Edge input key in
`%LOCALAPPDATA%\EditorLM\embedding-security\beta-20260905\embedding-input-keys.dpapi.json`
and copies `EDITORLM_INPUT_HMAC_ACTIVE_KEY` (menu 1) or the full
`EDITORLM_INPUT_HMAC_KEYS` JSON (menu 2). It is a first-key tool, not a rotation
tool.

Both helpers and their templates are operator source excluded from the VSIX.

## Edge Function and managed service

- `embedding-gateway` is deployed with the Supabase CLI (`2.116.0`, installed
  under ignored `.test-runtime/supabase-cli-2.116.0/`) using `--use-api`,
  explicit project and the `gateway` workdir; current version 13,
  `verify_jwt=true`. Run `npm run check:embedding-edge` before any upload so the
  generated tokenizer artifacts match their source. The previous version's source
  is kept under `.test-runtime/` as preservation, not a rollback procedure.
- The managed service is deployed manually from an exact commit on the existing
  Render service; see [Managed Service Deployment](../Operations/Managed_Service_Deployment.md).
  Current: `558c1a4`, catalog revision 25, dataset 1.0.0.

## Owner test-account reset

`scripts/reset-owner-test-account.cjs` previews (default), rehearses
(`--rehearse`, rollback only) or applies (`--apply`) closure of the owner's
unused test registration, pinned to `--confirm-email gilad@markman.co.il` and the
reviewed `--account` UUID. Apply cancels exactly one unused signup grant through
the ledger, closes the account, deletes only that Auth identity through the
supported Auth Admin API and verifies cleanup in SQL. It refuses admins, paid,
used or held accounts. Closure and audit history are retained; an uncertain
outcome stops without retry. It is not a customer deletion tool.

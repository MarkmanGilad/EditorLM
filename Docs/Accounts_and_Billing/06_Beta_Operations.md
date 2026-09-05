# Accounts — Beta operating controls

## Status and authority

- Applies to the fresh baseline through `008_direct_alerts.sql`, not the historical
  migration chain. Local test evidence is in [Execution Evidence](04_Execution_Evidence.md).
- The fresh database replacement and all three service deployments are verified.
  On 2026-09-05 the owner approved first beta activation: signup and the 2M-token
  grant are now enabled; checkout remains disabled. Hosted authenticated
  acceptance and the owner's verified administrator assignment remain pending.
  See [Fresh Database Deployment](07_Fresh_Database_Deployment.md).
- Use an authorized database-operator connection. Runtime roles, including the
  account web service and embedding worker, cannot execute these private actions.
- The operator's `actor_id` must be an active, verified EditorLM administrator.
  This is separate from the Supabase project/organization administrator.
- Use a fresh UUID for each new action; keep it for retries of that exact action.
  Reusing an ID with different settings or a different reason is rejected.
- Examples below use `psql` variables set to inspected values. Never place
  passwords, sender keys, user documents or identifying reasons in these scripts.

## Approved beta settings

Owner decision, 2026-09-05:

- Eligible verified signup: 2,000,000 embedding tokens.
- No daily or weekly token/spend cap. No time-based refill or credit expiry.
- An exhausted user requests more; the owner makes a manual grant in Admin.
- Codex/Claude subscriptions remain separate and are paid directly by users.
- Checkout remains disabled. Payment and company billing are future work.
- The optional spend caps remain implemented for future use, disabled as `NULL`.
- Anomaly alerts do not pause usage or remove credit. The operator can pause
  provider calls during an incident; already-dispatched work still settles.

Inspect the non-secret state:

```sql
select signup_enabled, grants_enabled, checkout_enabled, provider_paused,
       pause_reason, signup_grant_tokens, provider_daily_limit_microusd,
       absorbed_weekly_limit_microusd, recovery_alert_basis_points
from public.embedding_service_config where singleton;
```

The two limit columns must be `NULL` in this beta. A missing budget is not an
error or a reason to block signup. Signup and grants still require the separately
approved release activation; their fresh-baseline defaults are disabled. The
owner approved and completed this first activation on 2026-09-05.

## First beta activation — completed once

`scripts/accounts-enable-beta-signup.sql` closes the initial administrator setup
gap: the normal configuration function requires an active administrator, but the
first account must be able to register before that administrator exists. The
operator script is a separately approved first-use action, not a new runtime API.
It pins the verified baseline, requires an empty account database and the expected
disabled flags/2M grant/no caps/five published packages, and rejects runtime roles.
It atomically enables only signup/grants and records an existing service-lifetime
audit receipt. It does not create an administrator or directly credit an account.
The verified email trigger still decides eligibility and posts the grant once.

The owner-approved production execution returned `beta_signup_enabled`.
Postflight confirms one `beta-first-signup:v1` receipt, both flags true, checkout
false, both caps NULL and all five releases preserved. No users or credit entries
existed then. **Do not rerun this script:** any recorded execution is rejected,
even after later disabling signup/grants or purging its audit log. Inspect state
after an uncertain response; use normal audited configuration after bootstrap.
No database reset, schema update or hosting change is part of this operation.

The owner designated `gilad@markman.co.il` as the first administrator. Complete
email verification, inspect the new UUID and then use the explicit assignment
below. An email address alone never grants administrator privileges. Signup starts
inside the new EditorLM Windows client, not from the account website's root URL;
opening that URL or enabling flags does not send an email.

## First EditorLM administrator

Only after the owner's new account is active and verified, inspect its new UUID
and explicitly assign the role:

```sql
select editorlm_private.bootstrap_editorlm_admin(
  :'account_id'::uuid, :'action_id'::uuid, :'reason');
```

This action does not create or activate an account. The fresh deployment must
arrange the owner's initial verified account through its reviewed signup or
invitation step first. There is no automatic role based on email or user metadata.
Assignment and its audit commit together; a second first-administrator assignment
is rejected. Never reuse the UUID of a deleted test Auth user.

## Configure and pause

Keep both caps disabled, without changing signup, grants or an existing pause:

```sql
select editorlm_private.configure_editorlm_operations(
  :'actor_id'::uuid, :'action_id'::uuid,
  '{"provider_daily_limit_microusd":null,"absorbed_weekly_limit_microusd":null}',
  :'reason');
```

For an actual incident, pause new provider dispatch:

```sql
select editorlm_private.configure_editorlm_operations(
  :'actor_id'::uuid, :'action_id'::uuid, '{"provider_paused":true}', :'reason');
```

The same action supports separate `signup_enabled` and `grants_enabled` booleans.
Changes do not alter balances. `checkout_enabled:true` is rejected until the paid
lifecycle exists. Changing `provider_paused` to false is deliberately not accepted
here: use the explicit resume action below.

Positive integer microdollar values can enable the optional spend caps in a future
owner-approved configuration. Daily cost covers the current UTC day; absorbed
cost covers the rolling seven days. Both conservatively include estimated pending
dispatch cost, even from a previous day. Concurrent dispatch checks serialize.
At or above an enabled limit, new dispatch pauses and an incident records the
measured/estimated basis. No such automatic cap is enabled for this beta.

## Resume

Review the incident and pending work, then use a **new** action ID:

```sql
select editorlm_private.resume_editorlm_provider(
  :'actor_id'::uuid, :'action_id'::uuid, :'reason');
```

An explicitly enabled cap still exceeded by current exposure prevents resume.
With both caps disabled, no numeric budget is required. Disabling a cap alone
does not resume service. Retrying an older successful resume returns its receipt
without undoing a later pause. Minimal configuration/resume receipts survive
annual audit cleanup for the service lifetime.

## Anomalies, not quotas

- Uncharged recovery above 2% of charged tokens alerts at account and aggregate
  level for the UTC day. Exactly 2% does not alert.
- Positive recovery with no charged tokens that day also alerts; there is no
  division-by-zero fallback that would hide it.
- Unknown provider usage remains unknown, uncharged, and explicitly estimated
  for cost/recovery exposure. Do not present the estimate as measured tokens.
- Above-reservation usage and malformed provider results retain their separate
  incidents. Investigate and reconcile rather than silently changing a balance.
- Review ownership and retention follow [Manual Retention](05_Manual_Retention.md).
- Direct email delivery remains a deployment gate. Incident rows are not proof
  that a message reached the owner. Notification outbox, digest and scheduling
  remain deferred; an email failure must not undo a completed settlement.

### Implemented direct embedding-incident email

- The embedding gateway claims only incidents linked to that verified request.
  One message contains its related account/aggregate events, using allowlisted
  codes, UUIDs, timestamps and numeric metrics. No source text, prompts, vectors,
  request fingerprints, arbitrary exception messages or caller-selected recipient.
- Resend receives one bounded HTTPS attempt after accounting has committed.
  `EdgeRuntime.waitUntil` retains it without delaying the embedding response;
  this is not a persistent queue or automatic retry service.
- Concurrent claims cannot send the same incident twice. A stable Resend
  idempotency key identifies the attempt. Rejected/uncertain sends remain visible
  in `mail_status` / `mail_error_code`; a killed background process can leave
  `attempting`, which the operator must review. No silent automatic resend.
- `accepted` means only provider acceptance, not inbox delivery. `notified_at`
  remains unset without separate delivery evidence; the incident stays unresolved.
- A private UTC counter allows at most 20 embedding-alert emails/day, protecting
  part of Resend Free's shared sending capacity. Other senders still use that
  same provider quota. Suppression is visible on the incident and in sanitized
  logs. **This email allowance does not limit tokens or pause embedding.**
- Inspect failed, unknown, suppressed or long-running attempts through the
  authorized database operator connection. Do not delete an uncertain provider
  hold or alter accounting to clear an email warning.
- Required Edge secrets/settings: `EDITORLM_ALERT_RESEND_KEY` (sending-only key
  restricted to the verified domain), `EDITORLM_ALERT_FROM`,
  `EDITORLM_ALERT_RECIPIENT`, and `EDITORLM_ALERT_REPLY_TO`. Mailboxes are bare
  addresses; the adapter supplies the fixed EditorLM display name. Never put
  these credentials in the extension, account-web process or repository.
- This path covers durable embedding usage/recovery/spend/uncertain-dispatch
  incidents. Wider managed-service/rate-limit alerts and real delivery acceptance
  still require operational rollout evidence; do not call all A6 alerts complete.

The owner approved the direct-alert configuration on 2026-09-05:

| Edge setting | Approved value |
| --- | --- |
| `EDITORLM_ALERT_FROM` | `alerts@notify.editorlm.com` |
| `EDITORLM_ALERT_RECIPIENT` | `gilad@markman.co.il` |
| `EDITORLM_ALERT_REPLY_TO` | `gilad@markman.co.il` |
| `EDITORLM_ALERT_RESEND_KEY` | A separate sending-only Resend key restricted to `notify.editorlm.com`; never recorded here. |

Create the separate key with the owner and place it directly into Supabase Edge
Secrets, leaving the existing Auth SMTP key/settings untouched. Resend's
[creation instructions](https://resend.com/docs/create-an-api-key) support
**Sending access** and restriction to one domain; the value is shown only once.
The owner subsequently reported creating the key, saving it as
`EDITORLM_ALERT_RESEND_KEY` in Supabase Edge Secrets, and saving all three approved
address settings. A later CLI name-only inventory independently confirms all four
names are present. Secret values were not read, and an alert has not yet been
delivered in the acceptance test. No existing Auth SMTP
key/settings were changed. Do not add another sending domain or alter DNS.

## Email service — SMTP saved; delivery test pending

The owner approved **Resend Free** on 2026-09-05. Its published allowance is 3,000
emails per month, with a 100-email daily limit. These are the email provider's
limits, not EditorLM embedding limits. Sign-in and alerts share that allowance;
separate credentials do not create independent quotas. See the [current limits](https://resend.com/docs/knowledge-base/account-quotas-and-limits)
and [Supabase SMTP setup](https://resend.com/docs/send-with-supabase-smtp).

Before testing with friends:

1. Completed: the owner created the free account; `notify.editorlm.com` is verified.
2. Completed: the three approved DNS records were added, preserving existing mail routing.
3. Configure the verified sender, support reply address and server-only credentials.
4. Use Resend SMTP for Supabase Auth and its HTTPS API for direct server alerts.
   Do not give the account-web process a Supabase service-role key.
5. Keep tracking disabled on authentication mail. Verify templates, failed-send
   behaviour and inbox delivery. Bound alert traffic so it cannot consume the
   whole sign-in allowance; do not claim the single free account isolates quotas.
6. Record a real sign-in and a synthetic, non-customer incident delivery. No
   automatic paid upgrade; exceeding the free allowance requires an owner decision.

The owner created Resend and approved adding `notify.editorlm.com` and its three
DNS records on 2026-09-05. Cloudflare now contains the exact DKIM TXT and
`send.notify` SPF TXT / MX records supplied by Resend, with Auto TTL and MX
priority 10. The pre-existing `skills.editorlm.com` CNAME is unchanged. No root
MX, root DMARC, receiving setup or automatic Cloudflare permission was changed.
Resend's chosen region is Tokyo (`ap-northeast-1`). The domain and all three
required DNS records showed **Verified** in Resend on 2026-09-05.

With the owner's approval, Supabase SMTP was configured with sender
`signin@notify.editorlm.com`, name `EditorLM`, host `smtp.resend.com`, port `465`
and username `resend`. The existing 60-second per-user email interval was kept.
The owner entered the Resend API key directly and confirmed a successful save.
Prefer a separate sending-only key scoped to `notify.editorlm.com` for Supabase;
never paste the key in chat or store it in this repository.

After the owner's confirmation, a reload showed SMTP enabled, the expected host,
port and sender name, and a disabled Save changes button. The owner's screenshot
also showed the correct sender address and `resend` username. No key value was
requested or inspected. The earlier precaution against reloading an unsaved form
is resolved; this does not by itself prove delivery or API-key validity.

Alert keys and real inbox delivery remain pending.
The direct alert adapter is tested locally, not deployed. Do not distribute the
new account flow before the remaining checks pass.

## Account-service hosting — Free live; account flow pending

The account service can use Render's native Python runtime; it needs no local
Docker installation. The existing managed-skill service remains separate, with
its current configuration untouched. The owner approved Render Free for the new
account service on 2026-09-05 and subsequently deployed the independent Blueprint.
The owner-supplied service screenshot shows Python 3, Free and Live at `ddd1c6e`.
The public Render-hostname `/healthz` check returns HTTP 200 with the expected
account-service identity. The approved custom-domain CNAME and HTTPS health check
now pass using public DNS and this machine's ordinary DNS/HTTPS path.
Auth sign-in and native Windows acceptance are not yet verified. No paid
account-service plan or upgrade is approved.

Render's [Free service limits](https://render.com/docs/free) include sleeping
after 15 idle minutes and about a minute to wake, with 750 running hours shared
by Free services in one workspace. Exhausting those hours suspends its Free web
services for the rest of the month. Free hosting therefore needs an explicit
beta usability/capacity decision, not an assumption that each service gets its
own allowance. Live dashboard inspection found the existing managed service on
`0.5c-512mb`, not Free. The shared-hours warning applies if other Free services
are present; do not downgrade the existing service based on the stale `free`
value in its original `render.yaml`. Do not add keep-alive traffic to evade the
platform's idle policy.

The desktop now allows a 90-second public `/healthz` connection wait only when
the user explicitly starts sign-in or opens My Account. It sends no email, token,
key or project data in that read, and creates the expiring sign-in/browser proof
only after the expected account-service response arrives. Session locks are not
held during the wait; sign-out remains available. Both entry points show concise
English/Hebrew connection progress. Background status checks do not wake the host.
An unavailable, invalid or timed-out response gives a retry action without
repeating a mutation, sending email or clearing existing credentials. The normal
mutation timeouts and one-use proof lifetimes are unchanged. Local ordering and
failure tests pass; a real cold-start round trip on Render Free is still part of
hosted/Windows acceptance, not proved by these simulated responses.

The [native FastAPI deployment guide](https://render.com/docs/deploy-fastapi)
supports the existing Python app. Use root `gateway/account-service`, build
`python -m pip install -r requirements.txt`, start `python serve.py`, and health
path `/healthz`. The launcher reads Render's `PORT` (default 10000), disables
request/access logging and forwarded-header trust, and starts the production
configuration factory. It does not create secrets or run database changes.
Keep session state in the restricted Supabase
web store, not Render's ephemeral filesystem. Supabase sends sign-in SMTP;
server alerts use Resend HTTPS, so the account service does not need outbound
SMTP ports. The new Free service is deployed; no paid hosting upgrade was applied.

Use the independent `render-accounts.yaml` Blueprint after its source is pushed
and the fresh database, restricted database login and OAuth credentials are ready.
It declares only the new Free native-Python service, with deploys manually gated
during initial cutover and all credentials supplied through Render's secret
fields. `.python-version` selects the tested Python 3.12 series, using Render's
latest corresponding patch rather than its unrelated default runtime. The
existing managed-service Blueprint must not be resynced to create this service.
Adding the domain in Render did not create the required external DNS record.
With the owner's approval, Cloudflare now contains the `app` CNAME pointing to
`editorlm-account-service.onrender.com`, DNS only, Auto TTL. The four existing
records and all paid plans are unchanged. Public resolvers `1.1.1.1` and `8.8.8.8`
return the expected CNAME; canonical-host HTTPS `/healthz` returns HTTP 200 with
the expected identity using the public DNS address and normal TLS validation.
The local resolver now returns the expected CNAME and an ordinary HTTPS health
request also passes; no system DNS settings were changed. The owner's screenshot
confirms the saved Site URL
`https://app.editorlm.com` and exact general redirect
`https://app.editorlm.com/auth/complete`. The owner subsequently confirmed
removing the old general VS Code callback. The confidential OAuth client's
separate redirect remains unchanged; real sign-in is still unverified.
Owner screenshots confirm the new Blueprint's Auto Sync **No / Sync paused**
and the account service's Auto-Deploy **Off**. Keep both disabled during the
coordinated rollout. After refreshing only the domain row, the owner reports
**Verified**. The earlier waiting status is resolved; no Manual sync or deployment
was needed. Real Auth/email and account operations remain unverified.

### Embedding Edge configuration and deployed runtime

The updated handler requires `EDITORLM_INPUT_HMAC_ACTIVE_KEY` and
`EDITORLM_INPUT_HMAC_KEYS` in addition to its existing provider/runtime settings.
These protect retry/recovery input matching and are unrelated to the account
service's encryption keyring. The latter cannot be substituted: Edge expects a
JSON map of identifiers to independent 32-byte keys encoded as 64 hexadecimal
characters. Inventory existing setting names first; do not read values, overwrite
an existing keyring or generate replacement keys to guess at configuration.
Preparation and private placement require their own scoped owner approval.

The owner's unfiltered Edge Secrets screenshot on 2026-09-05 shows only the
existing `OPENAI_API_KEY` custom secret; both HMAC settings and the direct-alert
settings are absent. The owner approved preparing the new HMAC settings privately.
`scripts/embedding-key-setup.cjs` now provides first-key preparation, verification
and owner-operated clipboard transfer, using the existing Windows DPAPI and
clipboard primitives without loading the account bundle. It refuses existing
directories, Git workspaces and linked paths; it is not a rotation tool.

The new verified bundle is at
`%LOCALAPPDATA%\EditorLM\embedding-security\beta-20260905\embedding-input-keys.dpapi.json`.
It is protected for this Windows user and is not a portable backup. Do not
regenerate or delete it to repeat a copy. `scripts/Embedding-Key-Setup.cmd` opens
the owner-run menu: **1** copies `EDITORLM_INPUT_HMAC_ACTIVE_KEY` (`input-v1`, a
nonsecret identifier); **2** copies the entire JSON for `EDITORLM_INPUT_HMAC_KEYS`.
Paste only into the matching Supabase Value field, then press Enter in the helper
to clear the clipboard. The menu refuses captured/noninteractive execution and
never prints the key. The clipboard limitations documented below also apply.
The helper is excluded from the VSIX with the other operator scripts. After
local preparation, the owner separately confirmed saving `EDITORLM_INPUT_HMAC_ACTIVE_KEY`
with identifier `input-v1`, then the complete JSON for `EDITORLM_INPUT_HMAC_KEYS`
through the private clipboard handoff. A later CLI name-only inventory confirms
both settings and the existing provider key are present; values were not inspected
and authenticated runtime use remains unverified. No existing
OpenAI or account key was changed. The agent did not write Supabase settings.

Direct alert settings are listed above and in the corrected
[Supabase deployment entry point](../../gateway/supabase/README.md).
All four setting names are independently present. Their runtime use and a real
alert delivery remain pending the acceptance test.

With explicit deployment approval, Supabase CLI `2.116.0` was installed into
ignored `.test-runtime/supabase-cli-2.116.0/`, after verifying the official archive
SHA-256. Existing saved CLI authentication worked; no new login or credential was
requested. API-only deployment of `embedding-gateway` produced active version 13
with `verify_jwt=true`; no local Docker, schema operation or secret update was used.
API-downloaded runtime files exactly match the six imported local files. The prior
version 12 source is retained separately under ignored `.test-runtime/`; this is
source preservation, not an approved or verified rollback procedure.

The matching managed service is Live at `558c1a4` and catalog revision `25` on its
unchanged hosting plan. Public health and unauthenticated HTTP 401 checks pass.
Post-deployment reads initially confirmed disabled signup/grants/checkout and both
optional caps `NULL`. The later separately approved first activation above enabled
signup/grants only. These checks do not test OAuth, mail or provider settlement.

### Private account-service credential setup

The operator helper `scripts/account-service-setup.cjs` prepares the restricted
database login password, session-encryption keyring and rate-limit key. It makes
no network or database calls. Only its explicit `prepare` command creates values;
it refuses an existing directory, repository paths and linked directories.
The values are stored outside Git in a CurrentUser-only ACL directory, encrypted
with Windows CurrentUser DPAPI and verified by decrypting the saved file. This
is machine/user-bound storage, not a portable backup; do not delete it or rotate
the keyring to repair a failed deployment. Portable backup is a separate task.

The owner-approved beta bundle is at
`%LOCALAPPDATA%\EditorLM\account-service\beta-20260905\account-service.dpapi.json`.
Use `scripts/Account-Service-Setup.cmd` in a command window on the same Windows
account. The interactive menu copies one chosen value without printing it;
it refuses captured/noninteractive execution. Paste only into the intended
Supabase/Render dashboard, then press Enter in the helper to clear the clipboard.
Ctrl+C also attempts cleanup; force-closing the window can leave clipboard data.
The clipboard transfer requests exclusion from Windows history and cloud sync
using [Microsoft's registered formats](https://learn.microsoft.com/en-us/windows/win32/dataxchg/clipboard-formats#cloud-clipboard-and-clipboard-history-formats).
Other clipboard-reading apps are not prevented; never share screenshots after
pasting credentials.

1. Choose **1** and paste the entire generated SQL into the **EditorLM** Supabase
   SQL Editor. Run it as the operator in one execution. It checks the baseline
   receipt, rejects an existing login and creates only
   `editorlm_account_web_login`, inheriting `editorlm_account_web`. Postflight
   rejects extra role memberships, Auth/business privileges and schema creation;
   failure rolls back the new role. No schema, data, grant flags or existing
   password is reset. Expect only `restricted_login_created` and the role name.
   The SQL contains a [PostgreSQL SCRAM verifier](https://www.postgresql.org/docs/17/sql-createrole.html),
   not the raw password or encryption keys. Do not publish the SQL or its history.
2. Choose **2–4** to fill the matching Render active-key, encryption-keyring and
   rate-key fields. Keep the complete JSON copied for `EDITORLM_ACCOUNT_ENCRYPTION_KEYS`,
   including braces and quotation marks; do not extract only its inner key value.
   Use the existing Supabase publishable key and the owner's
   confidential OAuth client ID/secret for their separate fields; never use an
   admin, service-role or `postgres` credential in the account host.
3. For **5**, read the hostname under Supabase **Connect → Direct → Session pooler** and
   enter only that hostname into the helper. It constructs the restricted
   `<role>.<project-ref>` username and a TLS URL on port **5432**. No hostname is
   guessed, and port 6543/transaction mode is rejected. The
   [session pooler](https://supabase.com/docs/guides/database/connecting-to-postgres)
   supports IPv4 hosting and session-level prepared statements.
4. Review the independent account Blueprint before approved deployment. After
   creation, turn its **Auto Sync** off and verify the service's **Auto-Deploy**
   is off. Secret entry, service creation, DNS, hosted health/Auth and Windows
   acceptance remain distinct checks; a locally decrypted bundle proves none
   of those completed.

The helper and templates are operator source, excluded from the VSIX. Real
Auth/PostgreSQL tests execute the generated SQL with only its fixed role name
replaced by a random fixture name, test unsafe-grant rollback and replay refusal,
and exercise the resulting login with the production authority checker. Tests
use disposable keys and no production bundle.

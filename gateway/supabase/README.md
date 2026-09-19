# EditorLM Supabase gateway

This folder contains the deployment material for the hosted EditorLM account, embedding gateway, and skill-service entitlement checks. It stores only account, invitation, allowance, entitlement, rate-limit, and aggregate request-usage metadata. Source documents, source paths, chunks, summaries, vectors, and Codex data remain local.

## Current Accounts rollout

The owner-executed fresh baseline replacement is verified. **Do not rerun the
reset or apply the historical migration chain to this database.** Follow
[the Project Book, chapter 7](../../Docs/Project_Book/07_Hosted_Services_Auth_and_Data.md)
for its receipts and exact Auth configuration, and
[its operator runbook](../../Docs/Project_Book/07_Hosted_Services_Auth_and_Data.md#operator-runbook)
for independent activation, administrator bootstrap and alerts.

The beta grants 2M embedding tokens to an eligible verified signup after approved
activation. Replenishment is manual; daily/weekly caps and paid checkout stay off.
Do not restore the old direct VS Code email callback or use historical allowance
updates to provision a new account.

Before an explicitly approved `embedding-gateway` deployment:

1. Verify the installed baseline and current disabled activation flags. Do not
   change schema or balances as part of a function upload.
2. Run `npm.cmd run check:embedding-edge` from the repository root. Generated
   tokenizer modules must match their canonical sources; no runtime downloads
   or local Docker are required by the Edge implementation.
3. Check required Edge configuration **names/presence only**. Preserve existing
   provider credentials; never expose values in command arguments, chat or logs.
4. Use an already approved CLI/authentication method and reviewed version for
   the function-only deployment. Its work directory is `gateway` (the parent of
   `supabase/`) and the target is the inspected EditorLM project. API-based
   deployment avoids local Docker. This README does not authorize installation,
   new credentials, a deployment or signup activation.
5. Coordinate the matching managed service and Windows client. Keep signup and
   grants disabled until the pilot gates pass. Test real mail, account/admin
   actions, exact skill/package access and a separately approved small embedding
   request before claiming the new release ready.

### Edge-only configuration

| Setting | Purpose |
| --- | --- |
| `OPENAI_API_KEY` | Existing server-side embedding provider key. Preserve it; never ship it to clients. |
| `EDITORLM_INPUT_HMAC_ACTIVE_KEY` | Identifier of the active input-fingerprint key. |
| `EDITORLM_INPUT_HMAC_KEYS` | JSON object mapping key identifiers to independent random 32-byte keys encoded as 64 hexadecimal characters. Keep previous required entries for retry/recovery; never reuse account-session keys. |
| `EDITORLM_ALERT_RESEND_KEY` | Sending-only Resend credential for direct incident alerts. |
| `EDITORLM_ALERT_FROM`, `EDITORLM_ALERT_RECIPIENT`, `EDITORLM_ALERT_REPLY_TO` | Approved bare sender, incident-owner and reply addresses. |

The hosted Edge runtime supplies Supabase URL and its supported public/service
credentials. The handler verifies the caller with the public credential before
using its Edge-only worker authority. Never copy `SUPABASE_SERVICE_ROLE_KEY` to
either Render service or the extension. The account host's
`EDITORLM_ACCOUNT_*` keyring is a separate configuration with a different format.

Input is normalized and counted with the pinned tokenizer shared with the
desktop; the server never trusts a caller-supplied token count. The baseline
owns reservation padding, atomic accounting and settlement policy. Missing or
anomalous provider usage is not fabricated. Retry/recovery matching uses an
account-scoped keyed fingerprint, not stored source text. One linked recovery is
EditorLM-funded; source files, paths, text, vectors and project artifacts remain
outside the database. The 30-attempts/minute rate limit is separate from token
balances and is not a daily or weekly allowance.

## Gateway database tests

Use the existing isolated PostgreSQL/Auth test runtimes with
`npm.cmd run test:accounts-db`, `npm.cmd run test:accounts-reset`, and
`npm.cmd run test:accounts-auth`. These suites exercise the fresh baseline,
atomic accounting/replacement, real Auth/PostgREST and restricted authorities.
They must never target production. Historical migration tests are not the
Accounts acceptance suite, and no local Docker is needed for this rollout.

A separate opt-in Node integration test makes two concurrent reservation RPC calls. Run it only against an active disposable test account after explicitly setting `EDITORLM_TEST_SUPABASE_URL`, `EDITORLM_TEST_SUPABASE_PUBLISHABLE_KEY`, and `EDITORLM_TEST_ACCESS_TOKEN`; ordinary `npm test` skips this external test when those values are absent. The test never calls the embedding provider and releases its temporary reservations.

## Extension configuration

Release builds provision the public Supabase project URL and publishable key as extension defaults. Developers can override them in VS Code user settings when testing another Supabase project:

```json
"editorlm.supabaseUrl": "https://your-project.supabase.co",
"editorlm.supabasePublishableKey": "your-publishable-key"
```

Use only the Project URL and the publishable/anonymous key from Supabase **Project Settings → API**. Never use the `service_role` key or database password in VS Code.

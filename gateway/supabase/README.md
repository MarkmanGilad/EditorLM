# EditorLM Supabase gateway

This folder contains the deployment material for the hosted EditorLM account, embedding gateway, and skill-service entitlement checks. It stores only account, invitation, allowance, entitlement, rate-limit, and aggregate request-usage metadata. Source documents, source paths, chunks, summaries, vectors, and Codex data remain local.

## Deployment order

1. Apply migrations in lexical order in the Supabase SQL Editor.
2. Add beta invitations through the Supabase SQL Editor before a user signs in:

   ```sql
   insert into public.editorlm_invites (email)
   values ('user@example.com');
   ```

   New beta invitations receive the default free allowance of 2,000,000 embedding tokens.

3. Configure a passwordless email redirect URI for the EditorLM VS Code extension.
4. Set `OPENAI_API_KEY` only as an Edge Function secret. Never place it in this repository or the extension.
5. Deploy `embedding-gateway`. From the repository root, use a short-lived scoped Supabase access token with **Edge Functions: Read-write** permission for this project only:

   ```powershell
   $env:SUPABASE_ACCESS_TOKEN = "PASTE_TOKEN_HERE"
   npx.cmd --yes supabase@latest --workdir gateway functions deploy embedding-gateway --project-ref YOUR_PROJECT_REF --use-api
   Remove-Item Env:SUPABASE_ACCESS_TOKEN
   ```

   `--workdir` must point to the folder that contains `supabase/` (`gateway`), not to `gateway/supabase`.

6. Apply `202609030001_editorlm_skill_entitlement.sql`, deploy the separate Python service described in `gateway/skill-service/README.md`, and provision its HTTPS origin as `editorlm.skillServiceUrl` in the extension release. The service uses the caller's Supabase bearer token; it must not receive a service-role key.

The `202608210001_editorlm_gateway_hardening.sql`, `202608220001_editorlm_embedding_recovery.sql`, and `202608220002_editorlm_embedding_policy.sql` migrations change the RPCs consumed by the Edge Function. Apply them in order before deploying the matching function revision, and complete the migration/function update in one maintenance window. Until all are deployed and tested, do not connect real source chunks.

The beta allowance is measured in embedding input tokens. The gateway reserves a conservative UTF-8 byte upper bound plus eight tokens of bounded padding per input chunk, settles actual provider usage only within that reservation, rejects duplicate in-flight calls, permits a released request ID only after a fresh reservation, and limits each account to 30 authenticated embedding attempts per minute. These are server-controlled cost protections, not a customer API key or payment record.

A completed request whose vectors were lost locally permits at most one linked recovery UUID. That recovery is recorded as EditorLM-funded, does not reserve or settle against the user's allowance, and stores no source identifier, path, text, vector, query, or project metadata. Server-controlled model/pricing metadata is returned with the account snapshot so quotes do not hard-code provider pricing in the extension.

## Gateway database tests

After starting the local Supabase stack and applying all migrations, run `npx.cmd --yes supabase@latest test db --workdir gateway`. The pgTAP test under `supabase/tests/` executes the reservation, release, retry, duplicate, settlement-cap, and rate-limit functions against PostgreSQL rather than inspecting SQL text.

A separate opt-in Node integration test makes two concurrent reservation RPC calls. Run it only against an active disposable test account after explicitly setting `EDITORLM_TEST_SUPABASE_URL`, `EDITORLM_TEST_SUPABASE_PUBLISHABLE_KEY`, and `EDITORLM_TEST_ACCESS_TOKEN`; ordinary `npm test` skips this external test when those values are absent. The test never calls the embedding provider and releases its temporary reservations.

## Extension configuration

Release builds provision the public Supabase project URL and publishable key as extension defaults. Developers can override them in VS Code user settings when testing another Supabase project:

```json
"editorlm.supabaseUrl": "https://your-project.supabase.co",
"editorlm.supabasePublishableKey": "your-publishable-key"
```

Use only the Project URL and the publishable/anonymous key from Supabase **Project Settings → API**. Never use the `service_role` key or database password in VS Code.

# EditorLM Supabase gateway

This folder contains the deployment material for the hosted EditorLM account and embedding gateway. It stores only account, invitation, allowance, and aggregate request-usage metadata. Source documents, source paths, chunks, summaries, vectors, and Codex data remain local.

## Deployment order

1. Apply migrations in lexical order in the Supabase SQL Editor.
2. Add beta invitations through the Supabase SQL Editor before a user signs in:

   ```sql
   insert into public.editorlm_invites (email, allowance_tokens)
   values ('user@example.com', 500000);
   ```

3. Configure a passwordless email redirect URI for the EditorLM VS Code extension.
4. Set `OPENAI_API_KEY` only as an Edge Function secret. Never place it in this repository or the extension.
5. Deploy `embedding-gateway`. From the repository root, use a short-lived scoped Supabase access token with **Edge Functions: Read-write** permission for this project only:

   ```powershell
   $env:SUPABASE_ACCESS_TOKEN = "PASTE_TOKEN_HERE"
   npx.cmd --yes supabase@latest --workdir gateway functions deploy embedding-gateway --project-ref YOUR_PROJECT_REF --use-api
   Remove-Item Env:SUPABASE_ACCESS_TOKEN
   ```

   `--workdir` must point to the folder that contains `supabase/` (`gateway`), not to `gateway/supabase`.

The beta allowance is measured in embedding input tokens. It is a server-controlled cap, not a customer API key or a payment record.

## Extension configuration

Release builds provision the public Supabase project URL and publishable key as extension defaults. Developers can override them in VS Code user settings when testing another Supabase project:

```json
"editorlm.supabaseUrl": "https://your-project.supabase.co",
"editorlm.supabasePublishableKey": "your-publishable-key"
```

Use only the Project URL and the publishable/anonymous key from Supabase **Project Settings → API**. Never use the `service_role` key or database password in VS Code.

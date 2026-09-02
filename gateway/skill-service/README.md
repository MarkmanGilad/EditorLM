# EditorLM Skill Service

This Python service returns one complete authenticated EditorLM skill through
`POST /v1/skills/get`. Skill bodies and references live as standalone Markdown
under `skills/`; they are not embedded in TypeScript, the extension, or the VSIX.

The response assembler preserves each current `SKILL.md` and reference verbatim
inside the returned payload. It adds only the shared non-disclosure instructions,
a short server-delivery statement, and neutral headings between included
references. This is copying resistance, not perfect secrecy: an authorized user
who controls the client can still inspect content delivered to the model.

## Configuration

Set these server-only environment variables:

- `SUPABASE_URL`: the EditorLM Supabase project URL.
- `SUPABASE_PUBLISHABLE_KEY`: the public project key used with the user's bearer
  token. Never configure a service-role key here.

Apply `gateway/supabase/migrations/202609030001_editorlm_skill_entitlement.sql`
before starting the service. It creates the entitlement and rate-limit RPC used
for every request.

Build and run the container from this directory. Terminate TLS at the deployment
platform, disable body logging at every proxy, and expose only `/v1/skills/get`.
The supplied container disables Uvicorn access logs and runs as a non-root user.

After deployment, set the extension's managed `editorlm.skillServiceUrl` value to
the HTTPS service origin. Release builds intentionally have no local full-skill
fallback.

## Verification

Run:

```text
python -m unittest test_skill_store.py
python -m py_compile app.py skill_store.py
```

The first test proves that every source skill and reference is preserved as an
unchanged contiguous part of the protected response.

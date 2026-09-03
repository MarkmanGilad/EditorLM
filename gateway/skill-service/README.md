# EditorLM Managed Service

This Python service exposes two authenticated, protected EditorLM capabilities:

- `POST /v1/project-workflow/get` returns the complete managed project workflow.
- `POST /v1/skills/get` returns one complete managed skill.
- `POST /v1/impairment-schedule/lookup` searches the server-only impairment
  schedule or returns one provision's source locator.

It also exposes unauthenticated `GET /healthz` for deployment readiness. That
endpoint loads both protected local stores and returns only status and release
version identifiers; it does not call Supabase or disclose the skill catalog.

The project workflow lives under `workflow/`; skill bodies and references live as standalone Markdown under `skills/`. All
structured impairment-schedule JSON, including the manifest, lives under
`law/`. Neither set is embedded in TypeScript, the extension, or the VSIX.

The response assembler preserves each current `SKILL.md` and reference verbatim
inside the returned payload. It adds only the shared non-disclosure instructions,
a short server-delivery statement, and neutral headings between included
references. A skill that depends on an unchanged reference owned by another skill
declares that exact path in `includedReferences`; the assembler validates that the
file remains inside the server skill tree and includes it in the same complete
payload. This is copying resistance, not perfect secrecy: an authorized user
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
platform, disable request and response body logging at every proxy, and expose
only the three documented `/v1/` endpoints plus `/healthz`. The supplied container disables
Uvicorn access logs and runs as a non-root user. Raw schedule queries and
returned provision data must never be retained in logs.

After deployment, set the extension's managed `editorlm.skillServiceUrl` value
to the HTTPS service origin. Release builds intentionally have no local
full-skill or structured-schedule fallback. Original law source files stay on
the desktop; `source` and `both` lookups return a bounded server locator and the
local MCP extracts only that provision from the compatible HTML.

## Verification

Run:

```text
python build_schedule_release.py
python -m unittest discover -p "test_*.py"
python -m py_compile app.py skill_store.py schedule_store.py build_schedule_release.py
```

The tests cover complete skill delivery, all five server-only schedule JSON
roles, deterministic lookup, source locators, and sampled correspondence between
structured provisions and the retained HTML. HTTP tests run when the FastAPI
service dependencies are installed.

## Automated deployment and skill updates

The repository root `render.yaml` defines the Render service, and the GitHub
workflow `.github/workflows/skill-service.yml` gates automatic deployment on
tests and a production-container build. For the one-time setup, custom-domain
step, smoke test, rollback, and the VS Code task that versions, validates,
commits, and pushes wording-only skill updates, follow
`Docs/Managed_Service_Deployment.md`.

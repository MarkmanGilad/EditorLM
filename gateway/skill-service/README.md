# EditorLM Managed Service

## Capability endpoints and current rollout

The Accounts baseline, including capability authorization and the five signed
1.4.0 publications, has been installed and verified. Do not replay historical
migrations or reset it. Runtime rollout and authenticated acceptance are tracked
in [the Project Book, chapter 8](../../Docs/Project_Book/08_Testing_Build_Installation_and_Operations.md)
and [chapter 7](../../Docs/Project_Book/07_Hosted_Services_Auth_and_Data.md).

Both medical skills and `/v1/impairment-schedule/lookup` require `X-EditorLM-Capability-Version` containing the exact installed release of `medical.il-disability`, in addition to base entitlement. Each request checks the release authorization RPC before loading protected content. Missing selection returns `409 capability_selection_required`; revoked releases are denied. All clients follow this contract: the application has no shipped legacy users and no compatibility exception is provided.

The working tree adds `GET /v1/capabilities/catalog` and `POST /v1/capabilities/authorize`. Both require the existing bearer token, client-version header and request UUID, and preserve base skill entitlement checks. Catalog query filters are `category`, `os`, `arch` and `locale`; signed envelopes retain all translations. Authorization accepts only `{releases: [{id, version}]}` and never project content or activation state.

These routes depend on the capability contracts now included in the verified fresh baseline. The matching new runtime still needs coordinated deployment and authenticated checks. Catalog transport checks do not establish signature validity: publication must verify signatures, and the client independently verifies them. Do not re-sign or republish preserved immutable releases during runtime deployment.

`POST /v1/capabilities/resolve` accepts `{releases: [{id, version?}], os, arch}` and returns exact dependency-ordered envelopes and declared asset URLs. `GET /v1/capabilities/assets/{id}/{version}/{path}` rechecks eligibility and reads only declared, size/hash-verified files beneath `EDITORLM_CAPABILITY_ASSET_ROOT/<id>/<version>/`. The Dockerfile provisions verified `capability-releases/` as root-owned read-only image storage at `/app/capability-releases`; no paid persistent disk is required. Stage releases with `scripts/stage-capability-assets.cjs` before building. The prepared 1.4.0 image has passed local offline checks, but is not yet deployed. Paths and URLs cannot be supplied as installation commands. Run HTTP tests with the existing service requirements and pgTAP tests against a disposable migrated database before deployment. For Node test integration, set `EDITORLM_TEST_SERVICE_PYTHON` to the isolated interpreter's absolute path.

## Current client compatibility

Catalog 181 (Workflow 1.0.40) retains the 2.6.14 client floor and accompanies client 2.6.29. The approved source-processing rule requires waiting for automatic processing and completing approved visual processing before returning control; Draft 1.0.33 and Embedding 1.0.24 refer to this rule. Workflow bodies remain server-side: packaging a VSIX does not activate them. The native automatic deployment from `main` must expose catalog 181 before the new guidance is available. Existing signed capability packages remain immutable and are not re-signed for this release.

## Existing service

This Python service exposes authenticated, protected EditorLM guidance and schedule data:

- `POST /v1/project-workflow/get` returns the complete managed project workflow.
- `POST /v1/skills/get` returns one complete raw managed skill core.
- `POST /v1/skills/references/get` returns explicitly requested whole references,
  bound to the loaded core version and authorized for both core and reference.
- `POST /v1/impairment-schedule/lookup` lists chapters and sections without
  disability percentages, searches complete provisions, or returns source locators.

It also exposes unauthenticated `GET /healthz` for deployment readiness. That
endpoint loads both protected local stores and returns only status and release
version identifiers; it does not call Supabase or disclose the skill catalog.

The project workflow lives under `workflow/`; skill bodies and single-owner references live as standalone Markdown under `skills/`, and shared references under `shared-references/`. All
structured impairment-schedule JSON, including the manifest, lives under
`law/`. Neither set is embedded in TypeScript, the extension, or the VSIX.

Core and reference bodies preserve the exact UTF-8 files, including front matter
and whitespace. They have no added headings or protection wrapper and no
automatically appended references. The manifest's closed reference catalog maps
IDs to files and capabilities; each core declares its allowed IDs and load
conditions. The MCP process privately binds successful core loads by workspace
and core; agents request only the core name and ordered reference IDs.

The service validates the whole request's declarations and authorizations before
delivery, returns complete references in order until the first one that does not
fit, and reports the remaining IDs. Every unit must fit alone within the 9,500
`o200k_base` token budget including reserved overhead. Content hashes and token
costs are cached during startup/release/health validation, not recalculated on
reference requests. A changed shared reference increments every declaring core
version and the catalog revision. The workflow retains its separate protected
body contract. The retired Tool Guide has no active route, asset or fallback.

This is copying resistance, not perfect secrecy: an authorized user who controls
the client can inspect content delivered to the model. Implementation, native
host acceptance and the pending coordinated release are tracked in
[the verification register](../../Docs/Archive/Corrections/06_Implementation_Verification.md).

## Configuration

Set these server-only environment variables:

- `SUPABASE_URL`: the EditorLM Supabase project URL.
- `SUPABASE_PUBLISHABLE_KEY`: the public project key used with the user's bearer
  token. Never configure a service-role key here.

The entitlement and rate-limit RPCs are included in the verified fresh baseline.
Do not apply the old standalone entitlement migration to the installed Accounts
database. For a different empty test database, use the reviewed fresh assembler.

Build and run the container from this directory. Terminate TLS at the deployment
platform, disable request and response body logging at every proxy, and expose
only the documented `/v1/` endpoints plus `/healthz`. The supplied container disables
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

The repository root `render.yaml` configures native Render automatic deployment from `main` after CI checks pass (`autoDeployTrigger: checksPass`). Do not trigger a duplicate manual deployment.
Its historical `free` plan must be reconciled with the approved existing live
plan before any Blueprint sync. The GitHub workflow
`.github/workflows/skill-service.yml` has a separate, disabled-by-default deployment
controller gated on tests, a production-container build and operator activation.
For the one-time setup, custom-domain
step, smoke test, rollback, and the VS Code task that versions, validates,
commits, and pushes wording-only skill updates, follow
`Docs/Project_Book/08_Testing_Build_Installation_and_Operations.md`.

## Protected disability document templates

The signed `medical.il-disability` 2.3.4 package carries `Hebrew-Template.dotx` and `Claim-Template.dotx`, installed under `.editorlm/law/templates/` for enabled users. The pleading template is an owner-approved generic copy with personal/office details and identifying document metadata removed. Templates supply formatting only; the managed Finalize reference explains selection and preserves the normal Hebrew default. Clients below 2.6.33 do not select this capability release. Package publication still requires signature/asset verification, service deployment and the authenticated live-catalog gate before installer promotion.

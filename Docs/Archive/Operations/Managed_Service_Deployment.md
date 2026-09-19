> **Archived 2026-09-19.** Historical record only; superseded by the Project Book (`Docs/Project_Book/`, Hebrew edition in `Docs/Project_Book_Hebrew/`). Do not implement, plan or cite current behaviour from this document.
> **הועבר לארכיב ב־19.09.2026.** מסמך היסטורי בלבד; ספר הפרויקט (`Docs/Project_Book/`, ובעברית `Docs/Project_Book_Hebrew/`) מחליף אותו. אין לממש, לתכנן או לצטט ממנו התנהגות נוכחית.

# Managed Service Deployment

## Current deployment policy — 2026-09-18

The owner approved automatic deployment of the managed service using Render **After CI Checks Pass**, linked to `main`. Development remains on `codex/rearrange-tools`; a passing PR is merged before production deployment. `render.yaml` records `branch: main` and `autoDeployTrigger: checksPass`. The live setting was saved and verified by reopening the selector: **After CI Checks Pass** is selected; branch remains `main`. Release receipts follow after deployment. The independent GitHub deployment controller remains disabled: do not enable a second deployment writer. No new hosting credential or test-account secret is required by this native integration.

Only managed-service deployment is automatic. The account service, database changes, secrets, hosting plan and client installer publication remain separate. Blueprint Auto Sync stays off; do not sync the historical free-plan declaration over the live paid plan. `/healthz` readiness protects promotion, but native auto-deployment does not provide the disabled controller's authenticated semantic rollback. Authenticated checks and live agent acceptance remain separate verification requirements. Historical receipts below describe their original manual/automatic states.

## Latest deployment — 2026-09-18: Rearrange tools

Native Render auto-deployment succeeded for main commit `93ec3438be8d2ba540dcdfd6649ca1949f0a9b71` after both GitHub workflows passed. Deployment `dep-damgfl8u01pc738t2j70` is successful (GitHub deployment `6521721250`, 09:44:25 UTC). Public verification at 09:45:26 UTC returned health ok, catalog 112, dataset 1.0.0 and HTTP 401 for an anonymous valid skill request. Client 2.2.48 Windows installers are published in the GitHub prerelease. Authenticated read-back and full live-host acceptance remain pending; see [Release 2.2.48](Release_2.2.48.md).

## Earlier deployment — 2026-09-16: coordinated processing and neutral navigation

Commit `8aa5030806f103e47e401f7b2f01f3370c059f54` was pushed to main after explicit owner authorization for the coordinated change set. [CI 35024455093](https://github.com/MarkmanGilad/EditorLM/actions/runs/35024455093) passed both service/container and Windows wording-publisher jobs. Manual exact-commit deployment `dep-dakrbqlbedkc73c7vt3g` on the existing Render service reported **Deploy succeeded | Live**, 32.5 seconds.

At 2026-09-15 21:18:18 UTC (September 16 locally), `/healthz` returned status `ok`, catalog `68` and dataset `1.0.0`; an anonymous POST to `/v1/skills/get` returned HTTP 401. Hosting configuration, Blueprint and deployment triggers were unchanged.

Catalog 68 integrates PPTX/notebook visual processing with task-dependent source navigation: summaries, semantic search, canonical text and original locations have no preferred reading route. Source Processing 1.0.45 and Tool Guide 1.0.24 require client 2.2.9. The compatible local VSIX candidate already exists; this publication did not install it or produce a full installer pair. Local validation and remaining acceptance are recorded in [Plans 15–17 verification](../Document_plan/implementation/16_17_Local_Implementation_Verification.md).

Authenticated catalog-68 body read-back and live Codex/Claude behavioral acceptance remain **pending**. No reusable authenticated read-back runner or supplied test identity was available in this publication session. The earlier catalog-63 authenticated results below do not verify catalog 68. Complete the protected smoke procedure and dedicated-project client acceptance before claiming end-to-end verification.

## Earlier deployment — 2026-09-14: PPTX interim protection

Commit `40168b34c9e85ec45b359f9a3f6bbee01a7e0d55` was pushed to main and manually deployed as `dep-dak5cndg1s2s7389r5og`: **Deploy succeeded | Live**, 31.6 seconds. [CI 34891837863](https://github.com/MarkmanGilad/EditorLM/actions/runs/34891837863) passed service/container and Windows publisher jobs; 126 local service tests passed. Hosting settings and client installers were unchanged.

At 2026-09-14 20:18 UTC, health returned catalog 63, dataset 1.0.0 and status ok; anonymous skill access returned 401. Authenticated Source Processing reads through the existing extension connection in both Codex and Claude Code host contexts matched version 1.0.40, minimum client 2.1.11 and actual body SHA-256 `61d44075eae9a36489714f4e059abbbe201964753afd1a8a64006f819ae31643`. Request IDs and expiry were also checked. The complete payload matched the committed text with LF line endings. This is delivery verification, not behavioral acceptance.

The 126-word PPTX reference reports processing as partial, prevents completed-source embedding in guidance and warns that an old complete flag does not prove visual coverage. The visual contract, rendering and computed completion gate remain implementation work in 16+17.

## Earlier deployment — 2026-09-14

Plan-15 commit `7e2c399872638a1254ab64defa04237200000ee8` is **Deploy succeeded | Live** as `dep-dajvv7h5efls73ai9ee0` (30.2 seconds). [CI 34853339034](https://github.com/MarkmanGilad/EditorLM/actions/runs/34853339034) passed both required jobs before manual exact-commit deployment; the automatic deployment job stayed disabled. `/healthz` returned `status: ok`, catalog `62`, dataset `1.0.0`; unauthenticated skill access returned HTTP 401.

The owner explicitly authorized commit, push and publication after implementation review. At publication, Codex/Claude behavioral acceptance and authenticated content read-back were pending; the later core read-back is recorded below. No dedicated smoke identity was configured. Publication does not claim those gates passed. Hosting configuration, environment and plan were unchanged. Pre-existing local PPTX guidance and future plans were excluded; deployed Source Processing remains 1.0.39. No new installer was built.

### Authenticated catalog-62 read-back — 2026-09-14 20:14 UTC

The existing authenticated extension connection completed 12 managed-service reads: Workflow, Windows Tool Guide, Draft, Plan, Review and Source Processing in both Codex and Claude Code host contexts. Bodies matched commit `7e2c399872638a1254ab64defa04237200000ee8` with LF line endings; each response's actual body SHA-256, version, minimum client version, request ID and future expiry were checked. No bearer token or protected body was printed, and no source documents were read. This verifies core guidance delivery, not agent behavior or the full medical-entitlement/schedule smoke matrix.

Verified versions: workflow 1.0.16; guide 1.0.22; Draft 1.0.11; Plan 1.0.13; Review 1.0.16; Source Processing 1.0.39; minimum client 2.1.11. The checker now includes the four readiness/processing skill bodies and permits only exact local text or its CRLF-to-LF representation, while verifying the actual wire-body digest.

Catalog 63 / Source Processing 1.0.40 was subsequently deployed and verified as recorded above. Local service tests pass; the rule reports PPTX as partial until managed visual coverage exists, including the limitation of historical complete records.

## Earlier deployment — 2026-09-12

Release 2.2.5 commit `68cafb3e022e76fbfb578baeb3164c1c72c33d5e` is **Deploy succeeded | Live** as `dep-dai7u68jo6nc73bp8u60` (30.1 seconds). [CI 34653526780](https://github.com/MarkmanGilad/EditorLM/actions/runs/34653526780) passed both required jobs before the manual exact-commit deployment; the automatic deploy job remained disabled. `/healthz` reports `status: ok`, catalog `60`, dataset `1.0.0`; unauthenticated skill access returns 401.

Evidence Packet 1.0.7 supports separate rows sharing source pages and requires client 2.2.5. Compatible Windows, macOS and VSIX packages were built and verified before deployment; hashes and checks are in [Release 2.2.5](Release_2.2.5.md). No hosting configuration or installed user-project files changed. Authenticated content read-back and actual user-project acceptance remain pending; use the protected smoke procedure below with a supplied test identity.

## Earlier deployment — 2026-09-12

Managed-guidance commit `6b348e93dde4a020f100f0b84d77c352f2d8608d` was pushed to `main` and manually deployed as `dep-dai7chgae00c73fiboo0`. [CI 34650681812](https://github.com/MarkmanGilad/EditorLM/actions/runs/34650681812) passed both the service/container and Windows wording-publisher jobs; the disabled deployment job was skipped. Render reports the exact commit **Deploy succeeded | Live**, with a 30.3-second deployment duration.

`https://skills.editorlm.com/healthz` returned `status: ok`, catalog `59` and dataset `1.0.0`. An unauthenticated POST to `/v1/skills/get` returned HTTP 401. Source Processing is version `1.0.39`; Medical Evidence Classification is `1.1.21`. This is a server-guidance update, not a new client installer. No hosting settings, environment, plan, Blueprint or automatic deployment triggers were changed.

Authenticated content read-back remains **pending**: no dedicated smoke identity was configured in the local environment and no test-account access token was supplied. Public health and the exact deployed commit do not substitute for that check or behavioral acceptance. Use the existing hidden-input smoke procedure below before treating authenticated content delivery as verified.

## Previous deployment — 2026-09-11

Managed-guidance commit `4e377a7c0a6e531f6a209489fd485d2019178e6a` is Live after manual deployment `dep-dai5vdrm8hqs73eg9480`. [CI 34642416522](https://github.com/MarkmanGilad/EditorLM/actions/runs/34642416522) passed, Render reports the exact commit Live, and `/healthz` reports catalog 58 and dataset 1.0.0. Authenticated skill, workflow and tool-guide read-back remains pending; run it before behavioral acceptance. The previous baseline is retained below for audit.

## Previous deployment baseline — 2026-09-10

EditorLM's protected skill, workflow, tool-guide, capability and impairment-schedule
service is the Docker service `editorlm-managed-service` on Render (`0.5c-512mb`,
Frankfurt, service `srv-dach3sifngtc73dfthc0`), served at the stable origin
`https://skills.editorlm.com`. It is Live at commit `3c720a0912bba6199a5f849327b1919b5b16d763` (2.2.1); `/healthz` reports
`skillCatalogRevision 55` and `datasetVersion 1.0.0`, and unauthenticated requests
are refused with HTTP 401. Manual deployment `dep-dahbtelbedkc73a0qh4g` succeeded on 2026-09-10 after [release CI](https://github.com/MarkmanGilad/EditorLM/actions/runs/34488998207) passed. Public health and unauthenticated rejection were verified; the full authenticated content check remains pending because no test-account token was supplied for this run. The extension ships that origin as the default of
`editorlm.skillServiceUrl`; testers configure no hostname or key.

The service holds only `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` in Render's
environment — never a Supabase service-role key. Protected skill bodies, law JSON
and the signed capability releases (five each at 1.4.0 and 2.1.0) (`gateway/skill-service/capability-releases/`,
copied by `scripts/stage-capability-assets.cjs` and included read-only in the image
at `/app/capability-releases`) are excluded from the extension package. `/healthz`
is public but returns only status and release identifiers; every functional
endpoint is authenticated.

Deployment triggers are all off: the service's Auto-Deploy is **Off**, the
Blueprint's Auto Sync is **No**, `render.yaml` keeps its direct trigger off, and
the CI deployment controller is disabled. Deployment is a manual, owner-approved,
exact-commit action in the Render dashboard.

The separately approved account website (`editorlm-account-service`, Render Free,
`render-accounts.yaml`) is documented in [Beta Operating Controls](../Accounts_and_Billing/06_Beta_Operations.md#account-service-hosting).

## Deploying a reviewed change

1. Push development changes to their branch and open a PR into `main`. Require successful applicable GitHub checks before merging; preserve the development branch.
2. Render's **After CI Checks Pass** integration deploys eligible `main` commits that change the managed-service root. Verify the exact deployed commit and Live state. Do not issue a parallel manual deploy or enable the independent CI controller.
3. Verify `/healthz` catalog/dataset identifiers, anonymous rejection, then the authenticated post-deployment check below. A successful build is not behavioral acceptance.
4. For a semantic failure, use the existing rollback operation and investigate. A dashboard rollback or specific-commit deployment can disable native auto-deployment; verify and deliberately restore the approved setting after recovery.
5. Client installers, account-service changes and database migrations follow their separate release procedures. Blueprint sync remains disabled because its declared compute plan differs from the live service.

### Authenticated post-deployment check

Use a local checkout matching the deployed release, with the managed-service Python
dependencies available. Run **EditorLM: smoke deployed managed service**, or:

```powershell
./scripts/smoke-managed-service.ps1 -MedicalCapabilityVersion 2.1.0 -PythonPath ./.test-runtime/Scripts/python.exe
```

The wrapper asks for a test-account access token with hidden input and passes it
only through a private child-process pipe; never put the token in chat, an argument
or a file. The checker (`gateway/skill-service/smoke_service.py`) accepts only
`https://skills.editorlm.com`, refuses redirects, reads the client version from
`package.json`, bounds response sizes and waits, and prints only a concise result
or fixed failure code. Its sixteen requests verify the exact health catalog and
dataset versions; workflow and Windows tool guidance for Codex and Claude Code,
each with core-only and medical-enabled context, with exact bodies, versions,
request IDs, expiry, digests and package context; Project Subject, Draft, Plan, Review, Source Processing and a medical skill body;
and a fixed schedule lookup whose entire deterministic response matches the local
law store. The test account must have base-skill and medical entitlement; normal
rate counters apply. The checker changes no account state, performs no embedding
and submits no project data.

## Publishing a skill wording update

1. Edit Markdown under `gateway/skill-service/skills/` or `gateway/skill-service/workflow/WORKFLOW.md`.
2. Optionally run **Tasks: Run Task → EditorLM: validate managed service**.
3. Run **Tasks: Run Task → EditorLM: publish server skill changes** and enter a short commit message.

The publisher (`scripts/publish-server-skills.ps1`) requires `main` tracking
`origin/main`, one matching fetch/push destination, an empty index and HEAD equal
to the freshly fetched remote before versioning. It increments changed
skill/workflow versions and the catalog revision, validates payloads, runs the
service tests, stages only the allowed Markdown and manifest (LF output on
Windows, original bytes restored on failure), re-verifies the staged tree and
remote, and pushes the single immutable commit to `refs/heads/main` without tag
following. A rejected or uncertain push keeps the local commit; inspect the remote
before retrying. The final message confirms only the Git push — the manual Render
deployment and the authenticated check still follow. Fourteen isolated Windows
scenarios cover the publisher against disposable local bare remotes.

The wording publisher does not accept `tool-guide/TOOL_GUIDE.md`, Python service
tests or other service files, and it does not version `projectToolGuide`. A change
set containing any of those files must use the normal reviewed development commit
and push flow; Render deployment and authenticated read-back remain separate.

Service-code, law-data, Blueprint, dependency and database changes go through the
normal reviewed development and release flow, not the wording publisher.

## Rollback and failure handling

- A new container that fails `/healthz` is not promoted; Render keeps the previous healthy instance.
- For a semantic problem that passes health, use Render's **Rollback** to a previous build, then correct the source in Git. Dashboard rollback disables automatic deployment (already off) until re-enabled.
- Never edit skill files inside a running container; Git plus the manifest are the release source of truth.
- Health validates the core store; missing optional medical data reports the dataset as unavailable without disabling core workflows, which is why the authenticated check is required.
- A container rollback cannot undo ledger or schema changes.

## Automated deployment components — not activated

`.github/workflows/skill-service.yml` contains a locally tested, disabled-by-default
deployment controller. The job and the Python entry point both require the repository
variable `EDITORLM_MANAGED_DEPLOY_ENABLED` to equal `true`; it is unset. Components:

- `deployment_guard.py` — verifies the previous immutable release before any deployment, verifies a candidate after it is live, and rolls back only its own confirmed failed candidate to the previously verified build; observation timeouts never start, cancel or roll back a deployment; writes are never retried blindly.
- `deployment_snapshot.py` — exports only the committed manifests, skills, workflow/tool guidance and law data through read-only `git archive`, rejecting traversal, links, duplicates and overflows.
- `deployment_smoke.py` — authenticates a separately provisioned, UUID-pinned, verified active **non-admin** test account, rejects privileged keys, and closes only its own session.
- `deployment_render.py` — targets only the existing service in its known workspace, checks repository/branch/root/Docker/health/region/instance/plan and that automatic deploys are disabled, scans bounded paginated history, and performs one immutable deploy POST or one rollback POST; an uncertain write is never retried.
- `deployment_main.py` — requires the enable flag, this repository, a main-branch push or manual run, a clean checkout of the exact SHA, and passing service/container and Windows publisher jobs; uses separate HTTP clients per origin and prints only bounded codes and validated IDs.

Forty-six local deployment tests and the real local Auth/PostgREST smoke-session
test cover these boundaries. Before activation: provision the dedicated smoke
identity with core and medical entitlement (never the owner's administrator
account and never by enabling public signup); place `EDITORLM_RENDER_API_KEY`,
`SUPABASE_PUBLISHABLE_KEY`, `EDITORLM_SMOKE_USER_ID`, `EDITORLM_SMOKE_EMAIL`,
`EDITORLM_SMOKE_PASSWORD` and the variables `EDITORLM_MANAGED_RENDER_PLAN`
(`0.5c-512mb`) and `EDITORLM_MANAGED_MEDICAL_VERSION` (`1.4.0`) in the protected
`managed-service-production` environment; reconcile `render.yaml`; confirm the
previous release passes the full authenticated check and Render retains its rollback
build; and perform a controlled hosted deploy/rollback rehearsal. During a controller
run never start a manual deploy, change configuration or resync a Blueprint, and
avoid manual GitHub cancellation; on a timeout or uncertain write inspect the
service and the logged deployment handle before retrying. A semantic rollback that
restores the old build intentionally leaves the release job red.

Wire contracts follow Render's [public OpenAPI specification](https://api-docs.render.com/openapi/render-public-api-1.json);
[API rollback](https://api-docs.render.com/reference/rollback-deploy) does not disable
automatic deployment as a dashboard rollback does ([Render rollbacks](https://render.com/docs/rollbacks)).

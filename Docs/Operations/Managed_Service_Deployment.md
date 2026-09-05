# Managed Service Deployment

## Chosen path

EditorLM's protected skill and impairment-schedule service remains the existing
Docker service on Render. `render.yaml` now keeps Render's direct automatic
deployment trigger off. `.github/workflows/skill-service.yml` contains
a locally tested, **disabled-by-default** deployment controller with authenticated
verification and rollback. These must not be enabled as competing controllers.
No live deployment or configuration change was made while adding this code.

The 2026-09-05 dashboard observation shows the existing service already uses
`0.5c-512mb`, Frankfurt, at revision
`d7355ab324d2246964c1cdf2d9f36311f21d1543`. The checked-in `render.yaml` still says
`free`: this is configuration drift, not authorization to downgrade the live service.
Do not resync that Blueprint during the Accounts rollout without reconciling it.
The separately approved Free account service uses `render-accounts.yaml`; the
owner's screenshot shows it Live at `ddd1c6e`, and its public Render-hostname
health check passes. The owner-approved custom-domain CNAME and certificate-checked
HTTPS health response now pass against public DNS and this machine's ordinary
resolver. The owner configured the HTTPS Site URL/general
redirect and reports removing the old VS Code redirect. Account-flow checks remain
pending. Owner screenshots also confirm the account Blueprint's Auto Sync **No /
Sync paused** and service Auto-Deploy **Off**. After refreshing the domain row,
the owner reports **Verified**; no Blueprint sync was required for that check.
This split leaves the existing managed
service unchanged.

Later on 2026-09-05, the owner approved changing only the existing managed service's Auto-Deploy
from **After CI Checks Pass** to **Off**. The saved value was observed, and the
owner's post-reload screenshot confirms **Off**. The service remained **Live** at
the displayed `d7355ab` revision. The owner's next screenshot showed Blueprint
**Auto Sync = Yes**. With separate approval, changed it to **No** and saved;
after reload the dashboard shows **No** and **Sync paused**. Both automatic
triggers are now disabled. The checked-in trigger also matches **Off**, with a
regression check against reintroducing a competing legacy trigger. No Manual sync
or deployment was started. The YAML's historical plan still needs reconciliation
before any later approved sync or controller activation.

## One-time deployment

### Approved Accounts runtime bootstrap (2026-09-05)

After explicit owner approval, manual exact-commit deployment
`dep-dae7asou01pc73dct2h0` succeeded on the existing managed service at
`558c1a4be20a295b89371204b9b484329c4c2ff4`. Public health matches catalog revision
`25` and dataset `1.0.0`; unauthenticated skill requests are denied with HTTP 401.
The matching Supabase Edge function is active at version 13, JWT verification
unchanged, with its API-downloaded runtime files matching reviewed local hashes.

No hosting-plan, environment, Blueprint or automatic-trigger change was made;
the automatic controller remains disabled. This replaces the older live runtime
described above but does not establish authenticated smoke, mail, embedding or
Windows release acceptance. The owner later separately approved first beta
signup/2M-grant activation; its audited receipt is verified and checkout remains
disabled. See the
[execution record](../Accounts_and_Billing/04_Execution_Evidence.md) for exact
preflight/postflight evidence and the remaining separately approved pilot gate.

### Capability release 1.4.0 preparation (2026-09-04)

Five production-key-signed releases are prepared under `release/capabilities-1.4.0/`:
core, Codex, Claude Code, medical expertise, and French OCR. The publication SQL was
generated only after signature and asset verification. The owner-executed fresh
database replacement and post-cutover checks now confirm preservation of all five
hosted envelopes, statuses and original timestamps; see
[Fresh Database Deployment](../Accounts_and_Billing/07_Fresh_Database_Deployment.md).
`scripts/stage-capability-assets.cjs` copies only declared verified assets and public
envelopes into `gateway/skill-service/capability-releases/`; the Dockerfile includes
them at `/app/capability-releases`, root-owned and read-only to the non-root service.
This uses immutable image storage on the existing plan, not a paid persistent disk.
Never add a private key or portable key backup to this directory.

The earlier local image `editorlm-managed-service:1.4.0` built successfully. Its health check,
five declared asset hashes, non-root identity and read-only storage passed with
network disabled. This is historical local evidence, not current production
deployment evidence. No local Docker operation is needed for the current checks.

The Accounts rollout now uses the reviewed, atomic fresh baseline containing all
eight modules and the five verified releases. Do not replay the historical migration
chain or the earlier standalone publication steps. Follow the linked deployment
procedure, including exact-target teardown approval, preserved release status,
disabled signup and coordinated service/gateway rollout. Run authenticated smoke
tests with an entitled test account and exact medical version `1.4.0`, then evaluate
native Windows host discovery before distribution.

The existing Render service and stable `https://skills.editorlm.com` origin are already
in place. The extension ships that origin; do not create a duplicate service or ask
testers to configure a platform hostname. The managed service retains only
`SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY`, never a Supabase service-role key.
Render builds the reviewed service directory; protected skill bodies and law JSON
remain excluded from the extension package.

### Authenticated post-deployment check

Use a local checkout matching the intended deployed release, with the managed-service
Python dependencies already available. The checker never installs tools, changes
account state, performs embedding or submits project data. Normal authenticated
service-rate counters still apply; the test account must have base-skill and medical
package entitlement. No such live check can pass while Auth has no test users.

Run **EditorLM: smoke deployed managed service**, or use an existing explicit runtime:

```powershell
./scripts/smoke-managed-service.ps1 -MedicalCapabilityVersion 1.4.0 -PythonPath ./.test-runtime/Scripts/python.exe
```

The wrapper asks for the test-account access token with hidden input and sends it
only through a private child-process pipe. It clears its temporary BSTR and disposes
the secure string; it does not claim guaranteed erasure of managed-memory strings.
The checker accepts only `https://skills.editorlm.com`, refuses redirects, reads the
client version from `package.json`, bounds response sizes/network waits, and prints
only a concise result or fixed failure code. Do not put the token in chat, an argument
or a file. Direct Python execution also uses hidden input and refuses an echo fallback.

The twelve requests verify:

- Exact health catalog and medical dataset versions, not just `status: ok`.
- Workflow and Windows tool guidance for both Codex and Claude Code, each with
  core-only and medical-enabled context; exact bodies, versions, request IDs,
  expiry, digests and accepted package context must match the local release.
- A core skill and a medical skill, including their complete body/digest contracts.
- A fixed schedule lookup whose **entire deterministic response** matches the local
  law store. A non-empty result or an original-HTML hash alone is insufficient.

The real-route local tests also corrupt these responses and exercise redirects,
timeouts, oversized bodies, missing entitlement and unavailable medical data. They
prove the checker detects those faults; they do not prove hosted delivery. The
checker is also reused by the opt-in deploy/rollback job below. Its manual entry
point remains available independently of that job.

### Automated deployment components — not activated

The following components are implemented, wired together and tested locally.
The workflow is **not activated or hosted-verified**:

- `deployment_guard.py` verifies the previous immutable release before any
  deployment, verifies a candidate after it becomes live, and requests rollback
  of only its own failed candidate to the previously verified build. A failed
  build that leaves the previous service live is verified without another write.
  A rollback is itself observed and smoke-tested; recovery leaves the release
  check failed. A competing deployment/configuration change prevents replacement
  of somebody else's work. Transient status reads retry the same handle; a timeout
  retains that handle for inspection and never starts, cancels or rolls back a
  deployment merely because observation failed. Writes are never retried blindly.
- `deployment_snapshot.py` exports only the required committed manifests, skills,
  workflow/tool guidance and law data using read-only local Git archive. It never
  checks out another revision or executes its code. Dirty checkout files are not
  the rollback expectation. Extraction rejects traversal, links, duplicates,
  unexpected paths and size/count overflows, and removes only its temporary copy.
- `deployment_smoke.py` authenticates a separately provisioned, UUID-pinned,
  verified active test account. It requires the authoritative non-admin denial,
  rejects privileged Supabase keys, keeps credentials out of URLs/shared client
  headers, and closes only its newly created session. It neither signs up users
  nor changes entitlements, performs embedding or sends email. Provisioning this
  dedicated identity and placing credentials in the protected CI environment
  require operator approval; never reuse the owner's administrator account.
- `deployment_render.py` targets only the existing service
  `srv-dach3sifngtc73dfthc0` in its known workspace. It checks repository, branch,
  root directory, Docker/health configuration, Frankfurt region, one instance,
  approved existing plan and automatic deploys disabled. It does not change any
  setting. Paginated deployment history must identify one live release and no
  pending deployment; unknown states, repeated pages or the 20-page safety limit
  stop the job. API credentials stay on Render's origin, with no redirects.
  An uncertain POST, including a queued `202` without a documented handle, is
  never retried. A malformed successful response retains a valid returned handle
  for inspection when available.
- `deployment_main.py` requires the explicit enable flag, this GitHub repository,
  a main-branch push/manual workflow and a clean checkout of that exact SHA.
  Candidate assets are checked before hosted reads or writes. It uses separate
  HTTP clients for Render, Supabase and the managed service, and prints only
  bounded failure codes and validated deployment IDs/SHAs, never raw exceptions.
  The job requires both service/container and Windows publisher tests to pass.
  Main runs and the production deployment group never cancel an in-flight run
  because of a newer push. No deployment secrets are provided to dependency
  installation, test jobs or pull-request code.

Forty-six local deployment tests cover these boundaries, including the actual
HTTP adapter plus state machine through candidate failure and verified rollback.
The complete managed-service suite has 103 passing tests. The real local Auth/
PostgREST acceptance test also verifies password-session acquisition, non-admin
access, refusal after admin promotion, unchanged credit ledger and survival of
another live session for the same account. Hosted execution remains unverified.

### Activation and operator recovery

Before enabling the job:

1. Finish the coordinated account/Edge rollout and explicitly provision a
   dedicated verified, active, non-admin test identity with core and medical
   entitlement. Do not enable public signup merely to create that identity.
2. Obtain approval for the hosting credential, test-account credentials and their
   placement in GitHub's protected `managed-service-production` environment.
   Restrict that environment to reviewed main releases and the required operator
   approval. Never use the owner's administrator session or a Supabase service key.
3. Reconcile `render.yaml` with the actual approved live plan. Service Auto-Deploy
   is **Off** and Blueprint Auto Sync is **No**, verified on 2026-09-05; recheck
   both before activation and keep competing automatic triggers disabled.
   The adapter compares an expected plan but never upgrades, downgrades or resyncs
   it. The checked-in historical Free plan is still unreconciled; its automatic
   deployment trigger is already off.
4. Confirm the previous release passes the full authenticated check, its Git
   objects are available, and Render still retains its rollback build. Old
   incompatible releases require a separately approved coordinated bootstrap;
   there is no bypass-baseline or rebuild-the-old-commit fallback in this job.
5. Perform the controlled hosted deployment/semantic-rollback rehearsal before
   treating unattended publication as accepted. Local tests are not this evidence.

The repository variable `EDITORLM_MANAGED_DEPLOY_ENABLED` must remain unset or
`false` until these gates are approved. The job and Python entry point both
require the exact value `true`. The protected environment then supplies:

| Setting | Location / purpose |
| --- | --- |
| `EDITORLM_MANAGED_RENDER_PLAN` | Variable: independently checked existing plan; last dashboard observation was `0.5c-512mb`. |
| `EDITORLM_MANAGED_MEDICAL_VERSION` | Variable: entitled published version used by both baseline and candidate checks; currently `1.4.0`. |
| `EDITORLM_RENDER_API_KEY` | Secret: approved Render credential; not a deploy-hook URL. |
| `SUPABASE_PUBLISHABLE_KEY` | Secret storage: the existing public client key; privileged keys are rejected. |
| `EDITORLM_SMOKE_USER_ID`, `EDITORLM_SMOKE_EMAIL`, `EDITORLM_SMOKE_PASSWORD` | Secrets: pinned dedicated identity, not an administrator. |

The three origins are fixed in code; there is no arbitrary service/URL argument.
The controller verifies managed content, not database migrations, package-download
delivery, email, embedding charges or the account website. Those keep their own
release checks. A future medical-version change must consider baseline entitlement
and compatibility too, not merely edit the variable until a check turns green.

Do not start a manual Render deploy, change configuration or resync a Blueprint
during a controller run. Render exposes no atomic compare-and-swap across the
read/check/write sequence; the job rechecks observed ownership but cannot prevent
an external operator acting between requests. Avoid manual GitHub cancellation.
The job has a 70-minute ceiling; a killed runner cannot execute recovery code.

On a timeout, uncertain write, interruption or job timeout, inspect the fixed
Render service and any logged deployment handle **before retrying**. Do not launch
a replacement simply because the previous job is red. A semantic rollback that
restores and verifies the old build also leaves the release job red, intentionally.
The operator must distinguish recovered production from a successfully released
candidate. Missing rollback artifacts or failed recovery require intervention;
the tool never quietly rebuilds a different image or claims recovery from health
alone. Provider/environment/secret changes require their own review; this is not
a database or credential rollback mechanism.

Wire contracts were checked against Render's [public OpenAPI specification](https://api-docs.render.com/openapi/render-public-api-1.json).
In particular, [API rollback](https://api-docs.render.com/reference/rollback-deploy)
does not disable automatic deployment as a dashboard rollback does; see
[Render's rollback behavior](https://render.com/docs/rollbacks). This is why the
single-controller check is required before any automated write.

Render stores the two environment values. They are not committed, copied into the image,
or re-entered during ordinary deployments. `/healthz` is public but returns only status
and release version identifiers. All functional endpoints remain authenticated.

## Publishing a future skill wording update

1. Edit one or more Markdown files under `gateway/skill-service/skills/`.
2. In VS Code, run **Tasks: Run Task → EditorLM: validate managed service** if an early
   check is useful.
3. Run **Tasks: Run Task → EditorLM: publish server skill changes** and enter a short
   commit message.

The publisher accepts skill/workflow Markdown changes. Before changing a version,
it requires `main` tracking `origin/main`, one matching fetch/push destination, an
empty index, and HEAD exactly equal to the freshly fetched remote main. Earlier
unpushed commits, a stale/behind checkout, another branch or detached HEAD stop
publication. Resolve these through the normal development flow; no auto-rebase,
reset or force-push is performed.

It increments changed skill/workflow versions and the catalog version, validates
complete payloads/references, runs the service tests and stages only the allowed
Markdown and manifest. Before pushing, it verifies the exact staged tree, the
single new commit's parent, unchanged destination and refreshed remote state.
The push names that immutable commit and `refs/heads/main` explicitly, overriding
default push refspecs and disabling automatic tag following. Concurrent index,
hook or remote changes stop the operation. A rejected or uncertain push retains
the local commit; inspect the remote before retrying, never blindly re-version.

Manifest output uses LF on Windows too; a preparation-validation failure restores
the original manifest bytes. The final publisher message confirms only the Git
push, not deployment or service health. CI/Render and the authenticated smoke
check must still be inspected.

Service-code, law-data, Blueprint, dependency, or database changes continue through the
normal reviewed development and release flow. This prevents the convenient wording-update
path from silently publishing broader infrastructure changes.

## Rollback and failure handling

- If the new container does not pass `/healthz`, Render keeps the previous healthy
  instance.
- For a semantic problem that passes health checks, use Render's **Rollback** action to
  redeploy a previous build, then correct the skill in Git. Dashboard rollback disables
  automatic deployment until it is re-enabled.
- Do not edit skill files inside a running container. Its filesystem is ephemeral and Git
  plus the manifest are the release source of truth.
- Health validates the core store. Missing optional medical data does not disable core
  workflows: health reports its dataset as unavailable. The authenticated smoke task
  is therefore required to verify the intended complete release and Supabase access.

## Verification and remaining pipeline gates

The publisher's wrong-branch and earlier-unpushed-commit defects are fixed. Fourteen
Windows acceptance cases execute the actual PowerShell publisher and release
preparer against disposable local bare remotes. They cover stale tracking refs,
divergent state, unexpected destinations/staging/code, configured branch/tag pushes,
commit-hook changes, a concurrent remote update and rejected-push recovery. No
production repository or network is used. CI has a separate Windows job; normal
Windows `npm test` also runs these checks. Python tests cover LF output and exact
manifest-byte restoration after validation failure.

The deployment controller, Render adapter, private smoke identity and immutable
Git snapshots are locally tested and wired behind an explicit enable flag.
Protected CI configuration, authenticated hosted execution, semantic rollback
rehearsal and live/local plan drift remain separate deployment gates. The checker reads the actual
`package.json` version; the former hardcoded smoke version is no longer an issue.

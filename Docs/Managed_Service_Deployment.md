# Managed Service Deployment

## Chosen path

EditorLM's protected skill and impairment-schedule service is deployed as the existing
Docker service on Render. `render.yaml` is the infrastructure definition and
`.github/workflows/skill-service.yml` is the deployment gate. Render watches only the
service directory, waits for the GitHub check to pass, builds a new instance, requires
`/healthz` to succeed, and then replaces the running instance.

The checked-in Blueprint starts with Render's `free` plan so the first deployment and
integration test do not create a paid service implicitly. Free instances sleep after 15
minutes without traffic and can take about one minute to wake. Before an external beta,
change `plan` in `render.yaml` to `0.5c-512mb` or another approved paid plan and review the
current Render price.

## One-time deployment

1. Sign in to Render and choose **New → Blueprint**.
2. Connect the GitHub repository `MarkmanGilad/EditorLM`, branch `main`, using the root
   `render.yaml` file.
3. When prompted, set `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` to the same values
   provisioned in `package.json`. Never use a Supabase service-role key.
4. Apply `gateway/supabase/migrations/202609030001_editorlm_skill_entitlement.sql` to the
   production Supabase project if it has not already been applied. Treat database
   migration approval as a separate manual action.
5. Deploy the Blueprint. Render builds from `gateway/skill-service/Dockerfile`; no skill
   body or law JSON is copied to the extension package.
6. Run the VS Code task **EditorLM: smoke deployed managed service**. Enter the HTTPS
   Render origin and a real entitled test-account access token when prompted. The token is
   read as a secure value and is not placed in a command or file. The smoke test checks
   health, authenticated skill loading, the returned body digest, and impairment-schedule
   lookup.
7. Add a stable custom domain such as `skills.<owned-domain>` in Render and configure its
   DNS record. After TLS is active, put that stable origin in
   `editorlm.skillServiceUrl`'s default value and build the client release. Installed
   clients must never depend permanently on the temporary `onrender.com` hostname.

Render stores the two environment values. They are not committed, copied into the image,
or re-entered during ordinary deployments. `/healthz` is public but returns only status
and release version identifiers. Both functional endpoints remain authenticated.

## Publishing a future skill wording update

1. Edit one or more Markdown files under `gateway/skill-service/skills/`.
2. In VS Code, run **Tasks: Run Task → EditorLM: validate managed service** if an early
   check is useful.
3. Run **Tasks: Run Task → EditorLM: publish server skill changes** and enter a short
   commit message.

The publisher accepts only skill Markdown changes. It automatically increments the patch
version of every changed skill and the server catalog version, validates every complete
payload and reference, runs the service tests, stages only the skill tree and manifest,
commits, and pushes. It refuses unrelated service-code changes or pre-existing staged
files. The push starts GitHub CI; Render deploys only after that check passes.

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
- A health check validates that both local protected stores can load. The authenticated
  smoke task is still required because it also tests Supabase entitlement and both public
  API contracts.

## Review findings (2026-09-03)

Verified against `scripts/publish-server-skills.ps1`, `scripts/validate-skill-service.ps1`,
`scripts/smoke-managed-service.ps1`, `.github/workflows/skill-service.yml`, and the
service source. No code was changed.

### Confirmed working

- `/healthz` loads a real skill and both stores, raises 503 on failure so Render's health
  gate behaves, and returns only status and version identifiers.
- The smoke task exercises both endpoints, recomputes the SHA-256 independently, checks
  the returned request ID, enforces HTTPS by parameter validation, and zeroes the token
  buffer.
- The publisher refuses to start with anything already staged, checks whitespace, stages
  only the skill tree and manifest, verifies nothing else was staged, and fails when there
  is nothing to publish. `release_skill.py` writes only `manifest.json`, so the staged set
  covers everything it changes.
- The workflow pins Python 3.12 to match the container, regenerates the schedule release
  and fails on any diff — which catches a stale committed artifact — and builds the
  container so a broken Dockerfile cannot reach deployment.

### 1. Continuous integration does not actually gate Render

"Chosen path" states that Render waits for the GitHub check to pass. Nothing in the
repository establishes that. `.github/workflows/skill-service.yml` has no deployment step
and no Render integration, and waiting for a CI check is a Render dashboard setting that
no checked-in file can express.

If that setting is not enabled, Render deploys on push in parallel with CI and a failing
test does not stop the deployment. The failure mode is quiet: the workflow file exists, so
the pipeline looks configured.

**Missing from "One-time deployment":** a step that enables the Render option to wait for
the GitHub check, and a verification that it is active — for example by pushing a
deliberately failing test on a branch and confirming no deployment starts.

### 2. The publisher does not check the branch

`publish-server-skills.ps1` runs `git push` on whatever branch is checked out, while both
the workflow and Render act on `main` only. A developer on another branch still receives
the closing message that GitHub tests now gate the automatic Render deployment, although
nothing reached `main` and nothing will deploy. The message is most misleading in exactly
the case that needs a warning.

### 3. `git push` also publishes earlier unpushed commits

This section states that the publisher refuses unrelated service-code changes. That holds
for the commit it creates, not for what the push delivers: `git push` sends every pending
commit on the branch. A developer holding an earlier local commit that touched `app.py`
would ship it through the wording-update path, which is the outcome this path exists to
prevent.

### 4. The smoke task hardcodes the client version

`smoke-managed-service.ps1` sends `X-EditorLM-Client-Version: 1.3.2` as a literal. The
manifest currently requires a minimum of `1.3.0`, so it passes today, but the service
validates version compatibility and the literal drifts silently in both directions: a
skill release raising the minimum above 1.3.2 fails the smoke test while real clients are
fine, and the test never exercises the version actually being shipped. Read the value from
`package.json` instead.

### Not verified

`render.yaml` is at the repository root, which was not available to this review. Three
statements in this document therefore remain unchecked: that the Blueprint starts on the
`free` plan, that the watched path is limited to the service directory, and that the
health-check path is configured.

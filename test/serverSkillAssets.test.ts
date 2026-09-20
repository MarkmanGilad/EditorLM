import assert from "node:assert/strict";
import { access, mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { restoreEditorLmWorkflowDefaults } from "../src/project/projectInitializer.js";
import { initializeTestProject as initializeProject } from "./projectFixture.js";

test("summary-waiver guidance keeps required-source gates and tool-owned policy metadata", async () => {
  const base = "gateway/skill-service";
  const [corpus, processing, workflow, records] = await Promise.all([
    "skills/source-processing/references/corpus-map.md", "skills/source-processing/SKILL.md", "workflow/WORKFLOW.md", "tool-guide/topics/source-records.md",
  ].map(file => readFile(join(base, file), "utf8")));
  assert.match(corpus!, /^## Summary policy$/m);
  const completion = processing!.split("## 3. Complete")[1]!.split("## 4. Respond")[0]!;
  assert.match(completion, /Create one combined `GENERAL_SUMMARY.md` only when required/);
  assert.match(workflow!, /3\. \*\*Source Processing\*\*[^\n]*A valid law\/regulation waiver requires current canonical text, locations and description instead of a summary/);
  assert.match(records!, /valid law\/regulation waivers do not/);
  assert.match(corpus!, /Omit `sourceSha256` and `decidedAt` from the policy input/);
  assert.match(records!, /The tool stamps the verified version hash and current time/);
  assert.match(corpus!, /explicit user decision follows the registered source identity across content updates/);
  assert.match(corpus!, /Content-based agent and managed defaults remain bound to `sourceSha256`/);
  assert.match(corpus!, /Missing or stale canonical text, locations, OCR review or unresolved pages still block completion/);
});

test("managed guidance cleanup removes method prose and preserves product contracts", async () => {
  const base = "gateway/skill-service";
  const files = await Promise.all([
    "workflow/WORKFLOW.md",
    "tool-guide/TOOL_GUIDE.md",
    "tool-guide/topics/source-records.md",
    "tool-guide/topics/delivery-validation.md",
    "skills/handwriting-transcription/SKILL.md",
    "skills/source-processing/SKILL.md",
    "skills/source-processing/references/corpus-map.md",
    "skills/source-processing/references/visual-sources.md",
    "skills/medical-evidence-classification/SKILL.md",
    "skills/medical-evidence-classification/references/impairment-schedule.md",
    "skills/finalize/references/docx-templates.md",
  ].map(file => readFile(join(base, file), "utf8")));
  const [workflow, guide, records, delivery, handwriting, processing, corpus, visual, medical, schedule, docx] = files;
  const joined = files.join("\n");

  for (const removed of [
    "Read visually before consulting OCR", "Work line by line",
    "read canonical ranges and update this same summary incrementally",
    "Search headings first when revisiting", "Use workspace search for exact wording and citations",
    "Ask one focused follow-up only when needed", "Ask for structure or offer one",
    "more than 20% low-confidence content tokens",
    "`long_edge_px`", "`reductionReasons`", "`rangeClipped`", "`context_lines`",
  ]) assert.doesNotMatch(joined, new RegExp(removed.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));

  assert.match(workflow!, /^## Default stages$/m);
  assert.match(workflow!, /^## Handing control back to the user$/m);
  assert.match(workflow!, /Before the next draft section, ask for review/);
  assert.match(guide!, /^# EditorLM Tool Policy and Topic Index$/m);
  assert.match(guide!, /Approval boundaries/);
  assert.match(records!, /`path_collision`[\s\S]*rename one file/);
  assert.match(delivery!, /editorlm-hebrew-docx-tool: v1/);
  assert.match(delivery!, /editorlm-evidence-pdf-tool: v3/);
  assert.match(guide!, /allow one close-up per value/);
  assert.match(guide!, /older-version rendering/);
  assert.match(handwriting!, /`unresolved`[\s\S]*useful level of detail[\s\S]*report what was inspected/);
  assert.match(handwriting!, /cover all page content, including margins, additions and continuation/);
  assert.match(processing!, /continuous full-source coverage/);
  assert.match(corpus!, /`automatic_processing_pending`[\s\S]*check once more[\s\S]*instead of polling indefinitely/);
  assert.match(visual!, /Do not use `editorlm_project_status\.processedSources`/);
  assert.match(visual!, /`canonically_complete`[\s\S]*do not call `editorlm_extract_source` or `editorlm_start_source_ocr`/);
  assert.match(medical!, /its own candidate provision path[\s\S]*mark that issue explicitly \*\*to complete\*\*/);
  assert.match(schedule!, /Do not read the large HTML directly[\s\S]*Do not load original-law text for discarded candidates|do not load original-law text for discarded candidates[\s\S]*Do not read the large HTML directly/);
  assert.doesNotMatch(docx!, /validate_structure\(template_path, output_path\)/);
  assert.match(docx!, /`editorlm_finalize_word` performs managed structural validation/);
});

test("Python managed service validates skill and impairment-schedule stores", async () => {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(process.env.EDITORLM_TEST_SERVICE_PYTHON ?? "python", ["-m", "unittest", "discover", "-p", "test_*.py"], { cwd: join(process.cwd(), "gateway", "skill-service"), stdio: "inherit" });
    child.once("error", reject);
    child.once("exit", (code) => code === 0 ? resolve() : reject(new Error(`Python managed-service tests exited with ${code}.`)));
  });
});

test("project installation contains native envelopes but no complete managed bodies", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-server-skills-"));
  try {
    await initializeProject(root, { conversation: "English", artifact: "English" });
    const envelope = await readFile(join(root, ".agents", "skills", "editorlm-source-processing", "SKILL.md"), "utf8");
    assert.match(envelope, /^name: editorlm-source-processing$/m);
    assert.match(envelope, /Call the MCP tool `get_skill`/);
    assert.match(envelope, /cloud-managed instructions/);
    assert.doesNotMatch(envelope, /Choose exactly one complete route|Review every queued page/);
    await assert.rejects(access(join(root, ".editorlm", "skills", "defaults")));
    const manifest = JSON.parse(await readFile(join(root, ".editorlm", "state", "managed-skill-stubs.json"), "utf8")) as {
      skills: Array<{ path: string }>;
    };
    assert.equal(manifest.skills.length, 12);
    for (const skill of manifest.skills) {
      const installed = await readFile(join(root, ...skill.path.split("/")), "utf8");
      assert.match(installed, /Call the MCP tool `get_skill`/);
    }
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("project guidance bootstraps the protected workflow without duplicating it", async () => {
  const guidance = await readFile(join("resources", "project-shell", "AGENTS.md"), "utf8");
  const workflow = await readFile(join("gateway", "skill-service", "workflow", "WORKFLOW.md"), "utf8");
  assert.match(guidance, /First actions in every new EditorLM project session/);
  assert.match(guidance, /get_project_workflow/);
  assert.match(guidance, /get_project_tool_guide/);
  assert.match(guidance, /stop managed project work/);
  assert.match(guidance, /preserve project files/);
  assert.match(guidance, /restore their account or service connection and retry/);
  assert.doesNotMatch(guidance, /Source Processing.*Embedding.*Evidence Review/);
  assert.match(workflow, /## Default stages/);
  assert.match(workflow, /Resolve Unclear Sources/);
  assert.match(workflow, /editorlm_open_project_file/);
  assert.match(workflow, /get_project_tool_guide/);
  const toolGuide = await readFile(join("gateway", "skill-service", "tool-guide", "TOOL_GUIDE.md"), "utf8");
  assert.match(toolGuide, /Tool Policy and Topic Index/);
  assert.match(toolGuide, /`pdf-review`/);
});

test("managed refresh preserves unrelated native skills and rejects an edited managed envelope", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-server-skills-"));
  try {
    await initializeProject(root, { conversation: "English", artifact: "English" });
    const userSkill = join(root, ".agents", "skills", "team-review", "SKILL.md");
    await mkdir(join(root, ".agents", "skills", "team-review"), { recursive: true });
    await writeFile(userSkill, "# Team-owned skill\n", "utf8");
    const managed = join(root, ".agents", "skills", "editorlm-draft", "SKILL.md");
    await writeFile(managed, "# User changed this managed path\n", "utf8");
    await assert.rejects(() => restoreEditorLmWorkflowDefaults(root), /skill-envelope collision/);
    assert.equal(await readFile(userSkill, "utf8"), "# Team-owned skill\n");
    assert.equal(await readFile(managed, "utf8"), "# User changed this managed path\n");
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("the extension package excludes server-only skill bodies", async () => {
  const ignore = await readFile(".vscodeignore", "utf8");
  assert.match(ignore, /^gateway\/\*\*$/m);
  assert.match(ignore, /^supabase\/\*\*$/m);
  assert.match(ignore, /^render\*\.yaml$/m);
  await access(join("gateway", "skill-service", "skills", "source-processing", "SKILL.md"));
  await access(join("gateway", "skill-service", "law", "statute_dict.json"));
  for (const name of await readdir(join("resources", "Law"))) {
    assert.equal(name.endsWith(".json"), false, `${name} must not remain in packaged local law resources`);
  }
  await assert.rejects(access(join("resources", "project-shell", "skills", "defaults")));
});

test("actual VSIX verifier rejects deployment metadata and optional assets before loading", async () => {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(process.env.EDITORLM_TEST_SERVICE_PYTHON ?? "python", ["-c", `
import pathlib, subprocess, sys, tempfile, zipfile
verifier = str(pathlib.Path("scripts/verify-vsix.py").resolve())
for entry in (
    "extension/supabase/.temp/project-ref", "extension/render.yaml",
    "extension/render-accounts.yaml", "extension/gateway/account-service/app.py",
    "extension/scripts/private-setup.sql", "extension/.test-runtime/fixture.json",
    "extension/.test-supabase/config.toml", "extension/.test-postgres/data/file",
    "extension/.github/workflows/deploy.yml", "extension/.agents/skills/SKILL.md",
    "extension/resources/Law/statute_dict.json",
    "extension/resources/project-shell/tools/__pycache__/extract-html.cpython-312.pyc",
    "extension/resources/project-shell/tools/extract-html.pyc",
    "extension/resources/project-shell/tools/legacy.pyo",
):
    with tempfile.TemporaryDirectory(prefix="editorlm-vsix-rejection-") as directory:
        archive = pathlib.Path(directory) / "fixture.vsix"
        with zipfile.ZipFile(archive, "w") as package:
            package.writestr(entry, "synthetic fixture")
        result = subprocess.run([sys.executable, verifier, str(archive)], capture_output=True, text=True)
        assert result.returncode != 0, entry
        assert "Core VSIX contains" in result.stderr and entry in result.stderr, result.stderr
`], { stdio: "inherit", windowsHide: true });
    child.once("error", reject);
    child.once("exit", code => code === 0 ? resolve() : reject(new Error(`VSIX rejection tests exited with ${code}.`)));
  });
});

test("managed service Blueprint deploys main after CI and keeps its subtree isolated", async () => {
  const blueprint = await readFile("render.yaml", "utf8");
  assert.match(blueprint, /^\s*rootDir: gateway\/skill-service$/m);
  assert.match(blueprint, /^\s*healthCheckPath: \/healthz$/m);
  assert.match(blueprint, /^\s*autoDeployTrigger: checksPass$/m);
  assert.match(blueprint, /^\s*branch: main$/m);
  assert.equal(blueprint.match(/^\s*autoDeployTrigger:/gm)?.length, 1);
  assert.doesNotMatch(blueprint, /^\s*autoDeploy:/m, "No competing legacy trigger");
  assert.match(blueprint, /^\s*plan: free$/m);
  assert.match(blueprint, /SUPABASE_URL[\s\S]*sync: false/);
  assert.match(blueprint, /SUPABASE_PUBLISHABLE_KEY[\s\S]*sync: false/);

  const workflow = await readFile(join(".github", "workflows", "skill-service.yml"), "utf8");
  assert.match(workflow, /gateway\/skill-service\/\*\*/);
  assert.match(workflow, /python -m unittest discover/);
  assert.match(workflow, /docker build --file Dockerfile \./);
  assert.match(workflow, /workflow_dispatch/);

  const dockerfile = await readFile(join("gateway", "skill-service", "Dockerfile"), "utf8");
  assert.match(dockerfile, /^COPY workflow \.\/workflow$/m);
  assert.match(dockerfile, /^COPY tool-guide \.\/tool-guide$/m);

  const app = await readFile(join("gateway", "skill-service", "app.py"), "utf8");
  assert.match(app, /@app\.get\("\/healthz"\)/);
  assert.match(app, /os\.environ\.get\("PORT", "8080"\)/);
});

test("wording-only skill publisher versions, validates, and stages only protected server skills", async () => {
  const publisher = await readFile(join("scripts", "publish-server-skills.ps1"), "utf8");
  assert.match(publisher, /release_skill\.py --bump-changed/);
  assert.match(publisher, /validate-skill-service\.ps1/);
  assert.match(publisher, /git add -- gateway\/skill-service\/skills gateway\/skill-service\/workflow gateway\/skill-service\/manifest\.json/);
  assert.doesNotMatch(publisher, /git add\s+\.|git add\s+-A/);
  assert.match(publisher, /symbolic-ref.*--quiet.*--short.*HEAD/);
  assert.match(publisher, /main must exactly match the current origin\/main/);
  assert.match(publisher, /push --porcelain origin "\$\{publishCommit\}:refs\/heads\/main"/);
  assert.match(publisher, /Deployment has not been verified/);

  const tasks = await readFile(join(".vscode", "tasks.json"), "utf8");
  assert.match(tasks, /EditorLM: publish server skill changes/);
  assert.match(tasks, /EditorLM: smoke deployed managed service/);
});

test("Windows wording publisher passes real Git safety and failure tests", { skip: process.platform !== "win32" }, async () => {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(process.execPath, ["scripts/test-skill-publisher.cjs"], { stdio: "inherit", windowsHide: true });
    child.once("error", reject);
    child.once("exit", code => code === 0 ? resolve() : reject(new Error(`Publisher acceptance exited with ${code}.`)));
  });
});

test("operator smoke uses the pinned production origin and a hidden private token pipe", async () => {
  const script = await readFile(join("scripts", "smoke-managed-service.ps1"), "utf8");
  assert.match(script, /ValidateSet\('https:\/\/skills\.editorlm\.com'/);
  assert.match(script, /Read-Host[^\r\n]*-AsSecureString/);
  assert.match(script, /\$accessToken \| & \$pythonCommand\.Source \$smokeScript[^\r\n]*--token-stdin/);
  assert.match(script, /ZeroFreeBSTR/);
  assert.match(script, /\$secureToken\.Dispose\(\)/);
  assert.match(script, /\$LASTEXITCODE -ne 0/);
  assert.doesNotMatch(script, /Invoke-RestMethod|Set-Content|Out-File|pip install|--token\s+\$accessToken|env:.*Token/i);
  const tasks = JSON.parse(await readFile(join(".vscode", "tasks.json"), "utf8"));
  assert.equal(tasks.inputs.find((input: { id: string }) => input.id === "managedServiceUrl").default, "https://skills.editorlm.com");
  const workflow = await readFile(join(".github", "workflows", "skill-service.yml"), "utf8");
  assert.match(workflow, /py_compile[^\r\n]*smoke_service\.py/);
});

test("managed deployment is opt-in, main-only, serialized and dependent on both test jobs", async () => {
  const workflow = await readFile(join(".github", "workflows", "skill-service.yml"), "utf8");
  assert.match(workflow, /cancel-in-progress: \$\{\{ github\.event_name == 'pull_request' \}\}/);
  const deployment = workflow.slice(workflow.indexOf("\n  deploy:\n") >= 0
    ? workflow.indexOf("\n  deploy:\n") : workflow.indexOf("\r\n  deploy:\r\n"));
  assert.match(deployment, /needs: \[test, wording-publisher\]/);
  assert.match(deployment, /github\.repository == 'MarkmanGilad\/EditorLM'/);
  assert.match(deployment, /github\.ref == 'refs\/heads\/main'/);
  assert.match(deployment, /github\.event_name == 'push' \|\| github\.event_name == 'workflow_dispatch'/);
  assert.match(deployment, /vars\.EDITORLM_MANAGED_DEPLOY_ENABLED == 'true'/);
  assert.match(deployment, /environment: managed-service-production/);
  assert.match(deployment, /group: editorlm-managed-service-production[\s\S]*cancel-in-progress: false/);
  assert.match(deployment, /fetch-depth: 0/);
  assert.match(deployment, /persist-credentials: false/);
  assert.match(deployment, /run: python gateway\/skill-service\/deployment_main\.py/);
  assert.doesNotMatch(deployment, /curl|deployHook|service_role|SUPABASE_SERVICE_ROLE|--api-key|--password/i);
  const runner = await readFile(join("gateway", "skill-service", "deployment_main.py"), "utf8");
  assert.match(runner, /verifier\.prepare\(commit\)/);
  assert.match(runner, /DeploymentGuard\(hosting, verifier, report=report\)\.run\(commit\)/);
  assert.doesNotMatch(await readFile(join("gateway", "skill-service", "Dockerfile"), "utf8"), /deployment_(main|render|smoke)/);
});

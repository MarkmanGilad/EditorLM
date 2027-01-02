import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { access, mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { restoreEditorLmWorkflowDefaults } from "../src/project/projectInitializer.js";
import { initializeTestProject as initializeProject } from "./projectFixture.js";

function addUserSkillGuidance(body: string): string {
  const anchor = "- **Evidence.** Base factual claims on the sources. Do not invent facts or evidence.";
  assert.equal(body.split(anchor).length, 2);
  return body.replace(anchor, "- **User skills and project routers.** Create or change reusable user procedures only in `user Skills/<name>/SKILL.md`, with matching `name` front matter and a description of when to use the skill. EditorLM manages the root `AGENTS.md`/`CLAUDE.md` routers and native skill stubs. Never edit or append to those managed files, including to add a pointer to a user skill; EditorLM discovers valid user skills automatically.\n" + anchor);
}

// Keep the complete historical reconstruction. Pin both sides of the
// consolidation without maintaining copies of the new bodies in fixtures.
async function checkDesktopGuidance(relative: string, previous: string, actual: string) {
  const changes = JSON.parse(await readFile("test/fixtures/desktopGuidance.json", "utf8"));
  const hash = (text: string) => createHash("sha256").update(text).digest("hex");
  if (Object.hasOwn(changes, relative)) {
    assert.equal(hash(previous), changes[relative].before, `original ${relative}`);
    assert.equal(hash(actual), changes[relative].after, `current ${relative}`);
  } else {
    assert.equal(actual, previous, relative);
  }
}

test("approved production cores and references have one canonical file and no automatic append catalog", async () => {
  const manifest = JSON.parse(await readFile("gateway/skill-service/manifest.json", "utf8"));
  assert.equal(Object.keys(manifest.skills).length, 12);
  assert.equal(Object.keys(manifest.references).length, 9);
  assert.equal(manifest.projectToolGuide, undefined);
  const specification = (await readFile("Docs/Archive/Corrections/10A_Exact_Managed_Skill_Changes.md", "utf8")).replace(/\r\n/g, "\n");
  const edits = [...specification.matchAll(/### 2\.\d+ [^\n]+\n\nTarget: `([^`]+)`\n\nBefore:\n```markdown\n([\s\S]*?)\n```\n\nAfter:\n```markdown\n([\s\S]*?)\n```/g)];
  assert.equal(edits.length, 36);
  const pdfChanges = JSON.parse(await readFile("test/fixtures/pdfLayoutGuidance.json", "utf8")) as Array<{file: string; before: string | null; after: string}>;
  const expectedBody = async (relative: string) => {
    const addedReference = pdfChanges.find(change => change.file === relative && change.before === null);
    if (addedReference) return addedReference.after;
    let body = relative === "shared-references/medical-regulation-matching.md"
      ? /## 3\. New shared regulation reference[\s\S]*?```markdown\n([\s\S]*?)\n```/.exec(specification)![1] + "\n"
      : (await readFile(join("Docs/Archive/Corrections/06_Skill_Delivery", relative), "utf8")).replace(/\r\n/g, "\n");
    for (const [, target, before, after] of edits) if (target === `gateway/skill-service/${relative}`) {
      assert.equal(body.split(before!).length, 2, target);
      body = body.replace(before!, after!);
    }
    // Owner-approved OCR cost-control amendment after the catalog 164 baseline.
    const waitingRule = "For every source format, read the available canonical text before opening or rendering the original. If conversion or OCR is queued or running, wait for that source and continue other ready sources in parallel. Use originals only for required verification or information absent or unclear in the canonical text; if conversion fails or produces no usable text, follow its recovery action. Do not repeat a completed review of unchanged content unless the user asks.";
    if (relative === "workflow/WORKFLOW.md") body = body.replace(
      "- Within an approved scope, how work is organized is the agent's decision, including parallel steps and sub-agents.",
      "- Within an approved scope, how work is organized is the agent's decision, including parallel steps and sub-agents.\n- " + waitingRule);
    if (relative === "skills/source-processing/SKILL.md") body = body.replace(
      "Do not resubmit a source that is queued or processing.",
      "Do not resubmit a source that is queued or processing. " + waitingRule);
    // Owner-approved optional planning: creation needs consent, including medical arguments.
    const planningChanges = JSON.parse(await readFile("test/fixtures/optionalPlanningGuidance.json", "utf8"));
    for (const change of planningChanges[relative] ?? []) {
      assert.ok(change.before.length > 0, "Planning amendment must identify its original text");
      assert.equal(body.split(change.before).length, 2, relative);
      body = body.replace(change.before, change.after);
    }
    const filenameChanges = JSON.parse(await readFile("test/fixtures/hebrewWorkFilenamesGuidance.json", "utf8"));
    for (const change of filenameChanges[relative] ?? []) {
      assert.equal(body.split(change.before).length, 2, relative);
      body = body.replace(change.before, change.after);
    }
    if (relative === "skills/embedding/SKILL.md") body = body.replace("\n## 4. Hand off",
      "\n3. If the results are insufficient, you may also use your host's own workspace search. Treat anything found that way as navigation only: map it to its registered source and location, re-read it with `editorlm_read_source_text`, and cite the original. Do not use a passage you cannot map.\n\n## 4. Hand off");
    const readingChanges = JSON.parse(await readFile("test/fixtures/readingCoverageGuidance.json", "utf8"));
    for (const change of readingChanges[relative] ?? []) {
      assert.equal(body.split(change.before).length - 1, 1, relative);
      body = body.replace(change.before, change.after);
    }
    if (relative === "workflow/WORKFLOW.md") {
      for (const change of JSON.parse(await readFile("test/fixtures/workflowShorteningGuidance.json", "utf8"))) {
        assert.equal(body.split(change.before).length - 1, 1);
        body = body.replace(change.before, change.after);
      }
    }
    const removalChanges = JSON.parse(await readFile("test/fixtures/internalSourceRemovalGuidance.json", "utf8"));
    for (const change of removalChanges.filter((item: { file: string }) => item.file === relative)) {
      assert.equal(body.split(change.before).length - 1, 1, relative);
      assert.ok((change.after.match(/\S+/g) ?? []).length <= (change.before.match(/\S+/g) ?? []).length, relative);
      body = body.replace(change.before, change.after);
    }
    const readinessChanges = JSON.parse(await readFile("test/fixtures/writingReadinessGuidance.json", "utf8"));
    for (const change of readinessChanges.filter((item: { file: string }) => item.file === relative)) {
      assert.equal(body.split(change.before).length - 1, 1, relative);
      body = body.replace(change.before, change.after);
    }
    const subjectChanges = JSON.parse(await readFile("test/fixtures/projectSubjectRemovalGuidance.json", "utf8"));
    const applicableSubjectChanges = subjectChanges.filter((item: { file: string }) => item.file === relative);
    const beforeSubjectWords = (body.match(/\S+/g) ?? []).length;
    for (const change of applicableSubjectChanges) {
      const occurrences = change.occurrences ?? 1;
      assert.equal(body.split(change.before).length - 1, occurrences, relative);
      body = body.replaceAll(change.before, change.after);
    }
    if (applicableSubjectChanges.length > 0) assert.ok((body.match(/\S+/g) ?? []).length < beforeSubjectWords, relative);
    const completenessChanges = JSON.parse(await readFile("test/fixtures/medicalClassificationCompletenessGuidance.json", "utf8"));
    for (const change of completenessChanges.filter((item: { file: string }) => item.file === relative)) {
      assert.equal(body.split(change.before).length - 1, 1, relative);
      body = body.replace(change.before, change.after);
    }
    // Owner-approved presentation of finalization formats and other requested outputs.
    if (relative === "skills/finalize/SKILL.md") {
      const before = "If unspecified, ask for DOCX, PPTX, PDF or HTML.";
      assert.equal(body.split(before).length - 1, 1, relative);
      body = body.replace(before, "Offer Word (DOCX), PDF, PowerPoint (PPTX) or HTML and ask which format the user wants, unless already specified. For another requested format, check how it can be produced.");
    }
    if (/^skills\/[^/]+\/SKILL.md$/.test(relative)) {
      const name = Object.keys(manifest.skills).find(name => manifest.skills[name].directory === relative.split("/")[1])!;
      body = body.replace(/^name: .+$/m, `name: ${name}`);
    }
    const workflow15 = JSON.parse(await readFile("test/fixtures/workflow15Guidance.json", "utf8"));
    for (const change of workflow15.filter((item: { file: string }) => item.file === relative)) {
      assert.equal(body, change.before, relative);
      body = change.after;
      if (relative.startsWith("skills/")) assert.ok((body.match(/\S+/g) ?? []).length <= change.baselineWords + 25, relative);
    }
    const processingChanges = JSON.parse(await readFile("test/fixtures/approvedSourceProcessingGuidance.json", "utf8"));
    for (const change of processingChanges.filter((item: { file: string }) => item.file === relative)) {
      assert.equal(body.split(change.before).length - 1, 1, relative);
      body = body.replace(change.before, change.after);
    }
    const wordChanges = JSON.parse(await readFile("test/fixtures/wordViewingGuidance.json", "utf8"));
    for (const change of wordChanges.filter((item: { file: string }) => item.file === relative)) {
      assert.equal(body.split(change.before).length - 1, 1, relative);
      body = body.replace(change.before, change.after);
    }
    for (const change of JSON.parse(await readFile("test/fixtures/disabilityTemplatesGuidance.json", "utf8"))) if (change.file === relative) {
      assert.equal(body.split(change.before).length - 1, 1, relative);
      body = body.replace(change.before, change.after);
    }
    // Owner-approved Word correction plan 19: resolve and report instead of failing.
    for (const change of JSON.parse(await readFile("test/fixtures/wordResolutionGuidance.json", "utf8"))) if (change.file === relative) {
      assert.equal(body.split(change.before).length - 1, 1, relative);
      body = body.replace(change.before, change.after);
    }
    // Owner-approved Azure OCR replacement and managed-skill wording.
    for (const change of JSON.parse(await readFile("test/fixtures/azureOcrGuidance.json", "utf8"))) if (change.file === relative) {
      assert.equal(body.split(change.before).length - 1, 1, relative);
      body = body.replace(change.before, change.after);
    }
    for (const change of pdfChanges.filter(change => change.file === relative && change.before !== null)) {
      assert.equal(body.split(change.before!).length - 1, 1, relative);
      body = body.replace(change.before!, change.after);
    }
    if (relative === "workflow/WORKFLOW.md") {
      body = addUserSkillGuidance(body);
    }
    return body;
  };
  const verify = async (relative: string) => checkDesktopGuidance(relative, await expectedBody(relative),
    (await readFile(join("gateway/skill-service", relative), "utf8")).replace(/\r\n/g, "\n"));
  await verify("workflow/WORKFLOW.md");
  for (const entry of Object.values(manifest.skills) as any[]) {
    const relative = `skills/${entry.directory}/SKILL.md`;
    await verify(relative);
    assert.ok(entry.references);
    assert.equal(entry.includedReferences, undefined);
  }
  for (const entry of Object.values(manifest.references) as any[]) {
    await verify(entry.file);
  }
});

test("PowerPoint guidance keeps slide targets and file-only links distinct across citation workflows", async () => {
  const shared = (name: string) => readFile(join("gateway/skill-service/shared-references", name + ".md"), "utf8");
  const citations = await shared("source-references");
  assert.match(citations, /slide\[N\][^\n]*sourceLocation[^\n]*both ends/);
  assert.match(citations, /locations\[\]\.link[^\n]*first cited slide[^\n]*שקף 2[^\n]*שקפים 26–27[^\n]*slide 26/);
  assert.match(citations, /only the presentation path[^\n]*plain text[^\n]*whole file/);
  assert.match(citations, /valid file link alone cannot confirm navigation/);
  assert.match(citations, /U\+2066[^\n]*U\+2069[^\n]*label only/);
  const unclear = await shared("resolve-unclear-sources");
  for (const guidance of [citations, unclear]) assert.match(guidance, /\/open-slide[^\n]*parameter/);
  assert.match(unclear, /PPTX[^\n]*first slide's exact link[^\n]*slide numbers outside the link/);
  assert.doesNotMatch(citations + unclear, /For PPTX and notebooks, link the original file|For non-PDF material, link the original file/);
});

test("Workflow 15 preserves the approved routing and every skill's cumulative word limit", async () => {
  const read = (relative: string) => readFile(join("gateway/skill-service", relative), "utf8");
  const workflow = (await read("workflow/WORKFLOW.md")).replace(/\r\n/g, "\n");
  const processingChange = JSON.parse(await readFile("test/fixtures/approvedSourceProcessingGuidance.json", "utf8"))[0];
  const proposal = (await readFile("Docs/Archive/Corrections/WORKFLOW_Proposed.md", "utf8")).replace(/\r\n/g, "\n");
  assert.equal(proposal.split(processingChange.before).length - 1, 1);
  const amendedProposal = addUserSkillGuidance(proposal);
  const original = amendedProposal.replace(processingChange.before, processingChange.after);
  await checkDesktopGuidance("workflow/WORKFLOW.md", original, workflow);
  const userSkillWords = amendedProposal.split(/\s+/).length - proposal.split(/\s+/).length;
  assert.equal((original.match(/\S+/g) ?? []).length,
    533 + userSkillWords + processingChange.after.split(/\s+/).length - processingChange.before.split(/\s+/).length);
  assert.match(workflow, /Once the user has added their own documents/);
  const steps = workflow.split("## Essential rules")[0]!;
  assert.match(steps, /embeds each source automatically[\s\S]*pending agent checks do not block it/);
  assert.match(steps, /If a source fails, report it and continue[\s\S]*without asking whether to proceed/);
  assert.match(steps, /Write before preparation finishes only on a direct request/);
  const rules = workflow.split("## Essential rules")[1]!;
  assert.match(rules, /Wait for automatic processing and complete the approved visual processing before returning control to the user/);
  assert.match(rules, /For every source-based task, including questions, do not read or render the original to bypass queued or running conversion or OCR/);
  assert.match(rules, /Source questions[\s\S]*editorlm-corpus/);
  assert.match(steps, /5\. \*\*Offer relevant specialized skills[\s\S]*installed capabilities[\s\S]*descriptions[\s\S]*6\. \*\*Agree on the document/);
  assert.doesNotMatch(steps, /medical\.il-disability|editorlm-medical-/);
  const draft = await read("skills/draft/SKILL.md");
  assert.match(draft, /## Find supporting material/);
  assert.match(draft, /Apply Workflow step 4 and its Complete approved source processing rule/);
  for (const skill of ["plan", "medical-committee-argument"]) {
    const body = await read(`skills/${skill}/SKILL.md`);
    assert.match(body, /Load `editorlm-draft`/);
    assert.match(body, /Find supporting material/);
    assert.match(body, /without starting/);
  }
  for (const skill of ["plan", "evidence-assessment"]) assert.match(await read(`skills/${skill}/SKILL.md`), /editorlm_open_project_file/);
  const baselines: Record<string, number> = { embedding: 465, "source-processing": 688, draft: 727, plan: 279,
    "medical-committee-argument": 317, "medical-evidence-classification": 1001, corpus: 506,
    "document-review": 372, "evidence-assessment": 336, finalize: 389 };
  const approvedChanges = [
    ...JSON.parse(await readFile("test/fixtures/azureOcrGuidance.json", "utf8")),
    ...JSON.parse(await readFile("test/fixtures/pdfLayoutGuidance.json", "utf8")),
  ] as Array<{file: string; before: string | null; after: string}>;
  for (const [skill, baseline] of Object.entries(baselines)) {
    // Count only the exact approved Azure/OCR and PDF layout amendments.
    const approvedDelta = approvedChanges.filter(change => change.file === `skills/${skill}/SKILL.md` && change.before !== null)
      .reduce((sum, change) => sum + (change.after.match(/\S+/g) ?? []).length - (change.before!.match(/\S+/g) ?? []).length, 0);
    const body = await read(`skills/${skill}/SKILL.md`);
    assert.ok((body.match(/\S+/g) ?? []).length <= baseline + 25 + approvedDelta, skill);
    assert.doesNotMatch(body, /Workflow's ordered choices|Workflow's evidence-use rule|workflow's shared scope rule|Workflow's Writing readiness rule/);
  }
});

test("desktop guidance preserves approval boundaries, shared revisions and logical Hebrew columns", async () => {
  const read = (relative: string) => readFile(join("gateway/skill-service", relative), "utf8");
  const core = (id: string) => read(`skills/${id}/SKILL.md`);
  const catalog = JSON.parse(await read("manifest.json"));
  const workflow = await read("workflow/WORKFLOW.md");
  const instructions = workflow.match(/^- \*\*EditorLM failures\.\*\* .+\n/gm);
  assert.equal(instructions?.length, 1);
  assert.match(instructions![0], /even without a user request.*continue safe work.*silence or refusal/);
  assert.match(instructions![0], /closed `category` enum.*show_details=true.*explicit native approval.*older tools/);
  assert.equal(catalog.projectWorkflow.minimumClientVersion, "2.6.14");
  const recordings = workflow.match(/^- \*\*Recordings\.\*\* .+\n/gm);
  assert.equal(recordings?.length, 1);
  assert.match(recordings![0], /editorlm-source-processing.*provider_required.*older tool.*update EditorLM/);
  assert.equal(catalog.skillCatalogRevision, "195");
  assert.equal(catalog.skills["editorlm-source-processing"].version, "1.0.124");
  assert.equal(catalog.projectWorkflow.version, "1.0.46");
  assert.equal(createHash("sha256").update(workflow.replace(instructions![0], "").replace(recordings![0], "")).digest("hex"),
    "b021d794a4148bd562011c7c22f861f1f4337a0033f615c0e97a3ddfa92ae436");
  const skillFiles = (Object.values(catalog.skills) as {directory:string}[]).map(row => `skills/${row.directory}/SKILL.md`);
  const references = (Object.values(catalog.references) as {file:string}[]).map(row => row.file);
  const files = new Set([...skillFiles, ...references, "workflow/WORKFLOW.md"]);
  const changes = JSON.parse(await readFile("test/fixtures/desktopGuidance.json", "utf8"));
  assert.ok(Object.keys(changes).every(file => files.has(file)));
  const cores = await Promise.all(skillFiles.map(read));
  assert.ok(cores.join("\n").trim().split(/\s+/).length <= 5000);
  assert.match(workflow, /Follow a clear request directly/);
  assert.match(workflow, /one or two concrete changes[\s\S]*all edits together, finish without further approvals/);
  assert.match(workflow, /Start each Hebrew sentence[\s\S]*Hebrew word[\s\S]*RTL paragraph[\s\S]*first column on the right[\s\S]*Never reverse the cells/);
  for (const name of ["draft", "document-review"]) {
    const body = await core(name);
    assert.match(body, /Workflow's Revisions rule/);
    assert.doesNotMatch(body, /present one concrete correction/);
  }
  assert.match(await core("draft"), /offer a written plan once and wait[\s\S]*write now[\s\S]*Do not ask again/);
  assert.match(await core("draft"), /Copy a starter into `work\/` before editing/);
  assert.match(await core("medical-evidence-classification"), /argument request alone never authorizes it/);
  const processing = await core("source-processing");
  assert.match(processing, /one named existing source[\s\S]*that file only[\s\S]*External acquisition needs separate authorization/);
  assert.match(processing, /every OCR-queued physical page[\s\S]*independent mandatory visual item/);
  assert.equal(processing.split("source.resolve-unclear").length, 2);
  assert.match(processing, /every transcription request.*named provider.*ask once.*preference first/);
  assert.match(processing, /לתמלל עם OpenAI או Azure.*Use OpenAI or Azure.*editorlm_transcribe_source.*consent and retries/);
  assert.match(processing, /Only with a transcript, report provider and gaps.*Offer `alternativeProvider` if returned/);
  assert.match(processing, /תמללתי עם OpenAI.*גם עם Azure.*Transcribed with OpenAI.*Try Azure too.*estimate approval/);
  assert.match(recordings![0], /missing consent.*EditorLM account.*Do not retry automatically.*Never claim success/);
  assert.match(await core("embedding"), /Installation consent covers EditorLM embedding and semantic queries/);
  for (const file of files) {
    assert.doesNotMatch(await read(file), /Apply embedding only to an already selected|support a selected embedding scope/, file);
  }
  const hebrew = await read("shared-references/hebrew-html.md");
  assert.match(hebrew, /בדיקת MRI[\s\S]*<bdi dir="ltr">MRI<\/bdi>[\s\S]*U\+2066/);
  assert.match(hebrew, /logical order[\s\S]*first header appears on the right[\s\S]*Preserve English table direction/);
  assert.match(await read("skills/finalize/references/docx-templates.md"), /w:bidiVisual[\s\S]*logical order/);
  assert.match(await read("skills/finalize/references/pdf-layout.md"), /Do not reverse the columns a second time/);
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
    assert.equal(manifest.skills.length, 9);
    for (const skill of manifest.skills) {
      const installed = await readFile(join(root, ...skill.path.split("/")), "utf8");
      assert.match(installed, /Call the MCP tool `get_skill`/);
    }
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("project guidance loads the workflow and supports authorized work when guidance is unavailable", async () => {
  const guidance = await readFile("resources/project-shell/AGENTS.md", "utf8");
  assert.match(guidance, /get_project_workflow/);
  assert.match(guidance, /does not itself block work/);
  assert.match(guidance, /within the approved scope/);
  assert.doesNotMatch(guidance, /get_project_tool_guide/);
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
    "extension/test (Selective Sync Conflict)/fixture.json",
    "extension/resources/guide (Selective Sync Conflict 1)/index.html",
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
  assert.match(blueprint, /^\s*branch: cloud-legacy$/m);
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
  assert.match(dockerfile, /^COPY shared-references \.\/shared-references$/m);

  const app = await readFile(join("gateway", "skill-service", "app.py"), "utf8");
  assert.match(app, /@app\.get\("\/healthz"\)/);
  assert.match(app, /os\.environ\.get\("PORT", "8080"\)/);
});

test("wording-only skill publisher versions, validates, and stages only protected server skills", async () => {
  const publisher = await readFile(join("scripts", "publish-server-skills.ps1"), "utf8");
  assert.match(publisher, /release_skill\.py --bump-changed/);
  assert.match(publisher, /validate-skill-service\.ps1/);
  assert.match(publisher, /git add -- gateway\/skill-service\/skills gateway\/skill-service\/shared-references gateway\/skill-service\/workflow gateway\/skill-service\/manifest\.json/);
  assert.doesNotMatch(publisher, /git add\s+\.|git add\s+-A/);
  assert.match(publisher, /symbolic-ref.*--quiet.*--short.*HEAD/);
  assert.match(publisher, /cloud-legacy must exactly match the current origin\/cloud-legacy/);
  assert.match(publisher, /push --porcelain origin "\$\{publishCommit\}:refs\/heads\/cloud-legacy"/);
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

test("managed deployment is opt-in, cloud-legacy-only, serialized and dependent on both test jobs", async () => {
  const workflow = await readFile(join(".github", "workflows", "skill-service.yml"), "utf8");
  assert.match(workflow, /cancel-in-progress: \$\{\{ github\.event_name == 'pull_request' \}\}/);
  const deployment = workflow.slice(workflow.indexOf("\n  deploy:\n") >= 0
    ? workflow.indexOf("\n  deploy:\n") : workflow.indexOf("\r\n  deploy:\r\n"));
  assert.match(deployment, /needs: \[test, wording-publisher\]/);
  assert.match(deployment, /github\.repository == 'MarkmanGilad\/EditorLM'/);
  assert.match(deployment, /github\.ref == 'refs\/heads\/cloud-legacy'/);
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

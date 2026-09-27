import assert from "node:assert/strict";
import test from "node:test";
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { initializeProject, restoreEditorLmWorkflowDefaults } from "../src/project/projectInitializer.js";
import { writeProjectCapabilities, type AgentHost, type ProjectCapabilities } from "../src/capabilities/projectState.js";
import { parseProjectSettingsMarkdown, buildProjectSettingsMarkdown, readProjectSettings } from "../src/core/projectSettings.js";
import { capabilitySetupHtml } from "../src/ui/capabilitySetup.js";
import { validateOcrLanguages } from "../src/core/languages.js";

test("each host selection generates independent core stubs without medical assets", async () => {
  for (const hosts of [["codex"], ["claude-code"], ["codex", "claude-code"]] as AgentHost[][]) {
    const root = await fs.mkdtemp(join(tmpdir(), "editorlm-modular-"));
    try {
      const state: ProjectCapabilities = { schemaVersion: 1, hosts, enabled: { "editorlm.core": { version: "1.4.2", enabledAt: new Date().toISOString(), skills: coreSkills() } }, pendingReload: false };
      await writeProjectCapabilities(root, state);
      await initializeProject(root, { conversation: "Hebrew", artifact: "French" });
      for (const host of hosts) {
        assert.equal((await fs.readdir(join(root, host === "codex" ? ".agents" : ".claude", "skills"))).length, 11);
        await fs.access(join(root, host === "codex" ? "AGENTS.md" : "CLAUDE.md"));
        const router = await fs.readFile(join(root, host === "codex" ? "AGENTS.md" : "CLAUDE.md"), "utf8");
        const discovery = router.indexOf("Before the first EditorLM call, discover its available tools");
        assert.ok(discovery >= 0 && discovery < router.indexOf("Call the MCP tool `get_project_workflow`"));
        assert.match(router, /rediscover if no longer in context/);
        assert.match(router, /in Claude Code and other hosts, use the available names and native tool search when definitions are deferred/);
        assert.doesNotMatch(router, /catalog already provides|TOOL_GUIDE/);
      }
      if (!hosts.includes("codex")) {
        const notice = await fs.readFile(join(root, "AGENTS.md"), "utf8");
        assert.match(notice, /editorlm-agent-connection/);
        assert.doesNotMatch(notice, /get_project_workflow/);
      }
      const config = join(root, ".codex", "config.toml");
      if (hosts.includes("codex")) {
        assert.equal(await fs.readFile(config, "utf8"), 'model = "gpt-6-astra"\nmodel_reasoning_effort = "low"\n');
      } else await assert.rejects(fs.access(config));
      await assert.rejects(fs.access(join(root, ".editorlm", "law")));
      const manifest = JSON.parse(await fs.readFile(join(root, ".editorlm/state/managed-skill-stubs.json"), "utf8"));
      assert.equal(manifest.schemaVersion, 2);
      assert.equal(manifest.skills.length, 11 * hosts.length);
      assert.ok(manifest.skills.every((skill: any) => skill.packageId === "editorlm.core" && hosts.includes(skill.host)));
      const settings = await readProjectSettings(root);
      assert.equal(settings?.conversation, "Hebrew");
      assert.equal(settings?.artifact, "French");
      assert.deepEqual(settings?.ocrLanguages, ["eng", "heb"]);
    } finally { await fs.rm(root, { recursive: true, force: true }); }
  }
});

test("optional stubs retire only owned files and preserve user additions", async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "editorlm-medical-selection-"));
  try {
    const state: ProjectCapabilities = { schemaVersion: 1, hosts: ["codex", "claude-code"], enabled: { "editorlm.core": { version: "1.4.2", enabledAt: new Date().toISOString(), skills: coreSkills() } }, pendingReload: false };
    state.enabled["medical.il-disability"] = { version: "1.0.0", enabledAt: new Date().toISOString(), skills: [{ name: "editorlm-medical-committee-argument", description: "Prepare a medical committee argument." }] };
    await writeProjectCapabilities(root, state);
    await initializeProject(root, { conversation: "Hebrew", artifact: "Hebrew" });
    const folder = join(root, ".claude/skills/editorlm-medical-committee-argument");
    await fs.writeFile(join(folder, "user-note.txt"), "preserve");
    delete state.enabled["medical.il-disability"];
    await writeProjectCapabilities(root, state);
    await restoreEditorLmWorkflowDefaults(root);
    await assert.rejects(fs.access(join(folder, "SKILL.md")));
    assert.equal(await fs.readFile(join(folder, "user-note.txt"), "utf8"), "preserve");
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

function coreSkills() {
  return ["corpus", "project-subject", "source-processing", "source-summary", "evidence-assessment", "embedding", "plan", "draft", "document-review", "finalize", "evidence-packet"]
    .map(name => ({ name: `editorlm-${name}`, description: `Test declaration for ${name}.` }));
}

test("settings preserve language roles and reject newer schemas or invalid OCR codes", () => {
  const markdown = buildProjectSettingsMarkdown({ conversation: "Hebrew", artifact: "French", layoutVersion: 2 });
  assert.deepEqual(parseProjectSettingsMarkdown(markdown), { conversation: "Hebrew", artifact: "French", layoutVersion: 2, ocrLanguages: ["eng", "heb"] });
  assert.throws(() => parseProjectSettingsMarkdown(markdown.replace("settings: 2", "settings: 99")), /schema_unsupported/);
  assert.deepEqual(validateOcrLanguages(["fra", "heb"]), ["fra", "heb"]);
  assert.throws(() => validateOcrLanguages(["../fra"]));
  assert.throws(() => validateOcrLanguages(["fra", "fra"]));
});

test("setup is RTL-capable, escapes catalog errors and retains selections", () => {
  const html = capabilitySetupHtml([], "<script>bad</script>", "he");
  assert.ok(html.includes('dir="rtl"'));
  assert.ok(html.includes("&lt;script&gt;bad"));
  assert.ok(html.includes("input[name=provider]:checked"));
  assert.ok(html.includes("getState()"));
  assert.ok(!html.includes("<script>bad"));
});

test("fresh setup distinguishes bundled OCR and hides maintenance actions", () => {
  const html = capabilitySetupHtml([]);
  assert.ok(html.includes("English + Hebrew included"));
  assert.ok(html.includes("Reading scanned documents"));
  assert.ok(!html.includes('data-action="repair"'));
  assert.ok(html.includes('id="verify" hidden'));
  assert.ok(html.includes('id="resume" data-action="resume" hidden'));
  assert.ok(html.includes("action:'locale'"));
  assert.ok(html.includes("action:'confirmSetup'"));
  assert.ok(capabilitySetupHtml([], "", "en", { maintenance: true }).includes('data-action="repair"'));
});


test("Codex project defaults preserve existing config and later user choices", async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "editorlm-codex-defaults-"));
  try {
    await writeProjectCapabilities(root, { schemaVersion: 1, hosts: ["codex"], enabled: {}, pendingReload: false });
    const config = join(root, ".codex", "config.toml");
    await fs.mkdir(join(root, ".codex"));
    const original = '# User settings\nmodel = "user-model"\nmodel_reasoning_effort = "high"\n';
    await fs.writeFile(config, original);
    await initializeProject(root, { conversation: "English", artifact: "English" });
    assert.equal(await fs.readFile(config, "utf8"), original);
    await restoreEditorLmWorkflowDefaults(root);
    assert.equal(await fs.readFile(config, "utf8"), original);
    await fs.unlink(config);
    await initializeProject(root, { conversation: "English", artifact: "English" });
    await assert.rejects(fs.access(config));
    await restoreEditorLmWorkflowDefaults(root);
    await assert.rejects(fs.access(config));
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

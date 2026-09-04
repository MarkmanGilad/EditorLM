import assert from "node:assert/strict";
import test from "node:test";
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { initializeProject, restoreEditorLmWorkflowDefaults } from "../src/project/projectInitializer.js";
import { readProjectCapabilities, writeProjectCapabilities, type AgentHost } from "../src/capabilities/projectState.js";
import { parseProjectSettingsMarkdown, buildProjectSettingsMarkdown, readProjectSettings } from "../src/core/projectSettings.js";
import { capabilitySetupHtml } from "../src/ui/capabilitySetup.js";
import { validateOcrLanguages } from "../src/core/languages.js";

test("each host selection generates independent core stubs without medical assets", async () => {
  for (const hosts of [["codex"], ["claude-code"], ["codex", "claude-code"]] as AgentHost[][]) {
    const root = await fs.mkdtemp(join(tmpdir(), "editorlm-modular-"));
    try {
      const state = await readProjectCapabilities(root);
      state.hosts = hosts;
      await writeProjectCapabilities(root, state);
      await initializeProject(root, { conversation: "Hebrew", artifact: "French" });
      for (const host of hosts) {
        assert.equal((await fs.readdir(join(root, host === "codex" ? ".agents" : ".claude", "skills"))).length, 12);
        await fs.access(join(root, host === "codex" ? "AGENTS.md" : "CLAUDE.md"));
      }
      if (!hosts.includes("codex")) await assert.rejects(fs.access(join(root, "AGENTS.md")));
      await assert.rejects(fs.access(join(root, ".editorlm", "law")));
      const manifest = JSON.parse(await fs.readFile(join(root, ".editorlm/state/managed-skill-stubs.json"), "utf8"));
      assert.equal(manifest.schemaVersion, 2);
      assert.equal(manifest.skills.length, 12 * hosts.length);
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
    const state = await readProjectCapabilities(root);
    state.hosts = ["codex", "claude-code"];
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

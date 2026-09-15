import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import test from "node:test";
import * as config from "../src/integrations/codexMcpConfig.js";
import * as ownership from "../src/integrations/codexMcpOwnership.js";

test("real registration entry point passes old VS Code locations while selecting the new shared registry", async () => {
  const source = await fs.readFile("out/src/integrations/codexMcpRegistration.js", "utf8");
  const nativeRequire = createRequire(resolve("package.json"));
  for (const profile of [false, true]) {
    const root = await fs.mkdtemp(join(tmpdir(), "editorlm-registration-integration-"));
    try {
      const userRoot = join(root, "Roaming", "Code", "User"), project = join(root, "project");
      const oldStorage = join(userRoot, "globalStorage", "editorlm.editorlm");
      const storage = profile ? join(userRoot, "profiles", "fixture", "globalStorage", "editorlm.editorlm") : oldStorage;
      const oldRegistry = join(oldStorage, "mcp-bridges"), newRegistry = join(root, "Local", "EditorLM", "mcp-bridges");
      const serverPath = join(root, "new-runtime", "mcp", "server.js");
      const tools: string[] = config.editorLmMcpTools.filter(tool => !["editorlm_manage_capabilities", "editorlm_add_ocr_language", "editorlm_get_source_record", "editorlm_update_source_record", "editorlm_read_source_text", "editorlm_check_references", "editorlm_correct_source_text", "editorlm_get_source_contact_sheet", "editorlm_get_source_visual_review", "editorlm_submit_source_visual_review"].includes(tool));
      tools.splice(5, 0, "search_impairment_schedule");
      const original = `[mcp_servers.editorlm]\ncommand = ${JSON.stringify(process.execPath)}\nargs = ${JSON.stringify([join(oldStorage, "mcp-runtime", "mcp", "server.js"), "--bridge-registry", oldRegistry])}\nstartup_timeout_sec = 30\n`
        + tools.map(tool => `\n[mcp_servers.editorlm.tools.${tool}]\napproval_mode = "approve"\n`).join("");
      await fs.writeFile(join(root, "config.toml"), original);
      const module = { exports: {} as { enableEditorLmMcp(context: unknown, registry: string): Promise<{ applied: boolean; changed: boolean }> } };
      const dependencies: Record<string, unknown> = {
        vscode: { workspace: { workspaceFolders: [{ uri: { scheme: "file", fsPath: project } }] } },
        "../core/usageConsent.js": { hasUsageConsent: async () => true, missingHostConsent: async () => [] },
        "./codexMcpConfig.js": config, "./codexMcpOwnership.js": ownership,
        "./registrationInventory.js": { trackRegistration: async (_entry: unknown, apply: () => Promise<unknown>) => apply() },
        "../capabilities/projectState.js": { readProjectCapabilities: async () => ({ hosts: ["codex"], enabled: {} }) },
        "./nodeRuntime.js": { findSqliteCapableNodeRuntime: async () => process.execPath },
        "./mcpRuntime.js": { installMcpRuntime: async () => ({ serverPath, changed: false }) },
      };
      runInNewContext(source, { module, exports: module.exports, process: { env: { CODEX_HOME: root } },
        require: (id: string) => id in dependencies ? dependencies[id] : nativeRequire(id) });
      const context = { globalStorageUri: { fsPath: storage }, extensionPath: join(root, "extension"), globalState: { update: async () => {} } };
      assert.equal((await module.exports.enableEditorLmMcp(context, newRegistry)).changed, true);
      assert.equal((await module.exports.enableEditorLmMcp(context, newRegistry)).changed, false);
      const updated = await fs.readFile(join(root, "config.toml"), "utf8");
      assert.ok(config.hasCompleteEditorLmMcpRegistration(updated, process.execPath, serverPath, newRegistry, true));
      const backup = (await fs.readdir(root)).find(name => name.includes("legacy-backup"));
      assert.ok(backup);
      assert.equal(await fs.readFile(join(root, backup), "utf8"), original);
    } finally { await fs.rm(root, { recursive: true, force: true }); }
  }
});

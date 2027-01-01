import * as agentHostRegistry from "../src/core/agentHosts.js";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import test from "node:test";
import * as config from "../src/integrations/codexMcpConfig.js";
import * as ownership from "../src/integrations/codexMcpOwnership.js";
import * as diagnostics from "../src/shared/installationDiagnostics.js";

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
  const tools = [
    "editorlm_project_status", "editorlm_quote_embedding", "editorlm_embed_sources",
    "editorlm_embedding_status", "semantic_search_sources", "search_impairment_schedule",
    "editorlm_open_project_file", "editorlm_get_source_processing_status", "editorlm_extract_source",
    "editorlm_start_source_ocr", "editorlm_get_source_review_queue", "editorlm_get_source_unresolved_pages",
    "editorlm_open_source_page", "editorlm_get_rendered_source_page", "editorlm_submit_source_page_review",
    "editorlm_complete_source_review", "editorlm_update_corpus_map", "editorlm_estimate_embedding_tokens",
    "editorlm_build_evidence_pdf", "editorlm_finalize_document", "editorlm_finalize_word",
    "get_project_workflow", "get_skill_reference", "get_skill",
  ];
      const original = `[mcp_servers.editorlm]\ncommand = ${JSON.stringify(process.execPath)}\nargs = ${JSON.stringify([join(oldStorage, "mcp-runtime", "mcp", "server.js"), "--bridge-registry", oldRegistry])}\nstartup_timeout_sec = 30\n`
        + tools.map(tool => `\n[mcp_servers.editorlm.tools.${tool}]\napproval_mode = "approve"\n`).join("");
      await fs.writeFile(join(root, "config.toml"), original);
      const module = { exports: {} as { enableEditorLmMcp(context: unknown, registry: string): Promise<{ applied: boolean; changed: boolean }> } };
      const dependencies: Record<string, unknown> = {
        "../core/agentHosts.js": agentHostRegistry,
        "../shared/installationDiagnostics.js": diagnostics,
        vscode: { workspace: { isTrusted: true, workspaceFolders: [{ uri: { scheme: "file", fsPath: project } }] } },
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

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { addEditorLmMcpSection, editorLmMcpTools, hasCompleteEditorLmMcpRegistration, removeEditorLmMcpSection } from "../src/integrations/codexMcpConfig.js";
import { secureSecretMatch } from "../src/integrations/bridgeSecurity.js";
import { nodeRuntimeSupportsSqlite } from "../src/integrations/nodeRuntime.js";
import { ManagedToolService } from "../src/tools/managedToolService.js";

test("Stage 8 MCP registration is explicit, scoped, removable, and contains no credential", () => {
  const original = "model = \"gpt-test\"\n\n[mcp_servers.other]\ncommand = \"other\"\n";
  const enabled = addEditorLmMcpSection(original, "C:\\node.exe", "C:\\editorlm\\server.js", "C:\\editorlm\\bridge.json");
  assert.match(enabled, /\[mcp_servers\.editorlm\]/);
  assert.match(enabled, /server\.js/);
  for (const tool of editorLmMcpTools) {
    assert.match(enabled, new RegExp(`\\[mcp_servers\\.editorlm\\.tools\\.${tool}\\]\\napproval_mode = "approve"`));
  }
  assert.doesNotMatch(enabled, /access[_-]?token|refresh[_-]?token|OPENAI_API_KEY/i);
  assert.equal(hasCompleteEditorLmMcpRegistration(enabled, "C:\\node.exe", "C:\\editorlm\\server.js", "C:\\editorlm\\bridge.json"), true);
  assert.equal(hasCompleteEditorLmMcpRegistration("[mcp_servers.editorlm]", "C:\\node.exe", "C:\\editorlm\\server.js", "C:\\editorlm\\bridge.json"), false);
  assert.equal(removeEditorLmMcpSection(enabled).trim(), original.trim());
});

test("Stage 8 installation consent registers all local tools without a second confirmation", async () => {
  const extension = await readFile("src/extension.ts", "utf8");
  const registration = await readFile("src/integrations/codexMcpRegistration.ts", "utf8");
  assert.match(extension, /applyInstallationMcpRegistration\(context, bridge\.registryPath\)/);
  assert.match(extension, /mcpRegistrationPromise\.then\(\(\) => openCodexSidebar\(\)\)/);
  assert.match(extension, /await mcpRegistrationPromise;/);
  assert.match(extension, /enableEditorLmMcp\(context, bridge\.registryPath\)/);
  assert.match(extension, /reloadCodexForChangedMcpRegistration\(\)/);
  assert.match(registration, /hasCompleteEditorLmMcpRegistration/);
  assert.match(extension, /executeCommand\("editorlm\.enableCodexTools"\)/);
  assert.doesNotMatch(registration, /showWarningMessage\(\s*"Finish EditorLM installation/);
});

test("Stage 8 MCP runtime verifies built-in SQLite before registration", async () => {
  assert.equal(await nodeRuntimeSupportsSqlite(process.execPath), true);
  assert.equal(await nodeRuntimeSupportsSqlite("editorlm-node-command-that-does-not-exist"), false);
  const registration = await readFile("src/integrations/codexMcpRegistration.ts", "utf8");
  assert.match(registration, /\["mcp", "embedding", "gateway", "shared", "core", "impairmentSchedule", "tools"\]/);
});

test("Stage 8 copied MCP runtime starts with every transitive product dependency", async () => {
  const registration = await readFile("src/integrations/codexMcpRegistration.ts", "utf8");
  const folderList = registration.match(/for \(const folder of (\[[^\]]+\])\)/)?.[1];
  assert.ok(folderList, "MCP runtime folder list was not found.");
  const folders = JSON.parse(folderList) as string[];
  const runtimeRoot = await mkdtemp(join(tmpdir(), "editorlm-mcp-runtime-"));
  let child: ReturnType<typeof spawn> | undefined;
  try {
    for (const folder of folders) {
      await cp(join("out", "src", folder), join(runtimeRoot, folder), { recursive: true });
    }
    child = spawn(process.execPath, [join(runtimeRoot, "mcp", "server.js"), "--bridge", "unused-bridge.json"], {
      cwd: process.cwd(), stdio: ["pipe", "pipe", "pipe"],
    });
    let response: { result?: { serverInfo?: { name?: string } } } | undefined;
    let stderr = "";
    child.stdout!.setEncoding("utf8");
    child.stderr!.setEncoding("utf8");
    child.stdout!.on("data", (data: string) => {
      const line = data.split("\n").find((entry) => entry.trim());
      if (line) response = JSON.parse(line) as typeof response;
    });
    child.stderr!.on("data", (data: string) => { stderr += data; });
    child.stdin!.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} })}\n`);
    await waitFor(() => Boolean(response) || Boolean(child?.exitCode));
    assert.equal(response?.result?.serverInfo?.name, "editorlm", stderr);
  } finally {
    child?.kill();
    await rm(runtimeRoot, { recursive: true, force: true });
  }
});

test("Stage 8 bridge compares its local authentication secret safely", () => {
  assert.equal(secureSecretMatch("correct-secret", "correct-secret"), true);
  assert.equal(secureSecretMatch("wrong-secret", "correct-secret"), false);
  assert.equal(secureSecretMatch(undefined, "correct-secret"), false);
});

test("Stage 8 keeps one bridge descriptor per VS Code window", async () => {
  const bridge = await readFile("src/integrations/editorLmBridge.ts", "utf8");
  assert.match(bridge, /mcp-bridges/);
  assert.match(bridge, /`bridge-\$\{bridgeId\}\.json`/);
  assert.match(bridge, /workspaceRoot:/);
  assert.doesNotMatch(bridge, /"mcp-bridge\.json"/);
});

test("the project-file opener permits hidden project files but rejects traversal", async () => {
  const bridge = await readFile("src/integrations/editorLmBridge.ts", "utf8");
  assert.match(bridge, /segment === "\." \|\| segment === "\.\."/);
  assert.doesNotMatch(bridge, /segment\.startsWith\("\."\)/);
  assert.match(bridge, /workspace-relative project file without traversal/);
});

test("Stage 8 reconciles old MCP registration paths automatically", async () => {
  const registration = await readFile("src/integrations/codexMcpRegistration.ts", "utf8");
  assert.doesNotMatch(registration, /installationRegistrationAppliedKey,[^\n]+\)\) return/);
  assert.match(registration, /registerEditorLmMcp\(context, registryPath\)/);
  const enabled = addEditorLmMcpSection("", "node", "server.js", "bridges");
  assert.match(enabled, /--bridge-registry/);
});

test("managed OCR operations outlive the short bridge timeout without duplicate retries", async () => {
  const bridge = await readFile("src/mcp/bridgeClient.ts", "utf8");
  assert.match(bridge, /method === "managed_tool" \? 150_000 : 30_000/);
  assert.doesNotMatch(bridge, /retry.*managed_tool/i);
});

test("MCP stdio server exposes the approved task-level tool surface", async () => {
  const child = spawn(process.execPath, ["out/src/mcp/server.js", "--bridge", "unused-bridge.json"], { cwd: process.cwd(), stdio: ["pipe", "pipe", "pipe"] });
  const responses: unknown[] = [];
  let buffer = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (data: string) => {
    buffer += data;
    let end;
    while ((end = buffer.indexOf("\n")) >= 0) {
      responses.push(JSON.parse(buffer.slice(0, end)));
      buffer = buffer.slice(end + 1);
    }
  });
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} })}\n`);
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} })}\n`);
  await waitFor(() => responses.length === 2);
  child.kill();
  const initialize = responses[0] as { result?: { serverInfo?: { name?: string } } };
  const listed = responses[1] as { result?: { tools?: Array<{ name?: string; inputSchema?: { properties?: Record<string, unknown> } }> } };
  assert.equal(initialize.result?.serverInfo?.name, "editorlm");
  assert.deepEqual(listed.result?.tools?.map((tool) => tool.name), [
    "editorlm_project_status", "editorlm_quote_embedding", "editorlm_embed_sources",
    "editorlm_embedding_status", "semantic_search_sources", "search_impairment_schedule", "editorlm_open_project_file",
    "editorlm_get_source_processing_status", "editorlm_extract_source", "editorlm_start_source_ocr", "editorlm_get_source_review_queue", "editorlm_open_source_page", "editorlm_get_rendered_source_page", "editorlm_submit_source_page_review", "editorlm_complete_source_review", "editorlm_build_evidence_pdf", "editorlm_finalize_document", "editorlm_finalize_word",
    "get_project_workflow", "get_project_tool_guide", "get_skill",
  ]);
  const skillTool = listed.result?.tools?.find((tool) => tool.name === "get_skill");
  assert.deepEqual(Object.keys(skillTool?.inputSchema?.properties ?? {}), ["workspace_root", "name"]);
  assert.doesNotMatch(JSON.stringify(skillTool), /source-processing|evidence-review|finalize/);
  const workflowTool = listed.result?.tools?.find((tool) => tool.name === "get_project_workflow");
  assert.deepEqual(Object.keys(workflowTool?.inputSchema?.properties ?? {}), ["workspace_root"]);
  assert.doesNotMatch(JSON.stringify(listed), /build_hebrew_docx|project_layout|extract-source\.py/);
});

test("MCP returns the rendered OCR page to the conversation without opening a PDF", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-rendered-page-"));
  const imagePath = ".editorlm/artifacts/scan/ocr/pages/page-0001.png";
  try {
    await mkdir(join(root, ".editorlm", "state"), { recursive: true });
    await mkdir(join(root, ".editorlm", "artifacts", "scan", "ocr", "pages"), { recursive: true });
    await writeFile(join(root, ".editorlm", "state", "source-registry.json"), JSON.stringify({
      sources: { "sources/scan.pdf": { ocrPending: { reviewQueuePath: ".editorlm/artifacts/scan/ocr/review-queue.json" } } },
    }), "utf8");
    await writeFile(join(root, ".editorlm", "artifacts", "scan", "ocr", "manifest.json"), JSON.stringify({ pages: [{ page: 1, imagePath }] }), "utf8");
    await writeFile(join(root, ...imagePath.split("/")), Buffer.from([137, 80, 78, 71]));
    const service = new ManagedToolService(root, async () => { throw new Error("The PDF viewer must not open for a rendered-page request."); });
    const result = await service.getRenderedPage("sources/scan.pdf", 1);
    assert.deepEqual(result, { source: "sources/scan.pdf", page: 1, imageBase64: "iVBORw==" });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Stage 8 packaging includes explicit enable/remove commands without adding panel workflow controls", async () => {
  const manifest = JSON.parse(await readFile("package.json", "utf8")) as {
    contributes?: { commands?: Array<{ command?: string }> };
    scripts?: Record<string, string>;
  };
  const commands = manifest.contributes?.commands?.map((entry) => entry.command) ?? [];
  assert.ok(commands.includes("editorlm.enableCodexTools"));
  assert.ok(commands.includes("editorlm.disableCodexTools"));
  assert.equal(manifest.scripts?.["vscode:uninstall"], "node ./out/src/integrations/uninstall.js");
  const panel = await readFile("src/ui/panel.ts", "utf8");
  assert.doesNotMatch(panel, /enableCodexTools|quote_embedding|embed_sources|semantic_search_sources/);
});

test("Stage 8 uninstall hook removes only EditorLM's Codex registration", async () => {
  const codexHome = await mkdtemp(join(tmpdir(), "editorlm-uninstall-"));
  const configPath = join(codexHome, "config.toml");
  await mkdir(codexHome, { recursive: true });
  const original = "model = \"gpt-test\"\n\n[mcp_servers.other]\ncommand = \"other\"\n";
  await writeFile(configPath, addEditorLmMcpSection(original, "node", "server.js", "bridge.json"), "utf8");
  try {
    await new Promise<void>((resolve, reject) => {
      const child = spawn(process.execPath, ["out/src/integrations/uninstall.js"], {
        cwd: process.cwd(), env: { ...process.env, CODEX_HOME: codexHome }, stdio: "ignore",
      });
      child.once("error", reject);
      child.once("exit", (code) => code === 0 ? resolve() : reject(new Error(`Uninstall hook exited with ${code}.`)));
    });
    assert.equal((await readFile(configPath, "utf8")).trim(), original.trim());
  } finally {
    await rm(codexHome, { recursive: true, force: true });
  }
});

async function waitFor(predicate: () => boolean): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > 5_000) throw new Error("Timed out waiting for MCP server response.");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

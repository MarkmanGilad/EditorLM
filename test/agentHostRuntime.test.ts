import { copilotImageTransportBlock } from "../src/integrations/copilotImageTransport.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, writeFile, readFile, rm, access } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { installMcpRuntime } from "../src/integrations/mcpRuntime.js";
import { trackRegistration, listTrackedRegistrations } from "../src/integrations/registrationInventory.js";
import { updateOwnedCodexRegistration } from "../src/integrations/codexMcpOwnership.js";
import { claudeMcpRegistration } from "../src/integrations/claudeMcpConfig.js";
import { persistClaudeMcpRegistration } from "../src/integrations/claudeMcpRegistration.js";
import { editorLmApplicationDataRoot } from "../src/core/usageConsent.js";
import { agentHostIds } from "../src/core/agentHosts.js";
import { verifyInstalledHostSetup } from "../src/integrations/mcpSetupCheck.js";
import { addEditorLmMcpSection } from "../src/integrations/codexMcpConfig.js";

test("real retained runtime starts with both hosts and the omitted flag, rejecting malformed flags", { timeout: 60_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-retained-hosts-"));
  try {
    const runtime = await installMcpRuntime({ globalStorageUri: { fsPath: root }, extensionPath: process.cwd(), extension: { packageJSON: { version: "0.0.1" } } });
    assert.equal(runtime.changed, true);
    await assert.rejects(access(join(dirname(dirname(runtime.serverPath)), "capabilities")), { code: "ENOENT" });
    const input = [{ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }, { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }].map(value => JSON.stringify(value)).join("\n") + "\n";
    for (const hostArgs of [[], ...agentHostIds.map(host => ["--agent-host", host])]) {
      const child = spawnSync(process.execPath, [runtime.serverPath, "--bridge", join(root, "absent.json"), ...hostArgs], { cwd: root, input, encoding: "utf8", timeout: 15_000, windowsHide: true });
      assert.equal(child.status, 0, child.stderr);
      const replies = child.stdout.trim().split("\n").map(line => JSON.parse(line));
      assert.equal(replies.find(reply => reply.id === 1)?.result?.serverInfo?.name, "editorlm");
      assert.ok(replies.find(reply => reply.id === 2)?.result?.tools?.some((tool: any) => tool.name === "get_skill"));
    }
    for (const hostArgs of [["--agent-host"], ["--agent-host", "unknown"], ["--agent-host", "--project-root", root], ["--agent-host", "codex", "--agent-host", "claude-code"]]) {
      const child = spawnSync(process.execPath, [runtime.serverPath, "--bridge", join(root, "absent.json"), ...hostArgs], { cwd: root, input, encoding: "utf8", timeout: 5000, windowsHide: true });
      assert.notEqual(child.status, 0); assert.match(child.stderr, /invalid_agent_host/); assert.equal(child.stdout, "");
    }
  } finally { await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});
test("copied uninstall helper cleans only its installation without original extension files", { timeout: 60_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-retained-cleanup-"));
  try {
    const runtime = await installMcpRuntime({ globalStorageUri: { fsPath: join(root, "retained") }, extensionPath: process.cwd(), extension: { packageJSON: { version: "0.0.1" } } });
    const environment = { ...process.env, LOCALAPPDATA: join(root, "local"), XDG_DATA_HOME: join(root, "data"), HOME: root, USERPROFILE: root, NODE_PATH: "" };
    const dataRoot = editorLmApplicationDataRoot(process.platform, environment, root);
    const inventory = join(dataRoot, "EditorLM", "state", "registrations");
    const first = join(root, "absent-extension-a"), second = join(root, "absent-extension-b");
    for (const host of agentHostIds) {
      for (const [suffix, extensionPath] of [["a", first], ["b", second]]) {
        const project = join(root, `${host}-${suffix}`), configPath = join(project, "config.toml");
        await mkdir(project, { recursive: true });
        if (host === "codex") await writeFile(configPath, 'model = "preserve-user"\n');
        else await writeFile(join(project, ".mcp.json"), JSON.stringify({ mcpServers: { unrelated: { command: "preserve-user" } } }));
        if (host === "github-copilot") {
          await mkdir(join(project, ".vscode"));
          await writeFile(join(project, ".vscode/settings.json"), `{${copilotImageTransportBlock}"editor.fontSize": 17}`);
        }
        const entry = { host, owner: `${host}-${suffix}`, project, configPath, extensionPath };
        await trackRegistration<unknown>(entry, () => host === "codex"
          ? updateOwnedCodexRegistration(configPath, entry.owner, { command: process.execPath, serverPath: runtime.serverPath, registryPath: join(root, "bridges"), medical: false })
          : host === "github-copilot" ? Promise.resolve() : persistClaudeMcpRegistration(project, claudeMcpRegistration(process.execPath, runtime.serverPath, join(root, "bridges"), project)), inventory);
      }
    }
    await assert.rejects(access(first), { code: "ENOENT" });
    const helper = join(dirname(dirname(runtime.serverPath)), "integrations", "uninstall.js");
    const child = spawnSync(process.execPath, [helper, "--extension-root", first], { cwd: root, env: environment, encoding: "utf8", timeout: 15_000, windowsHide: true });
    assert.equal(child.status, 0, child.stderr);
    assert.equal(await readFile(join(root, "github-copilot-a/.vscode/settings.json"), "utf8"), '{"editor.fontSize": 17}');
    assert.ok((await readFile(join(root, "github-copilot-b/.vscode/settings.json"), "utf8")).includes(copilotImageTransportBlock));
    const remaining = await listTrackedRegistrations(inventory);
    assert.equal(remaining.length, agentHostIds.length); assert.ok(remaining.every(entry => entry.extensionPath === second));
    assert.equal(await readFile(join(root, "codex-a/config.toml"), "utf8"), 'model = "preserve-user"\n');
    assert.match(await readFile(join(root, "codex-b/config.toml"), "utf8"), /mcp_servers.editorlm/);
    assert.deepEqual(JSON.parse(await readFile(join(root, "claude-code-a/.mcp.json"), "utf8")).mcpServers, { unrelated: { command: "preserve-user" } });
    assert.ok(JSON.parse(await readFile(join(root, "claude-code-b/.mcp.json"), "utf8")).mcpServers.editorlm);
  } finally { await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});
test("native setup verification selects only the matching registration format", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-host-check-"));
  try {
    const server = join(root, "probe.cjs"), configPath = join(root, "config");
    await writeFile(server, `require('node:readline').createInterface({input:process.stdin}).on('line', line => { const q=JSON.parse(line); if(!q.id)return; const result=q.id===1?{serverInfo:{name:'editorlm'},capabilities:{tools:{}}}:q.id===2?{tools:${JSON.stringify((await import("../src/integrations/codexMcpConfig.js")).editorLmMcpTools.map(name => ({name})))}}:{configured:true}; console.log(JSON.stringify({jsonrpc:'2.0',id:q.id,result})); });`);
    const options = { command: process.execPath, server, project: root, registry: root, configPath, medical: false };
    const codex = addEditorLmMcpSection("", process.execPath, server, root, false);
    const claude = JSON.stringify({ mcpServers: { editorlm: claudeMcpRegistration(process.execPath, server, root, root) } });
    for (const host of agentHostIds) {
      if (host === "github-copilot") {
        await verifyInstalledHostSetup(host, { ...options, verifyNativeRegistration: async () => true });
        await assert.rejects(verifyInstalledHostSetup(host, { ...options, verifyNativeRegistration: async () => false }), /configuration/);
        await assert.rejects(verifyInstalledHostSetup(host, options), /configuration/);
        continue;
      }
      const correct = host === "codex" ? codex : claude;
      await writeFile(configPath, correct); await verifyInstalledHostSetup(host, options); assert.equal(await readFile(configPath, "utf8"), correct);
      await writeFile(configPath, host === "codex" ? claude : codex);
      await assert.rejects(verifyInstalledHostSetup(host, options), new RegExp(`setup_check:${host}:configuration`));
    }
    await assert.rejects(verifyInstalledHostSetup("unknown" as any, options), /configuration/);
  } finally { await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});


test("Windows setup checks use the exact deep project for each host and for the portable launcher", { skip: process.platform !== "win32", timeout: 45_000 }, async t => {
  const { probeMcpRuntime } = await import("../src/integrations/mcpSetupCheck.js");
  const { registerClaudeGuidance } = await import("../src/integrations/claudeGuidanceRegistration.js");
  const { portableGuidanceInvocation } = await import("../src/integrations/claudePortableLauncher.js");
  const { editorLmMcpTools } = await import("../src/integrations/codexMcpConfig.js");
  const temp = await mkdtemp(join(tmpdir(), "elm-mcp-long-"));
  t.after(() => rm(temp, { recursive: true, force: true, maxRetries: 5 }));
  const appData = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = join(temp, "profile");
  t.after(() => { if (appData === undefined) delete process.env.LOCALAPPDATA; else process.env.LOCALAPPDATA = appData; });
  let project = temp;
  while (project.length < 295) project = join(project, "ניסוי #2 (נתיב ארוך) ; English");
  await mkdir(project, {recursive:true});
  // The project is real. The local server accepts only the correct directory and project argument.
  const server = join(temp, "server.js"), configPath = join(project, ".mcp.json");
  const checkServer = (cwd: string) => writeFile(server, `
    const fs = require("node:fs"), assert = require("node:assert/strict");
    assert.equal(process.argv.at(-1), ${JSON.stringify(project)});
    assert.equal(fs.realpathSync.native("."), fs.realpathSync.native(${JSON.stringify(cwd)}));
    require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
      const q = JSON.parse(line);
      if (!q.id) return;
      const result = q.id === 1 ? {serverInfo:{name:"editorlm"}, capabilities:{tools:{}}}
        : q.id === 2 ? {tools:${JSON.stringify(editorLmMcpTools.map(name => ({name})))}}
        : {configured: q.method === "editorlm/setup-check"};
      console.log(JSON.stringify({jsonrpc:"2.0", id:q.id, result}));
    });
  `);
  const options = { command:process.execPath, server, project, registry:temp, configPath, medical:false };
  await checkServer(project);
  for (const host of agentHostIds) await probeMcpRuntime(host, options);
  // The portable launcher uses the local runtime as its working directory,
  // but must still bind the same original project argument.
  await checkServer(temp);
  await writeFile(configPath, JSON.stringify({mcpServers:{editorlm:{type:"stdio",...portableGuidanceInvocation("mcp")}}}));
  try {
    await registerClaudeGuidance(project, { mode:"native", node:process.execPath, loader:join(temp,"claudeGuidance.js"), registry:temp, project });
    await verifyInstalledHostSetup("claude-code", options);
  } finally { await registerClaudeGuidance(project); }
  await checkServer(project);
  // A missing working directory can deliver late ENOTCONN errors on both output pipes.
  await assert.rejects(probeMcpRuntime(agentHostIds[0], { ...options, project:join(project, "missing") }), /runtime|ENOENT/);
  await probeMcpRuntime(agentHostIds[0], options);
});

test("Claude setup probes the portable launcher and rejects changed launcher bytes", { skip: process.platform !== "win32" }, async () => {
  const { registerClaudeGuidance } = await import("../src/integrations/claudeGuidanceRegistration.js");
  const { portableGuidanceInvocation } = await import("../src/integrations/claudePortableLauncher.js");
  const root = await mkdtemp(join(tmpdir(), "editorlm portable probe "));
  try {
    const server = join(root, "server.js"), configPath = join(root, ".mcp.json");
    assert.ok(!JSON.stringify(portableGuidanceInvocation("mcp")).includes("${CLAUDE_PROJECT_DIR}"));
    const names = (await import("../src/integrations/codexMcpConfig.js")).editorLmMcpTools;
    await writeFile(server, `require('node:readline').createInterface({input:process.stdin}).on('line', line => { const q=JSON.parse(line); if(!q.id)return; const result=q.id===1?{serverInfo:{name:'editorlm'},capabilities:{tools:{}}}:q.id===2?{tools:${JSON.stringify(names.map(name=>({name})))}}:{configured:true}; console.log(JSON.stringify({jsonrpc:'2.0',id:q.id,result})); });`);
    await registerClaudeGuidance(root, { mode: "native", node: process.execPath, loader: join(root, "claudeGuidance.js"), registry: root, project: root });
    await writeFile(configPath, JSON.stringify({ mcpServers: { editorlm: { type: "stdio", ...portableGuidanceInvocation("mcp") } } }));
    const options = { command: process.execPath, server, project: root, registry: root, configPath, medical: false };
    await verifyInstalledHostSetup("claude-code", options);
    // A child startup failure must be identified as the launcher path, not a successful direct-Node probe.
    await writeFile(server, "process.exit(1);");
    await assert.rejects(verifyInstalledHostSetup("claude-code", options), /setup_check:claude-code:launcher/);
    const message = (await import("../src/ui/capabilityMessages.js")).capabilityMessage("setup_check:claude-code:launcher", "en");
    assert.match(message, /organizational PowerShell policy/); assert.match(message, /does not bypass/);
    await writeFile(join(root, ".editorlm/tools/claude-guidance.ps1"), "# manually changed");
    await assert.rejects(verifyInstalledHostSetup("claude-code", options), /configuration/);
  } finally { await registerClaudeGuidance(root).catch(() => undefined); await rm(root, {recursive:true,force:true,maxRetries:5,retryDelay:100}); }
});

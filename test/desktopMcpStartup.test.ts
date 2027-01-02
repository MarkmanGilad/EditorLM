import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm, readFile, writeFile } from "node:fs/promises";
import { join, win32 } from "node:path";
import { runInNewContext } from "node:vm";
import { tmpdir } from "node:os";
import * as desktopMessages from "../src/ui/desktopMessages.js";
import { locales } from "../src/ui/interfaceLocale.js";
import { updateOwnedCodexRegistration, refreshOwnedCodexRuntime } from "../src/integrations/codexMcpOwnership.js";

test("a real connection change names the correct desktop product and waits for the user's choice", async () => {
  const source = await readFile("out/src/extension.js", "utf8");
  const start = source.indexOf("async function reloadCodexForChangedMcpRegistration(");
  const end = source.indexOf("async function handlePdfPageUri(", start);
  assert.ok(start >= 0 && end > start);
  for (const locale of locales) {
    let accept = false;
    const commands: string[] = [];
    const notify = runInNewContext(source.slice(start, end) + ";reloadCodexForChangedMcpRegistration", {
      process:{env:{EDITORLM_DESKTOP_SESSION_FILE:"test"}}, interfaceLocale_js_1:{getInterfaceLocale:()=>locale},
      desktopMessages_js_1:desktopMessages,
      vscode: {window:{showInformationMessage:async (message:string, action:string) => {
        assert.match(message,/EditorLM/);
        assert.match(message,/Codex/);
        assert.doesNotMatch(message,/VS Code/);
        assert.equal(action, desktopMessages.desktopText(locale,"reload"));
        return accept ? action : undefined;
      }}, commands:{executeCommand:async (id:string) => { commands.push(id); }}},
    });
    await notify();
    assert.equal(commands.length, 0);
    accept = true;
    await notify();
    assert.deepEqual(commands, ["workbench.action.reloadWindow"]);
  }
});

test("Windows startup uses the editor's drive casing without retargeting an unchanged Codex server", async () => {
  const source = await readFile("out/src/integrations/desktopMcpStartup.js", "utf8");
  const userData = "D:\\Users\\Name\\AppData\\Roaming\\EditorLM";
  const runtime = "D:\\Programs\\EditorLM Desktop\\runtime", applicationData = "D:\\Users\\Name\\AppData\\Roaming";
  const command = win32.join(runtime, "node", "node.exe"), registry = win32.join(applicationData, "EditorLM", "mcp-bridges");
  const storage = win32.join("d:" + userData.slice(2), "User", "globalStorage", "editorlm.editorlm");
  const server = (version: string) => win32.join(storage, "mcp-runtimes", version, "mcp", "server.js");
  let version = "2.7.28", active = server(version), selected = true;
  const installed: string[] = [];
  const stubs: Record<string, unknown> = {
    "node:path": win32,
    "node:fs/promises": { lstat: async () => ({isFile: () => true}),
      readFile: async (file:string) => file.endsWith("package.json") ? JSON.stringify({version}) :
        JSON.stringify([command, active, "--bridge-registry", registry]) },
    "../core/agentHosts.js": {codexAgentHost:"codex",desktopAgentSelected:()=>selected},
    "../core/usageConsent.js": {missingHostConsent:async () => []},
    "./codexMcpOwnership.js": {ownedCodexSection: (s:string) => s,
      refreshOwnedCodexRuntime: async (_file:string, _command:string, path:string) => { active = path; return true; }},
    "./nodeRuntime.js": {findSqliteCapableNodeRuntime:async () => command},
    "./mcpRuntime.js": {installMcpRuntime: async ({globalStorageUri}:{globalStorageUri:{fsPath:string}}) => {
      installed.push(globalStorageUri.fsPath);
      return {serverPath: win32.join(globalStorageUri.fsPath, "mcp-runtimes", version, "mcp", "server.js")};
    }},
  };
  const api = {} as typeof import("../src/integrations/desktopMcpStartup.js");
  runInNewContext(source, {exports:api, require:(name:string) => stubs[name], process:{platform:"win32"}});
  const start = () => api.prepareDesktopMcp({extensionPath:"D:\\EditorLM", userData, runtime, applicationData});
  assert.equal(await start(),false);
  assert.deepEqual(installed,[]);
  version = "2.7.29";
  selected = false;
  assert.equal(await start(),false);
  assert.deepEqual(installed,[], "a saved receipt does not opt a user back in");
  selected = true;
  assert.equal(await start(),true);
  assert.equal(active,server(version));
  assert.equal(await start(),false);
  assert.deepEqual(installed,[storage], "only the actual version change was installed");
});

test("desktop upgrades retarget an existing owned server before Codex starts, preserving owners, permissions and user data", async t => {
  const root = await mkdtemp(join(tmpdir(), "elm-startup-"));
  t.after(() => rm(root, {recursive:true,force:true}));
  const config = join(root, "config.toml"), command = join(root, "node"), registryPath = join(root, "mcp-bridges");
  const server = (v:string) => join(root,"mcp-runtimes",v,"mcp","server.js");
  const refresh = () => refreshOwnedCodexRuntime(config,command,server("2.7.26"),registryPath);
  await writeFile(config, '# Personal settings\r\n[projects]\r\n');
  assert.equal(await refresh(), false);
  const first = {command, registryPath, serverPath:server("2.7.24"), medical:true};
  await updateOwnedCodexRegistration(config, "a", first);
  await updateOwnedCodexRegistration(config, "b", {...first, medical:false});
  const before = (await readFile(config, "utf8")).replaceAll("\n","\r\n") + "\r\n[custom]\r\nenabled = true\r\n";
  await writeFile(config, before);
  const receipt = () => readFile(config + ".editorlm-receipt.json","utf8").then(s=>JSON.parse(s));
  const original = await receipt();
  assert.equal(await refreshOwnedCodexRuntime(config,command,server("2.7.26"),registryPath + "other"), false);
  assert.equal(await refreshOwnedCodexRuntime(config,command,join(root,"other","2.7.26","mcp","server.js"),registryPath), false);
  assert.equal(await refresh(), true);
  const after = await readFile(config,"utf8");
  assert.equal(after, before.replace("2.7.24","2.7.26"));
  assert.deepEqual((await receipt()).owners, original.owners);
  assert.match(after,/search_impairment_schedule/);
  assert.equal(await refresh(), false);
  assert.equal(await updateOwnedCodexRegistration(config,"a",{...first,serverPath:server("2.7.26")}), false);
  await writeFile(config,after.replace("startup_timeout_sec = 30","startup_timeout_sec = 60"));
  assert.equal(await refreshOwnedCodexRuntime(config,command,server("2.7.27"),registryPath), false);
  assert.match(await readFile(config,"utf8"),/startup_timeout_sec = 60/);
});

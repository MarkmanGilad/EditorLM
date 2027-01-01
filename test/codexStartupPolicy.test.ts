import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile, unlink } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, posix, resolve, win32 } from "node:path";
import test, { type TestContext } from "node:test";
import { runInNewContext } from "node:vm";
import { agentHosts } from "../src/core/agentHosts.js";
import { verifyInstalledHostSetup } from "../src/integrations/mcpSetupCheck.js";
import { addEditorLmMcpSection, editorLmMcpTools, type CodexToolPolicy } from "../src/integrations/codexMcpConfig.js";
import { existingTagPolicy, ownedCodexSection, refreshOwnedCodexRuntime, updateOwnedCodexRegistration } from "../src/integrations/codexMcpOwnership.js";

const hash = (raw: string) => createHash("sha256").update(raw).digest("hex");
// Ordered approval lists from the .56/.59 and .65 release writers.
const tools = {
  beforeTags: "06da99e1f825e91e836a178c18057621a9a68310e6b4b1c49af1e9dfb32f5f6f",
  current: "82ca17948dc5ba561493b899b807e5bed28e636a9d45132ea813ca358d1b146b",
};
const settings = '# local\r\n[other]\r\nsetting = "keep"\r\n\r\n';
const trailing = '\r\n\r\n[other.table]\r\nkey = "עבודה"\r\n\r\n';

async function fixture(t: TestContext, base?: string) {
  const home = await mkdtemp(join(tmpdir(), "editorlm-policy-"));
  t.after(() => rm(home, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 }));
  const paths = base?.startsWith("d:") ? win32 : base ? posix : { join };
  const config = join(home, "config.toml"), receipt = config + ".editorlm-receipt.json";
  const storage = paths.join(base ?? home, "globalStorage", "editorlm.editorlm");
  const command = paths.join(base ?? home, "node", "node"), registryPath = paths.join(base ?? home, "mcp-bridges");
  const project = join(home, "project"), owner = JSON.stringify([storage, project]);
  const server = (version: string) => paths.join(storage, "mcp-runtimes", version, "mcp", "server.js");
  const read = () => readFile(config, "utf8");
  const registration = (version: string) => ({ command, registryPath, serverPath:server(version), medical:false });
  const seed = async (version: string, policy: CodexToolPolicy) => {
    const section = addEditorLmMcpSection("", command, server(version), registryPath, false, policy).trim();
    const names = [...section.matchAll(/^\[mcp_servers\.editorlm\.tools\.([^\]]+)\]$/gm)].map(m => m[1]);
    assert.equal(hash(names.join("\n")), tools[policy]);
    const content = settings + section.replaceAll("\n","\r\n") + trailing;
    await writeFile(config, content);
    const state = {schemaVersion:1, owners:{[hash(owner)]:{medical:false}}, ownedHash:hash(section)};
    await writeFile(receipt, JSON.stringify(state));
    return {content, state};
  };
  const refresh = (version: string) => refreshOwnedCodexRuntime(config, command, server(version), registryPath);
  return { home, config, receipt, project, owner, command, storage, registryPath, read, server, registration, seed, refresh };
}

for (const base of ["d:\\Users\\Test $& עברית\\EditorLM", "/Users/Test $& עברית/Library/Application Support/EditorLM"]) {
  test("exact path-only upgrade on " + base.slice(0, 2) + " preserves settings and old approvals across repeated startup and rollback", async t => {
    const f = await fixture(t, base);
    for (const from of ["2.7.56", "2.7.59", "2.7.65"]) {
      const policy = from === "2.7.65" ? "current" : "beforeTags";
      const {content,state} = await f.seed(from, policy);
      for (const version of ["2.7.66","2.7.65","2.7.66"]) {
        assert.equal(await f.refresh(version),true);
        assert.equal(await f.refresh(version),false);
        const stable = await readFile(f.receipt,"utf8");
        assert.equal(await f.read(),content.replace(from,version));
        assert.deepEqual(JSON.parse(stable).owners,state.owners);
        assert.equal(await updateOwnedCodexRegistration(f.config,f.owner,f.registration(version)),false);
        assert.equal(await readFile(f.receipt,"utf8"),stable);
        assert.equal(await f.read(),content.replace(from,version));
      }
    }
  });
}

test("startup refuses missing, ownerless, inconsistent receipts and unknown registrations", async t => {
  const f=await fixture(t);
  const {content,state}=await f.seed("2.7.59","beforeTags");
  await unlink(f.receipt);
  assert.equal(await f.refresh("2.7.66"),false);
  for (const other of [{...state,owners:{}},{...state,ownedHash:hash("wrong")}]) {
    await writeFile(f.receipt,JSON.stringify(other));
    assert.equal(await f.refresh("2.7.66"),false);
    assert.equal(await f.read(),content);
    await assert.rejects(updateOwnedCodexRegistration(f.config,f.owner,f.registration("2.7.66")),/ownership_conflict/);
  }
  for (const altered of [content.replace("approve","prompt"),content.replace("2.7.59","custom"),content.replace("mcp-runtimes","mcp-similar")]) {
    await writeFile(f.config,altered);
    await writeFile(f.receipt,JSON.stringify({...state,ownedHash:hash(ownedCodexSection(altered))}));
    assert.equal(await f.refresh("2.7.66"),false);
    if (altered.includes('"prompt"')) await assert.rejects(
      updateOwnedCodexRegistration(f.config,f.owner,f.registration("2.7.66")), /ownership_conflict/);
    assert.equal(await f.read(),altered);
  }
  await writeFile(f.receipt,"{}");
  await assert.rejects(f.refresh("2.7.66"),/receipt_invalid/);
});

test("a genuine late command change keeps old approvals and reports a changed connection exactly once", async t => {
  const f=await fixture(t);
  await f.seed("2.7.59","beforeTags");
  const reg={...f.registration("2.7.66"),command:join(f.home,"different","node")};
  assert.equal(await refreshOwnedCodexRuntime(f.config,reg.command,reg.serverPath,reg.registryPath),false);
  assert.equal(await updateOwnedCodexRegistration(f.config,f.owner,reg),true);
  assert.equal(await updateOwnedCodexRegistration(f.config,f.owner,reg),false);
  const after=await f.read();
  assert.doesNotMatch(after,/editorlm_list_tags|editorlm_find_tagged/);
  assert.ok(after.startsWith(settings)&&after.endsWith(trailing));
});

test("old approvals still require both tagging tools and a working project bridge on setup", async t => {
  const f = await fixture(t);
  const {state} = await f.seed("2.7.66", "beforeTags");
  const server = join(f.home,"server.js");
  const text = addEditorLmMcpSection("", process.execPath, server, f.registryPath, false, "beforeTags");
  await writeFile(f.config,text);
  await writeFile(f.receipt,JSON.stringify({...state,ownedHash:hash(ownedCodexSection(text))}));
  await mkdir(f.project);
  const check = () => verifyInstalledHostSetup("codex",{command:process.execPath,server,configPath:f.config,
    registry:f.registryPath,project:f.project,medical:false});
  const endpoint = (names: readonly string[], configured = true) => writeFile(server, [
    "const tools = "+JSON.stringify(names)+".map(name=>({name}));",
    "require('node:readline').createInterface({input:process.stdin}).on('line',line=>{",
    "const {id,method}=JSON.parse(line); if(!id) return;",
    "const result=method==='initialize'?{serverInfo:{name:'editorlm'},capabilities:{tools:{}}}:",
    "method==='tools/list'?{tools}:{configured:"+configured+"};",
    "console.log(JSON.stringify({id,result})); });",
  ].join("\n"));
  await endpoint(editorLmMcpTools);
  await check();
  for (const tag of ["editorlm_find_tagged","editorlm_list_tags"]) {
    await endpoint(editorLmMcpTools.filter(name=>name!==tag));
    await assert.rejects(check(), /setup_check:codex:tools/);
  }
  await endpoint(editorLmMcpTools,false);
  await assert.rejects(check(), /setup_check:codex:bridge/);
  await unlink(f.receipt);
  await assert.rejects(check(), /setup_check:codex:configuration/);
});

test("approval stays bound to its owner, exact settings and complete receipt", async t => {
  const f=await fixture(t), reg=f.registration("2.7.66");
  const {content,state}=await f.seed("2.7.66","beforeTags");
  const token=await existingTagPolicy(f.config,content,f.command,reg.serverPath,f.registryPath,false,f.owner);
  assert.ok(token);
  const approve=(owner:string)=>updateOwnedCodexRegistration(f.config,owner,{...reg,tagApproval:token});
  await writeFile(f.receipt,JSON.stringify({...state,owners:{...state.owners,[hash("another")]:{medical:false}}}));
  await assert.rejects(approve(f.owner),/concurrent_edit/);
  await assert.rejects(approve("another"),/concurrent_edit/);
  await writeFile(f.receipt,JSON.stringify(state));
  await writeFile(f.config,content+"# edit after prompt\r\n");
  await assert.rejects(approve(f.owner),/concurrent_edit/);
  assert.equal(await f.read(),content+"# edit after prompt\r\n");
  await writeFile(f.config,content);
  assert.equal(await approve(f.owner),true);
  const approved=await f.read();
  assert.ok(approved.startsWith(settings)&&approved.endsWith(trailing));
  assert.equal(ownedCodexSection(approved),addEditorLmMcpSection("",f.command,reg.serverPath,f.registryPath).trim());
  await assert.rejects(approve(f.owner),/concurrent_edit/);
  assert.equal(await f.refresh("2.7.66"),false);
});

test("trusted startup coalesces registrations and offers both tagging approvals only by explicit choice", async t => {
  const f=await fixture(t);
  await f.seed("2.7.59","beforeTags");
  assert.equal(await f.refresh("2.7.66"),true);
  const current=await f.read();
  const sourcePath=resolve("out/src/integrations/codexMcpRegistration.js");
  const nativeRequire=createRequire(sourcePath);
  const workspace={isTrusted:false,workspaceFolders:[{uri:{scheme:"file",fsPath:f.project}}]};
  let selected=true,consent=true,membership=true,installed=0,prompts=0;
  const dependencies:Record<string,unknown>={
    vscode:{workspace},
    "../core/agentHosts.js":{...nativeRequire("../core/agentHosts.js"),desktopAgentSelected:()=>selected},
    "../core/usageConsent.js":{hasUsageConsent:async()=>true,missingHostConsent:async()=>consent?[]:["codex"]},
    "../capabilities/projectState.js":{readProjectCapabilities:async()=>({hosts:membership?["codex"]:[],enabled:membership?{[agentHosts.codex.providerId]:true}:{}})},
    "./registrationInventory.js":{trackRegistration:async (_:unknown,apply:()=>Promise<boolean>)=>apply()},
    "./mcpRuntime.js":{installMcpRuntime:async()=>{installed++;return {changed:false,serverPath:f.server("2.7.66")};}},
    "./nodeRuntime.js":{findSqliteCapableNodeRuntime:async()=>f.command},
  };
  const api={} as typeof import("../src/integrations/codexMcpRegistration.js");
  runInNewContext(await readFile(sourcePath,"utf8"),{exports:api,process:{env:{CODEX_HOME:f.home}},require:(id:string)=>dependencies[id]??nativeRequire(id)});
  const ctx={extension:{packageJSON:{version:"2.7.66"}},globalStorageUri:{fsPath:f.storage},globalState:{get:()=>true}} as unknown as import("vscode").ExtensionContext;
  const run=()=>api.applyInstallationMcpRegistration(ctx,f.registryPath);
  const offer=(accept:boolean)=>api.offerTagToolApproval(ctx,f.registryPath,async()=>{prompts++;return accept;});
  const reject=async()=>{
    assert.equal((await run()).applied,false);
    assert.equal(await offer(true),"unavailable");
    assert.equal(prompts,0);
    assert.equal(installed,0);
  };
  await reject();
  workspace.isTrusted=true;selected=false;await reject();
  selected=true;consent=false;await reject();
  consent=true;membership=false;await reject();
  membership=true;
  const attempts=await Promise.all([run(),run(),run()]);
  assert.ok(attempts.every(result=>result.applied&&!result.changed));
  assert.equal(installed,1);
  assert.equal(prompts,0);
  assert.equal(await offer(false),"declined");
  assert.equal(await f.read(),current);
  await assert.rejects(api.offerTagToolApproval(ctx,f.registryPath,async()=>{consent=false;return true;}),/provider_not_enabled/);
  assert.equal(await f.read(),current);
  consent=true;
  assert.equal(await offer(true),"updated");
  assert.equal((await run()).changed,false);
  assert.equal(await offer(true),"unavailable");
  assert.equal(prompts,2);
  assert.match(await f.read(),/editorlm_list_tags/);
  assert.match(await f.read(),/editorlm_find_tagged/);
});

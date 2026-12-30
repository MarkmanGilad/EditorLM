const test = require('node:test');
const assert = require('node:assert/strict');
const {createRequire} = require('node:module');
const {runInNewContext} = require('node:vm');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');

test('starter waits for trust and project initialization before releasing the editor, then restores the same project', async t => {
  const documents = await fs.mkdtemp(path.join(os.tmpdir(),'elm-desktop-start-'));
  t.after(() => fs.rm(documents,{recursive:true,force:true}));
  const values = new Map(), events = [];
  const context = {globalState:{get:key=>values.get(key),update:async(key,value)=>values.set(key,value)}};
  const workspace = {isTrusted:false,workspaceFolders:[]};
  const owner = 'test-owner';
  const filename = require.resolve('../../out/src/integrations/desktopStartup.js');
  const localRequire = createRequire(filename);
  const overrides = {
    vscode:{workspace,window:{tabGroups:{activeTabGroup:{}}},Uri:{file:fsPath=>({scheme:'file',fsPath})},commands:{executeCommand:async(command,uri)=>{
      if(command==='editorlm.gettingStarted'){events.push(uri);return;}
      assert.equal(command,'vscode.openFolder'); workspace.workspaceFolders=[{uri}];
    }}},
    '../gateway/desktopSession.js':{desktopSession:async stage=>events.push(stage)},
    '../core/usageConsent.js':{hasUsageConsent:async()=>true, missingHostConsent:async()=>[]},
    './capabilityIntegration.js':{installDesktopStarter:async(_ctx,_account,folder)=>{
      events.push('install');
      for (const part of ['.editorlm','work','sources']) await fs.mkdir(path.join(folder,part));
      for (const file of ['.editorlm/PROJECT_MAP.md','.editorlm/PROJECT_SETTINGS.md','AGENTS.md']) await fs.writeFile(path.join(folder,file),'test');
    }},
    './agentNavigation.js':{selectedProjectAgents:async()=>['codex','claude-code'],focusSelectedAgent:async()=>{events.push('panel');return true;}}
  };
  const exports = {};
  runInNewContext(await fs.readFile(filename,'utf8'), {exports,require:id=>overrides[id]||localRequire(id),process:{env:{
    EDITORLM_DESKTOP_DOCUMENTS:documents, EDITORLM_DESKTOP_STARTER_OWNER:owner
  }}});
  const create = () => new exports.DesktopStartup(context,{},owner,async()=>'registry',()=>{});
  const first=create(); assert.ok(await first.selectFolder());
  const original=workspace.workspaceFolders[0].uri.fsPath;
  await first.finish(); assert.deepEqual(events,['workspace-trust']);
  workspace.isTrusted=true; await Promise.all([first.finish(),first.finish()]);
  assert.deepEqual(events,['workspace-trust','workspace-preparing','install','panel','workspace-ready','first-desktop-chat']);
  events.length=0; workspace.workspaceFolders=[]; const second=create();
  assert.ok(await second.selectFolder()); assert.equal(workspace.workspaceFolders[0].uri.fsPath,original);
  await second.finish(); assert.deepEqual(events,['panel','workspace-ready']);
  for (const keep of [true, false, undefined]) {
    events.length=0;
    overrides.vscode.commands.executeCommand=async command=>{
      assert.equal(command,'_editorlm.keepStartupFocus');
      if(keep===undefined) throw Error('no native listener');
      return keep;
    };
    const next={};
    runInNewContext(await fs.readFile(filename,'utf8'), {exports:next, require:id=>overrides[id]||localRequire(id),process:{env:{
      EDITORLM_DESKTOP_DOCUMENTS:documents,EDITORLM_DESKTOP_RESUME_AGENT:'openai.chatgpt'
    }}});
    await new next.DesktopStartup(context,{},owner,async()=>'registry',()=>{}).finish();
    assert.deepEqual(events,keep?['workspace-ready']:['panel','workspace-ready']);
  }
});

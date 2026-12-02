const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {createHash}=require('node:crypto');
const {prepareAgents}=require('../access/prepare-agents.cjs');

test('desktop retry paste can only target a focused Codex webview', () => {
  const anchor = 'e8e(XW,s=>s.paste());';
  const source = require('node:child_process').execFileSync(process.platform === 'win32' ? 'python' : 'python3',
    ['-B', '-c', 'from build_gate import configure_codex_draft_paste as patch; import sys; print(patch(sys.argv[1]))', anchor],
    { cwd: path.join(__dirname, '..'), encoding: 'utf8' });
  let handler;
  require('node:vm').runInNewContext(source.slice(anchor.length), { gh: Symbol(), Ke: {
    registerCommand(id, callback) { assert.equal(id, '_editorlm.pasteCodexDraft'); handler = callback; },
  } });
  let calls = 0;
  const view = { extension: { id: { value: 'openai.chatgpt' } }, isFocused: true, paste() { calls++; } };
  const run = activeWebview => handler({ get: () => ({ activeWebview }) });
  assert.equal(run(undefined), false);
  assert.equal(run({ ...view, isFocused: false }), false);
  assert.equal(run({ ...view, extension: { id: { value: 'another.extension' } } }), false);
  assert.equal(run(view), true);
  assert.equal(calls, 1);
});

test('Copilot account prompt respects the chosen model, account, session and pending dialog', async () => {
  const source = await fs.readFile(path.join(__dirname, '../workbench-copilot-signin.js'), 'utf8');
  const prompt = require('node:vm').runInNewContext('(' + source + ')');
  let signedOut = true, canSignUp = false, vendor, resolveDialog;
  const commands = [];
  const widget = {
    viewModel:{sessionResource:{scheme:'vscode-chat-session'}}, viewOptions:{},
    input:{selectedLanguageModel:{get:()=>vendor && {metadata:{vendor}}}},
    chatEntitlementService:{sentiment:{}},
    contextKeyService:{getContextKeyValue:key=>({chatEntitlementSignedOut:signedOut,chatPlanCanSignUp:canSignUp})[key]},
    commandService:{executeCommand:id=>{commands.push(id);return new Promise(resolve=>{resolveDialog=resolve;});}}
  };
  const first = prompt(widget), repeated = prompt(widget);
  assert.deepEqual(commands, ['workbench.action.chat.triggerSetupForceSignIn']);
  resolveDialog(false);
  assert.equal(await first, true);
  assert.equal(await repeated, true);
  vendor = 'ollama';
  assert.equal(await prompt(widget), false);
  vendor = 'copilot';
  signedOut = false;
  assert.equal(await prompt(widget), false);
  canSignUp = true;
  const registration = prompt(widget);
  assert.equal(commands.at(-1), 'workbench.action.chat.triggerSetup');
  resolveDialog(true);
  assert.equal(await registration, true);
  widget.chatEntitlementService.sentiment.disabledInWorkspace = true;
  assert.equal(await prompt(widget), false);
  widget.chatEntitlementService.sentiment = {};
  widget.viewModel.sessionResource.scheme = 'another-agent';
  assert.equal(await prompt(widget), false);
  assert.equal(commands.length, 2);
});

test('only a usable, bundled, globally disabled Copilot is offered for first-use sign-in', async () => {
  const source = await fs.readFile(path.join(__dirname, '../workbench-copilot-availability.js'), 'utf8');
  const available = require('node:vm').runInNewContext('(' + source + ')');
  let state = 10, changeable = true, signedOut = true;
  const local = {isValid:true, isBuiltin:true, manifest:{version:'0.71.0'}};
  const workbench = {
    environmentService:{}, configurationService:{getValue:()=>false}, contextKeyService:{getContextKeyValue:()=>signedOut},
    extensionsWorkbenchService:{queryLocal:async()=>{}, local:[{identifier:{id:'GitHub.copilot-chat'},local}]},
    extensionEnablementService:{getEnablementState:()=>state, canChangeEnablement:()=>changeable}
  };
  assert.equal(await available(workbench), '0.71.0');
  for (const disabled of [0, 2, 4, 6, 7, 11]) {
    state = disabled;
    assert.equal(await available(workbench), undefined);
  }
  state = 10;
  changeable = false;
  assert.equal(await available(workbench), undefined);
  changeable = true;
  signedOut = false;
  assert.equal(await available(workbench), undefined);
  signedOut = true;
  local.isBuiltin = false;
  assert.equal(await available(workbench), undefined);
});

test('a failed provider blocks completion, retry keeps the completed provider and repeat launch needs no download', async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'editorlm-preparation-test-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const bytes=Buffer.from('private test fixture'), hash=createHash('sha256').update(bytes).digest('hex');
  const opts={appRoot:root,executable:process.execPath,extensions:path.join(root,'extensions'),userData:path.join(root,'profile'),catalog:path.join(root,'agents.json'),platform:'windows',report(){}};
  await fs.mkdir(path.join(root,'out')); await fs.mkdir(opts.extensions);
  const ids=['openai.chatgpt','anthropic.claude-code'];
  await fs.writeFile(opts.catalog,JSON.stringify(ids.map(id=>({id,version:'1.2.3',windows:hash}))));
  await fs.writeFile(path.join(root,'out','cli.js'), `
    const fs=require('node:fs'),p=require('node:path'),a=process.argv;
    const dir=a[a.indexOf('--extensions-dir')+1],id=p.basename(a[a.indexOf('--install-extension')+1],'.vsix');
    const recordsFile=p.join(dir,'extensions.json'); const rows=fs.existsSync(recordsFile)?JSON.parse(fs.readFileSync(recordsFile)):[];
    for (const name of id==='openai.chatgpt'?[id,'openai.codex-audio']:[id]) {
      const [publisher,short]=name.split('.');fs.mkdirSync(p.join(dir,name),{recursive:true});
      fs.writeFileSync(p.join(dir,name,'package.json'),JSON.stringify({publisher,name:short,version:'1.2.3'}));
      rows.push({identifier:{id:name},relativeLocation:name,version:'1.2.3'});
    }fs.writeFileSync(recordsFile,JSON.stringify(rows));`);
  let fail=true,requests=[],interrupted=false;
  t.mock.method(global,'fetch',async url=>{
    const id=ids.find(id=>url.includes('/'+id+'-'));requests.push(id);
    if(!interrupted) {interrupted=true;throw Error('Synthetic connection reset');}
    return new Response(fail && id===ids[1]?Buffer.from('corrupt'):bytes);
  });
  await assert.rejects(prepareAgents(opts),/agent_checksum/);
  fail=false; await prepareAgents(opts); await prepareAgents(opts);
  assert.deepEqual(requests,[ids[0],ids[0],ids[1],ids[1]]);
});


test('CLI failures retain safe stage evidence without provider output or local secrets', async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'editorlm-failed-agent-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const bytes=Buffer.from('verified fixture'), hash=createHash('sha256').update(bytes).digest('hex');
  const opts={appRoot:root,executable:process.execPath,extensions:path.join(root,'extensions'),userData:path.join(root,'profile'),catalog:path.join(root,'agents.json'),platform:'windows',report(){}};
  await fs.mkdir(path.join(root,'out'));
  await fs.writeFile(opts.catalog,JSON.stringify(['openai.chatgpt','anthropic.claude-code'].map(id=>({id,version:'1.2.3',windows:hash}))));
  await fs.writeFile(path.join(root,'out','cli.js'), 'console.error("private-token-and-provider-output");process.exit(1);');
  t.mock.method(global,'fetch',async()=>new Response(bytes));
  await assert.rejects(prepareAgents(opts),error=>error.preparation?.reason==='agent_install_exit');
  const saved=await fs.readFile(path.join(opts.userData,'agent-preparation-failure.json'),'utf8');
  const failure=JSON.parse(saved);
  assert.equal(failure.agent,'openai.chatgpt');assert.equal(failure.stage,'install');
  assert.equal(failure.reason,'agent_install_exit');assert.ok(failure.elapsedMs>=0);
  assert.ok(!saved.includes(root));assert.ok(!saved.includes('private-token'));
});

const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {createHash}=require('node:crypto');
const {prepareAgents,downloadAgent,preparationMessage}=require('../access/prepare-agents.cjs');

test('local storage failures are actionable even before download and diagnostics cannot mask them', async t => {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'editorlm-storage-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const catalog=path.join(root,'agents.json'), userData=path.join(root,'profile');
  await fs.writeFile(catalog,JSON.stringify(['openai.chatgpt','anthropic.claude-code'].map(id=>({id,version:'1.0.0',windows:'a'.repeat(64)}))));
  const opts={catalog,platform:'windows',extensions:path.join(root,'extensions'),userData,report(){}};
  const network=t.mock.method(global,'fetch',async()=>{throw Error('unexpected request');});
  for (const [code,reason,message] of [['ENOSPC','agent_disk_full',/מקום/], ['EDQUOT','agent_disk_full',/מקום/],
    ['EPERM','agent_write_denied',/הרשא/],['EACCES','agent_write_denied',/הרשא/],['EROFS','agent_write_denied',/הרשא/]]) {
    const method=code==='ENOSPC'?'mkdtemp':'open';
    const fail=async()=>{throw Object.assign(Error('private-path-and-personal-info'),{code});};
    const local=t.mock.method(fs,method,fail);
    const diagnostics=t.mock.method(fs,'mkdir',fail);
    try {
      await assert.rejects(prepareAgents(opts),error=>{
        assert.equal(error.preparation?.reason,reason);
        assert.equal(error.preparation.stage,'download');
        assert.match(preparationMessage(error),message);
        assert.doesNotMatch(preparationMessage(error),/חיבור|private|personal/);
        assert.doesNotMatch(JSON.stringify(error.preparation),/private|personal/);
        return true;
      });
    } finally { diagnostics.mock.restore(); local.mock.restore(); }
  }
  assert.equal(network.mock.callCount(),0);
});

test('preparation guidance separates store, connection, integrity and installation failures', () => {
  for (const [reason,pattern] of [['agent_checksum',/אימות/],['agent_size',/אימות/],['agent_store',/חנות/],
    ['agent_registration',/התקנ/],['agent_install_exit',/התקנ/],['agent_install_timeout',/זמן/],
    ['agent_download_network',/חיבור/],['agent_download_timeout',/חיבור/]]) {
    assert.match(preparationMessage({preparation:{reason}}),pattern);
  }
  assert.doesNotMatch(preparationMessage(Error('private-output')),/private-output/);
});

test('agent download resumes only the exact remaining bytes, accepts a fresh 200 and verifies the combined digest', async t => {
  const folder=await fs.mkdtemp(path.join(os.tmpdir(),'editorlm-provider-retry-'));
  t.after(()=>fs.rm(folder,{recursive:true,force:true}));
  const original = Buffer.from('abcdefgh');
  const id='openai.chatgpt';
  const agent={id,version:'1.2.3',windows:createHash('sha256').update(original).digest('hex')};
  const requests=new Map();
  // Parallel transfers must retain independent files and digests.
  t.mock.method(global,'fetch',async (url,{headers})=>{
    const mode=url.split('/')[6];
    const visits=(requests.get(mode)||0)+1;
    requests.set(mode,visits);
    if (visits===1) {
      assert.equal(headers.Range,undefined);
      return new Response(original.subarray(0,3),{headers:{'Content-Length':'8'}});
    }
    assert.equal(headers.Range,'bytes=3-');
    if (mode==='full') return new Response(original,{headers:{'Content-Length':'8'}});
    return new Response(mode==='corrupt'?'12345':'defgh',{status:206,headers:{
      'Content-Length':'5','Content-Range':mode==='wrong'?'bytes 2-6/8':'bytes 3-7/8'}});
  });
  const run=async (target,error)=>{
    const file=path.join(folder,target+'.vsix'),events=[];
    const result = downloadAgent({id,agent,target,file,platform:'windows',report:(_,step,n)=>events.push([step,n])});
    if (error) await assert.rejects(result,error);
    else {
      await result;
      assert.deepEqual(await fs.readFile(file),original);
    }
    assert.equal(requests.get(target),2);
    assert.deepEqual(events.filter(e=>e[0]==='retrying'),[['retrying',3]]);
  };
  await Promise.all([run('resume'),run('full'),run('wrong',/agent_size/),run('corrupt',/agent_checksum/)]);
});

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
    if(id===ids[0] && !interrupted) {interrupted=true;throw Error('Synthetic connection reset');}
    return new Response(fail && id===ids[1]?Buffer.from('corrupt'):bytes);
  });
  await assert.rejects(prepareAgents(opts),/agent_checksum/);
  assert.equal(requests.filter(id=>id===ids[0]).length,2);
  assert.equal(requests.filter(id=>id===ids[1]).length,1);
  fail=false; await prepareAgents(opts); await prepareAgents(opts);
  assert.deepEqual(requests.slice(3),[ids[1]]);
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

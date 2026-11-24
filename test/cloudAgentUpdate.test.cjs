'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), vm = require('node:vm');
const guard = require('../infrastructure/azure/cloud-agent-update.cjs');
const claude = require('../infrastructure/azure/cloud-claude-login.cjs');
const repair = require('../infrastructure/azure/repair-cloud-agent-login.cjs');
const fixture = process.env.EDITORLM_CLAUDE_296_FIXTURE;
const server = process.env.EDITORLM_SERVER_FIXTURE;
const codexFixture = process.env.EDITORLM_CODEX_PACKAGE_FIXTURE;
const novemberFixture = process.env.EDITORLM_CODEX_NOV24_FIXTURE;
const claude331Fixture = process.env.EDITORLM_CLAUDE_331_FIXTURE;

test('Claude 2.1.331 staged update preserves manual login, funding and native activity',
  { skip: !claude331Fixture }, () => {
    const activity = require('../infrastructure/azure/cloud-claude-activity.cjs');
    const funding = require('../infrastructure/azure/cloud-claude-funding.cjs');
    const original = fs.readFileSync(path.join(claude331Fixture, 'extension.js'), 'utf8');
    const originalWebview = fs.readFileSync(path.join(claude331Fixture, 'webview/index.js'), 'utf8');
    const pkg = JSON.parse(fs.readFileSync(path.join(claude331Fixture, 'package.json')));
    assert.equal(pkg.version, '2.1.331');
    const native = activity.patch(claude.patch(original)), webview = funding.patch(originalWebview);
    new vm.Script(native);
    const syntax = require('node:child_process').spawnSync(process.execPath,
      ['--check', '--input-type=module'], { input: webview, encoding: 'utf8' });
    assert.equal(syntax.status, 0, syntax.stderr);
    assert.equal(claude.strip(activity.strip(native)), original);
    assert.equal(activity.patch(claude.patch(native)), native);
    assert.equal(funding.strip(webview), originalWebview);
    assert.equal(funding.patch(webview), webview);
    assert.match(native, /await bh\(this.openURL\(o\),n\)/);
    assert.match(native, /_editorlm\.cloudIdle\.claude/);
    assert.match(webview, /editorlm_funding_check/);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cloud-claude-331-stage-'));
    try {
      fs.mkdirSync(path.join(dir, 'webview'));
      fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(pkg));
      fs.writeFileSync(path.join(dir, 'extension.js'), original);
      fs.writeFileSync(path.join(dir, 'webview/index.js'), originalWebview);
      const result = guard.adapt('anthropic.claude-code', dir);
      assert.equal(result.version, pkg.version);
      assert.equal(fs.readFileSync(path.join(dir, 'extension.js'), 'utf8'), native);
      assert.equal(fs.readFileSync(path.join(dir, 'webview/index.js'), 'utf8'), webview);
      assert.equal(guard.adapt('anthropic.claude-code', dir).fundingSha256, result.fundingSha256);
      fs.writeFileSync(path.join(dir, 'webview/index.js'), originalWebview + ' ');
      assert.throws(() => guard.adapt('anthropic.claude-code', dir), /bundle disagree/);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
test('unknown installer bundles and unsupported agent versions fail closed; other extensions are untouched', () => {
  assert.throws(() => guard.patch('unrecognized'), /Unknown/);
  assert.throws(() => guard.checkVersion('openai.chatgpt', '26.1007.21434'), /activity adapter/);
  assert.deepEqual(guard.adapt('other.extension', '/does-not-exist'), { adapted: false });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cloud-update-'));
  try {
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ publisher:'Anthropic', name:'claude-code', version:'9.0.0' }));
    assert.throws(() => guard.adapt('anthropic.claude-code', dir), /needs a verified/);
    assert.deepEqual(fs.readdirSync(dir), ['package.json']);
  } finally { fs.rmSync(dir, { recursive:true, force:true }); }
});
test('real Codex staged update keeps device-code login and does not modify host settings', {skip:!codexFixture},()=>{
 const adapter=require('../infrastructure/azure/cloud-codex-login.cjs');
 const pkg=JSON.parse(fs.readFileSync(path.join(codexFixture,'package.json'))),release=adapter.releases.find(r=>r.version===pkg.version);
 assert.ok(release);
 const relative=release.relative.split('/').slice(2).join('/'),original=fs.readFileSync(path.join(codexFixture,relative),'utf8');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cloud-codex-stage-'));
 try{
  fs.writeFileSync(path.join(dir,'package.json'),JSON.stringify(pkg));
  const target=path.join(dir,relative);fs.mkdirSync(path.dirname(target),{recursive:true});fs.writeFileSync(target,adapter.strip(original));
  const activity=require('../infrastructure/azure/cloud-codex-activity.cjs');
  const activityFile=path.join(dir,'out/extension.js');fs.mkdirSync(path.dirname(activityFile),{recursive:true});
  fs.writeFileSync(activityFile,activity.strip(fs.readFileSync(path.join(codexFixture,'out/extension.js'),'utf8')));
  const result=guard.adapt('openai.chatgpt',dir);assert.equal(result.adapted,true);assert.equal(result.version,pkg.version);
  assert.equal(fs.readFileSync(target,'utf8'),adapter.patch(original));
  assert.equal(fs.readFileSync(activityFile,'utf8'),activity.patch(activity.strip(fs.readFileSync(path.join(codexFixture,'out/extension.js'),'utf8'))));
  assert.match(fs.readFileSync(target,'utf8'),/Use device code/);
  assert.equal(guard.adapt('openai.chatgpt',dir).sha256,result.sha256);
  pkg.version='99.0.0';fs.writeFileSync(path.join(dir,'package.json'),JSON.stringify(pkg));
  assert.throws(()=>guard.adapt('openai.chatgpt',dir),/needs a verified/);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test('Codex 26.1117 staged update preserves device login and patches native activity before activation',
  {skip:!novemberFixture},()=>{
  const login=require('../infrastructure/azure/cloud-codex-login.cjs');
  const activity=require('../infrastructure/azure/cloud-codex-activity.cjs');
  const pkg=JSON.parse(fs.readFileSync(path.join(novemberFixture,'package.json')));
  assert.equal(pkg.version,'26.1117.41037');
  const release=login.releases.find(row=>row.version===pkg.version);assert.ok(release);
  const originalLogin=fs.readFileSync(path.join(novemberFixture,path.basename(release.relative)),'utf8');
  const originalActivity=fs.readFileSync(path.join(novemberFixture,'extension.js'),'utf8');
  assert.equal(require('node:crypto').createHash('sha256').update(originalLogin).digest('hex'),release.originalHash);
  assert.equal(require('node:crypto').createHash('sha256').update(originalActivity).digest('hex'),activity.currentHash);
  const patchedLogin=login.patch(originalLogin),patchedActivity=activity.patch(originalActivity);
  assert.equal(login.strip(patchedLogin),originalLogin);assert.equal(login.patch(patchedLogin),patchedLogin);
  assert.equal(activity.strip(patchedActivity),originalActivity);assert.equal(activity.patch(patchedActivity),patchedActivity);
  assert.match(patchedLogin,/children:\[ve\]/);
  assert.match(patchedLogin,/W=\(0,\$\.jsx\)\(we,\{handleChatGptDeviceCodeSignIn:le\}\)/);
  assert.ok(patchedActivity.indexOf('/*EDITORLM-CODEX-ACTIVITY-0*/')<patchedActivity.indexOf('m.startCodexProcess()'));
  assert.throws(()=>activity.patch(originalActivity+' '),/Unknown pinned/);
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cloud-codex-nov24-stage-'));
  try {
    const target=path.join(dir,...release.relative.split('/').slice(2));
    fs.mkdirSync(path.dirname(target),{recursive:true});fs.mkdirSync(path.join(dir,'out'),{recursive:true});
    fs.writeFileSync(path.join(dir,'package.json'),JSON.stringify(pkg));
    fs.writeFileSync(target,originalLogin);fs.writeFileSync(path.join(dir,'out/extension.js'),originalActivity);
    const result=guard.adapt('openai.chatgpt',dir);
    assert.equal(result.adapted,true);assert.equal(result.version,pkg.version);
    assert.equal(fs.readFileSync(target,'utf8'),patchedLogin);
    assert.equal(fs.readFileSync(path.join(dir,'out/extension.js'),'utf8'),patchedActivity);
    assert.equal(guard.adapt('openai.chatgpt',dir).activitySha256,result.activitySha256);
    fs.writeFileSync(path.join(dir,'out/extension.js'),originalActivity+' ');
    assert.throws(()=>guard.adapt('openai.chatgpt',dir),/bundle disagree/);
    assert.equal(fs.readFileSync(target,'utf8'),patchedLogin);
  } finally {fs.rmSync(dir,{recursive:true,force:true});}
});
test('real Claude 2.1.296 staged update uses manual URL, completes and cancels without provider calls', { skip:!fixture }, async () => {
  const original=fs.readFileSync(fixture,'utf8'), patched=claude.patch(original);
  assert.equal(claude.strip(patched),claude.strip(original)); assert.equal(claude.patch(patched),patched);
  const start=patched.indexOf('async loginViaQuery('),end=patched.indexOf('async logout(){',start);
  const Controller=vm.runInNewContext('(class {'+patched.slice(start,end)+'})',{wL:(p,s)=>s.aborted?Promise.reject(new Error('Aborted')):p,QY:Error,Error,Promise});
  const c=new Controller(),opened=[],events=[];
  c.openURL=async u=>opened.push(u);c.sendAuthUrl=()=>{};c.invalidateConfigCache=()=>events.push('invalidate');
  c.refreshCliAuthStatus=async()=>({account:'test'});c.onLoginComplete=()=>events.push('complete');c.authManager={statusForWebview:s=>s};c.logger={warn:assert.fail};
  const query={claudeAuthenticate:async()=>({manualUrl:'https://claude.ai/manual',automaticUrl:'http://localhost:1'}),claudeOAuthWaitForCompletion:()=>Promise.resolve()};
  assert.equal((await c.loginViaQuery(query,'claudeai',new AbortController().signal,{waitingForUrl:[]})).account,'test');
  assert.deepEqual(opened,['https://claude.ai/manual']);assert.deepEqual(events,['invalidate','complete']);assert.equal(c.activeOAuthQuery,null);
  const abort=new AbortController();abort.abort();c.openURL=assert.fail;
  await assert.rejects(c.loginViaQuery(query,'claudeai',abort.signal,{waitingForUrl:[]}),/Aborted/);
  assert.equal(c.activeOAuthQuery,null);
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'cloud-live-fixture-'));
  try {
    const home=path.join(root,'home'),opt=path.join(root,'opt'),ext=path.join(home,'.local/share/code-server/extensions/anthropic.claude-code-2.1.296');fs.mkdirSync(ext,{recursive:true});fs.mkdirSync(opt);
    fs.writeFileSync(path.join(ext,'package.json'),JSON.stringify({publisher:'Anthropic',name:'claude-code',version:'2.1.296',main:'./extension.js'}));
    fs.writeFileSync(path.join(ext,'extension.js'),claude.strip(original));
    const reg=path.join(ext,'../extensions.json');fs.writeFileSync(reg,JSON.stringify([{identifier:{id:'anthropic.claude-code'},version:'2.1.296',location:{path:ext},metadata:{pinned:false}}]));
    const registry=fs.readFileSync(reg);
    assert.equal(guard.adapt('anthropic.claude-code',ext).adapted,true);
    assert.equal(fs.readFileSync(path.join(ext,'extension.js'),'utf8'),patched);
    assert.equal(guard.adapt('anthropic.claude-code',ext).adapted,true);
    fs.writeFileSync(path.join(ext,'extension.js'),claude.strip(original));
    assert.equal(repair.repair(opt,home,path.join(root,'backup')).changedFiles.length,1);
    assert.equal(repair.repair(opt,home,path.join(root,'unused')).changedFiles.length,0);
    assert.deepEqual(fs.readFileSync(reg),registry);
    fs.appendFileSync(path.join(ext,'extension.js'),'/* unexpected */');
    assert.throws(()=>guard.adapt('anthropic.claude-code',ext),/bundle disagree/);
  } finally {fs.rmSync(root,{recursive:true,force:true});}
});
test('native installer adapts before activation; rejected adaptation cleans staging without registering', {skip:!server},async()=>{
 const original=fs.readFileSync(server,'utf8'),patched=guard.patch(original);
 assert.equal(guard.strip(patched),guard.strip(original));assert.equal(guard.patch(patched),patched);
 const start=patched.indexOf('async extractUserExtension('),end=patched.indexOf('async scanMetadata(',start);
 assert.ok(start>=0&&end>start);
 for(const reject of [false,true]){
  const events=[];
  const method=patched.slice(start,end).replace(guard.hook,'await adapt(e.id,a.fsPath)').replace(guard.versionHook,'checkVersion(e.id,e.version)');
  const uri=p=>({fsPath:p,path:p,toString:()=>p});
  const Controller=vm.runInNewContext('(class {'+method+'})',{
   S:{file:uri},z:path.join,be:()=> 'staged',eU:async()=>events.push('extract'),By:async()=>0,checkVersion:guard.checkVersion,
   adapt:async()=>{events.push('adapt');if(reject)throw Error('unsupported');},Og:e=>e,Ye:Error,Nt:Error,d:()=>'',ye:String,Tt:String,an:e=>e
  });
  const c=new Controller();c.extensionsScannerService={userExtensionsLocation:{fsPath:'/extensions'},updateManifestMetadata:async()=>events.push('metadata')};
  c.fileService={exists:async()=>false,del:async()=>events.push('cleanup')};c.logService={trace:()=>{},info:()=>{},warn:()=>{}};
  c.rename=async()=>events.push('activate');c._onExtract={fire:()=>events.push('registered')};c.scanLocalExtension=async()=>({ok:true});
  const run=c.extractUserExtension({id:'anthropic.claude-code',version:'2.1.296',toString:()=> 'new-version'},'archive',true,{isCancellationRequested:false});
  if(reject){await assert.rejects(run,/unsupported/);assert.deepEqual(events,['extract','adapt','cleanup']);}
  else{assert.deepEqual(await run,{ok:true});assert.deepEqual(events,['extract','adapt','metadata','activate','registered']);}
  events.length=0;
  c.fileService.exists=async()=>{throw Error('must not inspect or delete existing extension');};
  await assert.rejects(c.extractUserExtension({id:'anthropic.claude-code',version:'9.0.0'},'archive',true,{isCancellationRequested:false}),/needs a verified/);
  assert.deepEqual(events,[]);
 }
});

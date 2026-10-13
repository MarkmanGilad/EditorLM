'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), vm = require('node:vm');
const guard = require('../infrastructure/azure/cloud-agent-update.cjs');
const claude = require('../infrastructure/azure/cloud-claude-login.cjs');
const repair = require('../infrastructure/azure/repair-cloud-agent-login.cjs');
const fixture = process.env.EDITORLM_CLAUDE_296_FIXTURE;
const server = process.env.EDITORLM_SERVER_FIXTURE;
const codexFixture = process.env.EDITORLM_CODEX_PACKAGE_FIXTURE;
test('unknown installer bundles and unsupported agent versions fail closed; other extensions are untouched', () => {
  assert.throws(() => guard.patch('unrecognized'), /Unknown/);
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
  const result=guard.adapt('openai.chatgpt',dir);assert.equal(result.adapted,true);assert.equal(result.version,pkg.version);
  assert.equal(fs.readFileSync(target,'utf8'),adapter.patch(original));
  assert.match(fs.readFileSync(target,'utf8'),/Use device code/);
  assert.equal(guard.adapt('openai.chatgpt',dir).sha256,result.sha256);
  pkg.version='99.0.0';fs.writeFileSync(path.join(dir,'package.json'),JSON.stringify(pkg));
  assert.throws(()=>guard.adapt('openai.chatgpt',dir),/needs a verified/);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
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

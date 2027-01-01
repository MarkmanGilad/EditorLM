'use strict';
// No guest, host Hyper-V API, profile, account, or network is used. All machine
// commands are in-process PowerShell doubles. The disk is a tiny ordinary file.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {spawnSync} = require('node:child_process');

test('native timing separates the lab digest from the installed launcher without starting a process',async()=>{
  // Exercise the observer block alone with test doubles for the media, clock,
  // environment and installed launcher's two public progress callbacks.
  const source=fs.readFileSync(path.join(__dirname,'windows-update-lab.cjs'),'utf8');
  const body=source.match(/start=\(async\(\)=>\{([\s\S]*?)\}\)\(\)\.catch\(\(\)=>\{n\.launcherError=true;/);
  assert.ok(body);
  const run=require('node:vm').runInNewContext(
    '(async({n,process,verifyScope,check,digest,media,cfg,tmp,stage,openWindowsUpdate,save,Date})=>{'+body[1]+'})');
  async function observe({corrupt=false,waiting=false,decline=false}={}){
    let tick=0, launches=0;
    const n={}, env={}, media='local-qa.exe', cfg={sha256:'4'.repeat(64)};
    const exercise=run({
      n,process:{env,hrtime:{bigint:()=>BigInt(tick)*1000000n}},Date:{now:()=>50000+tick},
      verifyScope:()=>{tick+=3;},check:(ok,code)=>assert.ok(ok,code),
      digest:async file=>{assert.equal(file,media);tick+=1024;return corrupt?'wrong':cfg.sha256;},
      media,cfg,tmp:'guest',stage:phase=>{assert.equal(phase,'native-handoff');tick+=2;},
      openWindowsUpdate:async(file,hash,callbacks)=>{
        launches++;
        assert.equal(file,media);
        assert.equal(hash,cfg.sha256);
        assert.deepEqual(Object.keys(callbacks).sort(),['onOpening','onWaiting']);
        tick+=2048;
        callbacks.onOpening();
        if(waiting){tick+=10000;callbacks.onWaiting();}
        tick+=300;
        return !decline;
      },save:()=>{}
    });
    if(corrupt){
      await assert.rejects(exercise,/media-changed/);
      assert.equal(launches,0);
      assert.equal(n.launchTiming.launcherCalled,undefined);
      return;
    }
    await exercise;
    assert.equal(launches,1);
    assert.equal(n.launcherVerified,true);
    assert.equal(n.launcherStarted,!decline);
    const t=n.launchTiming;
    const expected={armedReceived:0,digestStart:3,digestEnd:1027,launcherCalled:1029,verifiedReceived:3077,
      ...(waiting?{waitingHint:13077}:{}),launcherReturned:waiting?13377:3377};
    assert.deepEqual(Object.keys(t),Object.keys(expected));
    for(const [step,ms] of Object.entries(expected)){
      assert.equal(t[step].at,50000+ms);
      assert.equal(t[step].elapsedMs,ms);
    }
  }
  await observe();
  await observe({waiting:true});
  await observe({decline:true});
  await observe({corrupt:true});
});

test('only the anticipated application shutdown after transfer ends an in-flight observation',async()=>{
  const {observeLifetime,observeWorkbench}=require('./windows-update-lab-readiness.cjs');
  const {EventEmitter}=require('node:events');
  const trial=expected=>{
    const app=new EventEmitter(), win=new EventEmitter(), log=[];
    const note=(event,data)=>log.push({event,...data});
    let lost=false;
    Object.assign(win,{isDestroyed:()=>lost,isVisible:()=>true,isMinimized:()=>false});
    const closing=observeLifetime(app,win,note,()=>expected);
    const close=()=>{lost=true;win.emit('closed');};
    const observe=()=>observeWorkbench(win,note,()=>{},'before',closing);
    return {app,win,log,closing,close,observe};
  };
  for(const expected of [false,true]) {
    const t=trial(expected);
    const main={
      executeJavaScript:async()=>{t.app.emit('before-quit');t.close();return false;},
      get framesInSubtree(){throw Error('Access to destroyed renderer');}
    };
    t.win.webContents={mainFrame:main};
    if(expected){
      await t.observe();
      assert.deepEqual(t.log.map(e=>e.event),['observed-quit-request','observed-window-closed']);
    } else {
      await assert.rejects(t.observe(),/Unplanned window loss/);
      assert.deepEqual(t.log.map(e=>e.reason),['early-quit','early-window-loss']);
    }
  }
  // Even after the transfer, disappearing without before-quit is a failure.
  const lost=trial(true);
  lost.close();
  assert.throws(lost.closing,/Unplanned window loss/);
  assert.deepEqual(lost.log,[{event:'error',reason:'early-window-loss'}]);
  const active=trial(true);
  active.win.webContents={mainFrame:{executeJavaScript:async()=>false,
    get framesInSubtree(){throw Error('Observation failed');}}};
  await assert.rejects(active.observe(),/Observation failed/);
});

test('two open tabs do not establish visibility if the source is behind a setup tab, hidden or covered',()=>{
  const {paneGeometry,visiblePair}=require('./windows-update-lab-readiness.cjs');
  const box=(left,top,width,height)=>({left,top,width,height,right:left+width,bottom:top+height});
  const node=(...args)=>({checkVisibility:()=>true,getBoundingClientRect:()=>box(...args)});
  const line={...node(5,45,130,14),textContent:'# QA draft\n\nSaved\u00a0text. Preserved after update.\n'};
  const editor={...node(0,30,140,120),querySelectorAll:()=>[line],contains:x=>x===line};
  const tab={...node(0,0,140,30),innerText:'sample.md'};
  const first={...node(0,0,140,150),querySelectorAll:q=>q==='.monaco-editor'?[editor]:[tab]};
  const second={...node(141,0,140,150),querySelectorAll:()=>[]};
  const frame={...node(141,30,140,120),offsetWidth:140,offsetHeight:120,clientLeft:0,clientTop:0,src:'fixture'};
  let cover=false;
  const doc={querySelectorAll:q=>q==='iframe'?[frame]:[second,first],
    elementFromPoint:x=>x>140?frame:cover?tab:line};
  const tabs={source:1,preview:1,displayed:1,custom:0,groups:[
    {column:1,focused:true,active:'source-text',tabs:['source-text','welcome']},
    {column:2,focused:false,active:'preview',tabs:['preview']}]};
  const panes=()=>require('node:vm').runInNewContext('('+paneGeometry.toString()+')(doc,"fixture",{x:45,y:60})',{doc});
  assert(visiblePair(tabs,panes()));
  tabs.groups[0].active='welcome';
  assert(!visiblePair(tabs,panes()));
  tabs.groups[0].active='source-text';
  for(const title of ['EditorLM Setup','EditorLM · Setup','EditorLM · הגדרה']){
    tab.innerText=title;
    assert(!visiblePair(tabs,panes()));
  }
  tab.innerText='sample.md';
  cover=true;
  assert(!visiblePair(tabs,panes()));
  cover=false;
  editor.checkVisibility=()=>false;
  assert(!visiblePair(tabs,panes()));
  editor.checkVisibility=()=>true;
  line.textContent='Different text';
  assert(!visiblePair(tabs,panes()));
  assert(!JSON.stringify(panes()).includes('Different text'));
});

test('observations require the visible synthetic Markdown text, with independent notice detection',()=>{
  const {markdownFrame,previewPoint,reloadVisible}=require('./windows-update-lab-readiness.cjs');
  const url='vscode-webview://qa/index.html?id=qa&extensionId=vscode.markdown-language-features';
  assert(markdownFrame(url));
  for (const invalid of [url.replace('vscode-webview','file'),url.replace('markdown','another'),url.replace('id=qa','x=qa')])
    assert.equal(markdownFrame(invalid),false);
  let visible=true;
  const box=()=>({left:10,top:20,width:60,height:100});
  const paragraph={textContent:'Saved text.\nPreserved after update.',getBoundingClientRect:box,contains:p=>p===paragraph};
  const notice={innerText:'Reload',checkVisibility:()=>visible,getBoundingClientRect:box};
  const lines=[paragraph];
  const body={querySelectorAll:q=>q==='p'?lines:[notice],elementFromPoint:()=>paragraph};
  const frame={contentDocument:body,checkVisibility:()=>true,getBoundingClientRect:box};
  const doc={getElementById:()=>frame,elementFromPoint:()=>frame,querySelectorAll:()=>[]};
  assert.deepEqual(previewPoint(doc),{x:50,y:90});
  assert.equal(reloadVisible(doc),false);
  assert.equal(reloadVisible(doc,true),true);
  visible=false;
  assert.equal(reloadVisible(doc,true),false);
  lines.push(paragraph);
  assert.equal(previewPoint(doc),null);
  lines.pop();
  doc.elementFromPoint=()=>null;
  assert.equal(previewPoint(doc),null);
  doc.elementFromPoint=()=>frame;
  paragraph.textContent='Saved text.';
  assert.equal(previewPoint(doc),null);
});

test('cleanup handles a lost Direct session, a locked disk after removal and a claimed name without ready.json',
  {skip:process.platform !== 'win32'}, t => {
  const tmp = fs.realpathSync.native(require('node:os').tmpdir());
  const local = fs.realpathSync.native(path.join(process.env.LOCALAPPDATA,'Temp'));
  assert.equal(path.dirname(tmp).toLowerCase(),local.toLowerCase());
  assert.match(path.basename(tmp),/^elm-[a-zA-Z0-9]{6}$/);
  assert.doesNotMatch(local,/dropbox/i);
  const nonce=randomUUID().replaceAll('-','').slice(0,12);
  const folder=path.join(local,'EditorLM-UpdateQA-'+nonce);
  fs.mkdirSync(folder);
  const cfg=path.join(folder,path.basename(folder));
  const disk=path.join(folder,'profile.vhdx');
  const cleanup=()=> {
    if (!fs.existsSync(folder)) return;
    assert.equal(fs.realpathSync.native(folder),folder);
    if (fs.existsSync(disk)) {assert.equal(fs.readFileSync(disk,'utf8'),'fixture');fs.unlinkSync(disk);}
    if (fs.existsSync(cfg)) fs.rmdirSync(cfg);
    fs.rmdirSync(folder);
  };
  t.after(cleanup);
  fs.mkdirSync(cfg);
  fs.writeFileSync(disk,'fixture',{flag:'wx'});
  const day='2026-01-01', label='000000-simulated-'+nonce;
  const report=path.join(tmp,'test-reports',day,label);
  fs.mkdirSync(report,{recursive:true});
  const id=randomUUID();
  const state={runId:day+'/'+label,Name:path.basename(folder),Id:id,root:folder,disk,
    parent:'C:\\HyperV\\EditorLM-Clean\\EditorLM-Clean.vhdx',diskId:randomUUID(),setupSha256:'e'.repeat(64)};
  fs.writeFileSync(path.join(report,'machine.json'),JSON.stringify(state));
  const source=String.raw`
$ErrorActionPreference='Stop'
$global:mock=Get-Content -Raw -LiteralPath (Join-Path $env:ELM_MOCK 'machine.json')|ConvertFrom-Json
$global:off=$false
$global:removed=$false
$global:attach=$false
$global:failures=0
$global:claimed=$false
$global:held=$null
function Get-VM([guid]$Id){
 if($Id -ne [guid]$global:mock.Id){throw 'Wrong mock ID'}
 if(!$global:removed){
  [pscustomobject]@{Name=$global:mock.Name;Id=$Id;State=$(if($global:off){'Off'}else{'Running'})
    ConfigurationLocation=(Join-Path $global:mock.root $global:mock.Name);Notes=('EditorLM offline QA '+$global:mock.runId)}
 }
}
function Get-VHD([string]$Path){
 [pscustomobject]@{Path=$global:mock.disk;VhdType='Differencing';ParentPath=$global:mock.parent
  DiskIdentifier=$global:mock.diskId;Attached=$global:attach}
}
function Get-CimInstance($Namespace,$ClassName,$Filter) {
 if($Namespace -cne 'root\virtualization\v2' -or $ClassName -cne 'Msvm_ComputerSystem' -or
    $Filter -cne "Name='$($global:mock.Id)' OR ElementName='$($global:mock.Name)'"){throw 'Unscoped query'}
 if(!$global:removed -or $global:claimed){[pscustomobject]@{ElementName=$global:mock.Name}}
}
function Get-VMHardDiskDrive($VM){[pscustomobject]@{Path=$global:mock.disk}}
function Get-VMSnapshot($VM){}
function Get-VMNetworkAdapter($VM){}
function New-PSSession($VMId,$Credential){throw 'simulated-session-failure'}
function Remove-VM($VM,[switch]$Force,[switch]$Confirm){
 if($VM.Id -ne $global:mock.Id -or !$global:off -or $global:attach){throw 'Unsafe operation attempted'}
 $global:removed=$true
 $global:held=[IO.File]::Open($global:mock.disk,'Open','Read','None')
}
$credential=[pscredential]::new('Tester',[Security.SecureString]::new())
$opt=@{Action='Cleanup';ReportDirectory=$env:ELM_MOCK;Credential=$credential;VMId=[guid]::NewGuid()}
try{& $env:ELM_HELPER @opt}catch{if($_.Exception.Message -notmatch 'identity mismatch'){throw};$global:failures++}
$opt.VMId=[guid]$global:mock.Id
try{& $env:ELM_HELPER @opt}catch{if($_.Exception.Message -ne 'simulated-session-failure'){throw};$global:failures++}
$global:off=$true
$global:attach=$true
try{& $env:ELM_HELPER @opt}catch{if($_.Exception.Message -notmatch 'detached disk required'){throw};$global:failures++}
if($global:removed -or $global:failures -ne 3 -or !(Test-Path -LiteralPath $global:mock.disk)){throw 'Premature removal'}
$global:attach=$false
try{& $env:ELM_HELPER @opt}catch{
 if(!$global:removed -or !$global:held -or !(Test-Path -LiteralPath (Join-Path $env:ELM_MOCK 'guest-unregistered.json'))){throw}
 $global:failures++
}finally{if($global:held){$global:held.Dispose()}}
$global:claimed=$true
try{& $env:ELM_HELPER @opt}catch{if($_.Exception.Message -notmatch 'still registered'){throw};$global:failures++}
$global:claimed=$false
$source=Join-Path $env:ELM_MOCK 'machine.json'
$original=[IO.File]::ReadAllBytes($source)
[IO.File]::AppendAllText($source,' ')
try{& $env:ELM_HELPER @opt}catch{if($_.Exception.Message -notmatch 'prior removal proof'){throw};$global:failures++}
finally{[IO.File]::WriteAllBytes($source,$original)}
if(!$global:removed -or $global:failures -ne 6 -or !(Test-Path -LiteralPath $global:mock.disk)){throw 'Missing preservation'}
& $env:ELM_HELPER @opt
`;
  const ps=path.join(process.env.WINDIR,'System32/WindowsPowerShell/v1.0/powershell.exe');
  const r=spawnSync(ps,['-NoProfile','-NonInteractive','-Command',source],{
    windowsHide:true,encoding:'utf8',env:{...process.env,ELM_MOCK:report,
      ELM_HELPER:path.join(__dirname,'Windows-UpdateLabGuest.ps1')},
  });
  assert.equal(r.status,0,r.stderr);
  const attempts=fs.readdirSync(report).filter(f=>f.startsWith('guest-cleanup')).map(f=>JSON.parse(fs.readFileSync(path.join(report,f))));
  assert.equal(attempts.length,7);
  assert.equal(attempts.filter(a=>a.attempted && a.removedDisk && a.removedVM && a.removedTemporaryFiles).length,1);
  assert.equal(fs.existsSync(folder),false);
});

test('setup receipts accept a numeric zero on both Windows PowerShell and PowerShell 7', {skip:process.platform!=='win32'}, () => {
  const source=String.raw`
$ErrorActionPreference='Stop'
$tokens=$null;$errors=$null
$ast=[Management.Automation.Language.Parser]::ParseFile($env:ELM_HELPER,[ref]$tokens,[ref]$errors)
if($errors){throw 'Syntax error'}
$f=$ast.Find({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Test-LabExitSuccess'},$false)
if(!$f){throw 'Required helper missing'}
$function=[scriptblock]::Create($f.Extent.Text)
. $function
$record=[pscustomobject]@{exitCode=0}|ConvertTo-Json|ConvertFrom-Json
foreach($v in @($record.exitCode,[int]0,[long]0)){
 if(!(Test-LabExitSuccess $v)){throw 'Numeric zero rejected'}
}
foreach($v in @('0',$false,$true,$null,1,-1,[double]0)){
 if(Test-LabExitSuccess $v){throw 'Incorrect exit code accepted'}
}
`;
  const env={...process.env,ELM_HELPER:path.join(__dirname,'windows-isolated-update.ps1')};
  for(const exe of [path.join(process.env.WINDIR,'System32/WindowsPowerShell/v1.0/powershell.exe'),'pwsh.exe']){
    const r=spawnSync(exe,['-NoProfile','-NonInteractive','-Command',source],{windowsHide:true,encoding:'utf8',env});
    if(exe==='pwsh.exe' && r.error?.code==='ENOENT')continue;
    assert.equal(r.status,0,r.stderr);
  }
});

const {codexFrame,inspectLayer,observeCodex,isolateProtocol}=require('./windows-update-lab-readiness.cjs');

test('a test-copy registration is observed but cannot overwrite the installed protocol',()=>{
  const events=[];
  const app={setAsDefaultProtocolClient(){assert.fail('unexpected write to registry');}};
  const scratch=path.resolve('copy-before'), exe=path.join(scratch,'EditorLM.exe');
  assert.throws(()=>isolateProtocol(app,path.join('elsewhere','EditorLM.exe'),scratch,()=>{}));
  isolateProtocol(app,exe,scratch,(key,entry)=>events.push({key,...entry}));
  assert.equal(app.setAsDefaultProtocolClient('editorlm',exe,['--open-url','--']),true);
  assert.equal(app.setAsDefaultProtocolClient('editorlm',exe,[]),false);
  assert.equal(app.setAsDefaultProtocolClient('other',exe,['--open-url','--']),false);
  assert.equal(app.setAsDefaultProtocolClient('editorlm','unrelated',['--open-url','--']),false);
  assert.deepEqual(events.map(e=>e.exactArguments),[true,false,false,false]);
  assert.ok(events.every(e=>e.key==='protocol-registration-isolated'));
});

test('the passive review sample proves both empty controls in the sidebar without interaction',async()=>{
  const {usageFrame,usagePoint,observeWorkbench}=require('./windows-update-lab-readiness.cjs');
  const url='vscode-webview://lab/index.html?id=lab&extensionId=editorlm.editorlm';
  for(const other of [url.replace('=editorlm.','=other.'),url.replace('vscode-webview','https'),
      url.replace('/index','/login'),url.replace('id=lab','id=')])assert.equal(usageFrame(other),false);
  assert.equal(usageFrame(url),true);
  const node=(id,top=0)=>({id,isConnected:true,checkVisibility:()=>true,closest:()=>null,
    clientTop:0,clientLeft:0,offsetWidth:230,offsetHeight:24,
    getBoundingClientRect(){return {left:0,right:this.offsetWidth,top,bottom:top+this.offsetHeight,
      width:this.offsetWidth,height:this.offsetHeight};},
    contains(item){return item===this;},click(){assert.fail('interaction');},focus(){assert.fail('interaction');}});
  const heading=node('usage-heading'), local=node('local-tools-consent',180), costs=node('editorlm-token-consent',310),
    accept=node('accept',650), review=node('usage-review');
  for (const box of [local,costs]) Object.assign(box,{type:'checkbox',checked:false,disabled:false});
  accept.disabled=true;
  review.contains=item=>[heading,local,costs,accept].includes(item);
  review.getAttribute=k=>k==='aria-labelledby'?'usage-heading':null;
  heading.textContent='Before you continue';
  const elements=[review,heading,local,costs];
  const body={visibilityState:'visible',documentElement:{scrollWidth:240,scrollHeight:700,scrollTop:0},
    defaultView:{innerWidth:240,innerHeight:600,getComputedStyle:()=>({overflowY:'auto'})},elementFromPoint:()=>heading,
    querySelectorAll:s=>s==='button[data-command="accept-usage-consent"]'?[accept]:
      s==='#usage-review input'?[local,costs]:elements.filter(el=>'#'+el.id===s)};
  const inner=Object.assign(node('inner'),{contentDocument:body,offsetHeight:600,offsetWidth:240});
  const wrapper={location:{href:url},visibilityState:'visible',getElementById:id=>id==='active-frame'?inner:null,
    elementFromPoint:()=>inner};
  const outer=Object.assign(node('outer'),{src:url,offsetHeight:600,offsetWidth:240});
  const sidebar=Object.assign(node('side'),{offsetHeight:620,offsetWidth:240});
  const workbench={querySelectorAll:s=>s==='iframe'?[outer]:s==='.part.sidebar'?[sidebar]:[],elementFromPoint:()=>outer};
  const verify=()=>usagePoint(wrapper,url);
  assert.deepEqual(verify(),{x:115,y:12});
  for(const [obj,key,value] of [[local,'checked',true],[costs,'checked',true],[costs,'disabled',true],
      [accept,'disabled',false],[body,'visibilityState','hidden'],[body,'elementFromPoint',()=>null],
      [wrapper,'elementFromPoint',()=>null],[inner,'checkVisibility',()=>false],[local,'offsetWidth',255],
      [body.documentElement,'scrollHeight',400],[body.documentElement,'scrollWidth',460]]) {
    const saved=obj[key];obj[key]=value;assert.equal(verify(),null,key);obj[key]=saved;
  }
  elements.push(heading);assert.equal(verify(),null);elements.pop();
  const run=async(duplicates=false)=>{
    const execute=doc=>async source=>require('node:vm').runInNewContext(source,{document:doc});
    const frame={url,executeJavaScript:execute(wrapper)};
    const main={framesInSubtree:duplicates?[frame,frame]:[frame],executeJavaScript:execute(workbench)};
    const win={webContents:{mainFrame:main},isDestroyed:()=>false,isMinimized:()=>false,isVisible:()=>true};
    let done=false,observed;
    await observeWorkbench(win,(event,data)=>{if(event==='pane-geometry') observed=data;},
      name=>{if(name==='panes')done=true;},'after',()=>done,()=>true,true);
    return observed.review;
  };
  for (const title of ['Before you continue','לפני שממשיכים']){
    heading.textContent=title;
    assert.equal(await run(),true);
    body.defaultView.getComputedStyle=()=>({overflowY:'hidden'});
    assert.equal(verify(),null);
    body.defaultView.getComputedStyle=()=>({overflowY:'auto'});
    body.documentElement.scrollTop=4;
    const rect=heading.getBoundingClientRect.bind(heading);
    heading.getBoundingClientRect=()=>({...rect(),top:-4,bottom:20});
    assert.deepEqual(verify(),{x:115,y:8});
    body.documentElement.scrollTop=0;
    heading.getBoundingClientRect=rect;
  }
  heading.textContent='Unknown';
  assert.equal(verify(),null);
  heading.textContent='Before you continue';
  assert.equal(await run(true),false);
  sidebar.offsetWidth=105;
  assert.equal(await run(),false);
  sidebar.offsetWidth=240;workbench.elementFromPoint=()=>null;
  assert.equal(await run(),false);
});

test('only an unobstructed signed-out Codex sidebar qualifies, never a text editor or a covered frame',async()=>{
  const url='vscode-webview://lab/index.html?id=lab&extensionId=openai.chatgpt&editorlmAssistant=1';
  for(const invalid of [url.replace('chatgpt','other'),url.replace('=1','=0'),url.replace('vscode-webview','https'),
      url.replace('/index','/fake'),'about:blank'])assert.equal(codexFrame(invalid),false);
  assert.equal(codexFrame(url),true);
  const element=()=>({isConnected:true,checkVisibility:()=>true,closest:()=>null,getAttribute:()=>null,
    clientTop:0,clientLeft:0,offsetWidth:320,offsetHeight:200,
    getBoundingClientRect(){return {left:12,top:8,width:this.offsetWidth,height:this.offsetHeight};},
    contains(item){return item===this;}});
  const button=Object.assign(element(),{innerText:'Sign in with ChatGPT',click(){assert.fail('sign-in input');}});
  const body={querySelectorAll:()=>[button],elementFromPoint:()=>button};
  const active=Object.assign(element(),{contentDocument:body});
  const wrapper={location:{href:url},getElementById:id=>id==='active-frame'?active:null,elementFromPoint:()=>active};
  const outer=Object.assign(element(),{src:url});
  const workbench={querySelectorAll:()=>[outer],elementFromPoint:()=>outer};
  const point=inspectLayer(wrapper,url,null);
  assert.deepEqual(inspectLayer(workbench,url,point),{width:320,height:200});
  for(const layer of [body,wrapper,workbench]){
    const old=layer.elementFromPoint;
    layer.elementFromPoint=()=>element();
    assert.equal(layer===workbench ? inspectLayer(workbench,url,point) : inspectLayer(wrapper,url,null),null);
    layer.elementFromPoint=old;
  }
  button.innerText='Text editor';
  assert.equal(inspectLayer(wrapper,url,null),null);
  button.innerText='Try again';
  assert.deepEqual(inspectLayer(wrapper,url,null),{recovery:true});
  button.innerText='Sign in with ChatGPT';
  button.disabled=true;
  assert.equal(inspectLayer(wrapper,url,null),null);
  button.disabled=false;
  outer.offsetWidth=0;
  assert.equal(inspectLayer(workbench,url,point),null);
  outer.offsetWidth=320;
  // Execute the exact two serialized probes against synthetic DOMs only.
  const execute=doc=>async source=>require('node:vm').runInNewContext(source,{document:doc});
  const frame={url,executeJavaScript:execute(wrapper)};
  const main={framesInSubtree:[frame],executeJavaScript:execute(workbench)};
  const win={webContents:{mainFrame:main},isDestroyed:()=>false,isMinimized:()=>false,isVisible:()=>true,isFocused:()=>false};
  const seen=[];
  await observeCodex(win,(event,data)=>seen.push({event,...data}),marker=>seen.push({marker}));
  assert.deepEqual(seen,[{event:'editor-usable',extensionId:'openai.chatgpt',assistant:true,
    activeFrame:true,unobscured:true,login:true,editable:false,focused:false,width:320,height:200},{marker:'usable'}]);
});

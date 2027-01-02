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
  assert.deepEqual(usagePoint(wrapper,url,true).controls,['unproven','unproven','scroll']);
  const old=body.elementFromPoint;
  body.elementFromPoint=(_,y)=>y>295?costs:y>170?local:heading;
  const positions=usagePoint(wrapper,url,true).controls;
  assert.deepEqual(positions.map(p=>p.y??p),[192,322,'scroll']);
  body.elementFromPoint=old;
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

const isolatedCore=require('./windows-update-lab-isolation.cjs');
const labReadiness=require('./windows-update-lab-readiness.cjs');

test('a separate pending fixture exercises the real component loader, never trusts lab keys or writes to a base',async()=>{
  const tmp=fs.realpathSync.native(require('node:os').tmpdir());
  assert.ok(process.env.EDITORLM_TEST_REPORT && /^elm-[a-zA-Z0-9]{6}$/.test(path.basename(tmp)) && !/dropbox/i.test(tmp));
  const root=fs.mkdtempSync(path.join(tmp,'component-loader-'));
  const builtin=path.join(root,'copy');
  fs.mkdirSync(builtin);
  const crypto=require('node:crypto');
  const {publicKey}=crypto.generateKeyPairSync('ed25519');
  const keys=[{id:'fixture-base',publicKey:publicKey.export({type:'spki',format:'pem'})}];
  const tools=require('../access/updates.cjs');
  const values={'package.json':JSON.stringify({publisher:'editorlm',name:'editorlm',version:'2.8.2',main:'./out/src/extension.js'}),
    'out/src/extension.js':'module.exports={};'};
  const encode=items=>require('node:zlib').gzipSync(Buffer.from(JSON.stringify({format:1,files:Object.entries(items).map(
    ([file,content])=>({path:'editorlm.editorlm/'+file,data:Buffer.from(content).toString('base64')}))})));
  const bytes=encode(values);
  const saved=global.fetch;
  const staged=await isolatedCore.stageWithLoader(tools,keys,bytes,root,builtin);
  assert.equal(global.fetch,saved);
  assert.equal(staged.manifest.version,'2.8.2');
  assert.deepEqual(fs.readdirSync(builtin),[]);
  const dir=path.join(staged.folder,'editorlm.editorlm');
  const sha=x=>crypto.createHash('sha256').update(x).digest('hex');
  const spec={count:2,version:'2.8.2',tree:sha(JSON.stringify(Object.keys(values).sort().map(k=>[k,sha(values[k])]))),
    extensionJs:sha(values['out/src/extension.js'])};
  assert.deepEqual(isolatedCore.observedTree(dir,spec),spec);
  assert.throws(()=>isolatedCore.observedTree(dir,{...spec,extensionJs:'0'.repeat(64)}),/test-core-identity/);
  assert.throws(()=>isolatedCore.observedTree(dir,{...spec,tree:'0'.repeat(64)}),/test-core-identity/);
  assert.throws(()=>isolatedCore.observedTree(dir,{...spec,count:1}),/extra-file/);
  assert.throws(()=>isolatedCore.testEnvelope({...tools,validateEnvelope:e=>JSON.parse(Buffer.from(e.payload,'base64url'))},
    keys,bytes),/fixture-trusted-by-base/);
  assert.throws(()=>isolatedCore.identity('not-selected'),/unknown-core-fixture/);
  const alt=fs.mkdtempSync(path.join(tmp,'component-invalid-'));
  await assert.rejects(()=>isolatedCore.stageWithLoader(tools,keys,encode({...values,'../out.js':'not installed'}),alt,builtin),/fixture-loader/);
  assert.equal(global.fetch,saved);
  // All files are private to scripts/test-report.cjs and deleted by its teardown.
});

function retryPage(){
  let pressed=0;
  const create=(top,height=20)=>({isConnected:true,checkVisibility:()=>true,closest:()=>null,
    getBoundingClientRect:()=>({left:6,top,width:60,height,right:66,bottom:top+height}),
    contains(n){return this===n;}});
  const warning={...create(6),lastChild:{nodeType:3,nodeValue:'EditorLM could not verify your account status. Check your connection and retry.'}};
  const button={...create(45),textContent:'Retry connection',hasAttribute:()=>false,disabled:false,form:null,
    classList:{contains:x=>x==='primary'},click:()=>{pressed++;}};
  const box={...create(5,70),contains:x=>x===warning||x===button,querySelectorAll:()=>[button]};
  button.parentElement=box;
  const nodes={'header.panel-head > #account-retry[role="alert"]':box,
    '#account-retry > p.warning':warning,'button[data-command="refresh-account"]':button};
  const body={visibilityState:'visible',defaultView:{innerWidth:80,innerHeight:100},
    querySelectorAll:q=>nodes[q]?[nodes[q]]:[],querySelector:()=>null,elementFromPoint:(_,y)=>y<40?warning:button};
  const holder={...create(0,100),offsetHeight:100,offsetWidth:60,clientTop:0,clientLeft:0,contentDocument:body};
  const doc={location:{href:'test'},visibilityState:'visible',getElementById:()=>holder,elementFromPoint:()=>holder};
  return {button,box,warning,body,holder,doc,read:()=>pressed};
}
test('the isolated retry requires a single enabled unobscured retry control and no terms form',()=>{
  const run=(doc,press)=>require('node:vm').runInNewContext('('+isolatedCore.retryControl.toString()+')(doc,"test",press)',{doc,press});
  const good=retryPage(),hit=run(good.doc);
  assert.ok(hit?.warning && hit?.button);
  assert.equal(good.read(),0);
  assert.ok(run(good.doc,{allow:'retry-once',checkedAt:Date.now(),hit})?.at>0);
  assert.equal(good.read(),1);
  for(const mutate of [
    s=>s.button.disabled=true,s=>s.button.classList.contains=()=>false,s=>s.button.textContent='Accept',
    s=>s.button.parentElement=null,s=>s.button.hasAttribute=()=>true,s=>s.button.form={},
    s=>s.warning.lastChild.nodeValue='Some other error',s=>s.box.querySelectorAll=()=>[s.button,s.button],
    s=>s.body.querySelector=()=>({}),s=>s.body.defaultView.innerHeight=52,s=>s.doc.visibilityState='hidden',
    s=>s.body.elementFromPoint=()=>null,s=>s.doc.elementFromPoint=()=>null,s=>s.button.isConnected=false,
    s=>s.holder.checkVisibility=()=>false,s=>s.doc.location.href='other',s=>s.box.checkVisibility=()=>false
  ]){
    const isolated=retryPage();
    mutate(isolated);
    assert.equal(run(isolated.doc,null),null);
    assert.ok(['frame','control','coverage'].includes(run(isolated.doc,{allow:'retry-once',hit,checkedAt:Date.now()})?.rejected));
    assert.equal(isolated.read(),0);
  }
  const cold=retryPage();
  for (const opts of [{allow:'other',hit},{allow:'retry-once',hit:{...hit,button:null}},
        {allow:'retry-once',hit,checkedAt:Date.now()-1000}]){
    assert.ok(['request','schema','stale'].includes(run(cold.doc,{checkedAt:Date.now(),...opts})?.rejected));
  }
  assert.equal(cold.read(),0);
});
test('retry compares identical points across the alphabetized renderer round trip',()=>{
  const page=retryPage();
  const run=press=>require('node:vm').runInNewContext('('+isolatedCore.retryControl.toString()+')(doc,"test",'+
    JSON.stringify(press)+')',{doc:page.doc});
  const hit=run(null);
  // The actual executeJavaScript round trip sorted the keys of paneGeometry.
  // Recreate that order with no coordinate changes in either target.
  assert.deepEqual(Object.keys(hit),['warning','button']);
  const sorted={button:hit.button,warning:hit.warning};
  assert.notEqual(JSON.stringify(sorted),JSON.stringify(hit));
  assert.deepEqual(sorted.button,hit.button);
  assert.deepEqual(sorted.warning,hit.warning);
  assert.equal(page.read(),0);
  const result=run({allow:'retry-once',checkedAt:Date.now(),hit:sorted});
  assert.ok(result?.at>0,'identical points were rejected after transport');
  assert.equal(page.read(),1);
});
test('retry requires exactly two finite x/y pairs and a current request, with no tolerance',()=>{
  const page=retryPage(),control=isolatedCore.retryControl;
  const measured=control(page.doc,'test',null);
  const request=()=>({allow:'retry-once',checkedAt:1000,hit:structuredClone(measured)});
  const run=(press,now=1010)=>require('node:vm').runInNewContext('('+control.toString()+')(doc,"test",press)',
      {doc:page.doc,press,Date:{now:()=>now}});
  const reject=(press,reason,now)=>{
    const proof=run(press,now);
    assert.deepEqual({...proof},{rejected:reason});
    assert.equal(page.read(),0);
  };
  for(const mutate of [a=>delete a.hit.warning,a=>delete a.hit.button,a=>a.hit.other={},
    a=>a.hit.warning=null,a=>a.hit.button=[],a=>a.hit={...a.hit,[Symbol('extra')]:1},
    a=>Object.defineProperty(a.hit.button,'other',{value:1}),
    a=>Object.defineProperty(a.hit.warning,'x',{get(){throw Error('must not read an accessor');}})]){
    const sample=request();mutate(sample);reject(sample,'schema');
  }
  for(const name of ['button','warning']){
    for(const key of ['x','y']){
      for(const invalid of [null,undefined,NaN,Infinity,-Infinity,true,{},[1],String(measured[name][key])]){
        const sample=request();sample.hit[name][key]=invalid;reject(sample,'schema');
      }
      const missing=request();delete missing.hit[name][key];reject(missing,'schema');
      const extra=request();extra.hit[name].z=0;reject(extra,'schema');
      for(const factor of [1-Number.EPSILON,1+Number.EPSILON]){
        const moved=request();moved.hit[name][key]*=factor;reject(moved,'moved');
      }
    }
  }
  reject({...request(),extra:1},'request');
  reject({...request(),checkedAt:1.5},'request');
  reject({...request(),allow:'different'},'request');
  reject(request(),'stale',999);reject(request(),'stale',1350);
  const reordered=request();
  for(const name of ['button','warning']){
    const {x,y}=reordered.hit[name];reordered.hit[name]={y,x};
  }
  assert.equal(run(reordered,1349).at,1349);
  assert.equal(page.read(),1);
});
function isolatedPair(){
  const tabs={source:1,preview:1,displayed:1,custom:0,
    groups:[{column:1,focused:true,active:'source-text',tabs:['source-text']},
      {column:2,focused:false,active:'preview',tabs:['preview']}]};
  const panes=[{width:260,height:300,welcome:false,sourceText:true,sourceHit:true,sourceWidth:220,sourceHeight:240},
    {width:260,height:300,welcome:false,previewText:true,previewHit:true,previewWidth:250,previewHeight:240}];
  return [{event:'editor-usable',at:10,unobscured:true,login:true},
    {event:'/workspace-ready',at:11,status:200},{event:'/ready',at:12,status:200},
    {event:'restored-preview-rendered',at:13},{event:'qa-core-active',at:14,version:'2.8.2',exactPath:true},
    {event:'restore-watch-start',at:15,...structuredClone(tabs)},
    {event:'retry-tabs-before',at:5020,...tabs,noSaves:true,exactClean:true},
    {event:'lab-surfaces',at:5021,visible:true,snapshots:[{home:'sidebar',uninitialized:'present-only',
      unavailable:'sidebar',retry:'sidebar'}]},
    {event:'retry-geometry',at:5022,panes,warningVisible:true,uncoveredButton:true}];
}
test('a second confirmation of automatic restore is required before authorizing even the test-only retry',()=>{
  const valid=rows=>isolatedCore.initialPair(rows,labReadiness);
  assert.equal(valid(isolatedPair()),true);
  for(const mutate of [a=>a[0].unobscured=false,a=>a[1].status=403,a=>a[5].displayed=0,
    a=>a[5].at+=1000,a=>a[6].groups[0].tabs.push('welcome'),a=>a[6].groups[0].active='welcome',
    a=>a[6].noSaves=false,a=>a[6].exactClean=false,a=>a[7].snapshots[0].retry='present-only',
    a=>a[7].snapshots[0].terms='sidebar',a=>a[7].snapshots[0].unavailable='editor',
    a=>a[7].visible=false,a=>a[8].uncoveredButton=false,a=>a[8].panes[0].sourceHit=false,
    a=>a[8].panes[1].previewText=false,a=>a.push(a[8]),a=>a.shift()]){
    const rows=isolatedPair();mutate(rows);assert.equal(valid(rows),false);
  }
  for(const event of ['retry-authorized','retry-pressed','explicit-open','sample-saved','retry-coverage-lost',
    'restore-interrupted','probe-error-trust'])assert.equal(valid([...isolatedPair(),{event,at:6000}]),false);
});

test('a supervised retry uses both iframe hit tests, confirms recovery and never clicks a covered or duplicate target',async()=>{
  async function attempt(mode){
    const page=retryPage(),draft=isolatedPair(),rows=draft.slice(0,-1),panes=draft.at(-1).panes;
    const flags=new Set(['retry-requested']);
    const evaluate=doc=>async code=>{
      if(mode==='last-cover' && code.includes('"allow":"retry-once"'))page.body.elementFromPoint=()=>null;
      if(mode==='invalid-reply' && code.includes('"allow":"retry-once"'))
        return {rejected:'untrusted response'};
      const result=require('node:vm').runInNewContext(code,{document:doc});
      if(mode==='sorted' && result?.button && result?.warning)
        return {button:result.button,warning:result.warning};
      return result;
    };
    const workbench={panes,covered:0};
    const frame={url:'test',executeJavaScript:evaluate(page.doc)};
    const md={url:'md',executeJavaScript:evaluate({})};
    const framesInSubtree=[md,frame];
    if(mode==='duplicate')framesInSubtree.push({...frame});
    const mock={mainFrame:{framesInSubtree,executeJavaScript:evaluate(workbench)},isDestroyed:()=>false,
      getURL:()=>'/workbench.html'};
    const win={webContents:mock,isVisible:()=>true,isDestroyed:()=>false,isMinimized:()=>false};
    const readiness={...labReadiness,markdownFrame:s=>s==='md',usageFrame:s=>s==='test',
      previewPoint:()=>({x:10,y:10}),paneGeometry:doc=>doc.panes,
      usagePoint:()=>({x:15,y:20}),inspectLayer:(doc,href,point)=>doc.covered && point.y>35?null:{width:50,height:50}};
    const note=(event,details)=>rows.push({event,at:Date.now(),...details});
    const marker=id=>{
      flags.add(id);
      if (id==='retry-observed') {
        if (mode==='late-cover') workbench.covered=1;
        if (mode==='late-form') page.body.querySelector=()=>({});
        if (mode==='lost-tab') rows.push({event:'retry-coverage-lost',at:Date.now()});
        note('retry-authorized');
        flags.add('retry-allowed');
      }
    };
    if(mode==='covered')workbench.covered=1;
    if(mode==='early')note('retry-authorized');
    const action=isolatedCore.retryExperiment(win,readiness,note,()=>rows, id=>flags.has(id),marker,()=>false);
    if(mode==='ok' || mode==='sorted'){
      await action;
      assert.ok(flags.has('retry-finished') && flags.has('retry-reviewed'));
      assert.equal(page.read(),1);
      assert.deepEqual(rows.slice(-4).map(e=>e.event),['retry-geometry','retry-authorized','retry-pressed','retry-review-ready']);
      for(const event of [rows.at(-4),rows.at(-2)]){
        assert.equal(event.hitKeysReordered,mode==='sorted');
        assert.ok(!('hit' in event));
      }
    } else {
      const reason={'last-cover':'retry-rejected-coverage','invalid-reply':'unproven-retry-press'}[mode];
      await assert.rejects(action,error=>!reason || error.labError===reason);
      assert.equal(page.read(),0);
      assert.ok(!flags.has('retry-finished') && !flags.has('retry-reviewed'));
    }
  }
  for(const mode of ['ok','sorted','early','late-cover','last-cover','covered','late-form','lost-tab','duplicate','invalid-reply'])
    await attempt(mode);
});
test('a retry outside the top-level workbench or behind another layer is never visible',()=>{
  const page=retryPage(),href='test';
  const point=isolatedCore.retryControl(page.doc,href).button;
  const rect={top:5,left:10,right:100,bottom:125,width:90,height:120};
  const wrapper={src:href,offsetWidth:90,offsetHeight:120,clientTop:0,clientLeft:0,isConnected:true,
    getBoundingClientRect:()=>rect,checkVisibility:()=>true,closest:()=>null};
  let side=true,covered=false;
  const doc={visibilityState:'visible',querySelectorAll:s=>s==='iframe'||(s==='.part.sidebar' && side)?[wrapper]:[],
    elementFromPoint:()=>covered?null:wrapper};
  const visible=()=>labReadiness.inspectLayer(doc,href,point,'usage-review');
  assert.deepEqual(visible(),{width:90,height:120});
  side=false;assert.equal(visible(),null);
  side=true;covered=true;assert.equal(visible(),null);
});

function componentEvidence(mode) {
  const spec=isolatedCore.identity(mode);
  const retry=mode==='retry';
  const shape=isolatedPair(),events=retry?shape:shape.slice(0,6);
  if(retry)events.push({event:'retry-authorized',at:5025},{event:'retry-pressed',at:5027},
    {event:'retry-review-ready',at:5050});
  const tabs=shape[5],panes=shape[8].panes;
  events.push({event:'lab-surfaces',at:5051,visible:true,snapshots:[{home:'sidebar',active:'present-only',
    terms:'sidebar',uninitialized:'sidebar'}]}, {...tabs,event:'tabs-at-measurement',at:10100},
    {event:'pane-geometry',at:10200,review:true,panes},
    {...tabs,event:'tabs-before-explicit-open',at:10201},
    ...['restored-source','restored-preview','restored-content','explicit-open'].map((event,i)=>({event,at:10202+i})));
  const snapshot={version:spec.version,count:spec.count,tree:spec.tree,extensionJs:spec.extensionJs};
  const base={vsixSha256:'ccb04635356d652794b1a1133ad5c99814d5b281e68a54357804bf59373b996b'};
  const main={vsixSha256:'96e21e429a58e79532a16fc5926ab8c5be2728ca8821e08e597f39958adb0acb'};
  const status={invalidSessionRejected:1,accepted:1,rejected:0};
  return {labCore:spec,releaseEligible:false,liveBilling:false,mode:'development-component-only',
    descriptorHashes:{'desktop-ocr.json':'2'.repeat(64),'desktop-service.json':'3'.repeat(64)},
    descriptorLfHashes:{'desktop-ocr.json':'4'.repeat(64),'desktop-service.json':'5'.repeat(64)},
    accountScenario:'loopback-fixture',coreProof:{base:'2.8.0',fixture:spec,snapshot,testKeyAccepted:true,
      installedTrustDenied:true,installedTrustUnchanged:true,networkRequests:0,isolatedLoader:true,
      loaderPending:true,releaseEligible:false,archiveSha256:'1'.repeat(64)},
    runs:[{phase:'before',startedAt:1,closedAt:6,version:'2.7.65',events:[{event:'sample-saved',at:5}],
      componentObservation:{installed:base,copy:base,unchanged:true}},
      {phase:'after',startedAt:7,closedAt:10300,version:'2.8.0',events,componentObservation:{installed:main,copy:snapshot,unchanged:true}}],
    provider:{syntheticAccount:{source:'loopback-fixture',liveBilling:false,grantsServiceAccess:false,...(retry?{outage:true}:{}),
      before:{...status,refusedAt:2,firstReadAt:3},after:{...status,refusedAt:8,firstReadAt:retry?5040:9,
        ...(retry?{unavailableAt:12,lastUnavailableAt:14,unavailableCount:2,restoredAt:5024}:{})}}}};
}
test('inventory evidence separates the single prior icon from a modified, missing, or unrecognized member',()=>{
  const crypto=require('node:crypto'),vm=require('node:vm'),zlib=require('node:zlib');
  const digest=x=>crypto.createHash('sha256').update(JSON.stringify(x)).digest('hex');
  const icon='resources/pdf-viewer/assets/pdf.js/web/images/toolbarButton-sidebarToggle.svg';
  const sha='88098d3e47fd921122c5263dce50ee67c662c9cb65908be0481891dfe521a6c5';
  const clean=Array.from({length:856},(_,i)=>['files/'+String(i).padStart(4,'0'),'a'.repeat(64)]);
  const excess=[...clean,[icon,sha]];
  // Replace both pinned tree roots only inside this VM. No product files,
  // network, test VSIX, or host-installed folder are needed for this unit test.
  const source=fs.readFileSync(path.join(__dirname,'windows-update-lab-readiness.cjs'),'utf8');
  const part=source.slice(source.indexOf('const inventoryHash='),source.indexOf('function observedComponent('));
  const harness=vm.runInNewContext(part.replace(/const overlayTree='[a-f0-9]{64}';/,'const overlayTree=simulated;')+
    '\n({inventoryReference,compareInventory})',{require,Buffer,simulated:digest(excess),
      comparisonComponents:{'2.8.0':{count:856,tree:digest(clean)}}});
  const encoded=rows=>zlib.gzipSync(Buffer.from(rows.map(([k,v])=>v+' '+k).join('\n'))).toString('base64');
  const reference=harness.inventoryReference('2.8.0',encoded(clean));
  const inspect=(rows,n=1560)=>harness.compareInventory('2.8.0',reference,rows,n);
  assert.equal(inspect(clean).exact,true);
  const extra=inspect(excess);
  assert.equal(extra.exact,false);assert.equal(extra.eligibleForObservation,true);
  assert.equal(extra.extra,1);assert.equal(extra.matched,856);assert.equal(extra.onlyPriorIcon,true);
  assert.doesNotMatch(JSON.stringify(extra),/sidebarToggle|files\//);
  assert.equal(inspect(excess,1559).eligibleForObservation,false);
  assert.equal(inspect([...clean,['other',sha]]).eligibleForObservation,false);
  assert.equal(inspect([...clean,[icon,'0'.repeat(64)]]).eligibleForObservation,false);
  assert.equal(inspect([...excess,['x.txt',sha]]).eligibleForObservation,false);
  assert.equal(inspect(excess.slice(1)).missing,1);
  assert.equal(inspect(excess.slice(1)).eligibleForObservation,false);
  const changed=structuredClone(excess); changed[4][1]='7'.repeat(64);
  assert.equal(inspect(changed).changed,1);assert.equal(inspect(changed).eligibleForObservation,false);
  assert.throws(()=>inspect([...excess,excess[0]]),/inventory-duplicate/);
  assert.throws(()=>harness.inventoryReference('2.8.0',encoded(changed)),/inventory-reference/);
  assert.throws(()=>harness.inventoryReference('2.8.0','bad'),/inventory-reference/);
  assert.throws(()=>harness.inventoryReference('2.8.1',encoded(clean)),/inventory-reference/);
  assert.throws(()=>labReadiness.inventoryReference('2.8.0',encoded(clean)),/inventory-reference/);
});
test('an otherwise successful observation never turns a leftover icon into an exact installation',()=>{
  const source=fs.readFileSync(path.join(__dirname,'windows-update-lab.cjs'),'utf8');
  const end=source.slice(source.lastIndexOf('  if (inventoryReferences) {'),source.indexOf('exercise().catch'));
  const finish=require('node:vm').runInNewContext('(result,inventoryReferences,cfg,check,stage)=>{'+end);
  const phase=()=>({installed:{},installedRecheck:{},copy:{},copyRecheck:{}});
  const verify=(strict,mode)=>{
    const row={inventory:{strict,before:phase(),after:phase(),observation:'pending'},
      runs:[1,2].map(()=>({componentObservation:{unchanged:true}})),checks:{automaticRestore:true},
      passed:false,releaseEligible:false};
    if(mode==='missing')delete row.inventory.after.installedRecheck;
    if(mode==='changed')row.runs[1].componentObservation.unchanged=false;
    try{finish(row,true,{labCore:false},(value,why)=>{if(!value)throw Error(why);},x=>{row.stage=x;});}
    catch(e){row.failure=e.message;}
    return row;
  };
  const diagnostic=verify('failed');
  assert.equal(diagnostic.passed,false);
  assert.equal(diagnostic.failure,'installed-component-extra');
  assert.equal(diagnostic.stage,'assert-inventory');
  assert.equal(diagnostic.inventory.observation,'passed-local-only');
  assert.equal(diagnostic.inventory.strict,'failed');
  assert.equal(diagnostic.releaseEligible,false);
  for(const mode of ['missing','changed']){
    const row=verify('pending',mode);
    assert.equal(row.passed,false);
    assert.equal(row.failure,'inventory-incomplete');
  }
  const exact=verify('pending');
  assert.equal(exact.passed,true);assert.equal(exact.inventory.strict,'passed');
});
function expiryCase(covered) {
  const lab=componentEvidence('expiry'),[before,after]=lab.runs, t=360010;
  const prior={exact:true},next={exact:false,eligibleForObservation:true,onlyPriorIcon:true};
  before.componentObservation.installed.inventory=prior;
  after.componentObservation.installed.inventory=next;
  lab.inventory={strict:'failed',before:{installed:prior,installedRecheck:prior,copy:prior,copyRecheck:prior},
    after:{installed:next,installedRecheck:next}};
  lab.passed=false;
  lab.provider.syntheticAccount.after={invalidSessionRejected:0,rejected:0,accepted:0};
  Object.assign(lab.provider,{redemptions:1,fixtureRejectedByInstalledKey:true,entitlements:7,expiry:{
    seconds:360,issuedAt:1,firstLeaseAt:2,leaseEndsAt:1800002,denied:0,unavailable:2,
    firstUnavailableAt:t+2,lastUnavailableAt:t+4}});
  const shape=isolatedPair(),tabs=shape[5],panes=shape[8].panes;
  if(covered) {
    tabs.displayed=0;
    tabs.groups[0].active='welcome';
    tabs.groups[0].tabs.push('welcome');
    Object.assign(panes[0],{welcome:true,sourceText:false,sourceHit:false});
  }
  after.startedAt=t;
  after.closedAt=t+5530;
  after.events=[
    {event:'expiry-renewal',at:1,pending:0},{event:'expiry-renewed-response',at:2,status:503},
    {event:'expiry-session-start',at:3},{event:'expiry-renewal',at:4,pending:1},
    {event:'expiry-renewed-response',at:5,status:503},{event:'expiry-session-end',at:6,status:401},
    {event:'editor-visible',at:9},...shape.slice(0,5),
    {event:'lab-context',at:15,trusted:true,folder:false,workspaceFile:false,owner:true,session:true,
      coreActive:true,activeEditor:covered?'none':'sample',sampleVisible:!covered,
      groups:[{active:true,selected:covered?'welcome':'sample-text'},{active:false,selected:'preview'}]},
    {event:'lab-surfaces',at:18,visible:true,unavailable:0,snapshots:[{home:'sidebar',uninitialized:'present-only',
      unavailable:'sidebar',retry:'sidebar'}]},
    {event:'expiry-geometry',at:20,panes,sidebarRetry:true}, {...tabs,at:23},
    ...Array.from({length:14},(_,i)=>({event:'expiry-geometry',at:23+(i+1)*350,panes:structuredClone(panes),sidebarRetry:true})),
    ...(covered?[{event:'restore-interrupted',at:5025}]:[]),
    {...tabs,event:'tabs-at-measurement',at:5050},
    {event:'pane-geometry',at:5300,panes,sidebarRetry:true,review:false},
    {...tabs,event:'expiry-final-tabs',at:5301},
    {event:'restored-content',at:5302},{event:'expiry-saved-on-disk',at:5303}
  ].map(e=>({...e,at:e.at+t}));
  return lab;
}

test('expiry diagnostics separate a retained model from active source and preview and never certify a release',()=>{
  for(const covered of [true,false]){
    const lab=expiryCase(covered);
    const proof=isolatedCore.expiryObservation(lab,labReadiness);
    assert.equal(proof.diagnosticOnly,true);
    assert.equal(proof.savedOnDisk,true);
    assert.equal(proof.modelRestored,true);
    assert.equal(proof.sourceVisible,!covered);
    assert.equal(proof.coveredByWelcome,covered);
    assert.equal(proof.pairVisible,!covered);
    assert.equal(proof.previewVisible,true);
    assert.equal(proof.selected,covered?'welcome':'source-text');
    assert.equal(proof.renewal503,2);
    assert.equal(proof.session401,1);
    assert.equal(proof.billingRequests,0);
    assert.equal(proof.inventoryExact,false);
    assert.equal(lab.inventory.strict,'failed');
    assert.equal(lab.passed,false);
    assert.equal(isolatedCore.verifyCorePhase(lab.labCore,lab,labReadiness),false);
    assert.equal(require('./windows-update-lab-provider.cjs').verifiedAccount(lab.provider,lab.runs),false);
  }
  for(const hidden of ['sourceHit','previewHit']){
    const lab=expiryCase(false);
    lab.runs[1].events.find(e=>e.event==='expiry-geometry').panes[hidden==='previewHit'?1:0][hidden]=false;
    assert.equal(isolatedCore.expiryObservation(lab,labReadiness).pairVisible,false);
  }
});

test('expiry sessions require the actual visible sidebar control, without pressing anything',async()=>{
  for(const reason of ['ok','disabled','covered','duplicate','detached','moved','consent','label','no-alert','wrong-host']){
    const page=retryPage(),frame={url:'test'},main={framesInSubtree:[frame]};
    if(reason==='disabled')page.button.disabled=true;
    if(reason==='label')page.button.textContent='Try again';
    if(reason==='no-alert')page.box.checkVisibility=()=>false;
    if(reason==='consent')page.body.querySelector=()=>({});
    if(reason==='duplicate')main.framesInSubtree.push({...frame});
    if(reason==='detached')frame.detached=true;
    let inner=0,outer=0;
    const evaluate=async(f,fn,href,point,scope)=>{
      if(f===main){
        outer++;
        assert.equal(scope,'usage-review');
        assert.equal(fn,labReadiness.inspectLayer);
        if(reason==='moved')frame.url='replaced';
        return reason==='covered' && outer===2 ? null : {width:80,height:50};
      }
      inner++;
      assert.equal(point,null);
      assert.equal(fn,isolatedCore.retryControl);
      return fn(page.doc,href,null);
    };
    const measured=await isolatedCore.expiryRetry(main,evaluate,{...labReadiness,usageFrame:s=>reason!=='wrong-host' && s==='test'});
    assert.equal(measured,reason==='ok',reason);
    if(measured){assert.equal(inner,1);assert.equal(outer,2);}
    assert.equal(page.read(),0);
  }
});

test('the expiry comparison distinguishes restored bytes, active panes, and an unobstructed retry with no terms',()=>{
  const compare=x=>isolatedCore.expiryObservation(x,labReadiness);
  const good=compare(expiryCase(false));
  assert.equal(good.comparisonPassed,true);
  assert.equal(good.retryVisible,true);
  assert.equal(good.retryFrames,16);
  assert.equal(good.sourceActive,true);
  assert.equal(good.noTerms,true);
  assert.equal(good.diagnosticOnly,true);
  assert.equal(good.releaseEligible,false);
  assert.equal(compare(expiryCase(true)).comparisonPassed,false);
  const mutate=[
    rows=>rows.find(x=>x.event==='pane-geometry').sidebarRetry=false,
    rows=>rows.filter(x=>x.event==='expiry-geometry').at(-1).sidebarRetry=false,
    rows=>rows.find(x=>x.event==='lab-surfaces').visible=false,
    rows=>rows.find(x=>x.event==='lab-surfaces').snapshots[0].unavailable='editor',
    rows=>rows.find(x=>x.event==='lab-surfaces').snapshots[0].retry='present-only',
    rows=>rows.find(x=>x.event==='lab-surfaces').snapshots[0].terms='present-only',
    rows=>rows.find(x=>x.event==='lab-surfaces').snapshots.push({terms:'editor'}),
    rows=>rows.find(x=>x.event==='lab-surfaces').snapshots[0].active='sidebar',
    rows=>rows.find(x=>x.event==='lab-context').activeEditor='none',
    rows=>rows.find(x=>x.event==='lab-context').sampleVisible=false,
    rows=>rows.find(x=>x.event==='lab-context').groups=[{selected:'welcome'}],
    rows=>{
      const initial=rows.find(x=>x.event==='lab-context'),n=rows.findIndex(x=>x.event==='restore-watch-start');
      rows.splice(n+1,0,{...initial,at:rows[n].at+50,activeEditor:'none'},{...initial,at:rows[n].at+100});
    },
    rows=>rows.find(x=>x.event==='expiry-geometry').panes[0].welcome=true,
    rows=>rows.splice(rows.findIndex(x=>x.event==='restored-content'),1),
    rows=>rows.find(x=>x.event==='pane-geometry').review=true
  ];
  for(const change of mutate){
    const lab=expiryCase(false);
    change(lab.runs[1].events);
    const proof=compare(lab);
    assert.equal(proof.comparisonPassed,false,String(change));
    assert.equal(proof.savedOnDisk,true);
    assert.equal(lab.inventory.strict,'failed');
    assert.equal(lab.passed,false);
  }
});

test('expiry diagnostics reject heartbeat ambiguity, unrelated denials, short coverage or a changed component',()=>{
  for(const change of [
    x=>x.labCore.mode='active',x=>x.coreProof.testKeyAccepted=false,x=>x.releaseEligible=true,
    x=>x.inventory.strict='passed',x=>x.provider.expiry.denied=1,x=>x.provider.expiry.unavailable=1,
    x=>x.provider.expiry.firstLeaseAt=100,x=>x.provider.expiry.leaseEndsAt=375000,
    x=>x.provider.syntheticAccount.after.accepted=1,x=>x.provider.syntheticAccount.after.invalidSessionRejected=1,
    (x,e)=>e.find(r=>r.event==='expiry-session-end').status=403,
    (x,e)=>e.findLast(r=>r.event==='expiry-renewed-response').status=401,
    (x,e)=>e.findLast(r=>r.event==='expiry-renewal').pending=0,
    (x,e)=>e.find(r=>r.event==='restore-watch-start').at+=100,
    (x,e)=>e.find(r=>r.event==='lab-context').folder=true,
    (x,e)=>e.find(r=>r.event==='qa-core-active').exactPath=false,
    ...['/ready','/workspace-ready','expiry-saved-on-disk','expiry-session-end','editor-visible','editor-usable']
      .map(key=>(x,e)=>e.splice(e.findIndex(r=>r.event===key),1)),
    ...['expiry-resume','expiry-transport-error','expiry-no-visible-editor','expiry-other-action','explicit-open','expiry-frame-missed','sample-saved',
      'lab-billing-rpc','/update','retry-pressed'].map(event=>(x,e)=>e.push({event,at:e.at(-1).at}))
  ]) {
    const lab=expiryCase(false);
    change(lab,lab.runs[1].events);
    assert.throws(()=>isolatedCore.expiryObservation(lab,labReadiness),/expiry-/,String(change));
  }
});

test('active and recovered reports cannot be exchanged or qualify an installed release',()=>{
  const provider=require('./windows-update-lab-provider.cjs');
  for(const mode of ['active','retry']){
    const lab=componentEvidence(mode);
    const valid=record=>isolatedCore.verifyCorePhase(isolatedCore.identity(mode),record,labReadiness) &&
      provider.verifiedAccount(record.provider,record.runs);
    assert.equal(valid(lab),true);
    assert.equal(provider.accountStatusMarker(lab.provider,lab.runs),'present-only');
    assert.equal(valid(componentEvidence(mode==='retry'?'active':'retry')),false);
    for (const change of [
      x=>x.releaseEligible=true,x=>x.liveBilling=true,x=>x.coreProof.networkRequests=1,
      x=>delete x.descriptorHashes['desktop-ocr.json'],x=>x.descriptorHashes.other='4'.repeat(64),
      x=>delete x.descriptorLfHashes['desktop-service.json'],x=>x.descriptorLfHashes.other='6'.repeat(64),
      x=>x.coreProof.installedTrustDenied=false,x=>x.coreProof.installedTrustUnchanged=false,
      x=>x.coreProof.loaderPending=false,x=>x.coreProof.isolatedLoader=false,x=>x.labCore.tree='2'.repeat(64),
      x=>x.runs[0].events.push({event:'sample-saved',at:5}),x=>x.runs[1].componentObservation.installed.vsixSha256='',
      x=>x.runs[1].events.push({event:'sample-saved',at:9}),x=>x.runs[1].events[4].exactPath=false,
      x=>x.runs[1].events.find(r=>r.event==='pane-geometry').review=false,
      x=>x.runs[1].events.findLast(r=>r.event==='lab-surfaces').snapshots[0].terms='present-only',
      x=>x.runs[1].events.splice(3,0,{event:'lab-context',groups:[{selected:'welcome'}],at:13}),
      x=>x.runs[1].events.push({event:'explicit-open',at:15}),
      ...(mode==='retry'?[x=>x.runs[1].events.find(r=>r.event==='retry-pressed').at=5041,
        x=>x.runs[1].events.find(r=>r.event==='retry-review-ready').at=5290,
        x=>x.provider.syntheticAccount.after.unavailableCount=0]:[])
    ]){const bad=structuredClone(lab);change(bad);assert.equal(valid(bad),false,String(change));}
  }
});

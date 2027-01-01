'use strict';
// Unit fixtures only. No real account, editor, request or UI interaction.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const {startupContext,billingEvent,observeStartupContext,inspectStartupMarkers,locateStartupMarkers,
  closedMarkers,observeStartupMarkers,stableReview}=require('./windows-update-lab-readiness.cjs');

const secret='never-emit-this';
const frameUrl='vscode-webview://example/index.html?extensionId=editorlm.editorlm&id='+secret;
const notPrivate=value=>assert.ok(!JSON.stringify(value).includes(secret));
function api() {
  class TabInputText {constructor(file){this.uri={scheme:'file',fsPath:file};}}
  class TabInputCustom {constructor(file){this.uri={scheme:'file',fsPath:file};this.viewType='vscode.markdown.preview.editor';}}
  class TabInputWebview {constructor(viewType){this.viewType=viewType;}}
  const source={input:new TabInputText(secret)},preview={input:new TabInputCustom(secret)};
  const welcome={input:new TabInputWebview('workbench.webview.editorlm.welcome')};
  const handlers=[];
  const subscribe=f=>{handlers.push(f);return {dispose(){handlers.splice(handlers.indexOf(f),1);}};};
  const group={activeTab:source,tabs:[source,welcome],isActive:true};
  const tabGroups={all:[group,{activeTab:preview,tabs:[preview],isActive:false}],
    onDidChangeTabs:subscribe,onDidChangeTabGroups:subscribe};
  const editor={document:{uri:source.input.uri}};
  const window={tabGroups,visibleTextEditors:[editor],activeTextEditor:editor,
    onDidChangeActiveTextEditor:subscribe,onDidChangeVisibleTextEditors:subscribe};
  const vscode={window,TabInputText,TabInputCustom,TabInputWebview,workspace:{isTrusted:true}};
  return {vscode,window,group,welcome,tabGroups,handlers};
}
test('diagnostic tab snapshots distinguish a displayed source, preview only and a background source',()=>{
  const {vscode,window,group,welcome,tabGroups}=api();
  const env={EDITORLM_DESKTOP_SESSION_FILE:secret,EDITORLM_DESKTOP_OWNER:secret,EDITORLM_DESKTOP_WAIT_CHAT:'1'};
  const inspect=()=>startupContext(vscode,env,secret,true);
  const first=inspect();
  assert.deepEqual(first.groups.map(g=>g.selected),['sample-text','preview']);
  assert.equal(first.activeEditor,'sample');
  for(const key of ['documentInView','session','owner','waitChat','coreActive','sampleVisible']) assert.equal(first[key],true);
  group.activeTab=welcome;
  window.activeTextEditor=undefined;window.visibleTextEditors=[];
  const beside=inspect();
  assert.equal(beside.sampleVisible,false);assert.equal(beside.documentInView,true);
  assert.ok(beside.groups[0].tabs.includes('sample-text'));
  assert.equal(beside.groups[0].selected,'welcome');
  tabGroups.all.pop();
  assert.equal(inspect().documentInView,false);
  notPrivate([first,beside,inspect()]);
});
test('visible document eligibility remains false under restrictions or in a workspace',()=>{
  const {vscode}=api();
  for(const workspace of [{isTrusted:false},{isTrusted:true,workspaceFolders:[secret]},{isTrusted:true,workspaceFile:secret}]){
    vscode.workspace=workspace;
    const state=startupContext(vscode,{},secret,false);
    assert.equal(state.documentInView,false);notPrivate(state);
  }
});
test('the early observer deduplicates snapshots and detaches without sending commands',()=>{
  const {vscode,group,welcome,handlers}=api();
  const log=[],context={subscriptions:[]},core={isActive:false};
  observeStartupContext(vscode,context,core,secret,(event,fields)=>log.push({event,fields}));
  try {
    handlers.forEach(fn=>fn());assert.equal(log.length,1);
    group.activeTab=welcome;core.isActive=true;
    handlers.forEach(fn=>fn());assert.equal(log.length,2);
    assert.equal(log[1].fields.coreActive,true);notPrivate(log);
  } finally {context.subscriptions.forEach(s=>s.dispose());}
  assert.equal(handlers.length,0);
});
test('passive RPC classification never treats a response or failure as a verified account',()=>{
  const request={method:'POST',path:'/rest/v1/rpc/get_current_editorlm_credit_billing',
    get headers(){throw Error('headers');},get body(){throw Error('body');}};
  const data={request,response:{statusCode:200},get error(){throw Error('error');}};
  assert.equal(billingEvent('create',data),'attempt');
  assert.equal(billingEvent('headers',data),'http-ok');
  for(const code of [401,403,404,409,503]){
    data.response.statusCode=code;
    assert.notEqual(billingEvent('headers',data),'active');
  }
  assert.equal(billingEvent('error',data),'transport-error');
  for(const path of ['/auth','/download',request.path+'?q='+secret,'/rest/v1/rpc/private'])
    assert.equal(billingEvent('error',{request:{method:'POST',path}}),undefined);
});
function box(left=0,top=0,width=200,height=80) {
  return {left,top,right:left+width,bottom:top+height,width,height};
}
function element(textContent='',visible=true) {
  const el={textContent,isConnected:true,checkVisibility:()=>visible,closest:()=>null,getBoundingClientRect:()=>box(),
    lastChild:{nodeType:3,nodeValue:textContent},contains:n=>n===el};
  return el;
}
function dom() {
  const terms=element(),nodes={'#usage-review #usage-heading':terms};
  const body={visibilityState:'visible',querySelectorAll:s=>nodes[s]?[nodes[s]]:[],elementFromPoint:()=>terms};
  const frame={...element(),contentDocument:body,offsetWidth:200,offsetHeight:80,clientLeft:0,clientTop:0};
  const doc={visibilityState:'visible',location:{href:frameUrl},getElementById:()=>frame,elementFromPoint:()=>frame};
  const outer={...element(),src:frameUrl,offsetWidth:200,offsetHeight:80,clientLeft:0,clientTop:0};
  const mainNodes={iframe:[outer],'.part.sidebar':[element()]};
  const main={visibilityState:'visible',elementFromPoint:()=>outer,querySelectorAll:s=>mainNodes[s]||[]};
  const take=(shown=true)=>{
    const rows=inspectStartupMarkers(doc,frameUrl);
    return closedMarkers(rows,locateStartupMarkers(main,frameUrl,rows),shown);
  };
  return {nodes,terms,body,doc,mainNodes,main,take};
}
test('terms alone do not establish the status of an account or project',()=>{
  const {nodes,take}=dom();
  assert.deepEqual(take(),{terms:'sidebar'});
  nodes['header.panel-head > p.warning']=element(secret);
  const observed=take();
  assert.equal(observed.otherWarning,'present-only');notPrivate(observed);
  assert.equal(observed.active,undefined);
});
test('closed English and Hebrew markers separate service state from project setup',()=>{
  const {nodes,take}=dom();
  const warning='header.panel-head > p.warning', active='header.panel-head > p.status.account-active';
  nodes['header.panel-head > p.status:first-child']=element('פרויקט: טרם הוגדר');
  nodes[active]=element('',false);
  assert.deepEqual(take(),{active:'present-only',uninitialized:'present-only',terms:'sidebar'});
  delete nodes[active];
  for(const [phrase,key] of [['EditorLM could not verify your account status. '+secret,'unavailable'],
    ['EditorLM לא הצליח לבדוק את מצב החשבון. '+secret,'unavailable'],
    ['EditorLM account service is not configured.','unconfigured'],
    ['Sign in to your EditorLM account.','signedOut'],['התחבר לחשבון EditorLM שלך.','signedOut']]){
    nodes[warning]=element(phrase);
    const current=take();notPrivate(current);
    assert.equal(current[key],'present-only');assert.equal(current.uninitialized,'present-only');
    assert.equal(current.active,undefined);
  }
  nodes[warning]=Object.assign(element('The account linked to your saved sign-in could not be found.'),{lang:'en',dir:'ltr'});
  assert.equal(take().missing,'present-only');
  nodes[warning]=Object.assign(element(secret),{lang:'en',dir:'ltr'});
  assert.equal(take().missing,undefined);
  nodes[active]=element();assert.equal(take().active,undefined);
  nodes['header.panel-head > p.status:first-child']=element('Project: initialized');
  assert.equal(take().initialized,'present-only');
});
test('hidden, cut-off, covered and unlocated markers are not presented',()=>{
  const {doc,body,main,mainNodes,take}=dom();
  assert.equal(take(false).terms,'present-only');
  body.visibilityState='hidden';assert.equal(take().terms,'present-only');body.visibilityState='visible';
  main.visibilityState='hidden';assert.equal(take().terms,'present-only');main.visibilityState='visible';
  mainNodes['.editor-group-container']=[element()];
  assert.equal(take().terms,'present-only');
  mainNodes['.part.sidebar']=[];
  assert.equal(take().terms,'editor');
  const hit=main.elementFromPoint;
  main.elementFromPoint=()=>null;assert.equal(take().terms,'present-only');main.elementFromPoint=hit;
  doc.elementFromPoint=()=>null;assert.equal(take().terms,'present-only');
  assert.equal(inspectStartupMarkers(doc,frameUrl+'2'),null);
});
test('reject open-ended marker names, duplicate signals and coordinates without a verified projection',()=>{
  assert.equal(closedMarkers([{marker:secret}],[],true),undefined);
  assert.equal(closedMarkers([{marker:'terms'},{marker:'terms'}],[],true),undefined);
  assert.deepEqual(closedMarkers([{marker:'terms',point:null}],['sidebar'],true),{terms:'present-only'});
  assert.deepEqual(closedMarkers([{marker:'terms',point:{x:0,y:0},extra:secret}],[secret],true),{terms:'present-only'});
});
test('surface observer reads only the product frame and never emits frame identifiers',async()=>{
  const {doc,main}=dom();
  let reads=0,finished=false;
  const calls=[];
  const run=(source,document)=>Function('document','return '+source)(document);
  const frame={url:frameUrl,executeJavaScript:code=>{reads++;return run(code,doc);}};
  const other={url:frameUrl.replace('editorlm.editorlm','openai.chatgpt'),executeJavaScript:()=>{throw Error('wrong frame');}};
  const mainFrame={framesInSubtree:[other,frame],executeJavaScript:code=>run(code,main)};
  const win={isDestroyed:()=>finished,isVisible:()=>true,isMinimized:()=>false,
    webContents:{isDestroyed:()=>false,getURL:()=>'/workbench.html',mainFrame}};
  await observeStartupMarkers(win,(event,fields)=>{calls.push({event,...fields});finished=true;});
  assert.equal(reads,1);notPrivate(calls);
  assert.deepEqual(calls,[{event:'lab-surfaces',visible:true,snapshots:[{terms:'sidebar'}],unavailable:0}]);
  assert.equal(stableReview({events:calls}),false);
});
test('the diagnostic observer must not issue workbench commands or change account state',()=>{
  const source=readFileSync(join(__dirname,'windows-update-lab-readiness.cjs'),'utf8').split('// Supplemental, disconnected QA only.')[1];
  assert.ok(source);
  assert.doesNotMatch(source,/\b(?:fetch|executeCommand|showTextDocument|openTextDocument|sendInputEvent|click|focus|setVisible|setWorkspaceTrust|writeFileSync|postMessage)\s*\(/);
  assert.doesNotMatch(source,/process\.env\.\w+\s*=(?!=)/);
});

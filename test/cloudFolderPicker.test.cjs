
'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { configure, patch, strip } = require('../infrastructure/azure/cloud-folder-picker.cjs');
const uri = path => ({ scheme:'vscode-remote', authority:'personal-workspace', path, with(value){ return uri(value.path); } });
function dialog() {
 const reads=[], home=uri('/srv/editorlm/user');
 return { userHome:home, trueHome:home, filePickBox:{}, reads,
  updateItems:async folder=>{reads.push(folder.path);return true;},
  createItems:async()=>[{label:'..',uri:uri('/srv/editorlm/user')},{label:'Project',uri:uri('/srv/editorlm/user/Documents/Project')}],
  validate:async()=>true, root:()=>uri('/') };
}
test('native folder picker starts in Documents, removes the parent and rejects typed escapes',async()=>{
 const picker=dialog();
 const options=configure.call(picker,{canSelectFolders:true,canSelectFiles:false,defaultUri:uri('/etc')});
 picker.options=options;
 assert.equal(options.defaultUri.path,'/srv/editorlm/user/Documents');
 assert.equal(picker.trueHome.path,options.defaultUri.path);
 assert.deepEqual((await picker.createItems()).map(item=>item.label),['Project']);
 assert.equal(await picker.validate(uri('/srv/editorlm/user/Documents/Project')),true);
 for(const target of ['/srv/editorlm/user/Documents','/srv/editorlm/user/Documents/Project/sources','/etc','/srv/editorlm/user/Documents/../.codex','/srv/editorlm/user/Documents-other','/']){
  assert.equal(await picker.validate(uri(target)),false);
  if (!target.startsWith('/srv/editorlm/user/Documents/Project/')) await picker.updateItems(uri(target));
 }
 assert.ok(picker.reads.every(path=>path==='/srv/editorlm/user/Documents'));
 assert.equal(picker.root(uri('/')).path,'/srv/editorlm/user/Documents');
 assert.equal(await picker.validate({...uri('/srv/editorlm/user/Documents'),authority:'someone-else'}),false);
});
test('file/save dialogs and non-cloud homes retain their native behavior',async()=>{
 for(const input of [{canSelectFolders:true,canSelectFiles:true},{canSelectFolders:false,canSelectFiles:true}]){
  const picker=dialog();picker.options=configure.call(picker,input);
  await picker.updateItems(uri('/tmp'));
  assert.equal(await picker.validate(uri('/tmp')),true);
  assert.deepEqual(picker.reads,['/tmp']);
 }
 const picker=dialog();picker.userHome=uri('/home/local');picker.options=configure.call(picker,{canSelectFolders:true,canSelectFiles:false});
 assert.equal(await picker.validate(uri('/tmp')),true);
});
test('pinned bundle injection is reversible and refuses an unknown dialog shape',()=>{
 const original='class Decoration{'+require('../infrastructure/azure/cloud-source-spinner.cjs').anchor+'}};async showOpenDialog(e={}){this.trueHome=await this.getUserHome(!0);let t=this.getOptions(e);return t}async showModalOnStart(){};Ee.appendMenuItem(O.TitleBar,{submenu:O.ChatTitleBarMenu,title:0});function visibility(e){this.headerContainer.classList.toggle("actions-always-visible",e);}function hover(l,c){if(c.appendChild(l),this._hover.contentsDomNode.appendChild(c),false){}}';
 const changed=patch(original);
 assert.equal(strip(changed),original);
 assert.equal(patch(changed),changed);
 assert.throws(()=>patch('different bundle'),/Unknown pinned/);
});


test('browser assets remain readable under the protected installer umask',()=>{
 const fs=require('fs'),os=require('os'),path=require('path'),crypto=require('crypto');
 const {prepare}=require('../infrastructure/azure/cloud-folder-picker.cjs');
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'editorlm-picker-modes-'));
 const folder=path.join(root,'out/vs/code/browser/workbench');
 const digest=value=>crypto.createHash('sha256').update(value).digest('hex');
 const js='class Decoration{'+require('../infrastructure/azure/cloud-source-spinner.cjs').anchor+'}};class Dialog {async showOpenDialog(e={}){this.trueHome=await this.getUserHome(!0);let t=this.getOptions(e);return t}async showModalOnStart(){}};Ee.appendMenuItem(O.TitleBar,{submenu:O.ChatTitleBarMenu,title:0});function visibility(e){this.headerContainer.classList.toggle("actions-always-visible",e);}function hover(l,c){if(c.appendChild(l),this._hover.contentsDomNode.appendChild(c),false){}}';
 const html='<script src="workbench.js?editorlmRtl='+digest(js)+'"></script>';
 const originalMask=process.umask();
 try{
  fs.mkdirSync(folder,{recursive:true});
  fs.writeFileSync(root+'/product.json',JSON.stringify({commit:'ccc19adc2e8992e18b14dd25eb1e646f5b9ef7cf'}));
  fs.writeFileSync(folder+'/workbench.js',js);fs.writeFileSync(folder+'/workbench.html',html);
  fs.writeFileSync(root+'/editorlm-cloud-rtl.json',JSON.stringify({files:{'workbench.js':{patched:digest(js)},'workbench.html':{patched:digest(html)}}}));
  process.umask(0o077);
  assert.equal(prepare(root).changed,true);
  if(process.platform!=='win32')for(const file of [folder+'/workbench.js',folder+'/workbench.html',root+'/editorlm-cloud-rtl.json'])assert.equal(fs.statSync(file).mode & 0o777,0o644);
  fs.chmodSync(folder+'/workbench.html',0o600);
  assert.equal(prepare(root).changed,false);
  if(process.platform!=='win32')assert.equal(fs.statSync(folder+'/workbench.html').mode & 0o777,0o644);
 }finally{process.umask(originalMask);fs.rmSync(root,{recursive:true,force:true});}
});
const { pickProject } = require('../infrastructure/azure/cloud-folder-picker.cjs');
async function projectPopup(actions, options = {}) {
 const root='/srv/editorlm/user/Documents', folders=new Map(Object.entries(options.folders || {Project:{isDirectory:true}}));
 const shown=[],inputs=[],created=[],errors=[],disposed=[];
 let count=0;
 const location=name=>uri(root+'/'+name);
 const stat=resource=>folders.get(resource.path.slice(root.length+1));
 const context={trueHome:uri('/srv/editorlm/user'),notificationService:{error:message=>errors.push(message)},fileService:{
  exists:async resource=>resource.path.includes('/.editorlm/') ? !!options.shell?.includes(resource.path) : folders.has(resource.path.slice(root.length+1)),
  resolve:async()=>({isDirectory:true,children:[...folders].map(([name,value])=>({name,resource:location(name),...value}))}),
  stat:async resource=>{if(options.replaceSelection) return {isDirectory:true,isSymbolicLink:true};const value=stat(resource);if(!value)throw Error('missing');return value;},
  createFolder:async resource=>{assert.ok(resource.path.startsWith(root+'/'));assert.ok(!stat(resource));created.push(resource.path);folders.set(resource.path.slice(root.length+1),{isDirectory:true});},
 },quickInputService:{
  input:async options=>{inputs.push(options);return actions.shift();},
  createQuickPick:()=>{
   const handlers={},id=count++;const picker={selectedItems:[],activeItems:[],dispose(){disposed.push(id);},hide(){handlers.hide?.();},
    show(){shown.push(this);queueMicrotask(()=>{const action=actions.shift();if(action==='new')handlers.custom();else if(action==='cancel')handlers.hide();else if(action==='refresh')handlers.button(this.buttons[0]);else {this.selectedItems=this.items.filter(item=>item.label===action);handlers.accept();}});}};
   for(const [method,event] of Object.entries({onDidAccept:'accept',onDidCustom:'custom',onDidTriggerButton:'button',onDidHide:'hide'}))picker[method]=fn=>{handlers[event]=fn;return{dispose(){delete handlers[event];}};};
   return picker;
  }
 }};
 const result=await pickProject.call(context,{title:options.locale==='he'?'בחירת פרויקט':'Choose a project'});
 return {result,shown,inputs,created,errors,disposed,folders};
}
test('graphical project popup has no path field and offers only immediate physical project folders',async()=>{
 const h=await projectPopup(['Project'],{folders:{Project:{isDirectory:true},'notes.txt':{isDirectory:false},'.secret':{isDirectory:true},alias:{isDirectory:true,isSymbolicLink:true},'nested/folder':{isDirectory:true}}});
 assert.equal(h.result[0].path,'/srv/editorlm/user/Documents/Project');
 assert.deepEqual(h.shown[0].items.map(item=>item.label),['Project']);
 assert.equal(h.shown[0].hideInput,true);assert.equal(h.shown[0].okLabel,'Open');assert.equal(h.shown[0].customLabel,'New Project');
 assert.equal(h.shown[0].value,undefined);assert.deepEqual(h.disposed,[0]);assert.deepEqual(h.created,[]);
});
test('empty project popup creates a named folder and returns it to the normal setup flow',async()=>{
 const h=await projectPopup(['new','מחקר'],{folders:{},locale:'he'});
 assert.equal(h.shown[0].items.length,0);assert.match(h.shown[0].description,/אין עדיין/);
 assert.equal(h.shown[0].customLabel,'פרויקט חדש');assert.equal(h.inputs[0].prompt,'שם הפרויקט');
 assert.deepEqual(h.created,['/srv/editorlm/user/Documents/מחקר']);assert.equal(h.result[0].path,h.created[0]);
 for(const name of ['../escape','a/b','a\\b','.hidden','  ',' spaced'])assert.ok(await h.inputs[0].validateInput(name));
 assert.ok(await h.inputs[0].validateInput('מחקר'));
});
test('cancel and refresh dispose the native popup; cancelling new-folder entry returns to the folder list',async()=>{
 const h=await projectPopup(['new',undefined,'refresh','cancel']);
 assert.equal(h.result,undefined);assert.deepEqual(h.created,[]);assert.equal(h.shown.length,3);assert.deepEqual(h.disposed,[0,1,2]);
});
test('project popup rejects a replaced symbolic link and cannot create over an existing folder',async()=>{
 const changed=await projectPopup(['Project'],{replaceSelection:true});
 assert.equal(changed.result,undefined);assert.equal(changed.errors.length,1);
 const collision=await projectPopup(['new','Project','cancel']);assert.equal(collision.result,undefined);assert.deepEqual(collision.created,[]);assert.equal(collision.errors.length,1);
 const escape=await projectPopup(['new','../escape','cancel']);assert.equal(escape.result,undefined);assert.deepEqual(escape.created,[]);
});
test('accidental Documents project shell is not offered as a workspace or project',async()=>{
 const root='/srv/editorlm/user/Documents';
 const h=await projectPopup(['Project'],{folders:{Project:{isDirectory:true},sources:{isDirectory:true},work:{isDirectory:true}},shell:[root+'/.editorlm/PROJECT_MAP.md']});
 assert.deepEqual(h.shown[0].items.map(item=>item.label),['Project']);
});

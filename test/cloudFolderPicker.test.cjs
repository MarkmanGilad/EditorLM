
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
 assert.match(changed,/EDITORLM-SOURCE-SPINNER/);
 assert.match(changed,/EDITORLM-SOURCE-HOVER/);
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
 const home='/srv/editorlm/user',root=home+'/Documents';
 const folders=new Map([[home,{isDirectory:true}],[root,{isDirectory:true}],
  ...Object.entries(options.folders || {Project:{isDirectory:true}}).map(([name,value])=>[root+'/'+name,value]),
  ...Object.entries(options.personalFolders || {}).map(([name,value])=>[home+'/'+name,value])]);
 const shown=[],inputs=[],created=[],errors=[],disposed=[];
 let count=0;
 const context={trueHome:uri(home),notificationService:{error:message=>errors.push(message)},fileService:{
  exists:async resource=>folders.has(resource.path)||!!options.shell?.includes(resource.path),
  resolve:async resource=>({isDirectory:true,children:[...folders].filter(([name])=>name.slice(0,name.lastIndexOf('/'))===resource.path)
   .map(([name,value])=>({name:name.slice(name.lastIndexOf('/')+1),resource:uri(name),...value}))}),
  stat:async resource=>{if(options.replaceSelection&&resource.path===root+'/Project')return {isDirectory:true,isSymbolicLink:true};
   const value=folders.get(resource.path);if(!value)throw Error('missing');return value;},
  createFolder:async resource=>{assert.ok(resource.path.startsWith(home+'/'));assert.ok(!folders.has(resource.path));created.push(resource.path);folders.set(resource.path,{isDirectory:true});},
 },quickInputService:{
  input:async options=>{inputs.push(options);return actions.shift();},
  createQuickPick:()=>{
   const handlers={},id=count++;const picker={selectedItems:[],activeItems:[],dispose(){disposed.push(id);},hide(){handlers.hide?.();},
    show(){shown.push(this);queueMicrotask(()=>{const action=actions.shift();
     if(action==='new'){assert.equal(this.customButton,true);handlers.custom();}
     else if(action==='cancel')handlers.hide();else if(action==='refresh')handlers.button(this.buttons[0]);
     else {const item=this.items.find(item=>item.label===action||item.kind===action);assert.ok(item,'Missing picker action: '+action);this.selectedItems=[item];handlers.accept();}});}};
   for(const [method,event] of Object.entries({onDidAccept:'accept',onDidCustom:'custom',onDidTriggerButton:'button',onDidHide:'hide'}))picker[method]=fn=>{handlers[event]=fn;return{dispose(){delete handlers[event];}};};
   return picker;
  }
 }};
 const result=await pickProject.call(context,{title:options.locale==='he'?'בחירת פרויקט':'Choose a project',
  ...(options.locationMode?{openLabel:'Select location'}:{}),...(options.defaultPath?{defaultUri:uri(options.defaultPath)}:{})});
 return {result,shown,inputs,created,errors,disposed,folders};
}
test('native popup navigates physical folders, hides hidden paths and never exposes an editable path',async()=>{
 const h=await projectPopup(['Project','select'],{folders:{Project:{isDirectory:true},'notes.txt':{isDirectory:false},'.secret':{isDirectory:true},alias:{isDirectory:true,isSymbolicLink:true}}});
 assert.equal(h.result[0].path,'/srv/editorlm/user/Documents/Project');
 assert.deepEqual(h.shown[0].items.map(item=>item.kind),['parent','enter']);
 assert.equal(h.shown[0].hideInput,true);assert.equal(h.shown[0].customLabel,'New folder');
 assert.equal(h.shown[0].value,undefined);assert.deepEqual(h.disposed,[0,1]);assert.deepEqual(h.created,[]);
});
test('new folder is created and selected explicitly without initializing it',async()=>{
 const h=await projectPopup(['new','מחקר','select'],{folders:{},locale:'he'});
 assert.equal(h.shown[0].customLabel,'תיקייה חדשה');assert.equal(h.inputs[0].prompt,'שם התיקייה');
 assert.deepEqual(h.created,['/srv/editorlm/user/Documents/מחקר']);assert.equal(h.result[0].path,h.created[0]);
 for(const name of ['../escape','a/b','a\\b','.hidden','  ',' spaced'])assert.ok(await h.inputs[0].validateInput(name));
});
test('cancel and refresh dispose the popup; cancelled new-folder entry returns to the list',async()=>{
 const h=await projectPopup(['new',undefined,'refresh','cancel']);
 assert.equal(h.result,undefined);assert.deepEqual(h.created,[]);assert.equal(h.shown.length,3);assert.deepEqual(h.disposed,[0,1,2]);
});
test('replaced symlinks, collisions and parent escapes are rejected',async()=>{
 const changed=await projectPopup(['Project'],{replaceSelection:true});
 assert.equal(changed.result,undefined);assert.equal(changed.errors.length,1);
 for(const name of ['Project','../escape']){const h=await projectPopup(['new',name,'cancel']);assert.equal(h.result,undefined);assert.deepEqual(h.created,[]);assert.equal(h.errors.length,1);}
});
test('Documents cannot become a project and accidental shell internals stay hidden',async()=>{
 const root='/srv/editorlm/user/Documents';
 const h=await projectPopup(['Project','select'],{folders:{Project:{isDirectory:true},sources:{isDirectory:true},work:{isDirectory:true}},shell:[root+'/.editorlm/PROJECT_MAP.md']});
 assert.deepEqual(h.shown[0].items.map(item=>item.label),['Parent folder','Project']);
});
test('nested projects and topic folders outside Documents can be selected',async()=>{
 const h=await projectPopup(['parent','Math','Year 3','select'],{personalFolders:{Math:{isDirectory:true},'Math/Year 3':{isDirectory:true}},locationMode:true});
 assert.equal(h.result[0].path,'/srv/editorlm/user/Math/Year 3');
 assert.ok(!h.shown[1].items.some(item=>item.kind==='parent'),'Personal storage is the navigation boundary');
 const nested=await projectPopup(['Courses','Algebra','select'],{folders:{Courses:{isDirectory:true},'Courses/Algebra':{isDirectory:true}}});
 assert.equal(nested.result[0].path,'/srv/editorlm/user/Documents/Courses/Algebra');
});
test('an initialized project is selectable but cannot contain another project',async()=>{
 const shell=['/srv/editorlm/user/Documents/Project/.editorlm/PROJECT_MAP.md'];
 const h=await projectPopup(['Project','select'],{shell,folders:{Project:{isDirectory:true},'Project/sources':{isDirectory:true}}});
 assert.equal(h.shown[1].customButton,false);assert.deepEqual(h.shown[1].items.map(item=>item.kind),['select','parent']);
 const parent=await projectPopup(['Project','cancel'],{shell,locationMode:true});
 assert.ok(!parent.shown[1].items.some(item=>item.kind==='select'));
 const stale=await projectPopup([],{shell,folders:{Project:{isDirectory:true},'Project/sources':{isDirectory:true}},defaultPath:'/srv/editorlm/user/Documents/Project/sources'});
 assert.equal(stale.result,undefined);assert.equal(stale.errors.length,1);
});

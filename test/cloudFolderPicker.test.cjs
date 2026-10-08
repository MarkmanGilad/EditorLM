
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
 const original='async showOpenDialog(e={}){this.trueHome=await this.getUserHome(!0);let t=this.getOptions(e);return t}async showModalOnStart(){};Ee.appendMenuItem(O.TitleBar,{submenu:O.ChatTitleBarMenu,title:0});function visibility(e){this.headerContainer.classList.toggle("actions-always-visible",e);}function hover(l,c){if(c.appendChild(l),this._hover.contentsDomNode.appendChild(c),false){}}';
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
 const js='class Dialog {async showOpenDialog(e={}){this.trueHome=await this.getUserHome(!0);let t=this.getOptions(e);return t}async showModalOnStart(){}};Ee.appendMenuItem(O.TitleBar,{submenu:O.ChatTitleBarMenu,title:0});function visibility(e){this.headerContainer.classList.toggle("actions-always-visible",e);}function hover(l,c){if(c.appendChild(l),this._hover.contentsDomNode.appendChild(c),false){}}';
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

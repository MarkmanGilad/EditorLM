'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os'), vm = require('node:vm');
const {createRequire} = require('node:module');
const setup = require('../out/src/project/setupFolder.js');
const {listCloudProjects,projectRenameTarget} = require('../out/src/project/cloudProjects.js');

async function fixture() {
 const root = await fs.mkdtemp(path.join(os.tmpdir(),'editorlm-project-list-'));
 const home = path.join(root,'home'), documents = path.join(home,'Documents'), project = path.join(documents,'Project');
 await fs.mkdir(project,{recursive:true}); await fs.writeFile(path.join(project,'keep.txt'),'user content');
 return {root,home,documents,project,remove:()=>fs.rm(root,{recursive:true,force:true})};
}
async function harness(f, options={}) {
 const file=path.resolve('out/src/ui/cloudProjectManagement.js'), realRequire=createRequire(file);
 const source=await fs.readFile(file,'utf8'), exports={}, calls=[], errors=[], picks=[...(options.picks??[])], timers=[];
 const state=options.state??new Map(), subscriptions=[];
 const commands = new Map();
 let locale="en", localeChanged, inputOptions, treeProvider;
 const treeView={selection:[],dispose(){}};
 const status={show(){this.visible=true;},dispose(){}};
 const vscode={StatusBarAlignment:{Left:1},
  EventEmitter:class {event=()=>({dispose(){}});fire(){} dispose(){}},
  TreeItem:class {constructor(label){this.label=label;}},TreeItemCollapsibleState:{None:0},ThemeIcon:class {constructor(id){this.id=id;}},
  Disposable: class {constructor(dispose){this.dispose=dispose;}}, Uri:{file:fsPath=>({fsPath,scheme:'file'})},
  commands:{executeCommand:async(...args)=>calls.push(args),registerCommand:(id,fn)=>{commands.set(id,fn);return {dispose(){}};}},
  workspace:{workspaceFolders:options.roots??[],fs:{
   rename:async(from,to,opts)=>{calls.push(['rename',from.fsPath,to.fsPath,opts]);},
   delete:async(uri,opts)=>{calls.push(['delete',uri.fsPath,opts]);}}},
  window:{createTreeView:(id,options)=>{treeProvider=options.treeDataProvider;calls.push(["tree",id]);return treeView;},createStatusBarItem:(id,alignment)=>{status.id=id;status.alignment=alignment;return status;},showQuickPick:async(items)=>{calls.push(['pick',items]);const answer=picks.shift();return items.find(row=>row.label===answer||row.action===answer);},
   showInputBox:async input=>{inputOptions=input;return options.name;},showWarningMessage:async(...args)=>{calls.push(['confirm',...args]);return options.confirm;},showErrorMessage:message=>errors.push(message)}
 };
 const treeExports={};
 vm.runInNewContext(await fs.readFile(path.resolve('out/src/ui/cloudProjectTree.js'),'utf8'),{exports:treeExports,Date,require:id=>id==='vscode'?vscode:id==='./interfaceLocale.js'?{getInterfaceLocale:()=>locale}:realRequire(id)});
 vm.runInNewContext(source,{exports,process:{platform:'linux'},console,Date,setTimeout:fn=>{timers.push(fn);return timers.length;},clearTimeout(){},
 require:id=>id==='vscode'?vscode:id==='./cloudProjectTree.js'?treeExports:id==='node:os'?{homedir:()=>f.home}:id==='../project/setupFolder.js'?{...setup,cloudDocumentsRoot:()=>options.cloud===false?undefined:f.documents}:id==='./interfaceLocale.js'?{getInterfaceLocale:()=>locale,onInterfaceLocaleChanged:fn=>{localeChanged=fn;return {dispose(){}};}}:realRequire(id)});
 const stopped=exports.registerCloudProjectManagement({subscriptions,globalState:{get:key=>state.get(key),update:async(key,value)=>{state.set(key,value);}}});
 const settle=async()=>{for(let i=0;i<30;i++)await new Promise(resolve=>setTimeout(resolve,2));};
 return {stopped,calls,errors,state,timers,status,get inputOptions(){return inputOptions;},changeLocale:value=>{locale=value;localeChanged();},tree:()=>treeProvider,view:treeView,command:(id,name)=>commands.get(id)(name),run:()=>{
   if(options.picks?.[0]==='create')return commands.get('editorlm.project.create')();
   if(options.picks?.length===2)return commands.get('editorlm.project.'+options.picks[1])(options.picks[0]);
   return commands.get('editorlm.manageProjectFolders')();
 },settle};
}

test('project listing preserves accidental library shell, ignores symlinks and includes projects',async()=>{
 const f=await fixture();try{
  await fs.mkdir(path.join(f.documents,'.editorlm'));await fs.writeFile(path.join(f.documents,'.editorlm','PROJECT_MAP.md'),'preserve');
  await fs.mkdir(path.join(f.documents,'sources'));await fs.mkdir(path.join(f.documents,'work'));
  await fs.symlink(f.project,path.join(f.documents,'alias'),process.platform==='win32'?'junction':'dir');
  assert.deepEqual(await listCloudProjects(f.documents,f.home),['Project']);
  for(const name of ['../escape','.hidden','a/b','a\\b',' ',' Name'])assert.throws(()=>projectRenameTarget(f.documents,name));
  assert.equal(projectRenameTarget(f.documents,'שם חדש'),path.join(f.documents,'שם חדש'));
  assert.equal(await fs.readFile(path.join(f.project,'keep.txt'),'utf8'),'user content');
 }finally{await f.remove();}
});
test('stale Documents workspace closes before normal extension startup without opening Documents',async()=>{
 const f=await fixture();try{const h=await harness(f,{roots:[{uri:{scheme:'file',fsPath:f.documents}}]});await h.settle();
 assert.equal(h.stopped,true);assert.ok(h.calls.some(row=>row[0]==='workbench.action.closeFolder'));
 assert.ok(!h.calls.some(row=>row[0]==='vscode.openFolder'));assert.ok(h.state.get('editorlm.projectManagement'));
 h.timers.forEach(fn=>fn());await h.settle();assert.equal(h.state.get('editorlm.projectManagement'),undefined);
 }finally{await f.remove();}
});
test('list opens the selected project and preserves profile; cancelled list does nothing',async()=>{
 const f=await fixture();try{const h=await harness(f,{picks:['Project','open']});await h.run();
 const call=h.calls.find(row=>row[0]==='vscode.openFolder');assert.equal(call[1].fsPath,f.project);assert.equal(call[2].forceReuseWindow,true);assert.equal(call[2].forceProfile,undefined);
 const cancelled=await harness(f);await cancelled.run();assert.ok(!cancelled.calls.some(row=>row[0]==='vscode.openFolder'));
 }finally{await f.remove();}
});
test('rename refuses overwriting through the native API and delete requires explicit permanent confirmation',async()=>{
 const f=await fixture();try{
 const rename=await harness(f,{picks:['Project','rename'],name:'Renamed'});await rename.run();
 const call=rename.calls.find(row=>row[0]==='rename');assert.equal(call[1],f.project);assert.equal(call[2],path.join(f.documents,'Renamed'));assert.equal(call[3].overwrite,false);
 const cancel=await harness(f,{picks:['Project','delete']});await cancel.run();assert.ok(!cancel.calls.some(row=>row[0]==='delete'));
 const remove=await harness(f,{picks:['Project','delete'],confirm:'Delete permanently'});await remove.run();assert.equal(remove.calls.find(row=>row[0]==='delete')[1],f.project);
 const bad=await harness(f,{picks:['Project','rename'],name:'../escape'});await bad.run();assert.equal(bad.errors.length,1);assert.ok(!bad.calls.some(row=>row[0]==='rename'));
 }finally{await f.remove();}
});
test('active-project changes wait for host closure, resume once and restore project on cancellation',async()=>{
 const f=await fixture();try{
 const first=await harness(f,{roots:[{uri:{scheme:'file',fsPath:f.project}}],picks:['Project','delete']});await first.run();
 assert.ok(first.calls.some(row=>row[0]==='workbench.action.closeFolder'));assert.ok(!first.calls.some(row=>row[0]==='delete'||row[0]==='confirm'));
 const second=await harness(f,{state:first.state});await second.settle();
 assert.equal(second.state.get('editorlm.projectManagement'),undefined);assert.ok(second.calls.some(row=>row[0]==='confirm'));assert.equal(second.calls.find(row=>row[0]==='vscode.openFolder')[1].fsPath,f.project);
 const stale=new Map([['editorlm.projectManagement',{name:'Project',action:'delete',locale:'en',createdAt:Date.now()-180000}]]);
 const expired=await harness(f,{state:stale,confirm:'Delete permanently'});await expired.settle();assert.ok(!expired.calls.some(row=>row[0]==='delete'||row[0]==='confirm'));
 }finally{await f.remove();}
});
test('retired deployment adapter cannot reintroduce a Documents workspace',()=>{
 assert.throws(()=>require('../infrastructure/azure/cloud-project-folders.cjs').prepare('/unused'),/retired/);
});

test('native title-bar visibility and locale contexts update without creating a panel or status button',async()=>{
 const f=await fixture();try{
 const h=await harness(f);assert.equal(h.status.visible,undefined);
 assert.ok(h.calls.some(row=>row[0]==='setContext'&&row[1]==='editorlm.cloudProjectFolders'&&row[2]===true));
 h.changeLocale('he');assert.ok(h.calls.some(row=>row[0]==='setContext'&&row[1]==='editorlm.interfaceLocale'&&row[2]==='he'));
 }finally{await f.remove();}
});

test('New Project is available in an empty library and hands a new folder to existing setup',async()=>{
 const f=await fixture();try{
 await fs.rm(f.project,{recursive:true});
 const h=await harness(f,{picks:['create'],name:'פרויקט חדש'});await h.run();
 assert.equal(h.errors.length,0);
 const target=path.join(f.documents,'פרויקט חדש');assert.deepEqual(await fs.readdir(target),[]);
 assert.deepEqual(h.calls.find(row=>row[0]==='editorlm.openProjectFolder'),['editorlm.openProjectFolder',target]);
 assert.ok(!h.calls.some(row=>row[0]==='vscode.openFolder'||row[0]==='workbench.action.closeFolder'));
 assert.deepEqual(await fs.readdir(f.documents),['פרויקט חדש']);
 assert.equal(await h.inputOptions.validateInput('Available'),undefined);
 assert.match(await h.inputOptions.validateInput('פרויקט חדש'),/already exists/);
 assert.match(await h.inputOptions.validateInput('../escape'),/folder name/);
 }finally{await f.remove();}
});
test('setup selects through the existing Explorer tree without opening before the setup handoff',async()=>{
 const f=await fixture();try{
  const h=await harness(f);
  const chosen=h.command('editorlm.selectProjectFolder');
  await h.settle();
  assert.ok(h.calls.some(row=>row[0]==='editorlm.projects.focus'));
  assert.match(h.view.message,/Double-click/);
  await h.command('editorlm.project.open','Project');
  assert.equal(await chosen,f.project);
  assert.equal(h.view.message,undefined);
  assert.ok(!h.calls.some(row=>row[0]==='vscode.openFolder'||row[0]==='editorlm.openProjectFolder'));
 }finally{await f.remove();}
});
test('setup creates in an empty Explorer library and returns to the waiting setup exactly once',async()=>{
 const f=await fixture();try{
  await fs.rm(f.project,{recursive:true});
  const h=await harness(f,{name:'New'});
  const chosen=h.command('editorlm.selectProjectFolder');
  await h.settle();
  await h.command('editorlm.project.create');
  assert.equal(await chosen,path.join(f.documents,'New'));
  assert.deepEqual(await fs.readdir(path.join(f.documents,'New')),[]);
  assert.ok(!h.calls.some(row=>row[0]==='vscode.openFolder'||row[0]==='editorlm.openProjectFolder'));
 }finally{await f.remove();}
});
test('closing, replacing or disposing the Explorer selection cancels the waiting setup',async()=>{
 const f=await fixture();try{
  const h=await harness(f);
  const first=h.command('editorlm.selectProjectFolder');await h.settle();
  const second=h.command('editorlm.selectProjectFolder');
  assert.equal(await first,undefined);await h.settle();
  await h.command('editorlm.project.hide');assert.equal(await second,undefined);
  const third=h.command('editorlm.selectProjectFolder');await h.settle();
  h.tree().dispose();assert.equal(await third,undefined);
  assert.ok(!h.calls.some(row=>row[0]==='vscode.openFolder'));
 }finally{await f.remove();}
});
test('unavailable project selection retains the picker for retry and cannot bypass folder protection',async()=>{
 const f=await fixture();try{
  const h=await harness(f);
  const chosen=h.command('editorlm.selectProjectFolder');await h.settle();
  await h.command('editorlm.project.open','../escape');
  assert.equal(h.errors.length,1);assert.match(h.view.message,/Double-click/);
  await h.command('editorlm.project.open','Project');assert.equal(await chosen,f.project);
  assert.ok(!h.calls.some(row=>row[0]==='vscode.openFolder'));
 }finally{await f.remove();}
});
test('cancelled, invalid and colliding new-project names never reuse or modify existing folders',async()=>{
 const f=await fixture();try{
 await fs.mkdir(path.join(f.documents,'Empty'));
 for(const name of [undefined,'../escape','.hidden','','Project','Empty']){
  const h=await harness(f,{picks:['create'],name});await h.run();
  assert.ok(!h.calls.some(row=>row[0]==='editorlm.openProjectFolder'));
  assert.equal(h.errors.length,name===undefined?0:1);
 }
 assert.deepEqual((await fs.readdir(f.documents)).sort(),['Empty','Project']);
 assert.equal(await fs.readFile(path.join(f.project,'keep.txt'),'utf8'),'user content');
 }finally{await f.remove();}
});
test('a supplied new-project path uses the same validated folder-opening handoff without another picker',async()=>{
 const f=await fixture();try{
 const source=await fs.readFile('out/src/extension.js','utf8');
 const start=source.indexOf('async function openEditorLmProjectFolder('),end=source.indexOf('async function discoverSourceInventory(',start);
 assert.ok(start>=0&&end>start);const calls=[];
 const open=vm.runInNewContext('('+source.slice(start,end).trim()+')',{
  process:{platform:'linux',env:{}},path,__dirname:path.join(f.root,'extension','out','src'),
  node_os_1:{homedir:()=>f.home},interfaceLocale_js_1:{getInterfaceLocale:()=> 'en'},
  setupFolder_js_1:{...setup,cloudDocumentsRoot:()=>f.documents},usageConsent_js_1:{editorLmApplicationDataRoot:()=>path.join(f.root,'app-data')},
  editorLmProfile_js_1:require('../out/src/core/editorLmProfile.js'),
  vscode:{Uri:{file:fsPath=>({scheme:'file',fsPath})},window:{showOpenDialog:()=>assert.fail('Must not show a second picker')},commands:{executeCommand:async(...args)=>calls.push(args)}}
 });
 assert.equal(await open(async target=>{calls.push(['setup',target]);},f.project),true);
 assert.equal(calls[0][0],'setup');assert.equal(calls[0][1],f.project);assert.equal(calls[1][0],'vscode.openFolder');assert.equal(calls[1][1].fsPath,f.project);
 await assert.rejects(open(async()=>assert.fail('Invalid folder must not enter setup'),f.documents),/protected/);
 assert.equal(calls.length,2);
 }finally{await f.remove();}
});

test('cloud setup uses Explorer selection, retains beforeOpen and leaves cancellation untouched',async()=>{
 const f=await fixture();try{
  const source=await fs.readFile('out/src/extension.js','utf8');
  const start=source.indexOf('async function openEditorLmProjectFolder('),end=source.indexOf('async function discoverSourceInventory(',start);
  const calls=[];let selected=f.project;
  const open=vm.runInNewContext('('+source.slice(start,end).trim()+')',{
   process:{platform:'linux',env:{}},path,__dirname:path.join(f.root,'extension','out','src'),
   node_os_1:{homedir:()=>f.home},interfaceLocale_js_1:{getInterfaceLocale:()=> 'en'},
   setupFolder_js_1:{...setup,cloudDocumentsRoot:()=>f.documents},usageConsent_js_1:{editorLmApplicationDataRoot:()=>path.join(f.root,'app-data')},
   editorLmProfile_js_1:require('../out/src/core/editorLmProfile.js'),
   vscode:{Uri:{file:fsPath=>({scheme:'file',fsPath})},window:{showOpenDialog:()=>assert.fail('Cloud selection must use Explorer')},
    commands:{executeCommand:async(...args)=>{calls.push(args);if(args[0]==='editorlm.selectProjectFolder')return selected;}}}
  });
  assert.equal(await open(async target=>calls.push(['setup',target])),true);
  assert.deepEqual(calls.map(row=>row[0]),['editorlm.selectProjectFolder','setup','vscode.openFolder']);
  assert.equal(calls[1][1],f.project);
  calls.length=0;selected=undefined;
  assert.equal(await open(async()=>assert.fail('Cancelled selection must not enter setup')),false);
  assert.deepEqual(calls.map(row=>row[0]),['editorlm.selectProjectFolder']);
  calls.length=0;selected=f.documents;
  await assert.rejects(open(async()=>assert.fail('Documents must not enter setup')),/protected/);
  assert.deepEqual(calls.map(row=>row[0]),['editorlm.selectProjectFolder']);
 }finally{await f.remove();}
});

test('project management uses a native flat folder tree with selection, double-click opening and context actions',async()=>{
 const f=await fixture();try{
  const h=await harness(f);await h.run();
  assert.ok(h.calls.some(row=>row[0]==='editorlm.projects.focus'));
  assert.ok(!h.calls.some(row=>row[0]==='pick'));
  assert.deepEqual(await h.tree().getChildren(),['Project']);
  assert.deepEqual(Array.from(await h.tree().getChildren('Project')),[]);
  const item=h.tree().getTreeItem('Project');assert.equal(item.iconPath.id,'folder');assert.equal(item.contextValue,'editorlmProject');
  await h.command('editorlm.project.activate','Project');assert.ok(!h.calls.some(row=>row[0]==='vscode.openFolder'));
  await h.command('editorlm.project.activate','Project');assert.equal(h.calls.filter(row=>row[0]==='vscode.openFolder').length,1);
  h.view.selection=['Project'];await h.command('editorlm.project.open');assert.equal(h.calls.filter(row=>row[0]==='vscode.openFolder').length,2);
  h.changeLocale('he');assert.equal(h.view.title,'פרויקטים');
  const pkg=JSON.parse(await fs.readFile('package.json','utf8'));
  assert.ok(pkg.contributes.menus['view/item/context'].some(row=>row.command==='editorlm.project.renameHe'));
  assert.ok(pkg.contributes.menus['view/item/context'].some(row=>row.command==='editorlm.project.createHe'));
  assert.equal(h.view.message,undefined);
  assert.ok(pkg.contributes.keybindings.some(row=>row.key==='f2'&&row.when.includes('editorlm.projects')));
 }finally{await f.remove();}
});

test('each cloud project entry reveals Projects once and respects hiding until the next entry',async()=>{
 const f=await fixture();try{
  const next=path.join(f.documents,'Second');await fs.mkdir(next);
  for(const project of [f.project,next,f.project]){
   const h=await harness(f,{roots:[{uri:{scheme:'file',fsPath:project}}]});await h.settle();
   assert.equal(h.stopped,false);
   assert.equal(h.calls.filter(row=>row[0]==='editorlm.projects.focus').length,1);
   const focus=h.calls.findIndex(row=>row[0]==='editorlm.projects.focus');
   assert.ok(h.calls.slice(0,focus).some(row=>row[0]==='setContext'&&row[1]==='editorlm.projectListVisible'&&row[2]===true));
   await h.command('editorlm.project.hide');
   await h.command('editorlm.project.refresh');h.changeLocale('he');await h.settle();
   assert.equal(h.calls.filter(row=>row[0]==='editorlm.projects.focus').length,1);
   assert.equal(h.calls.filter(row=>row[0]==='setContext'&&row[1]==='editorlm.projectListVisible').at(-1)[2],false);
   await h.command('editorlm.manageProjectFolders');
   assert.equal(h.calls.filter(row=>row[0]==='editorlm.projects.focus').length,2);
  }
 }finally{await f.remove();}
});

test('startup does not reveal Projects for desktop, no-folder or invalid cloud workspaces',async()=>{
 const f=await fixture();try{
  for(const options of [{cloud:false,roots:[{uri:{scheme:'file',fsPath:f.project}}]},
   {},{roots:[{uri:{scheme:'file',fsPath:f.documents}}]}]){
   const h=await harness(f,options);await h.settle();
   assert.ok(!h.calls.some(row=>row[0]==='editorlm.projects.focus'));
  }
 }finally{await f.remove();}
});

test('renaming the open project reports an error without closing it or starting a handoff',async()=>{
 const f=await fixture();try{
  const other=path.join(f.documents,'Other');await fs.mkdir(other);
  const h=await harness(f,{roots:[{uri:{scheme:'file',fsPath:f.project}}],name:'Renamed'});
  await h.settle();
  for(const locale of ['en','he']){
   h.changeLocale(locale);
   await h.command(locale==='he'?'editorlm.project.renameHe':'editorlm.project.rename','Project');
   assert.match(h.errors.at(-1),locale==='he'?/לא ניתן לשנות את שם הפרויקט הפתוח/:/Cannot rename the open project/);
   assert.equal(h.inputOptions,undefined);
   assert.equal(h.state.get('editorlm.projectManagement'),undefined);
   assert.ok(!h.calls.some(row=>['workbench.action.closeFolder','vscode.openFolder','rename'].includes(row[0])));
   assert.equal(await fs.readFile(path.join(f.project,'keep.txt'),'utf8'),'user content');
  }
  await h.command('editorlm.project.rename','Other');
  assert.equal(h.calls.find(row=>row[0]==='rename')[1],other);
  assert.equal(h.errors.length,2);
 }finally{await f.remove();}
});

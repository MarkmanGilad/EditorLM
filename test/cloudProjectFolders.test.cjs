'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),vm=require('node:vm');
const helper=require('../infrastructure/azure/cloud-project-folders.cjs');
const digest=value=>crypto.createHash('sha256').update(value).digest('hex');
function beforeCommand(){
 const source=fs.readFileSync('out/src/extension.js','utf8');
 assert.equal(source.split(helper.snippets.prefix).length,2);
 return source.replace(helper.snippets.prefix,'');
}
function beforeMetadata(){
 const value=JSON.parse(fs.readFileSync('package.json'));
 value.contributes.commands=value.contributes.commands.filter(item=>item.command!=='editorlm.manageProjectFolders');
 for(const name of ['commandPalette','explorer/title','view/title'])if(value.contributes.menus[name])value.contributes.menus[name]=value.contributes.menus[name].filter(item=>item.command!=='editorlm.manageProjectFolders');
 return value;
}
function fixture(){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'editorlm-cloud-folders-'));
 const js=helper.relative+'/out/src/extension.js',pkg=helper.relative+'/package.json';
 fs.mkdirSync(path.dirname(path.join(root,js)),{recursive:true});
 const guard=path.join(root,helper.relative,'out/src/project');fs.mkdirSync(guard);
 fs.writeFileSync(path.join(guard,'setupFolder.js'),fs.readFileSync('out/src/project/setupFolder.js'));
 fs.writeFileSync(path.join(root,js),beforeCommand());fs.writeFileSync(path.join(root,pkg),JSON.stringify(beforeMetadata()));
 fs.writeFileSync(path.join(root,'unrelated-auth-fixture'),'synthetic private preference');
 fs.writeFileSync(path.join(root,'asset-manifest.json'),JSON.stringify([js,pkg].map(name=>{
  const bytes=fs.readFileSync(path.join(root,name));return {path:name,sha256:digest(bytes),bytes:bytes.length};
 })));
 return {root,js:()=>fs.readFileSync(path.join(root,js)),pkg:()=>fs.readFileSync(path.join(root,pkg)),manifest:()=>fs.readFileSync(path.join(root,'asset-manifest.json')),
  remove:()=>fs.rmSync(root,{recursive:true,force:true})};
}
test('cloud command deployment preserves other metadata/assets, updates provenance and is idempotent',()=>{
 const f=fixture(),oldJs=f.js(),pkg=JSON.parse(f.pkg()),unrelated=fs.readFileSync(path.join(f.root,'unrelated-auth-fixture'));
 try{
  assert.equal(helper.prepare(f.root).changed,true);
  assert.equal(helper.strip(f.js().toString()),oldJs.toString());
  assert.equal(f.js().toString().split(helper.snippets.prefix).length,2, 'The whole early management guard must actually be installed');
  const next=JSON.parse(f.pkg());
  assert.equal(next.contributes.menus['view/title'].filter(row=>row.command==='editorlm.manageProjectFolders').length,1);
  assert.ok(!next.contributes.menus['explorer/title']?.some(row=>row.command==='editorlm.manageProjectFolders'));
  assert.deepEqual(next.contributes.commands.filter(item=>item.command!=='editorlm.manageProjectFolders'),pkg.contributes.commands);
  for(const key of Object.keys(pkg))if(key!=='contributes')assert.deepEqual(next[key],pkg[key]);
  for(const row of JSON.parse(f.manifest())){const bytes=fs.readFileSync(path.join(f.root,row.path));assert.equal(row.sha256,digest(bytes));assert.equal(row.bytes,bytes.length);}
  const stable=[f.js(),f.pkg(),f.manifest()];
  assert.equal(helper.prepare(f.root).changed,false);
  assert.deepEqual([f.js(),f.pkg(),f.manifest()],stable);
  assert.deepEqual(fs.readFileSync(path.join(f.root,'unrelated-auth-fixture')),unrelated);
 }finally{f.remove();}
});
test('unknown command shape and manifest mismatch refuse before any mutation',()=>{
 assert.throws(()=>helper.patch('unrecognized code'),/Unknown cloud extension shape/);
 const f=fixture();
 try{
  fs.writeFileSync(path.join(f.root,helper.relative,'package.json'),'{}');
  const before=[f.js(),f.pkg(),f.manifest()];assert.throws(()=>helper.prepare(f.root),/manifest mismatch/);
  assert.deepEqual([f.js(),f.pkg(),f.manifest()],before);
 }finally{f.remove();}
});
test('a failed manifest commit rolls back both changed editor assets',t=>{
 const f=fixture(),before=[f.js(),f.pkg(),f.manifest()],rename=fs.renameSync;
 try{
  let injected=false;
  t.mock.method(fs,'renameSync',(from,to)=>{if(!injected&&to===path.join(f.root,'asset-manifest.json')){injected=true;throw Error('synthetic interrupted commit');}return rename(from,to);});
  assert.throws(()=>helper.prepare(f.root),/interrupted commit/);
  assert.deepEqual([f.js(),f.pkg(),f.manifest()],before);
 }finally{t.mock.restoreAll();f.remove();}
});
test('fresh compiled native command metadata needs no patch and incompatible replacement is rejected',()=>{
 const source=fs.readFileSync('out/src/extension.js','utf8');assert.equal(helper.patch(source),source);
 const metadata=helper.metadata(beforeMetadata());assert.deepEqual(helper.metadata(metadata),metadata);
 metadata.contributes.commands.find(item=>item.command==='editorlm.manageProjectFolders').title='Unrelated replacement';
 assert.throws(()=>helper.metadata(metadata),/Unknown project management metadata/);
});
test('the real native handler opens only the validated Documents folder with the existing profile',async()=>{
 let callback,allowed=true,cloud=true;
 const calls=[],messages=[];
 const context={process:{platform:'linux'},node_os_1:{homedir:()=>'/srv/editorlm/user'},
  setupFolder_js_1:{cloudDocumentsRoot:(platform,browser,home)=>{assert.equal(platform,'linux');assert.equal(browser,true);assert.equal(home,'/srv/editorlm/user');return cloud?'/srv/editorlm/user/Documents':undefined;},
   prepareSetupFolder:async(...args)=>{assert.deepEqual(Array.from(args).map(v=>Array.isArray(v)?Array.from(v):v),['/srv/editorlm/user/Documents',[],'/srv/editorlm/user',true,'/srv/editorlm/user/Documents']);if(!allowed)throw Error('project_folder_protected');return args[0];}},
  editorLmProfile_js_1:require('../out/src/core/editorLmProfile.js'),
  interfaceLocale_js_1:{getInterfaceLocale:()=> 'he'},capabilityMessages_js_1:{capabilityMessage:error=>error.message},
  vscode:{env:{uiKind:1},UIKind:{Web:2},Uri:{file:fsPath=>({scheme:'file',fsPath})},
   commands:{registerCommand:(id,handler)=>{assert.equal(id,'editorlm.manageProjectFolders');callback=handler;},executeCommand:async(...args)=>calls.push(args)},
   window:{showErrorMessage:message=>messages.push(message)}}};
 vm.runInNewContext(helper.snippets.command,context);
 await callback();
 assert.deepEqual(calls,[['vscode.openFolder',{scheme:'file',fsPath:'/srv/editorlm/user/Documents'},{forceReuseWindow:true}]]);
 allowed=false;await callback();assert.equal(calls.length,1);assert.deepEqual(messages,['project_folder_protected']);
 cloud=false;await callback();assert.equal(calls.length,1);
});


test('early Documents activation keeps Explorer visible and never reaches account, agent or setup startup',async()=>{
 let root='/srv/editorlm/user/Documents',next=0;const calls=[],registered=[];
 const context={process:{platform:'linux'},node_os_1:{homedir:()=>'/srv/editorlm/user'},context:{subscriptions:[]},
  setupFolder_js_1:{cloudDocumentsRoot:()=>'/srv/editorlm/user/Documents'},getWorkspaceRoot:()=>root?{fsPath:root}:undefined,
  vscode:{commands:{executeCommand:async(...args)=>calls.push(args),registerCommand:(name,run)=>{registered.push(name);return {dispose(){}};}}},runOtherStartup:()=>{next++;}};
 const run=()=>vm.runInNewContext('(function(){'+helper.snippets.prefix+';runOtherStartup();})()',context);
 run();assert.deepEqual(calls.map(row=>row[0]),['setContext','workbench.view.explorer']);assert.equal(next,0);
 assert.deepEqual(registered,['editorlm.manageProjectFolders']);
 root='/srv/editorlm/user/Documents/example';run();assert.equal(next,1);
 root=undefined;run();assert.equal(next,2);
});

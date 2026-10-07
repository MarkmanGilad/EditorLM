// Cloud-only native Explorer access; exact verified command blocks, no user file operations.
'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),cp=require('node:child_process');
const snippets={
  "prefix": "const managementDocuments = (0, setupFolder_js_1.cloudDocumentsRoot)(process.platform, true, (0, node_os_1.homedir)());\n    void vscode.commands.executeCommand(\"setContext\", \"editorlm.cloudProjectFolders\", Boolean(managementDocuments));\n    context.subscriptions.push(vscode.commands.registerCommand(\"editorlm.manageProjectFolders\", async () => {\n        const documents = (0, setupFolder_js_1.cloudDocumentsRoot)(process.platform, true, (0, node_os_1.homedir)());\n        if (!documents)\n            return;\n        try {\n            // Open the native Explorer at its parent folder; do not initialize a\n            // project, alter account/agent settings, or rename/delete anything.\n            const root = await (0, setupFolder_js_1.prepareSetupFolder)(documents, [], (0, node_os_1.homedir)(), true, documents);\n            const request = (0, editorLmProfile_js_1.getEditorLmOpenFolderCommand)(vscode.Uri.file(root), true);\n            await vscode.commands.executeCommand(request.command, request.folder, request.options);\n        }\n        catch (error) {\n            void vscode.window.showErrorMessage((0, capabilityMessages_js_1.capabilityMessage)(error, (0, interfaceLocale_js_1.getInterfaceLocale)()));\n        }\n    }));\n    if (managementDocuments && getWorkspaceRoot()?.fsPath === managementDocuments) {\n        // Documents is the project-management directory, not a project to initialize.\n        // Keep all account, agent-registration and processing startup outside it.\n        void vscode.commands.executeCommand(\"workbench.view.explorer\");\n        return;\n    }\n",
  "command": "vscode.commands.registerCommand(\"editorlm.manageProjectFolders\", async () => {\n        const documents = (0, setupFolder_js_1.cloudDocumentsRoot)(process.platform, true, (0, node_os_1.homedir)());\n        if (!documents)\n            return;\n        try {\n            // Open the native Explorer at its parent folder; do not initialize a\n            // project, alter account/agent settings, or rename/delete anything.\n            const root = await (0, setupFolder_js_1.prepareSetupFolder)(documents, [], (0, node_os_1.homedir)(), true, documents);\n            const request = (0, editorLmProfile_js_1.getEditorLmOpenFolderCommand)(vscode.Uri.file(root), true);\n            await vscode.commands.executeCommand(request.command, request.folder, request.options);\n        }\n        catch (error) {\n            void vscode.window.showErrorMessage((0, capabilityMessages_js_1.capabilityMessage)(error, (0, interfaceLocale_js_1.getInterfaceLocale)()));\n        }\n    })"
};
const id='editorlm.manageProjectFolders',version='2.6.48';
const relative='extensions/editorlm.editorlm-'+version;
const activationAnchor="(0, codexQueuePatchIntegration_js_1.registerCodexQueuePatch)(context);";
const marker=/\/\*EDITORLM-PROJECT-FOLDERS-(CONTEXT|COMMAND|STARTUP|ACTIVATION)\*\/[\s\S]*?\/\*EDITORLM-PROJECT-FOLDERS-END\*\//g;
const sha=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
function strip(text){return text.replace(marker,'');}
function patch(text){
 const original=strip(text);
 if(original.includes('"'+id+'"')){
  if(original.split(snippets.prefix).length!==2)throw Error('Unknown existing project management activation; no files changed');
  return text;
 }
 if(original.split(activationAnchor).length!==2)throw Error('Unknown cloud extension shape; no files changed');
 for(const binding of ['const setupFolder_js_1 = require(', 'const node_os_1 = require(', 'const editorLmProfile_js_1 = require('])if(!original.includes(binding))throw Error('Unknown cloud command dependencies; no files changed');
 return original.replace(activationAnchor,'/*EDITORLM-PROJECT-FOLDERS-ACTIVATION*/'+snippets.prefix+'/*EDITORLM-PROJECT-FOLDERS-END*/'+activationAnchor);
}
function canonical(value){return JSON.stringify(value,Object.keys(value).sort());}
function metadata(value){
 const result=JSON.parse(JSON.stringify(value));
 if(result.publisher!=='editorlm'||result.name!=='editorlm'||result.version!==version||!Array.isArray(result.contributes?.commands))throw Error('Unknown EditorLM extension identity; no files changed');
 const row={command:id,title:'EditorLM: Manage Project Folders',icon:'$(folder-opened)',enablement:'editorlm.cloudProjectFolders'};
 function add(rows,entry){
  if(!Array.isArray(rows))throw Error('Unknown command menu; no files changed');
  const found=rows.filter(item=>item.command===id);
  if(found.length>1||found.length===1&&canonical(found[0])!==canonical(entry))throw Error('Unknown project management metadata; no files changed');
  if(!found.length)rows.push(entry);
 }
 add(result.contributes.commands,row);
 const menus=result.contributes.menus??={};
 add(menus.commandPalette??=[],{command:id,when:'editorlm.cloudProjectFolders'});
 const prior=menus['explorer/title'];
 if(prior){
  const found=prior.filter(item=>item.command===id);
  if(found.some(item=>canonical(item)!==canonical({command:id,when:'editorlm.cloudProjectFolders',group:'navigation@6'})))throw Error('Unknown prior project toolbar metadata; no files changed');
  menus['explorer/title']=prior.filter(item=>item.command!==id);
  if(!menus['explorer/title'].length)delete menus['explorer/title'];
 }
 add(menus['view/title']??=[],{command:id,when:'view == workbench.explorer.fileView && editorlm.cloudProjectFolders',group:'navigation@6'});
 return result;
}
function atomic(file,bytes,mode=0o644){
 const previous=fs.statSync(file),temporary=file+'.editorlm-project-folders-'+crypto.randomUUID();
 try{
  const fd=fs.openSync(temporary,'wx',mode);
  try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  fs.chmodSync(temporary,mode);
  if(process.platform!=='win32')fs.chownSync(temporary,previous.uid,previous.gid);
  fs.renameSync(temporary,file);
 }finally{fs.rmSync(temporary,{force:true});}
}
function prepare(root){
 root=fs.realpathSync(root);
 const jsName=relative+'/out/src/extension.js',packageName=relative+'/package.json',manifestFile=path.join(root,'asset-manifest.json');
 const originalManifest=fs.readFileSync(manifestFile),manifest=JSON.parse(originalManifest);
 const before=new Map(),writes=[];
 for(const name of [jsName,packageName]){
  const file=path.join(root,name);
  if(fs.lstatSync(file).isSymbolicLink()||!fs.realpathSync(file).startsWith(root+path.sep))throw Error('Linked cloud asset refused; no files changed');
  const bytes=fs.readFileSync(file),matches=manifest.filter(item=>item.path===name);
  if(matches.length!==1||matches[0].sha256!==sha(bytes)||matches[0].bytes!==bytes.length)throw Error('Cloud asset manifest mismatch; no files changed');
  before.set(file,bytes);
 }
 const jsFile=path.join(root,jsName),packageFile=path.join(root,packageName);
 const nextJs=Buffer.from(patch(before.get(jsFile).toString('utf8'))),priorPackage=JSON.parse(before.get(packageFile)),nextPackage=metadata(priorPackage);
 const nextPackageBytes=JSON.stringify(nextPackage)===JSON.stringify(priorPackage)
  ?before.get(packageFile):Buffer.from(JSON.stringify(nextPackage,null,2)+'\n');
 const validation=fs.readFileSync(path.join(root,relative,'out/src/project/setupFolder.js'),'utf8');
 if(!validation.includes('allowedRoot')||!validation.includes('isSymbolicLink'))throw Error('Missing existing cloud folder guards; no files changed');
 const syntax=cp.spawnSync(process.execPath,['--check','--input-type=commonjs'],{input:nextJs,encoding:'utf8'});
 if(syntax.status!==0)throw Error('Cloud command syntax invalid; no files changed');
 for(const [name,file,bytes] of [[jsName,jsFile,nextJs],[packageName,packageFile,nextPackageBytes]]){
  if(!before.get(file).equals(bytes))writes.push([file,bytes]);
  const entry=manifest.find(item=>item.path===name);entry.sha256=sha(bytes);entry.bytes=bytes.length;
 }
 if(!writes.length)return {changed:false,command:id,version};
 before.set(manifestFile,originalManifest);
 writes.push([manifestFile,Buffer.from(JSON.stringify(manifest))]);
 const written=[];
 try{for(const [file,bytes] of writes){atomic(file,bytes);written.push(file);}}
 catch(error){for(const file of written.reverse())atomic(file,before.get(file));throw error;}
 return {changed:true,command:id,version,sha256:sha(nextJs)};
}
module.exports={patch,strip,metadata,prepare,snippets,relative};
if(require.main===module)console.log(JSON.stringify(prepare(process.argv[2])));

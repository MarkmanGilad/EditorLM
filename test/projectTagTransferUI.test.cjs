"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const vm = require("node:vm");
const {createRequire} = require("node:module");
const {test} = require("node:test");
const {initializeTestProject} = require("../out/test/projectFixture.js");
const {saveExample} = require("../out/test/taggingFixture.js");
const {readTags,tagDatabase} = require("../out/src/tagging/store.js");
const {readTransferManifest,unpackProject} = require("../out/src/project/transfer/package.js");
const {ZipWriter} = require("../out/src/project/transfer/zip.js");

async function setup(t) {
  const temp = await fs.realpath(os.tmpdir());
  assert.doesNotMatch(temp,/dropbox/i);
  const root = await fs.mkdtemp(path.join(temp,"elm-backup-ui-"));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const project = path.join(root,"תיקיית עבודה");
  await fs.mkdir(project);
  await initializeTestProject(project);
  await fs.writeFile(path.join(project,"work/draft.md"),"תמיכה, הוראה ומחקר.");
  const saved = await saveExample(project,"work/draft.md","תמיכה");
  return {root,project,saved,destination:path.join(root,"private.zip"),storage:path.join(root,"storage")};
}

async function controller(t,f,{cloud=false}={}) {
  const file = path.resolve("out/src/ui/cloudProjectTransfer.js"), local = createRequire(file);
  const commands = new Map(), contexts = new Map(), errors=[], messages=[], dialogs=[], opened=[], remote=[];
  const uri = fsPath=>({fsPath,scheme:"file"});
  const state = {locale:"en",consent:true,user:"same-owner",file:f.destination,approve:false,credentials:0,broadcasts:[]};
  const workspace = {isTrusted:true,workspaceFolders:[{uri:uri(f.project)}]};
  const subscriptions = [];
  const api = {
    workspace,Uri:{file:uri},ProgressLocation:{Notification:1},
    EventEmitter:class {dispose(){}},
    commands:{
      async executeCommand(action,...args){
        if(action==="setContext") contexts.set(args[0],args[1]);
        else if(action==="vscode.openFolder") opened.push(args[0].fsPath);
        else throw Error("Unexpected command");
      },
      registerCommand(id,fn){commands.set(id,fn);return {dispose(){}};}
    },
    window:{
      async showSaveDialog(options){dialogs.push(options);state.pick?.();return state.file ? uri(state.file) : undefined;},
      async showOpenDialog(options){return [uri(options.canSelectFolders?f.parent:f.destination)];},
      async showQuickPick(items,options){
        dialogs.push({options,labels:items.map(x=>x.label)});
        return state.approve?items.at(-1):items[0];
      },
      async showInputBox(options){return options.title==="Recipient"?"recipient@example.invalid":"";},
      async showWarningMessage(message,options){messages.push({message,options}); return undefined;},
      async showInformationMessage(message){messages.push({message});},
      async showErrorMessage(error){errors.push(error);},
      async withProgress(options,fn){return fn({report(){state.progress?.();}},{get isCancellationRequested(){return !!state.cancel;}});}
    },
  };
  const env = cloud ? {} : {EDITORLM_DESKTOP_SESSION_FILE:"/synthetic/session-10.json"};
  const exports = {};
  vm.runInNewContext(await fs.readFile(file,"utf8"),{
    exports,process:{env,platform:cloud?"linux":"win32"},setInterval:()=>1,setTimeout:()=>({unref(){}}),clearInterval(){},
    require:id=>{
      if(id==="vscode") return api;
      if(id==="../project/setupFolder.js") return {...local(id),cloudDocumentsRoot:()=>f.root};
      if(id==="../core/usageConsent.js") return {hasUsageConsent:async()=>state.consent};
      if(id==="../gateway/desktopSession.js") return {desktopSession:async action=>{
        assert.equal(action,"session");state.credentials++;return state.user?{userId:state.user}:undefined;
      }};
      if(id==="./interfaceLocale.js") return {getInterfaceLocale:()=>state.locale};
      return local(id);
    }
  });
  const account = {getActiveAccessToken:()=>{remote.push("access");throw Error("Unexpected account request");},
    getSignedInEmail:async()=>{remote.push("email");return "test@example.invalid";}};
  const client = {inbox:async()=>{remote.push("inbox");return [];},
    limits:async()=>{remote.push("limits");return {expiryDays:7,maxBytes:2**30};},
    create:async()=>{remote.push("create");throw Error("Unexpected send");}};
  const transfer = exports.registerCloudProjectTransfer({subscriptions,globalStorageUri:uri(f.storage)},account,
    {client,home:f.root,editorlmVersion:"test",scratchRoot:path.join(f.root,"scratch")});
  t.after(()=>transfer.dispose());
  return {errors,messages,dialogs,state,contexts,workspace,remote,opened,transfer,
    run:(method,arg)=>commands.get("editorlm.project."+method)(arg)};
}

test("desktop project backup is local, localized at invocation and limited to one trusted open project",async t=>{
  const f = await setup(t), ui = await controller(t,f);
  ui.state.locale = "he";
  await ui.run("exportHe");
  assert.deepEqual(ui.errors,[]);
  assert.equal(ui.contexts.get("editorlm.projectTransfer"),false);
  assert.equal(ui.contexts.get("editorlm.desktopProjectExport"),true);
  assert.match(ui.dialogs[0].title,/גיבוי פרטי/);
  assert.equal(ui.dialogs[0].defaultUri.fsPath,path.join(f.root,"תיקיית עבודה.editorlm-project.zip"));
  assert.match(ui.messages.at(-1).message,/גיבוי מקומי מאומת/);
  assert.equal((await readTransferManifest(f.destination)).projectName,path.basename(f.project));
  const target = path.join(f.root,"restored");
  await unpackProject(f.destination,target);
  assert.equal(readTags(target).passages.get(f.saved.id).note.text,"הערה פנימית");
  await ui.run("share",f.project);
  await ui.run("receive");
  await ui.transfer.refreshInbox();
  assert.deepEqual(ui.remote,[]);
  assert.equal(ui.dialogs.length,1);
  assert(ui.state.credentials>=2);
});

test("untrusted, ambiguous, unrecognized and switched desktop projects cannot create or overwrite a backup",async t=>{
  const f = await setup(t), ui=await controller(t,f);
  const original = ui.workspace.workspaceFolders;
  await fs.writeFile(f.destination,"previous");
  await ui.run("export","arbitrary folder");
  ui.workspace.isTrusted=false;await ui.run("export");
  ui.workspace.isTrusted=true;
  ui.workspace.workspaceFolders=[...original,...original];await ui.run("export");
  ui.workspace.workspaceFolders=[{uri:{scheme:"file",fsPath:f.root}}];await ui.run("export");
  ui.workspace.workspaceFolders=original;
  ui.state.consent=false;await ui.run("export");
  ui.state.consent=true;ui.state.user=undefined;await ui.run("export");
  assert.equal(ui.dialogs.length,0);
  ui.state.user="approved";
  ui.state.pick=()=>{ui.workspace.workspaceFolders=[];};await ui.run("export");
  ui.state.pick=undefined;ui.workspace.workspaceFolders=original;
  ui.state.progress=()=>{ui.state.user="new-owner";};await ui.run("export");
  ui.state.progress=undefined;ui.state.file=path.join(f.project,"work/bad.zip");await ui.run("export");
  await assert.rejects(fs.stat(ui.state.file),{code:"ENOENT"});
  ui.state.file=f.destination;ui.state.cancel=true;await ui.run("export");
  assert.equal(await fs.readFile(f.destination,"utf8"),"previous");
  assert.equal(ui.errors.length,9);
  assert.deepEqual(ui.messages,[]);
  assert.deepEqual(ui.remote,[]);
});

test("an isolated desktop import failure defaults to cancel and reports the verified recovery directory on explicit import",async t=>{
  const f = await setup(t), ui=await controller(t,f);
  f.parent=path.join(f.root,"destination");await fs.mkdir(f.parent);
  const bytes=Buffer.from("private recovery bytes");
  await fs.writeFile(path.join(f.project,tagDatabase),bytes);
  const zip=await ZipWriter.create(f.destination);
  for(const relative of await fs.readdir(f.project,{recursive:true})){
    const file=path.join(f.project,relative), stat=await fs.stat(file);
    if(stat.isFile()) await zip.addFile("Review/"+relative.split(path.sep).join("/"),file,stat.size,stat.mtime);
  }
  await zip.finish();
  ui.state.locale="he";
  await ui.run("import");
  assert.deepEqual(Array.from(ui.dialogs.at(-1).labels),["ביטול","ייבוא ללא תיוגים"]);
  assert.deepEqual(await fs.readdir(f.parent),[]);
  assert.deepEqual(ui.opened,[]);
  assert.deepEqual(ui.errors,[]);
  ui.state.approve=true;
  await ui.run("importHe");
  assert.deepEqual(ui.errors,[]);
  assert.deepEqual(ui.opened,[path.join(f.parent,"Review")]);
  const recovery=path.join(f.storage,"tag-recovery");
  const [leaf]=await fs.readdir(recovery), folder=path.join(recovery,leaf);
  assert(ui.messages.at(-1).message.includes(folder));
  assert.deepEqual(await fs.readFile(path.join(folder,"tagging.sqlite")),bytes);
  await assert.rejects(fs.stat(path.join(ui.opened[0],tagDatabase)),{code:"ENOENT"});
  assert.deepEqual(ui.remote,[]);
});

test("cloud sharing explains remaining source text and private notes before creating a transfer",async t=>{
  const f=await setup(t),ui=await controller(t,f,{cloud:true});
  await ui.run("share",path.basename(f.project));
  assert.deepEqual(ui.errors,[]);
  assert.deepEqual(ui.remote,["limits","email"]);
  const detail=ui.messages.at(-1).options.detail;
  assert.match(detail,/private notes/);
  assert.match(detail,/original wording/);
  assert.match(detail,/Undo history/);
  assert.match(detail,/work\//);
});

test("desktop chooses a sibling location for backup and restore, never another project's subtree",async t=>{
  const f=await setup(t),ui=await controller(t,f);
  const siblings=path.join(f.root,"siblings"), other=path.join(siblings,"other");
  await fs.mkdir(other,{recursive:true});
  await initializeTestProject(other);
  await ui.run("export");
  assert.deepEqual(ui.errors,[]);
  const subtree=path.join(other,"work","next");
  await fs.mkdir(subtree);
  ui.state.locale="he";
  ui.state.file=path.join(subtree,"wrong.zip");
  await ui.run("exportHe");
  f.parent=subtree;
  await ui.run("importHe");
  assert.equal(ui.errors.length,2);
  for(const error of ui.errors) assert.match(error,/מחוץ לכל פרויקט/);
  assert.deepEqual(await fs.readdir(subtree),[]);
  assert.deepEqual(ui.opened,[]);
  f.parent=siblings;
  await ui.run("importHe");
  assert.equal(ui.errors.length,2);
  assert.deepEqual(ui.opened,[path.join(siblings,path.basename(f.project))]);
  assert.equal(readTags(ui.opened[0]).passages.get(f.saved.id).note.text,"הערה פנימית");
  assert.deepEqual(ui.remote,[]);
});

test("desktop backup and cloud sharing refuse another project before confirming or sending",async t=>{
  const f=await setup(t), local=await controller(t,f), cloud=await controller(t,f,{cloud:true});
  const child=path.join(f.project,"work","nested");
  await fs.mkdir(child);
  await initializeTestProject(child);
  await fs.writeFile(path.join(child,"work/note.md"),"private");
  await saveExample(child,"work/note.md","private");
  await local.run("export");
  await cloud.run("share",path.basename(f.project));
  assert.match(local.errors[0],/another project's data/i);
  assert.match(cloud.errors[0],/another project's data/i);
  assert.deepEqual(cloud.messages,[]);
  assert.equal(cloud.remote.includes("create"),false);
  assert.equal(cloud.remote.includes("email"),false);
  await assert.rejects(fs.stat(f.destination),{code:"ENOENT"});
  assert.equal(readTags(child).passages.size,1);
});

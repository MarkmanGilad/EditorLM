'use strict';
// Optional companion to verify-mac-components. Run a stock editor with the
// installed base and both subsequent launches in one disposable profile.
// This does not authenticate to EditorLM or change the signed app.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const {join, dirname, basename, resolve} = require('node:path');
const {spawn, spawnSync} = require('node:child_process');
const {setTimeout: delay} = require('node:timers/promises');

// This function is written to the disposable development extension. Only the
// ordinary extension-host API can attest to the activated extension and file.
async function probe() {
  const assert = require('node:assert/strict');
  const fs = require('node:fs');
  const vscode = require('vscode');
  const {join} = require('node:path');
  const info = JSON.parse(fs.readFileSync(join(__dirname,'request.json'),'utf8'));
  const stage = name => fs.writeFileSync(join(__dirname, name), '1', {flag:'wx'});
  const ready = name => fs.existsSync(join(__dirname, name));
  const fileId = file => {
    const {dev,ino} = fs.statSync(file,{bigint:true});
    assert(ino > 0n);
    return String(dev)+'-'+String(ino);
  };
  let check;
  function step(label) {
    check = label;
    fs.writeFileSync(join(__dirname,'progress'),label);
  }
  step('folder count ' + (vscode.workspace.workspaceFolders?.length ?? 0));
  try {
    assert.equal(vscode.workspace.workspaceFolders?.length, 1);
    step('dedicated workspace path');
    assert.equal(fileId(vscode.workspace.workspaceFolders[0].uri.fsPath),fileId(info.project));
    step('loaded extension path');
    const extension = vscode.extensions.getExtension('editorlm.editorlm');
    assert.ok(extension);
    step('extension directory, version '+extension.packageJSON.version);
    assert.equal(fileId(extension.extensionPath),fileId(info.ext));
    assert.equal(extension.packageJSON.version,info.version);
    // The Office viewer is an existing dependency on both supported bases.
    // Keep the same feature settings as the installed application.
    step('Office viewer dependency');
    const viewer=vscode.extensions.getExtension('editorlm.office-open-xml-viewer');
    assert.ok(viewer);
    assert.equal(fileId(viewer.extensionPath),fileId(info.office));
    assert.equal(viewer.packageJSON.version,info.officeVersion);
    step('activation');
    await extension.activate();
    assert.equal(extension.isActive,true);
    assert.equal(viewer.isActive,true);
    if (info.readingTags) {
      step('active Word tagging interface');
      assert.equal(viewer.exports?.protocol,'editorlm-reading-tags/v1');
      assert.equal(typeof viewer.exports.connect,'function');
    }
    const commands = await vscode.commands.getCommands(true);
    assert.ok(commands.includes('editorlm.openPreviewPdfPage'));
    step('open the test document');
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(info.file));
    const editor = await vscode.window.showTextDocument(doc, {preview:false});
    const content = () => doc.getText().replace(/\r\n/g,'\n');
    if (info.initial) {
      assert.equal(content(),info.original);
      step('make an unsaved edit');
      assert.ok(await editor.edit(e=>e.insert(doc.positionAt(doc.getText().length),info.change)));
      assert.ok(doc.isDirty);
      stage('dirty');
      step('wait for the staged download');
      for(let i=0;i<600&&!ready('prepared');i++) await new Promise(r=>setTimeout(r,100));
      assert.ok(ready('prepared'));
      assert.ok(doc.isDirty);
      assert.equal(vscode.extensions.getExtension('editorlm.editorlm').packageJSON.version,info.version);
      assert.ok(await doc.save());
    }
    step('preserved document');
    assert.equal(content(),info.original+info.change);
    assert.equal(doc.isDirty,false);
    assert.ok(extension.isActive);
    if (info.pdfReader) {
      step('external PDF commands in the isolated editor');
      await verifyPdfCommands(vscode,info);
    }
    fs.writeFileSync(join(__dirname, 'result.json'),JSON.stringify({version:extension.packageJSON.version,
      active:true, viewer:viewer.packageJSON.version, exactViewer:true, readingTags:info.readingTags, exactDirectory:true, saved:true, host:vscode.version,...(info.pdfReader?{trusted:info.expectTrusted,renderedPdfCount:info.expectTrusted?2:0}:{})}),{flag:'wx'});
  } catch (e) {
    const detail = info.pdfReader && e.name==='AssertionError'
      ? ' '+String(e.message).replaceAll(info.project,'[fixture]').slice(0,240)
        +' '+String(e.stack).split('\n').find(line=>line.includes('verifyPdfCommands')) : '';
    fs.writeFileSync(join(__dirname,'failed'),check+' '+e.name+' '+String(e.code||'').slice(0,24)+detail);
    throw e;
  }
}



// Called in a disposable VS Code extension host only. Use the real packaged
// commands and a separate PDFium process instead of changing OS associations.
async function verifyPdfCommands(vscode,info) {
  const fs=require('node:fs');
  const {join,dirname,basename}=require('node:path');
  const {spawnSync}=require('node:child_process');
  const assert=require('node:assert/strict');
  const {ExternalPdfViewer}=require(join(info.ext,'out/src/integrations/externalPdf.js'));
  const {registerExternalPdfCommands}=require(join(info.ext,'out/src/ui/officeDocuments.js'));
  const stream='0 g 10 10 40 40 re f\n';
  const items=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 60 60] /Resources <<>> /Contents 4 0 R >>',
    '<< /Length '+stream.length+' >>\nstream\n'+stream+'endstream'];
  let content='%PDF-1.7\n', xref='xref\n0 5\n0000000000 65535 f \n';
  items.forEach((obj,i)=>{
    xref+=String(content.length).padStart(10,'0')+' 00000 n \n';
    content+=(i+1)+' 0 obj\n'+obj+'\nendobj\n';
  });
  content+=xref+'trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n'+content.length+'\n%%EOF\n';
  const work=join(info.project,'work','עבודה #1 %.PDF'), source=join(info.project,'sources','מקור עברי.pdf');
  for (const file of [work,source]) {
    fs.mkdirSync(dirname(file),{recursive:true});
    fs.writeFileSync(file,content,{flag:'wx'});
  }
  const python=[
    'import sys, pypdfium2 as pdfium',
    'doc=pdfium.PdfDocument(sys.argv[1])',
    'assert len(doc)==1',
    'page=doc[0]',
    'pixels=page.render(scale=2).to_pil().convert("RGB")',
    'assert pixels.size==(120,120)',
    'assert max(pixels.getpixel((60,60)))<=5 and min(pixels.getpixel((4,4)))>=250',
    'page.close();doc.close()',
    'print("rendered")'
  ].join('\n');
  const subscriptions=[], opened=[];
  const receiver=new ExternalPdfViewer(async file=>{
    const attempt=spawnSync(info.pdfReader,['-I','-B','-c',python,file],{windowsHide:true,encoding:'utf8',timeout:15000});
    opened.push({file,ok:attempt.status===0 && attempt.stdout.trim()==='rendered',error:String(attempt.stderr).slice(-220)});
    return true;
  },async()=>{throw Error('unexpected external browser');});
  try {
    assert.equal(vscode.workspace.isTrusted,info.expectTrusted,'unexpected fixture trust state');
    registerExternalPdfCommands({subscriptions},receiver);
    for(const [id,file] of [['editorlm.openPdfExternallyHe',source],['editorlm.openPdfExternally',work]])
      await vscode.commands.executeCommand(id,vscode.Uri.file(file));
    if (!info.expectTrusted) {
      assert.equal(opened.length,0,'untrusted project passed a file to the external reader');
      return;
    }
    assert.equal(opened.length,2,'external viewer invocations');
    for(const item of opened) assert(item.ok,'PDFium rendering '+item.error);
    const identity=file=>{
      const {dev,ino}=fs.statSync(file,{bigint:true});
      assert(ino>0n);
      return [dev,ino];
    };
    assert.notDeepEqual(identity(opened[0].file),identity(source));
    assert.equal(basename(opened[0].file),basename(source));
    assert.equal(fs.statSync(opened[0].file).mode & 0o222,0);
    assert.equal(fs.readFileSync(opened[0].file,'ascii'),content);
    assert.deepEqual(identity(opened[1].file),identity(work));
    assert.equal(fs.readFileSync(source,'ascii'),content);
  } finally {
    for(const item of subscriptions.reverse())await item.dispose();
    for(const file of [source,work])fs.unlinkSync(file);
  }
  assert(!fs.existsSync(opened[0].file));
}

// Inspect the catalog the Windows editor actually persisted. File existence
// or a successful synthetic confirm() cannot prove registration by the host.
function verifySystemCatalog(userData, builtin, version) {
  const expected = new Set();
  for (const entry of fs.readdirSync(builtin,{withFileTypes:true})) {
    if (!entry.isDirectory()) continue;
    const file = join(builtin,entry.name,'package.json');
    if (!fs.existsSync(file)) continue;
    const pkg = JSON.parse(fs.readFileSync(file,'utf8'));
    if (pkg.publisher && pkg.name) expected.add((pkg.publisher+'.'+pkg.name).toLowerCase());
  }
  const profile = join(userData,'CachedProfilesData','__default__profile__');
  const scans = fs.readdirSync(profile).filter(f => /^extensions\.builtin(?:\.[\w-]+)?\.cache$/.test(f));
  assert(scans.includes('extensions.builtin.cache'),'No recorded default system extension scan');
  assert(scans.length>1,'No recorded localized system extension scan');
  assert(expected.has('editorlm.editorlm') && expected.has('editorlm.office-open-xml-viewer'),
    'Incomplete reference installation');
  for (const name of scans) {
    const scan = JSON.parse(fs.readFileSync(join(profile,name),'utf8'));
    assert.equal(scan.input.type,0);
    const ids = new Map(scan.result.map(e => [e.identifier.id.toLowerCase(),e]));
    assert.equal(ids.size,scan.result.length,'Duplicate system extension');
    const missing = Array.from(expected).filter(id => !ids.has(id));
    assert.deepEqual(missing,[],'System catalog missing '+missing.join(', '));
    assert.equal(ids.get('editorlm.editorlm').manifest.version,version);
    for (const id of ['editorlm.editorlm','editorlm.office-open-xml-viewer'])
      assert.equal(ids.get(id).isValid,true,'Required system extension invalid: '+id);
  }
  return {installed:expected.size,scans:scans.length};
}

function createWorkbench(host, root, userData, {pdfReader,builtin} = {}) {
  const mac = process.platform === 'darwin';
  const tmp = fs.realpathSync(os.tmpdir());
  assert(process.env.EDITORLM_TEST_REPORT && /^elm-[a-zA-Z0-9]+$/.test(basename(tmp)));
  assert.equal(dirname(fs.realpathSync(root)),tmp);
  assert.equal(userData,join(root,'profile'));
  const exe=fs.realpathSync(host);
  assert.equal(exe,resolve(host));
  if (mac) {
    const app=dirname(dirname(dirname(exe)));
    assert(['Visual Studio Code.app','VSCodium.app'].includes(basename(app)));
    assert.equal(dirname(exe),join(app,'Contents','MacOS'));
    for(const [cmd,opts] of [['/usr/bin/codesign',['--verify','--deep','--strict']],['/usr/sbin/spctl',['--assess','--type','execute']]]) {
      assert.equal(spawnSync(cmd,[...opts,app],{timeout:120000}).status,0,'Unverified editor');
    }
  } else {
    assert.equal(process.platform,'win32');
    assert(['Code.exe','VSCodium.exe'].includes(basename(exe)));
  }
  const home=join(root,'home'), project=join(root,'workbench-project'), extensions=join(root,'user-extensions');
  for(const folder of [home,project,extensions])fs.mkdirSync(folder);
  fs.mkdirSync(join(userData,'User'),{recursive:true});
  const settings=join(userData,'User','settings.json');
  fs.writeFileSync(settings,JSON.stringify({'telemetry.telemetryLevel':'off','update.mode':'none',
    'extensions.autoUpdate':false,'extensions.autoCheckUpdates':false,'extensions.ignoreRecommendations':true,
    'workbench.startupEditor':'none','files.autoSave':'off','files.eol':'\n','editor.fontSize':17,
    'workbench.enableExperiments':false,'security.workspace.trust.startupPrompt':'never'}),{flag:'wx'});
  const file=join(project,'trial.md'), original='# Trial\n\n', change='העריכה נשמרה גם אחרי העדכון.\n';
  fs.writeFileSync(file,original,{flag:'wx'});
  const env={HOME:home,USERPROFILE:home,APPDATA:join(home,'Roaming'),LOCALAPPDATA:join(home,'Local'),
    XDG_CONFIG_HOME:join(home,'.config'),XDG_CACHE_HOME:join(home,'.cache'),CODEX_HOME:join(home,'.codex'),
    CLAUDE_CONFIG_DIR:join(home,'.claude'),GIT_CONFIG_GLOBAL:join(home,'empty-gitconfig'),
    EDITORLM_DESKTOP_RUNTIME:process.env.EDITORLM_DESKTOP_RUNTIME};
  for(const key of ['TEMP','TMP','TMPDIR','PATH','SystemRoot','SystemDrive','WINDIR','ComSpec','PATHEXT','ProgramFiles',
      'ProgramFiles(x86)','ProgramData','PROCESSOR_ARCHITECTURE','USER','LOGNAME','LANG','LC_ALL','SHELL','__CF_USER_TEXT_ENCODING']) {
    if (process.env[key] !== undefined) env[key]=process.env[key];
  }
  return async function launch(label, directory, version, prepare) {
    const dir=join(root,label);
    fs.mkdirSync(dir);
    const ext=join(directory,fs.existsSync(join(directory,'editorlm.editorlm'))?'editorlm.editorlm':'editorlm');
    const path=name=>join(dir,name);
    const write=(name,data)=>fs.writeFileSync(path(name),JSON.stringify(data),{flag:'wx'});
    write('package.json',{name:'component-check',publisher:'fixture',version:'1.0.0',engines:{vscode:'^1.90.0'}});
    // Start restricted. The last launch exercises the trusted branch only
    // in this fresh temporary profile, never in a real user workspace.
    const expectTrusted=!!pdfReader && !prepare && label==='reopened';
    if (expectTrusted) {
      assert.equal(fs.realpathSync(project),join(root,'workbench-project'));
      assert.equal(fs.realpathSync(userData),join(root,'profile'));
      assert.equal(fs.realpathSync(extensions),join(root,'user-extensions'));
    }
    const office=join(directory,'editorlm.office-open-xml-viewer');
    const officeVersion=JSON.parse(fs.readFileSync(join(office,'package.json'),'utf8')).version;
    const readingTags=require('../access/updates.cjs').compare(version,'2.7.60')>=0;
    write('request.json',{file,project,original,change,version,ext,office,officeVersion,readingTags,
      initial:!!prepare,...(!prepare && pdfReader ? {pdfReader,expectTrusted}:{})});
    fs.writeFileSync(path('probe.cjs'), (!prepare && pdfReader ? verifyPdfCommands.toString()+'\n' : '') + 'exports.run='+probe.toString()+';\n',{flag:'wx'});
    const args=['--user-data-dir='+userData,'--extensions-dir='+extensions,
      '--builtin-extensions-dir='+directory,'--extensionDevelopmentPath='+dir,'--extensionTestsPath='+path('probe.cjs'),
      '--new-window','--disable-telemetry','--disable-updates','--skip-welcome','--skip-release-notes',
      ...(expectTrusted?['--disable-workspace-trust']:[]),
      '--disable-extension=github.copilot-chat','--disable-extension=github.copilot',
      '--folder-uri='+require('node:url').pathToFileURL(project).href];
    // Keep only bounded startup diagnostics from this synthetic profile, never
    // from a user log. A host may fail before the development extension runs.
    // The isolated test editor profile must not wait for interactive
    // first-run UI or macOS password storage. App sign-in and Keychain have
    // separate native checks. The PDF probe still requires both trust states.
    if (mac) args.unshift('--disable-gpu','--no-first-run','--disable-background-networking',
      '--use-mock-keychain','--verbose');
    const child=spawn(exe,args,{env,cwd:root,windowsHide:true,stdio:['ignore','pipe','pipe']});
    let errors='',recent='';
    for (const stream of [child.stdout,child.stderr]) stream.on('data',chunk=>{
      const value=chunk.toString();
      recent=(recent+value).slice(-1800);
      for (const line of value.split(/\r?\n/)) {
        if (/error|fail|exception|denied|listen |not found|terminat/i.test(line)
          && !/configuration file|ENOENT|ChatModelChanged|File Watcher/.test(line))
          errors=(errors+'\n'+line.slice(0,400)).slice(-1800);
      }
    });
    let ended=false,prepared=false;
    const finished=new Promise(resolve=>{
      child.once('error',()=>{ended=true;resolve(-1);});
      child.once('exit',code=>{ended=true;resolve(code);});
    });
    try{
      const until=Date.now()+120000;
      while(!ended&&Date.now()<until) {
        if(prepare&&!prepared&&fs.existsSync(path('dirty'))){
          await prepare();
          prepared=true;
          write('prepared',true);
        }
        await delay(120);
      }
      assert(ended, 'The isolated editor did not exit');
      if(fs.existsSync(path('failed')))throw Error('Test host could not verify '+fs.readFileSync(path('failed'),'utf8'));
      assert.equal(await finished,0,'The isolated editor failed');
      assert.equal(!!prepare,prepared);
      const result=JSON.parse(fs.readFileSync(path('result.json'),'utf8'));
      assert(result.active && result.version===version && result.exactDirectory && result.saved);
      assert(result.exactViewer && result.viewer===officeVersion && result.readingTags===readingTags);
      assert.equal(fs.readFileSync(file,'utf8').replace(/\r\n/g,'\n'),original+change);
      assert.equal(JSON.parse(fs.readFileSync(settings,'utf8'))['editor.fontSize'],17);
      if (!mac && builtin) result.catalog=verifySystemCatalog(userData,builtin,version);
      console.log('WORKBENCH_CHECK',label,JSON.stringify(result));
    } catch (error) {
      const scrub=value=>value.replaceAll(root,'[profile]')
        .replace(/https?:\/\/[^\s"']+|[\w-]{64,}|Bearer\s+\S+/gi,'[redacted]');
      const progress=fs.existsSync(path('progress'))?fs.readFileSync(path('progress'),'utf8'):'probe has not started';
      console.error('WORKBENCH_FAILURE',label,JSON.stringify({
        exit:child.exitCode,signal:child.signalCode,prepared,progress,
        diagnostic:scrub(errors),recent:scrub(recent)}));
      // The log root is below the newly created fixture. Do not follow symlinks.
      const inspect=(folder,depth)=>{
        if (!depth || !fs.existsSync(folder) || !fs.lstatSync(folder).isDirectory()) return;
        for (const f of fs.readdirSync(folder,{withFileTypes:true}).slice(-24)) {
          const p=join(folder,f.name);
          if (f.isDirectory()) inspect(p,depth-1);
          if (f.isFile() && /^(main|renderer|exthost|sharedprocess)\.log$/.test(f.name)
              && fs.statSync(p).size<2000000) {
            const tail=fs.readFileSync(p,'utf8').split(/\r?\n/).filter(l=>
              /error|failed|activat|extension host|test|dialog|crash|trust/i.test(l)
              && !/ENOENT|ChatModelChanged|File Watcher/.test(l)).slice(-10);
            console.error('WORKBENCH_LOG', f.name,JSON.stringify(scrub(tail.join('\n')).slice(-1300)));
          }
        }
      };
      try { inspect(join(userData,'logs'),5); } catch { /* preserve the host error */ }
      throw error;
    } finally {
      if(!ended&&child.pid){
        if(mac)child.kill('SIGTERM');
        else spawnSync('taskkill.exe',['/pid',String(child.pid),'/t','/f'],{windowsHide:true,timeout:12000});
        for(let i=0;!ended&&i<120;i++)await delay(100);
        if(!ended)child.kill('SIGKILL');
        await finished;
      }
    }
  };
}
module.exports={createWorkbench,verifySystemCatalog};

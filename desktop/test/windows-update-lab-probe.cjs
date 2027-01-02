'use strict';
// Extra built-in in a disposable editor copy. Use actual extension entry points and editor
// commands. No UI input, exports, access tokens or simulated /ready calls.
const fs = require('node:fs');
const path = require('node:path');
const {setTimeout:wait} = require('node:timers/promises');
const vscode = require('vscode');

exports.activate = function (context) {
  const root = fs.realpathSync.native(require('node:os').tmpdir());
  if (!/^elm-[\w]{6}$/.test(path.basename(root)) || !['before','after'].includes(process.env.EDITORLM_LAB_STAGE))
    throw Error('Invalid scope');
  const stage = process.env.EDITORLM_LAB_STAGE;
  if (path.relative(path.join(root,'copy-'+stage,'resources/app/extensions/lab-only.update-observer'),__dirname) ||
      context.extensionMode!==vscode.ExtensionMode.Production) throw Error('Unexpected probe location');
  const ordinal=process.env.EDITORLM_LAB_REPEAT;
  const name=require('../../out/lab-startup.cjs').repeatId(stage,ordinal);
  const flag = x => path.join(root,name+'-'+x);
  const {base,offer,pin,measureStartup,labCore,syntheticAccount} = JSON.parse(fs.readFileSync(path.join(root,'lab.json'),'utf8'));
  const file = path.join(root,'home','Documents','sample','work','sample.md');
  const text = '# QA draft\n\nSaved text.\n', addition = 'Preserved after update.\n';
  const events = path.join(root,name+'.events');
  const log = event => fs.appendFileSync(events, JSON.stringify({event,at:Date.now()})+'\n');
  const done = () => fs.writeFileSync(flag('quit'),'1',{flag:'wx'});
  let step = 'activation';
  const check = (ok, what) => { if (!ok) {step = what; throw Error(what);} };
  async function until(what, fn) {
    step = what;
    const deadline = Date.now()+110000;
    do { if (await fn()) return; await wait(200); } while (Date.now() < deadline);
    throw Error(what);
  }
  async function run() {
    check(vscode.workspace.isTrusted && !vscode.workspace.workspaceFolders?.length &&
          !vscode.workspace.workspaceFile,'isolated-trust');
    const core = vscode.extensions.getExtension('editorlm.editorlm');
    const agent = vscode.extensions.getExtension('openai.chatgpt');
    // Observe the existing activation, before the ordinary readiness wait.
    if (stage==='after' && !ordinal && !measureStartup) {
      const note=(event,state)=>fs.appendFileSync(events,JSON.stringify({event,at:Date.now(),...state})+'\n');
      require('../../out/lab-observer.cjs').observeStartupContext(vscode,context,core,file,note);
    }
    await until('native-ready', () => fs.existsSync(flag('ready')) && core?.isActive && agent?.isActive);
    const fixture=stage==='after' && labCore;
    if (fixture) check(!ordinal && !measureStartup && syntheticAccount===true && base==='2.7.65' && offer.version==='2.8.0' &&
      require('node:util').isDeepStrictEqual(require('../../out/lab-isolation.cjs').identity(fixture.mode),fixture),'core-identity');
    check(core.packageJSON.version === (stage === 'before' ? base : fixture ? fixture.version : offer.version) &&
      agent.packageJSON.version === pin,'active-version');
    check(!path.relative(path.join(root,'copy-'+stage,'resources/app/extensions/editorlm'),core.extensionPath),
      'core-path');
    if (fixture) {
      check(!path.relative(fs.realpathSync.native(core.extensionPath),core.extensionPath),'linked-core');
      fs.appendFileSync(events,JSON.stringify({event:'qa-core-active',at:Date.now(),exactPath:true,
        version:core.packageJSON.version})+'\n');
    }
    log('active-core-agent');
    const config = vscode.workspace.getConfiguration();
    check(config.get('editor.fontSize')===17 && config.get('files.autoSave')==='off' &&
      config.get('window.restoreWindows')==='all','profile-changed');
    log('profile-settings');
    const api = require(path.join(core.extensionPath,'out/src/gateway/desktopSession.js'));
    step = 'update-check';
    // A manual /update also requests renewal. Keep the expiry observation
    // passive through shutdown, including when the restored tab is covered.
    const expiry=fixture?.mode==='expiry';
    const status = ordinal || expiry ? undefined : await api.desktopCheckForUpdates();
    const uri = vscode.Uri.file(file);
    const same = candidate => candidate?.scheme==='file' && candidate.fsPath.toLowerCase()===uri.fsPath.toLowerCase();
    const kind = input => {
      if (!input) return 'none';
      if (same(input.uri)) {
        if (input instanceof vscode.TabInputText) return 'source-text';
        return input.viewType==='vscode.markdown.preview.editor'?'preview':'source-custom';
      }
      if (input.uri?.scheme==='untitled') return 'untitled';
      if (String(input.viewType).endsWith('editorlm.welcome')) return 'welcome';
      if (input instanceof vscode.TabInputWebview) return 'webview';
      return 'other';
    };
    const counts = () => {
      const groups=vscode.window.tabGroups.all.map(g=>({column:g.viewColumn,focused:g.isActive,
        active:kind(g.activeTab?.input),tabs:g.tabs.map(t=>kind(t.input))})).sort((a,b)=>a.column-b.column);
      const tabs=groups.flatMap(g=>g.tabs);
      return {groups,source:tabs.filter(k=>k==='source-text').length,custom:tabs.filter(k=>k==='source-custom').length,
        preview:tabs.filter(k=>k==='preview').length,
        displayed:vscode.window.visibleTextEditors.filter(editor=>same(editor.document.uri)).length};
    };
    const noteCounts = event => fs.appendFileSync(events,JSON.stringify({event,at:Date.now(),...counts()})+'\n');
    const snapshot = async event => {
      noteCounts('tabs-at-measurement');
      fs.writeFileSync(flag('request-panes'),'1',{flag:'wx'});
      await until('measure-workbench',()=>fs.existsSync(flag('panes')));
      noteCounts(event);
    };
    let saves=0;
    context.subscriptions.push(vscode.workspace.onDidSaveTextDocument(doc=>{
      if (same(doc.uri)) { saves++; log('sample-saved'); }
    }));
    if (ordinal) {
      // Keep the naturally restored selection. No update, file or focus
      // commands on a repeated start, even if the setup tab is in front.
      noteCounts('repeat-at-start');
      await until('usable-window',()=>fs.existsSync(flag('usable')));
      await wait(1700);
      const untilPreview=Date.now()+5500;
      while (!fs.existsSync(flag('preview-rendered')) && Date.now()<untilPreview) await wait(200);
      await snapshot('repeat-tabs');
      check(!saves && fs.readFileSync(file,'utf8')===text+addition,'altered-repeat');
      log('repeat-sample-preserved');
      fs.writeFileSync(flag('confirmed'),'1',{flag:'wx'});
      return;
    }
    if (stage === 'after') {
      // No document commands until the restored model, both panes and
      // rendered content have been observed in the real workbench.
      noteCounts('tabs-at-start');
      const deadline=Date.now()+25000;
      while (Date.now()<deadline) {
        const {source,preview,displayed}=counts();
        const doc=vscode.workspace.textDocuments.find(d=>same(d.uri));
        if (source===1 && preview===1 && displayed===1 && !doc?.isDirty && doc?.getText()===text+addition &&
            fs.existsSync(flag('preview-rendered')) && fs.existsSync(flag('usable'))) break;
        await wait(200);
      }
      const {requiresReview,restoreWatchMs}=require('../../out/lab-observer.cjs');
      if (requiresReview(offer.version)) {
        // The home review can fall back to a setup tab after four seconds.
        // Start only after real presentation and Codex usability, keeping
        // this extra observation out of the independently recorded wait.
        if (expiry) {
          fs.writeFileSync(flag('expiry-watch'),'1',{flag:'wx'});
          await until('expiry-first-frame',()=>fs.existsSync(flag('expiry-first-frame')));
        }
        noteCounts('restore-watch-start');
        const end=Date.now()+restoreWatchMs;
        let lost=false;
        do {
          await wait(200);
          const {source,preview,displayed,groups}=counts();
          if (displayed!==1 || source!==1 || preview!==1 || groups.length!==2 ||
              !groups.some(g=>g.active==='source-text') || !groups.some(g=>g.active==='preview')) lost=true;
        } while(Date.now()<end);
        if (lost) log('restore-interrupted');
        if (fixture?.mode==='retry') {
          step='retry-preservation';
          const clean=()=>{
            const seen=counts(),doc=vscode.workspace.textDocuments.find(d=>same(d.uri));
            return !saves && doc && !doc.isDirty && doc.getText()===text+addition &&
              fs.readFileSync(file,'utf8')===text+addition && seen.displayed===1 && seen.source===1 &&
              seen.preview===1 && seen.groups.length===2 && !seen.groups.some(g=>g.tabs.includes('welcome')) &&
              seen.groups.some(g=>g.active==='source-text') && seen.groups.some(g=>g.active==='preview');
          };
          check(!lost && clean(),'retry-visible-pair');
          fs.appendFileSync(events,JSON.stringify({event:'retry-tabs-before',at:Date.now(),...counts(),
            exactClean:true,noSaves:true})+'\n');
          fs.writeFileSync(flag('retry-requested'),'1',{flag:'wx'});
          const cutoff=Date.now()+35000;
          let finish;
          while(Date.now()<cutoff) {
            await wait(100);
            if(!clean()){log('retry-coverage-lost');throw Error('lost-pair');}
            if(fs.existsSync(flag('retry-reviewed'))) {
              finish??=Date.now()+restoreWatchMs;
              if(Date.now()>=finish) break;
            }
          }
          check(finish && Date.now()>=finish && fs.existsSync(flag('retry-finished')) && clean(),'retry-insufficient');
        }
      }
      await snapshot(expiry?'expiry-final-tabs':'tabs-before-explicit-open');
      const {source,preview,displayed}=counts();
      const restored=vscode.workspace.textDocuments.find(d=>same(d.uri));
      if (source===1 && displayed===1) log('restored-source');
      if (preview===1 && fs.existsSync(flag('preview-rendered'))) log('restored-preview');
      if (restored && !restored.isDirty && restored.getText()===text+addition) log('restored-content');
      if (expiry) {
        check(!saves && fs.readFileSync(file,'utf8')===text+addition,'expiry-file-changed');
        log('expiry-saved-on-disk');
        fs.writeFileSync(flag('confirmed'),'1',{flag:'wx'});
        return;
      }
    }
    log('explicit-open');
    const doc = await vscode.workspace.openTextDocument(uri);
    if (stage === 'after') {
      check(status?.state === 'current' && status.currentVersion === offer.version,'updated-release');
      check(doc.getText() === text+addition && !doc.isDirty,'saved-text-missing');
      await until('usable-window',()=>fs.existsSync(flag('usable')));
      log('verified-saved-document');
      fs.writeFileSync(flag('confirmed'),'1',{flag:'wx'});
      return;
    }
    const editor = await vscode.window.showTextDocument(doc,{preview:false});
    check(status?.state === 'available' && status.availableVersion === offer.version &&
      status.currentVersion === base && !status.installerReady && !status.componentUpdate,'unexpected-offer');
    check(doc.getText() === text && !doc.isDirty,'initial-text');
    step = 'preview';
    log('source-open');
    await vscode.commands.executeCommand('vscode.openWith',uri,'vscode.markdown.preview.editor',
      {preview:false,viewColumn:vscode.ViewColumn.Beside,preserveFocus:true});
    log('preview-open');
    await until('preview-tab',() => vscode.window.tabGroups.all.some(g=>g.tabs.some(t=>
      t.input?.viewType === 'vscode.markdown.preview.editor' && t.input.uri?.fsPath?.toLowerCase()===uri.fsPath.toLowerCase())));
    log('preview-type-confirmed');
    const changed = await editor.edit(builder=>builder.insert(doc.positionAt(text.length),addition));
    const unchanged = () => doc.isDirty && doc.getText() === text+addition && fs.readFileSync(file,'utf8') === text;
    check(changed && unchanged(),'dirty-buffer');
    log('dirty-markdown-with-preview');
    await until('dirty-preview',()=>fs.existsSync(flag('preview-rendered')));
    await snapshot('dirty-tab-counts');
    const downloads = path.join(root,'home','Downloads','EditorLM Updates');
    for (const name of ['cancel','bad','later','stopped']) {
      step = 'request-'+name;
      await api.desktopSession('download-update');
      await until('completion-'+name,async () => {
        if (!fs.existsSync(flag(name))) return false;
        const status = await api.desktopUpdateStatus();
        return status?.currentVersion === base && !status.busy &&
          (!['cancel','bad'].includes(name) || fs.readdirSync(downloads).length===0);
      });
      if (name === 'stopped') {
        await until('saved',()=>saves===1 && !doc.isDirty && doc.getText() === text+addition && fs.readFileSync(file,'utf8') === text+addition);
      } else check(unchanged(),'edit-lost-'+name);
      const files = fs.readdirSync(downloads);
      check(['cancel','bad'].includes(name) ? !files.length : files.length===1 && files[0]===offer.file,
        'download-state-'+name);
      log('verified-'+name);
    }
    step='handoff-retry';
    log('request-retry');
    await api.desktopSession('download-update');
  }
  // The original gate must initiate normal app shutdown after the lab
  // supervisor acknowledges the request. Do not close it from the probe.
  run().then(()=>{if(stage==='after' || ordinal)done();},() => {log('probe-error-'+step);done();});
};

'use strict';
// Development extension only. Use actual extension entry points and editor
// commands. No UI input, exports, access tokens or simulated /ready calls.
const fs = require('node:fs');
const path = require('node:path');
const {setTimeout:wait} = require('node:timers/promises');
const vscode = require('vscode');

exports.activate = function () {
  const root = path.dirname(__dirname);
  if (!/^elm-[\w]{6}$/.test(path.basename(root)) || !['before','after'].includes(process.env.EDITORLM_LAB_STAGE))
    throw Error('Invalid scope');
  const stage = process.env.EDITORLM_LAB_STAGE;
  const flag = x => path.join(root,stage+'-'+x);
  const {base,offer,pin} = JSON.parse(fs.readFileSync(path.join(root,'lab.json'),'utf8'));
  const file = path.join(root,'home','Documents','sample','work','sample.md');
  const text = '# QA draft\n\nSaved text.\n', addition = 'Preserved after update.\n';
  const events = path.join(root,stage+'.events');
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
    await until('native-ready', () => fs.existsSync(flag('ready')) && core?.isActive && agent?.isActive);
    check(core.packageJSON.version === (stage === 'before' ? base : offer.version) &&
      agent.packageJSON.version === pin,'active-version');
    check(!path.relative(path.join(root,'copy-'+stage,'resources/app/extensions/editorlm'),core.extensionPath),
      'core-path');
    log('active-core-agent');
    const api = require(path.join(core.extensionPath,'out/src/gateway/desktopSession.js'));
    step = 'update-check';
    const status = await api.desktopCheckForUpdates();
    const uri = vscode.Uri.file(file);
    if (stage === 'after') {
      await wait(950);
      const tabs = vscode.window.tabGroups.all.flatMap(group=>group.tabs);
      const matches = tab => tab.input?.uri?.fsPath?.toLowerCase() === uri.fsPath.toLowerCase();
      if (tabs.filter(tab=>matches(tab) && tab.input instanceof vscode.TabInputText).length===1) log('restored-source');
      if (tabs.filter(tab=>matches(tab) && tab.input?.viewType==='vscode.markdown.preview.editor').length===1) log('restored-preview');
    }
    const doc = await vscode.workspace.openTextDocument(uri);
    const editor = await vscode.window.showTextDocument(doc,{preview:false});
    if (stage === 'after') {
      check(status?.state === 'current' && status.currentVersion === offer.version,'updated-release');
      check(doc.getText() === text+addition && !doc.isDirty,'saved-text-missing');
      await until('usable-window',()=>fs.existsSync(flag('usable')));
      log('verified-saved-document');
      return;
    }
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
        await until('saved',()=>!doc.isDirty && doc.getText() === text+addition && fs.readFileSync(file,'utf8') === text+addition);
      } else check(unchanged(),'edit-lost-'+name);
      const files = fs.readdirSync(downloads);
      check(['cancel','bad'].includes(name) ? !files.length : files.length===1 && files[0]===offer.file,
        'download-state-'+name);
      log('verified-'+name);
    }
  }
  run().then(done,() => {log('probe-error-'+step);done();});
};

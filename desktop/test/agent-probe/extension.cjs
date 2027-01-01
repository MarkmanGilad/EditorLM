// Disposable runner only. Invoke the shipped first-run code inside a real
// extension host and report the versions it makes available to the user.
const vscode = require('vscode');
const {writeFile} = require('node:fs/promises');
const fs = require('node:fs');
const dc = require('node:diagnostics_channel');
const path = require('node:path');
const {prepareDesktopAgents,monitorDesktopAgents,desktopAgentInstallation} = require('./ui/desktopAgents.js');

async function exercise() {
  const trace = text => fs.appendFileSync(path.join(__dirname, 'progress.txt'), text + '\n');
  for (const kind of ['create', 'headers', 'error']) {
    dc.channel('undici:request:' + kind).subscribe(({request,response,error}) => {
      if (request?.origin && !String(request.origin).includes('127.0.0.1')) {
        trace('Network ' + kind + ' ' + new URL(request.origin).hostname + ' ' + (response?.statusCode || error?.code || ''));
      }
    });
  }

  const report = {};
  const names = {'openai.chatgpt':'Codex','anthropic.claude-code':'Claude Code','github.copilot-chat':'Copilot'};
  const started = Date.now(), activationMs = {}, registrationMs = {}, activationCallMs = {};
  let preparationComplete = false;
  await writeFile(path.join(__dirname, 'progress.txt'), 'Extension host started. Desktop session present: ' + Boolean(process.env.EDITORLM_DESKTOP_SESSION_FILE));
  let observed = '';
  const observe = () => {
    const versions = Object.keys(names).map(id => {
      const extension = vscode.extensions.getExtension(id);
      if (extension) registrationMs[names[id]] ??= Date.now() - started;
      return id + '=' + (extension?.packageJSON.version || 'absent');
    }).join(' ');
    if (observed !== versions) { trace(versions); observed = versions; }
  };
  observe();
  const change = vscode.extensions.onDidChange(observe);
  try {
    if (process.platform === 'win32' && (process.env.CODEX_WINDOWS_REGISTERED_CORE || process.env.CODEX_WINDOWS_SANDBOX_PACKAGE_FAMILY)) {
      throw Error('The extension host inherited another applicationâ€™s MSIX identity');
    }
    for (const key of ['CODEX_HOME', 'CLAUDE_CONFIG_DIR']) {
      if (!fs.statSync(process.env[key]).isDirectory()) throw Error('Missing private provider directory: ' + key);
    }
    const first = process.env.EDITORLM_DESKTOP_FIRST_AGENT;
    if (!first || !vscode.extensions.getExtension(first)) throw Error('First provider absent from workbench');
    const progress = new Map();
    const observeState = rows => {
      for (const row of rows) {
        // The primary's readiness follows its activation. A secondary's
        // readiness can mean registration only. Observe isActive separately.
        if (row.phase === 'ready') {
          const id = Object.keys(names).find(id => names[id] === row.name);
          const ext = id && vscode.extensions.getExtension(id);
          if (ext) registrationMs[row.name] ??= Date.now() - started;
          if (ext?.isActive) activationMs[row.name] ??= Date.now() - started;
        }
        const bucket = row.total ? 5 * Math.floor(20 * (row.received || 0) / row.total) + '%' :
          row.received ? Math.floor(row.received / 1048576) + ' MB' : '';
        const state = [row.phase, bucket].join(' ').trim();
        if (progress.get(row.name) !== state) { trace(row.name + ' ' + state); progress.set(row.name, state); }
      }
    };
    await prepareDesktopAgents(observeState);
    if (!desktopAgentInstallation().some(row => row.primary && row.phase === 'ready')) throw Error('First provider unavailable');
    await monitorDesktopAgents(observeState);
    if (desktopAgentInstallation().some(row => row.phase !== 'ready')) throw Error('Incomplete live registration');
    const pendingAtLaunch = (process.env.EDITORLM_DESKTOP_BACKGROUND_AGENTS || '').split(',').filter(Boolean);
    const activeBeforeRequest = pendingAtLaunch.filter(id => vscode.extensions.getExtension(id)?.isActive);
    for (const id of ['openai.chatgpt', 'anthropic.claude-code','github.copilot-chat']) {
      const extension = vscode.extensions.getExtension(id);
      if (!extension) throw Error('Required provider missing: ' + id);
      trace('Activating ' + id);
      const before = Date.now();
      registrationMs[names[id]] ??= before - started;
      await extension.activate();
      activationCallMs[id] = Date.now() - before;
      if (!extension.isActive) throw Error('Provider inactive after activation');
      activationMs[names[id]] ??= Date.now() - started;
      const commands = await vscode.commands.getCommands(true);
      const registered = extension.packageJSON.contributes?.commands?.some(item => commands.includes(item.command));
      if (!extension.isActive || !registered) throw Error('Provider did not activate its commands: ' + id);
      report[id] = extension.packageJSON.version;
    }
    // Reveal each native panel without credentials or submitting a provider request.
    await vscode.commands.executeCommand('workbench.action.chat.open');
    await vscode.commands.executeCommand('claude-vscode.sidebar.open');
    const codexRequestMs = Date.now() - started;
    await vscode.commands.executeCommand('chatgpt.openSidebar');
    const codexOpenedMs = Date.now() - started;
    await writeFile(path.join(__dirname, 'activation.json'), JSON.stringify({
      started, selected:first, registrationMs, activationMs, activationCallMs, pendingAtLaunch,
      activeBeforeRequest, codexRequestMs, codexOpenedMs
    }));
    preparationComplete = true;
  } catch {
    trace('Native provider preparation or panel opening failed.');
  } finally {
    change.dispose();
    await writeFile(path.join(__dirname, 'result.json'), JSON.stringify(preparationComplete ? report : {failed:true}));
  }
};

exports.activate = () => {
  // The shipped extension starts preparation in the background. Returning
  // lets VS Code finish activating the host before it registers new extensions.
  void exercise();
};

// Disposable runner only. Invoke the shipped first-run code inside a real
// extension host and report the versions it makes available to the user.
const vscode = require('vscode');
const {writeFile} = require('node:fs/promises');
const fs = require('node:fs');
const dc = require('node:diagnostics_channel');
const path = require('node:path');
const {prepareDesktopAgents} = require('./ui/desktopAgents.js');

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
  await writeFile(path.join(__dirname, 'progress.txt'), 'Extension host started. Desktop session present: ' + Boolean(process.env.EDITORLM_DESKTOP_SESSION_FILE));
  let observed = '';
  const observe = () => {
    const versions = ['openai.chatgpt','anthropic.claude-code','github.copilot-chat'].map(id => id + '=' + (vscode.extensions.getExtension(id)?.packageJSON.version || 'absent')).join(' ');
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
    for (const id of ['openai.chatgpt', 'anthropic.claude-code','github.copilot-chat']) {
      if (!vscode.extensions.getExtension(id)) throw Error('Workbench opened before provider installation: ' + id);
    }
    const started = Date.now(), activationMs = {};
    await prepareDesktopAgents(rows => {
      for (const row of rows) if (row.phase === 'ready') activationMs[row.name] ??= Date.now() - started;
    });
    await writeFile(path.join(__dirname, 'activation.json'), JSON.stringify({started, activationMs}));
    for (const id of ['openai.chatgpt', 'anthropic.claude-code','github.copilot-chat']) {
      const extension = vscode.extensions.getExtension(id);
      if (!extension) throw Error('Required provider missing: ' + id);
      trace('Activating ' + id);
      await extension.activate();
      const commands = await vscode.commands.getCommands(true);
      const registered = extension.packageJSON.contributes?.commands?.some(item => commands.includes(item.command));
      if (!extension.isActive || !registered) throw Error('Provider did not activate its commands: ' + id);
      report[id] = extension.packageJSON.version;
    }
    // Reveal each native panel without credentials or submitting a provider request.
    for (const command of ['workbench.action.chat.open', 'claude-vscode.sidebar.open', 'chatgpt.openSidebar']) {
      await vscode.commands.executeCommand(command);
    }
  } catch (error) {
    trace('Preparation error ' + error.name + ': ' + error.message);
  } finally {
    change.dispose();
    await writeFile(path.join(__dirname, 'result.json'), JSON.stringify(report));
  }
};

exports.activate = () => {
  // The shipped extension starts preparation in the background. Returning
  // lets VS Code finish activating the host before it registers new extensions.
  void exercise();
};

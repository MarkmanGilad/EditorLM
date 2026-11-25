// Disposable runner only. Invoke the shipped first-run code inside a real
// extension host and report the versions it makes available to the user.
const vscode = require('vscode');
const {writeFile} = require('node:fs/promises');
const path = require('node:path');
const {prepareDesktopAgents} = require('./ui/desktopAgents.js');

exports.activate = async function () {
  const report = {};
  await writeFile(path.join(__dirname, 'progress.txt'), 'Extension host started. Desktop session present: ' + Boolean(process.env.EDITORLM_DESKTOP_SESSION_FILE));
  try {
    await prepareDesktopAgents();
    for (const id of ['openai.chatgpt', 'anthropic.claude-code']) {
      report[id] = vscode.extensions.getExtension(id)?.packageJSON.version || null;
    }
  } finally {
    await writeFile(path.join(__dirname, 'result.json'), JSON.stringify(report));
  }
};

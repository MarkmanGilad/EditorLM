const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');

test('manual email export still writes attachments through the shared Markdown renderer', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'editorlm-email-export-'));
  const uri = value => ({ path: value, fsPath: value });
  const errors = [];
  const vscode = {
    Uri: { file: uri, joinPath: (parent, ...parts) => uri(path.join(parent.fsPath, ...parts)) },
    ProgressLocation: { Notification: 1 },
    workspace: { fs: {
      stat: async file => fs.promises.stat(file.fsPath),
      createDirectory: async file => fs.promises.mkdir(file.fsPath, { recursive: true }),
      writeFile: async (file, bytes) => fs.promises.writeFile(file.fsPath, bytes),
    } },
    window: {
      showOpenDialog: async () => [uri(root)],
      showQuickPick: async () => ({ includeInline: true }),
      withProgress: async (_options, action) => action(),
      showInformationMessage: async () => undefined,
      showErrorMessage: message => errors.push(message),
    },
  };
  try {
    const file = path.resolve('vendor/email-reader/out/exportMarkdown.js');
    const localRequire = createRequire(file), exports = {};
    vm.runInNewContext(fs.readFileSync(file, 'utf8'), {
      exports, Buffer, require: name => name === 'vscode' ? vscode : localRequire(name),
    }, { filename: file });
    await exports.exportMarkdown({ subject: 'Hebrew שלום', text: 'Email body', attachments: [
      { name: 'attachment(1).txt', content: Buffer.from('first') },
      { name: 'attachment(1).txt', content: Buffer.from('second') },
    ] }, uri(path.join(root, 'message.msg')));
    assert.deepEqual(errors, []);
    const output = path.join(root, 'message-export');
    assert.equal(fs.readdirSync(path.join(output, 'attachments')).length, 2);
    assert.match(fs.readFileSync(path.join(output, 'email.md'), 'utf8'), /attachments\/attachment%281%29.txt/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

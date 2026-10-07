// Restrict the existing pinned VS Code folder dialog; no replacement explorer.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const documentsTrust = require('./cloud-documents-trust.cjs');
const projectTitlebar = require('./cloud-project-titlebar.cjs');
const sourceHover = require('./cloud-source-hover.cjs');
const marker = /\/\*EDITORLM-FOLDERS\*\/[\s\S]*?\/\*EDITORLM-FOLDERS-END\*\//g;
function configure(options) {
  const rootPath = '/srv/editorlm/user/Documents';
  const normalize = value => {
    if (typeof value !== 'string' || !value.startsWith('/') || /[\\\x00-\x1f]/.test(value)) return undefined;
    const parts = [];
    for (const part of value.split('/')) {
      if (!part || part === '.') continue;
      if (part === '..') parts.pop(); else parts.push(part);
    }
    return '/' + parts.join('/');
  };
  this._editorlmDocuments = options.canSelectFolders === true && options.canSelectFiles === false
    && this.userHome.path === '/srv/editorlm/user' ? this.userHome.with({ path: rootPath }) : undefined;
  if (!this._editorlmFolderGuard) {
    this._editorlmFolderGuard = true;
    const active = () => this._editorlmDocuments && this.options?.canSelectFolders === true && this.options?.canSelectFiles === false;
    const inside = uri => {
      const normalized = normalize(uri?.path);
      return !!uri && uri.scheme === this._editorlmDocuments?.scheme && uri.authority === this._editorlmDocuments?.authority
        && (normalized === rootPath || normalized?.startsWith(rootPath + '/'));
    };
    this._editorlmInside = inside;
    const update = this.updateItems.bind(this), items = this.createItems.bind(this), validate = this.validate.bind(this), root = this.root.bind(this);
    this.updateItems = async (folder, ...args) => {
      if (active() && !inside(folder)) {
        this.filePickBox.validationMessage = 'Choose a folder inside Documents.';
        return update(this._editorlmDocuments, true);
      }
      return update(folder, ...args);
    };
    this.createItems = async (...args) => {
      const result = await items(...args);
      return active() ? result.filter(item => inside(item.uri)) : result;
    };
    this.validate = async (uri, ...args) => {
      if (active() && (!inside(uri) || normalize(uri.path)?.slice(rootPath.length + 1).split('/').filter(Boolean).length !== 1)) {
        this.filePickBox.validationMessage = 'Choose a project folder inside Documents, not Documents itself.';
        return false;
      }
      return validate(uri, ...args);
    };
    this.root = uri => active() ? this._editorlmDocuments : root(uri);
  }
  if (this._editorlmDocuments) {
    this.userHome = this.trueHome = this._editorlmDocuments;
    if (!this._editorlmInside(options.defaultUri)) options = { ...options, defaultUri: this._editorlmDocuments };
  }
  return options;
}
function strip(text) { return sourceHover.strip(projectTitlebar.strip(documentsTrust.strip(text.replace(marker, '')))); }
function patch(text) {
  text = strip(text);
  const anchor = 'this.trueHome=await this.getUserHome(!0);let t=this.getOptions(e);';
  if (text.split(anchor).length !== 2) throw Error('Unknown pinned native folder dialog; no files changed');
  const injection = '/*EDITORLM-FOLDERS*/e=(' + configure.toString() + ').call(this,e);/*EDITORLM-FOLDERS-END*/';
  return sourceHover.patch(projectTitlebar.patch(documentsTrust.patch(text.replace(anchor, anchor.replace(';let ', ';' + injection + 'let ')))));
}
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
function prepare(appRoot) {
  const product = JSON.parse(fs.readFileSync(path.join(appRoot, 'product.json')));
  if (product.commit !== 'ccc19adc2e8992e18b14dd25eb1e646f5b9ef7cf' || product.checksums) throw Error('Unknown browser distribution');
  const receiptFile = path.join(appRoot, 'editorlm-cloud-rtl.json');
  const receipt = JSON.parse(fs.readFileSync(receiptFile));
  const folder = path.join(appRoot, 'out/vs/code/browser/workbench');
  const originals = Object.fromEntries(['workbench.js', 'workbench.html'].map(name => {
    const bytes = fs.readFileSync(path.join(folder, name));
    if (receipt.files[name].patched !== hash(bytes)) throw Error('Browser changed outside verified patch');
    return [name, bytes];
  }));
  const js = patch(originals['workbench.js'].toString());
  const syntax = require('node:child_process').spawnSync(process.execPath, ['--check', '--input-type=module'], { input: js, encoding: 'utf8' });
  if (syntax.status !== 0) throw Error('Patched browser syntax invalid; no files changed');
  const html = originals['workbench.html'].toString().replace(/workbench\.js\?editorlmRtl=[a-f0-9]+/, 'workbench.js?editorlmRtl=' + hash(js));
  if (!html.includes('workbench.js?editorlmRtl=' + hash(js))) throw Error('Unknown workbench cache URL');
  if (originals['workbench.js'].equals(Buffer.from(js)) && originals['workbench.html'].equals(Buffer.from(html))) {
    for (const file of [path.join(folder, 'workbench.js'), path.join(folder, 'workbench.html'), receiptFile]) fs.chmodSync(file, 0o644);
    return { changed: false };
  }
  const priorReceipt = fs.readFileSync(receiptFile);
  receipt.files['workbench.js'].patched = hash(js);
  receipt.files['workbench.html'].patched = hash(html);
  receipt.folderPickerRoot = '/srv/editorlm/user/Documents';
  receipt.documentsTrust = 'native-user-approval';
  const writes = [[path.join(folder, 'workbench.js'), js], [path.join(folder, 'workbench.html'), html], [receiptFile, JSON.stringify(receipt, null, 2)]];
  const before = new Map([[writes[0][0], originals['workbench.js']], [writes[1][0], originals['workbench.html']], [receiptFile, priorReceipt]]);
  const written = [];
  try {
    for (const [file, content] of writes) {
      const tmp = file + '.editorlm-folder-' + crypto.randomUUID();
      try { fs.writeFileSync(tmp, content, { flag: 'wx', mode: 0o644 }); fs.chmodSync(tmp, 0o644); fs.renameSync(tmp, file); written.push(file); }
      finally { fs.rmSync(tmp, { force: true }); }
    }
  } catch (error) { for (const file of written.reverse()) fs.writeFileSync(file, before.get(file)); throw error; }
  return { changed: true, root: receipt.folderPickerRoot };
}
module.exports = { configure, strip, patch, prepare };
if (require.main === module) {
  const result = prepare(process.argv[2]);
  if (process.argv[3]) {
    const root = fs.realpathSync(process.argv[3]);
    if (fs.realpathSync(process.argv[2]) !== path.join(root, 'code-server/lib/vscode')) throw Error('Manifest root mismatch');
    const file = path.join(root, 'asset-manifest.json');
    const entries = new Map(JSON.parse(fs.readFileSync(file)).map(item => [item.path, item]));
    for (const relative of ['code-server/lib/vscode/out/vs/code/browser/workbench/workbench.js',
      'code-server/lib/vscode/out/vs/code/browser/workbench/workbench.html', 'code-server/lib/vscode/editorlm-cloud-rtl.json']) {
      const bytes = fs.readFileSync(path.join(root, relative));
      entries.set(relative, { path: relative, sha256: hash(bytes), bytes: bytes.length });
    }
    fs.writeFileSync(file, JSON.stringify([...entries.values()]));
  }
  console.log(JSON.stringify(result));
}

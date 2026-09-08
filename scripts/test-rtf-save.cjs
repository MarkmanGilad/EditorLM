const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const root = path.resolve(process.argv[2] || 'vendor/rtf-markdown-editor');
const modules = process.env.EDITORLM_RTF_NODE_MODULES || path.join(root, 'node_modules');
const dependency = require('node:module').createRequire(path.join(modules, '../package.json'));
const output = path.join(fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'rtf-save-test-')), 'provider.cjs');
dependency('esbuild').buildSync({ entryPoints: [path.join(root, 'src/editors/MarkdownWordEditorProvider.ts')], nodePaths: [modules], outfile: output, bundle: true, platform: 'node', external: ['vscode', 'canvas', 'tesseract.js', 'pdfjs-dist'] });
(async () => {
  let dirty = false, saving = false, fail = false, writes = 0, saves = 0, content = '', written = '';
  const document = { uri: { toString: () => 'file:///test.md' }, updateContent: html => { content = html; },
    save: () => { assert.ok(saving, 'writes must run inside VS Code save lifecycle'); if (fail) throw Error('disk write failed'); writes++; written = content; } };
  const vscode = { Disposable: class {}, EventEmitter: class { event = () => {}; fire() { dirty = true; } },
    workspace: { save: async uri => { assert.equal(uri, document.uri); saves++; saving = true; try { await provider.saveCustomDocument(document, {}); dirty = false; return uri; } finally { saving = false; } } } };
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(output, 'utf8'), { module, exports: module.exports, require: name => name === 'vscode' ? vscode : require(name), console, Buffer, process, __dirname: path.dirname(output), setTimeout, clearTimeout });
  const provider = new module.exports.MarkdownWordEditorProvider({});
  await provider.handleWebviewMessage({ type: 'contentEdited', html: '<p>edited</p>' }, document, {});
  assert.equal(dirty, true); assert.equal(writes, 0);
  await provider.handleWebviewMessage({ type: 'requestSaveNow' }, document, {});
  assert.equal(dirty, false); assert.equal(written, '<p>edited</p>');
  await provider.handleWebviewMessage({ type: 'contentChanged', html: '<p>blur edit</p>' }, document, {});
  assert.equal(dirty, false); assert.equal(written, '<p>blur edit</p>');
  fail = true;
  await assert.rejects(provider.handleWebviewMessage({ type: 'requestSaveNow', html: '<p>unsaved</p>' }, document, {}), /disk write failed/);
  assert.equal(dirty, true); assert.equal(written, '<p>blur edit</p>');
  fail = false;
  await provider.handleWebviewMessage({ type: 'requestSaveNow' }, document, {});
  assert.equal(dirty, false); assert.equal(written, '<p>unsaved</p>');
  assert.equal(saves, 4);
  console.log('RTF save lifecycle: explicit save, blur save, error remains dirty, retry passed.');
})().catch(error => { console.error(error); process.exitCode = 1; });

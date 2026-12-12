if (require.main === module) require('./test-report.cjs').superviseEntry('test-rtf-save');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const root = path.resolve(process.argv[2] || 'vendor/rtf-markdown-editor');
const modules = process.env.EDITORLM_RTF_NODE_MODULES || path.join(root, 'node_modules');
const dependency = require('node:module').createRequire(path.join(modules, '../package.json'));
const output = path.join(fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'rtf-save-test-')), 'provider.cjs');
dependency('esbuild').buildSync({ absWorkingDir: root, tsconfigRaw: {}, entryPoints: [path.join(root, 'src/editors/MarkdownWordEditorProvider.ts')], nodePaths: [modules], outfile: output, bundle: true, platform: 'node', external: ['vscode', 'canvas', 'tesseract.js', 'pdfjs-dist'] });
(async () => {
  let dirty = false, saving = false, fail = false, writes = 0, saves = 0, content = '', written = '';
  const document = { requireRevision: () => {}, uri: { toString: () => 'file:///test.md' }, updateContent: html => { content = html; },
    save: () => { assert.ok(saving, 'writes must run inside VS Code save lifecycle'); if (fail) throw Error('disk write failed'); writes++; written = content; } };
  const vscode = { window: {showErrorMessage: async () => {}}, commands: {executeCommand: async () => {}}, Disposable: class {}, EventEmitter: class { event = () => {}; fire() { dirty = true; } },
    workspace: { save: async uri => { assert.equal(uri, document.uri); saves++; saving = true; try { await provider.saveCustomDocument(document, {}); dirty = false; return uri; } finally { saving = false; } } } };
  vscode.Uri = {file: file => ({fsPath:file})};
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(output, 'utf8'), { module, exports: module.exports, require: name => name === 'vscode' ? vscode : require(name), console, Buffer, process, __dirname: path.dirname(output), setTimeout, clearTimeout, setInterval, clearInterval });
  const provider = new module.exports.MarkdownWordEditorProvider({});
  const localDir = path.dirname(output);
  const hebrew = {fsPath: path.join(localDir, 'דו״ח (דוגמה) 50%.MD')};
  const png = 'data:image/png;base64,iVBORw0KGgo=';
  const saved = provider.saveImageToAttachments(hebrew, png, 'תרשים (1).PNG');
  const second = provider.saveImageToAttachments(hebrew, png, 'תרשים (1).PNG');
  assert.notEqual(saved, second);
  assert.equal(fs.readFileSync(path.join(localDir, saved)).toString('base64'), png.split(',')[1]);
  assert.throws(() => provider.saveImageToAttachments(hebrew, png, '../other.png'), /Invalid image/);
  assert.throws(() => provider.saveImageToAttachments(hebrew, 'invalid', 'x.png'), /read this image/);
  const blocked = {fsPath:path.join(localDir, 'blocked.md')};
  fs.writeFileSync(path.join(localDir, '.attachments', '.blocked'), 'retain me');
  let inserted = false;
  await assert.rejects(provider.handleWebviewMessage({type:'saveImageFile', imageData:png, fileName:'chart.png'},
    {uri:blocked}, {webview:{postMessage:()=>{ inserted = true; }}}), /EEXIST|ENOTDIR/);
  assert.equal(inserted, false);
  assert.equal(fs.readFileSync(path.join(localDir, '.attachments', '.blocked'), 'utf8'), 'retain me');
  const mapped = provider.convertImagePathsToWebviewUris('<img src="' + encodeURI(saved) + '">', hebrew, {
    asWebviewUri(uri) {assert.equal(uri.fsPath, path.resolve(localDir, saved)); return 'local:found';}
  });
  assert.equal(mapped, '<img src="local:found">');
  const remote = '<img src="https://example.test/photo.png">';
  assert.equal(provider.convertImagePathsToWebviewUris(remote, hebrew, {}), remote);
  console.log('RTF pasted images: Hebrew paths, duplicate names, failed saves and URI resolution passed.');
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
  // Exercise the actual document against disk changes, not just a save mock.
  let changed;
  vscode.workspace.getConfiguration = () => ({get: (_key, fallback) => _key === 'detectCharsetAutomatically' ? false : fallback});
  vscode.workspace.createFileSystemWatcher = () => ({onDidChange: cb => {changed = cb;}, dispose() {}});
  vscode.window = {showErrorMessage: async () => {}};
  const file = path.join(path.dirname(output), 'actual.md');
  fs.writeFileSync(file, '# Original\n');
  const actual = await provider.openCustomDocument({fsPath:file,fragment:'',toString:()=>file}, {}, {});
  actual.updateContent('<h1>User edit</h1>', {});
  fs.writeFileSync(file, '# External edit\n');
  changed();
  assert.ok(actual.getContent().includes('User edit'), 'watcher must preserve unsaved edits');
  assert.throws(() => actual.save(), /changed externally/);
  assert.equal(fs.readFileSync(file,'utf8'), '# External edit\n');
  actual.reload();
  assert.ok(actual.getContent().includes('External edit'));
  assert.throws(() => actual.requireRevision(0), /changed externally/);
  actual.requireRevision(1);
  actual.updateContent('<h1>After reload</h1>', {});
  actual.save();
  assert.ok(fs.readFileSync(file,'utf8').includes('After reload'));
  fs.writeFileSync(file, '# Immediate external change\n');
  changed();
  assert.ok(actual.getContent().includes('Immediate external change'), 'no timed watcher suppression');
  // Exercise ordered, unordered, nested and indented lists through real disk saves.
  const parser = dependency('markdown-it')({html:true});
  const structure = source => parser.parse(source, {}).map(token => ({
    type: token.type, level: token.level, content: token.content,
    start: token.attrGet('start')
  }));
  const fixtures = [
    '1. ראשון\n2. שני\n3. שלישי\n',
    '7. Seven\n8. Eight\n\nParagraph\n\n- Bullet\n- Second\n',
    '1. Parent\n   - Child\n     1. Nested first\n     2. Nested second\n   - Another child\n2. Next parent\n',
    '- Parent\n  1. Child\n  2. Second child\n- Next\n',
    '1. First paragraph\n\n   Second paragraph\n\n2. Next item\n',
    '> 4. Quoted\n> 5. Next\n',
    '1. **Bold** and [link](https://example.com) with `code`\n2. Plain\n',
    '1. Code block\n\n   ```js\n   const value = 1;\n   ```\n\n2. After code\n'
  ];
  for (const fixture of fixtures) {
    fs.writeFileSync(file, fixture);
    actual.reload();
    const expected = structure(fixture);
    for (let cycle = 0; cycle < 3; cycle++) {
      actual.updateContent(parser.render(actual.getContent()), {});
      actual.save();
      const saved = fs.readFileSync(file, 'utf8');
      assert.deepEqual(structure(saved), expected, `list disk roundtrip ${cycle}: ${fixture}`);
      actual.reload();
    }
  }
  console.log('RTF lists: eight fixtures preserve structure through three disk save/reload cycles.');
  const encoded = path.join(localDir, 'דוח.md');
  const utf8Bom = Buffer.from([0xef,0xbb,0xbf]);
  const withBom = value => Buffer.concat([utf8Bom,Buffer.from(value)]);
  fs.writeFileSync(encoded, withBom('# First\n'));
  vscode.workspace.getConfiguration = () => ({get: (_key, fallback) => fallback});
  const bom = await provider.openCustomDocument({fsPath:encoded,fragment:'',toString:()=>encoded}, {}, {});
  fs.writeFileSync(encoded, withBom('# עדכון בעברית\n'));
  changed();
  assert.equal(bom.getContent(), '# עדכון בעברית\n', 'A BOM is not an unsaved edit');
  bom.updateContent('<p>עריכה שלי</p>', {});
  bom.save();
  assert.ok(fs.readFileSync(encoded).subarray(0,3).equals(utf8Bom));
  fs.writeFileSync(encoded, '# Second');
  changed();
  assert.equal(bom.getContent(), '# Second');
  fs.writeFileSync(encoded, '# כותרת מעודכנת');
  changed();
  assert.equal(bom.getContent(), '# כותרת מעודכנת');
  bom.updateContent('<p>Aa</p>', {});
  bom.updateContent('<p>BB</p>', {});
  assert.equal(bom.getContent().trim(),'BB','A colliding text hash must never suppress an edit');
  fs.writeFileSync(encoded, 'שינוי חיצוני');
  changed();
  assert.equal(bom.getContent().trim(), 'BB');
  assert.throws(() => bom.save(), /changed externally/);
  assert.equal(fs.readFileSync(encoded,'utf8'), 'שינוי חיצוני');
  console.log('RTF external changes: BOM preservation, Hebrew following ASCII, unsaved edits and conflicting disk versions passed.');
  const shell = '<!-- editorlm-hebrew-html-start -->\n<style>html {direction:rtl;}</style>\n<!-- editorlm-hebrew-html-end -->\n\n<div dir="rtl" lang="he">\n\n';
  const end = '\n\n</div>\n';
  fs.writeFileSync(encoded,shell+'כותרת'+end);
  bom.reload();
  bom.updateContent('<p>תוכן חדש</p>', {});
  bom.save();
  assert.equal(fs.readFileSync(encoded,'utf8'),shell+'תוכן חדש'+end);
  console.log('RTF keeps the Hebrew print wrapper and its marked stylesheet intact on save.');
  // New panels wait for contentReady; existing panels navigate immediately.
  const sent = [];
  const uri = {fragment:'editorlm-a', with:()=>({toString:()=> 'file:///anchor.md'})};
  vscode.commands = {executeCommand: async () => {}};
  await provider.openAnchor(uri);
  provider.panelMap.set('file:///anchor.md', {webview:{postMessage:m=>sent.push(m)}});
  assert.equal(sent.length,0);
  await provider.handleWebviewMessage({type:'contentReady'}, {uri:{toString:()=> 'file:///anchor.md'}}, {});
  assert.equal(sent[0].anchor,'editorlm-a');
  await provider.openAnchor({...uri,fragment:'editorlm-b'});
  assert.equal(sent[1].anchor,'editorlm-b');
  console.log('RTF save lifecycle: explicit save, blur save, error remains dirty, retry passed.');
})().catch(error => { console.error(error); process.exitCode = 1; });

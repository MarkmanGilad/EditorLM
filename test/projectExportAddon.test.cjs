'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os'), vm = require('node:vm');
const { createRequire } = require('node:module');
const { initializeTestProject } = require('../out/test/projectFixture.js');
const { readTransferManifest, unpackProject } = require('../out/src/project/transfer/package.js');
const setup = require('../out/src/project/setupFolder.js');

async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'editorlm-export-addon-test-'));
  const home = path.join(root, 'home'), documents = path.join(home, 'Documents'), project = path.join(documents, 'Case');
  await fs.mkdir(project, { recursive: true });
  await initializeTestProject(project);
  await fs.writeFile(path.join(project, 'sources/evidence.txt'), 'original evidence');
  // Unknown project format must not prevent a preservation export.
  await fs.writeFile(path.join(project, '.editorlm/state/source-registry.json'), '{"schemaVersion":917,"sources":{}}');
  return { root, home, documents, project };
}
async function harness(f, options = {}) {
  const file = path.resolve(options.bundle || 'out/src/addons/projectExport.js'), realRequire = createRequire(file);
  const commands = new Map(), errors = [], infos = [], subscriptions = [], links = [];
  const download = path.join(f.root, 'download.zip');
  const vscode = {
    ProgressLocation: { Notification: 15 }, Uri: { parse: value => value },
    commands: { registerCommand: (id, fn) => { commands.set(id, fn); return { dispose() {} }; } },
    extensions: { getExtension: () => ({ packageJSON: { version: '2.6.48' } }) },
    workspace: { textDocuments: options.dirty ? [{ isDirty: true, uri: { scheme: 'file', fsPath: path.join(f.project, 'work/draft.md') } }] : [] },
    env: { asExternalUri: async value => value, openExternal: async value => {
      links.push(value);
      if (options.browserFailure) return false;
      const response = await fetch(value);
      assert.equal(response.status, 200);
      await fs.writeFile(download, Buffer.from(await response.arrayBuffer()));
      return true;
    } },
    window: {
      showQuickPick: async () => options.cancelSelection ? undefined : 'Case',
      withProgress: async (_, action) => action({ report() {} }, { isCancellationRequested: !!options.cancel }),
      showInformationMessage: async message => infos.push(message), showErrorMessage: async message => errors.push(message),
    },
  };
  const exports = {};
  vm.runInNewContext(await fs.readFile(file, 'utf8'), { exports, module: { exports }, process: { platform: 'linux' },
    console, Buffer, URL, setTimeout, clearTimeout, require: id => id === 'vscode' ? vscode
      : id === 'node:os' ? { homedir: () => f.home, tmpdir: () => f.root }
      : id === '../project/setupFolder.js' ? { ...setup, cloudDocumentsRoot: () => f.documents }
      : realRequire(id) });
  exports.activate({ subscriptions });
  return { errors, infos, links, download, run: () => commands.get(options.he ? 'editorlm.project.downloadZipHe' : 'editorlm.project.downloadZip')('Case'),
    dispose: async () => { for (const item of subscriptions) await item.dispose(); } };
}

test('export add-on delivers an importable ZIP through the browser without altering the old-format project', async () => {
  const f = await fixture(), h = await harness(f, { he: true });
  try {
    const registry = path.join(f.project, '.editorlm/state/source-registry.json'), before = await fs.readFile(registry);
    await h.run();
    assert.deepEqual(h.errors, []);
    assert.equal(h.links.length, 1);
    assert.equal((await readTransferManifest(h.download)).projectName, 'Case');
    await unpackProject(h.download, path.join(f.root, 'received'));
    assert.equal(await fs.readFile(path.join(f.root, 'received/sources/evidence.txt'), 'utf8'), 'original evidence');
    assert.deepEqual(await fs.readFile(registry), before);
    assert.deepEqual(await fs.readFile(path.join(f.root, 'received/.editorlm/state/source-registry.json')), before);
    assert.match(h.infos[0], /לא בוצעו שדרוג או עיבוד מחדש/);
    await h.dispose();
    assert.ok(!(await fs.readdir(f.root)).some(name => name.startsWith('editorlm-project-download-')));
  } finally { await h.dispose(); await fs.rm(f.root, { recursive: true, force: true }); }
});

test('dirty editors, cancellation and browser failure do not modify the project or leave export files', async () => {
  for (const options of [{ dirty: true }, { cancel: true }, { browserFailure: true }]) {
    const f = await fixture(), h = await harness(f, options);
    try {
      const registry = path.join(f.project, '.editorlm/state/source-registry.json'), before = await fs.readFile(registry);
      await h.run();
      assert.equal(h.errors.length, 1);
      assert.deepEqual(await fs.readFile(registry), before);
      assert.ok(!(await fs.readdir(f.root)).some(name => name.startsWith('editorlm-project-download-')));
      if (!options.browserFailure) assert.equal(h.links.length, 0);
    } finally { await h.dispose(); await fs.rm(f.root, { recursive: true, force: true }); }
  }
});

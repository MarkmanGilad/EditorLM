const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const vm = require('node:vm');
const { builtinModules } = require('node:module');
const { createHash } = require('node:crypto');
const { ZipReader } = require('../out/src/project/transfer/zip.js');

(async () => {
  const build = JSON.parse(await fs.readFile(path.resolve(__dirname, '../release/project-export/build.json'), 'utf8'));
  assert.equal(createHash('sha256').update(await fs.readFile(build.output)).digest('hex'), build.sha256);
  const archive = await ZipReader.open(build.output);
  try {
    const names = archive.entries.filter(entry => !entry.directory).map(entry => entry.name).sort();
    assert.deepEqual(names, ['[Content_Types].xml', 'extension.vsixmanifest', 'extension/dist/extension.js', 'extension/package.json', 'extension/readme.md']);
    const read = async name => (await archive.readBuffer(archive.entries.find(entry => entry.name === name), 2 * 1024 ** 2)).toString('utf8');
    const manifest = JSON.parse(await read('extension/package.json'));
    assert.equal(manifest.publisher + '.' + manifest.name, 'editorlm.project-export');
    assert.equal(manifest.version, build.version);
    assert.equal(manifest.extensionDependencies, undefined);
    const commands = new Map(), module = { exports: {} }, subscriptions = [], errors = [];
    const source = await read('extension/dist/extension.js');
    vm.runInNewContext(source, {
      module, exports: module.exports, process, Buffer, URL, console, setTimeout, clearTimeout,
      require: name => {
        if (name === 'vscode') return {
          commands: { registerCommand: (id, action) => { commands.set(id, action); return { dispose() {} }; } },
          window: { showErrorMessage: error => errors.push(error) },
        };
        assert.ok(name.startsWith('node:') || builtinModules.includes(name), `Unexpected runtime dependency: ${name}`);
        return require(name);
      },
    });
    module.exports.activate({ subscriptions });
    assert.deepEqual([...commands.keys()].sort(), manifest.contributes.commands.map(command => command.command).sort());
    if (process.platform !== 'linux') {
      await commands.get('editorlm.project.downloadZip')();
      assert.equal(errors.length, 1); // The cloud-only action refuses this local development machine.
    }
    for (const subscription of subscriptions) await subscription.dispose();
    assert.ok(!source.includes('getActiveAccessToken'));
    assert.ok(!source.includes('registerCloudProjectTransfer'));
    console.log(`Verified independent cloud add-on ${manifest.version}: five package files, isolated activation, built-in dependencies only.`);
  } finally { await archive.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });

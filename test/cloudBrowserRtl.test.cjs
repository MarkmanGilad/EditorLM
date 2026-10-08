'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { prepare } = require('../infrastructure/azure/prepare-browser-rtl.cjs');
const distribution = process.env.EDITORLM_BROWSER_RTL_FIXTURE;
test('browser RTL extension changes only configuration and reuses the native direction menu', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'editorlm-browser-controls-'));
  const config = { direction: 'auto' }, commands = new Map(), callbacks = [];
  const folder = path.join(root, 'out/vs/code/browser/workbench/vscode-copilot-rtl');
  const status = { show() {} };
  let picks;
  const vscode = {
    env: { appRoot: root, uiKind: 2 }, UIKind: { Web: 2 },
    StatusBarAlignment: { Right: 2 }, ConfigurationTarget: { Global: 1 },
    workspace: {
      getConfiguration: () => ({ get: (key, fallback) => config[key] ?? fallback, update: async (key, value) => { config[key] = value; for (const cb of callbacks) await cb({ affectsConfiguration: () => true }); } }),
      onDidChangeConfiguration: cb => { callbacks.push(cb); return {}; },
    },
    window: { createStatusBarItem: () => status, setStatusBarMessage() {}, showQuickPick: async items => { picks = items; return items.find(item => item.action === 'direction-rtl'); } },
    commands: { registerCommand: (name, cb) => { commands.set(name, cb); return {}; } },
  };
  try {
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(root, 'editorlm-cloud-rtl.json'), '{}');
    fs.writeFileSync(path.join(folder, '../workbench.html'), 'unchanged html');
    fs.writeFileSync(path.join(folder, 'copilot-rtl-fix.js'), 'unchanged script');
    const sandbox = { require: name => name === 'vscode' ? vscode : require(name), module: { exports: {} }, process, console };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../vendor/copilot-rtl/extension.js'), 'utf8'), sandbox);
    sandbox.module.exports.activate({ subscriptions: [] });
    await commands.get('copilotRtl.openMenu')();
    assert.equal(config.direction, 'rtl');
    assert.ok(!picks.some(item => ['enable', 'disable'].includes(item.action)));
    assert.equal(JSON.parse(fs.readFileSync(path.join(folder, 'copilot-rtl-config.json'))).direction, 'rtl');
    await commands.get('copilotRtl.cycleDirection')();
    assert.equal(config.direction, 'ltr');
    await commands.get('copilotRtl.cycleDirection')();
    assert.equal(config.direction, 'auto');
    assert.equal(fs.readFileSync(path.join(folder, '../workbench.html'), 'utf8'), 'unchanged html');
    assert.equal(fs.readFileSync(path.join(folder, 'copilot-rtl-fix.js'), 'utf8'), 'unchanged script');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
test('pinned browser RTL preserves CSP, config and unrelated bytes; repeats safely and rolls back failed writes', { skip: !distribution }, () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'editorlm-browser-rtl-'));
  const relative = 'out/vs/code/browser/workbench';
  const folder = path.join(root, relative);
  const files = ['product.json', relative + '/workbench.html', relative + '/workbench.js'];
  try {
    fs.mkdirSync(folder, { recursive: true });
    for (const file of files) fs.copyFileSync(path.join(distribution, file), path.join(root, file));
    const original = files.map(file => fs.readFileSync(path.join(root, file)));
    const rename = fs.renameSync;
    let failed = false;
    fs.renameSync = function (from, to) {
      if (!failed && to === path.join(folder, 'workbench.js')) { failed = true; throw Error('simulated write failure'); }
      return rename(from, to);
    };
    try { assert.throws(() => prepare(root), /simulated write failure/); }
    finally { fs.renameSync = rename; }
    files.forEach((file, i) => assert.deepEqual(fs.readFileSync(path.join(root, file)), original[i]));
    assert.equal(fs.existsSync(path.join(root, 'editorlm-cloud-rtl.json')), false);
    assert.equal(fs.existsSync(path.join(root, 'editorlm-cloud-rtl.lock')), false);
    prepare(root);
    const html = fs.readFileSync(path.join(folder, 'workbench.html'), 'utf8');
    assert.ok(html.includes('nonce="{{WORKBENCH_SCRIPT_NONCE}}" src="{{WORKBENCH_WEB_BASE_URL}}/out/'));
    assert.equal(html.replace(/<!-- EDITORLM-CLOUD-RTL -->\n<script[^>]+><\/script>\n/, '').replace(/workbench\.js\?editorlmRtl=[a-f0-9]+/, 'workbench.js'), original[1].toString());
    assert.deepEqual(fs.readFileSync(path.join(root, 'product.json')), original[0]);
    const script = fs.readFileSync(path.join(folder, 'vscode-copilot-rtl/copilot-rtl-fix.js'), 'utf8');
    new vm.Script(script);
    assert.ok(script.includes("new URL('.', document.currentScript.src)"));
    const config = path.join(folder, 'vscode-copilot-rtl/copilot-rtl-config.json');
    fs.writeFileSync(config, '{"direction":"ltr"}');
    const patched = files.map(file => fs.readFileSync(path.join(root, file)));
    prepare(root);
    files.forEach((file, i) => assert.deepEqual(fs.readFileSync(path.join(root, file)), patched[i]));
    assert.equal(fs.readFileSync(config, 'utf8'), '{"direction":"ltr"}');
    fs.appendFileSync(path.join(folder, 'workbench.js'), '\n// foreign edit');
    assert.throws(() => prepare(root), /changed outside the RTL patch/);
    assert.deepEqual(fs.readFileSync(path.join(folder, 'workbench.html')), patched[1]);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
